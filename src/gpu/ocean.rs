//! A camera-centred ocean. Geometry samples the long waves, shading adds the
//! rest, and mip levels keep the slope energy that is smaller than a pixel.
mod spectrum;
mod spray;

use super::{indirect, optics::Optics, overlay, wall_light::half, Library, View, HDR};
use crate::{Ocean, SeaFloor, SeaState};
use spectrum::{N, RIPPLE_SPAN, SPANS};
use std::f32::consts::TAU;
use wgpu::{util::DeviceExt, *};

const DATA: &str = include_str!("ocean/data.wgsl");
const FFT: &str = include_str!("ocean/fft.wgsl");
const SURFACE: &str = include_str!("ocean/surface.wgsl");
const SPRAY: &str = include_str!("ocean/spray.wgsl");
const BANDS: u32 = SPANS.len() as u32;

type Row = [f32; 4];

#[repr(C)]
#[derive(Clone, Copy, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct WaveField {
    wind: Row,
    span: Row,
    shape: Row,
}

impl From<&SeaState> for WaveField {
    fn from(state: &SeaState) -> Self {
        let v = glam::Vec2::from(state.wind_en);
        let speed = v.length();
        let d = v.try_normalize().unwrap_or(glam::Vec2::X);
        let length = 9.81 * state.peak_period.powi(2) / TAU;
        let steep = state.significant_height / length;
        // Limit folding on steep, short seas. Keep the unresolved capillary
        // tail separate from the variance in the four simulated bands.
        let chop = 1.55 / (1. + 13. * (steep - 0.045).max(0.));
        let tail = if state.significant_height == 0. { 0. } else { (speed * 0.00033).min(0.009) };
        Self {
            wind: [d.x, d.y, speed, state.significant_height],
            span: SPANS.map(|span| span * length),
            shape: [TAU / state.peak_period, length, chop, tail],
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Parameters {
    waves: [WaveField; 2],
    surface: Row,
    grid: Row,
    water: Row,
    loss: Row,
    mesh: Row,
}

fn buffer(binding: u32, b: &Buffer) -> BindGroupEntry<'_> {
    BindGroupEntry { binding, resource: b.as_entire_binding() }
}

fn image(binding: u32, v: &TextureView) -> BindGroupEntry<'_> {
    BindGroupEntry { binding, resource: BindingResource::TextureView(v) }
}

fn sampler(binding: u32, s: &Sampler) -> BindGroupEntry<'_> {
    BindGroupEntry { binding, resource: BindingResource::Sampler(s) }
}

fn bottom(device: &Device, queue: &Queue, map: Option<&SeaFloor>) -> (TextureView, Row) {
    let (width, height) = map.map_or((1, 1), |m| (m.columns, m.rows));
    let size = Extent3d { width, height, depth_or_array_layers: 1 };
    let texture = device.create_texture(&TextureDescriptor {
        label: Some("sea floor"),
        size,
        dimension: TextureDimension::D2,
        mip_level_count: 1,
        sample_count: 1,
        format: TextureFormat::Rg16Float,
        usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
        view_formats: &[],
    });
    let mut grid = [0.; 4];
    let pixels = if let Some(m) = map {
        let step = glam::Vec2::from(m.column_step);
        let inverse = step / step.length_squared();
        grid = [m.origin[0], m.origin[1], inverse.x, inverse.y];
        m.depth.iter().enumerate().map(|(i, d)| [half(*d), half(m.exposure.get(i).copied().unwrap_or(1.))]).collect()
    } else {
        vec![[half(200.), half(1.)]]
    };
    queue.write_texture(
        texture.as_image_copy(),
        bytemuck::cast_slice(&pixels),
        TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(width * 4), rows_per_image: None },
        size,
    );
    (texture.create_view(&Default::default()), grid)
}

struct Step {
    pipeline: ComputePipeline,
    group: BindGroup,
}

impl Step {
    fn new(device: &Device, pipeline: &ComputePipeline, entries: &[BindGroupEntry]) -> Self {
        let group = device.create_bind_group(&BindGroupDescriptor {
            label: None,
            layout: &pipeline.get_bind_group_layout(0),
            entries,
        });
        Self { pipeline: pipeline.clone(), group }
    }

    fn run(&self, pass: &mut ComputePass, x: u32, y: u32, z: u32) {
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &self.group, &[]);
        pass.dispatch_workgroups(x, y, z);
    }
}

pub(super) struct Water {
    pipeline: RenderPipeline,
    spray: spray::Spray,
    world: Option<BindGroup>,
    ocean: BindGroup,
    parameters: Buffer,
    grid: Row,
    layers: u32,
    horizontal: Step,
    vertical: Step,
    differentiate: Step,
    mips: Vec<Step>,
    last: Option<(f32, [WaveField; 2], u32)>,
    segments: u32,
    rings: u32,
    start: u32,
    outer: Sector,
}

// Only the near rings need room for crests to move in from behind the
// camera. Reuse the same ring vertices at the join and at the 0/2π seam.
#[derive(Default)]
struct Sector {
    ring: u32,
    first: u32,
    count: u32,
}

// A narrow field of view can move the entire visible piece of ocean into
// a few coarse rings. Concentrate the spacing at the intersection of the
// optical axis and the local sea plane. At the horizon use angular detail.
struct Mesh {
    segments: u32,
    rings: u32,
    focus: f32,
    near: f32,
    factor: f32,
    start: u32,
}

impl Mesh {
    fn new(vp: glam::Mat4, height: f32, slope: f32, far: f32, hs: f32, fine: bool) -> Self {
        let rows = vp.transpose();
        let front = rows.w_axis.truncate();
        let horizontal = front.truncate().length();
        let focal = rows.y_axis.truncate().length();
        let zoom = (focal / 3.5).clamp(1., 20.);
        let (angular, radial) = if fine { (672., 456.) } else { (352., 264.) };
        let segments = (angular * (1. + horizontal * (zoom.powf(0.63) - 1.))).round() as u32;
        let rings = (radial * zoom.powf(0.24)).round() as u32;
        let outer = 2. * far.min(1e6);
        let enter = ((zoom - 1.) * 0.6).min(1.);
        let aim = -front.z * focal;
        let focus = (height.max(0.) * horizontal / (-front.z).max(0.04)).min(outer * 0.5)
            * enter
            * ((aim - 1.5) / 2.0).clamp(0., 1.);
        let near = (1.2 + 0.25 * height.abs()) / zoom + focus * 0.72 / focal;
        let factor = ((1. + focus / near).log2() + (1. + (outer - focus) / near).log2()) / rings as f32;
        let mut mesh = Self { segments, rings, focus, near, factor, start: 0 };
        // A cone containing all four rays sets a conservative lower
        // bound on range. Leave space for high waves and the tilted datum.
        let extent = |row: glam::Vec4| {
            let shift = row.truncate().dot(front);
            (1. + shift.abs()) / (row.truncate() - front * shift).length().max(1e-6)
        };
        let spread = extent(rows.x_axis).hypot(extent(rows.y_axis));
        if horizontal > spread && height > 0. {
            let grade = slope + (front.z.abs() + spread) / (horizontal - spread);
            let reach = (height - 0.5 - 3. * hs) / grade - 3. * hs;
            mesh.start = (mesh.ring(reach.max(0.)).floor() as u32).saturating_sub(1).min(rings - 1);
        }
        mesh
    }

    fn ring(&self, radius: f32) -> f32 {
        let d = radius - self.focus;
        ((1. + self.focus / self.near).log2() + d.signum() * (1. + d.abs() / self.near).log2()) / self.factor
    }
}

fn sector(vp: glam::Mat4, segments: u32, ring: u32) -> Sector {
    let rows = vp.transpose();
    let f = rows.w_axis.truncate();
    let horizontal = f.truncate();
    let full = Sector { ring: 0, first: 0, count: segments };
    if horizontal.length_squared() < 1e-5 {
        return full;
    }
    let axis = |row: glam::Vec4| {
        let shift = row.truncate().dot(f);
        let plane = row.truncate() - f * shift;
        (plane.truncate() / plane.length_squared().max(1e-12), shift)
    };
    let ((x, sx), (y, sy)) = (axis(rows.x_axis), axis(rows.y_axis));
    let (mut lo, mut hi) = (0f32, 0f32);
    for (a, b) in [(-1., -1.), (1., -1.), (-1., 1.), (1., 1.)] {
        let corner = horizontal + x * (a - sx) + y * (b - sy);
        let ahead = horizontal.dot(corner);
        if ahead <= 0. {
            return full;
        }
        let angle = horizontal.perp_dot(corner).atan2(ahead);
        lo = lo.min(angle);
        hi = hi.max(angle);
    }
    // At 16 significant wave heights, an azimuth margin of 0.21 rad
    // accommodates over three heights of lateral motion in either direction.
    let center = horizontal.y.atan2(horizontal.x);
    let scale = segments as f32 / TAU;
    let first = ((center + lo - 0.21) * scale).floor() as i32;
    let end = ((center + hi + 0.21) * scale).ceil() as i32;
    Sector { ring, first: first.rem_euclid(segments as i32) as u32, count: (end - first) as u32 }
}

impl Water {
    pub fn new(device: &Device, queue: &Queue, library: &Library, samples: u32, split: bool) -> Self {
        let map = library.sea_floor.as_ref();
        let layers = if map.is_some_and(|f| !f.exposure.is_empty()) { 2 * BANDS } else { BANDS };
        let (floor, grid) = bottom(device, queue, map);
        let parameters = device.create_buffer(&BufferDescriptor {
            label: Some("sea state"),
            size: size_of::<Parameters>() as u64,
            mapped_at_creation: false,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        let mut seeds = spectrum::ripples(library.seed);
        seeds.extend(spectrum::modes(library.seed));
        if layers > BANDS {
            seeds.extend(spectrum::modes(library.seed ^ 0x9186_3ac5));
        }
        let modes = device.create_buffer_init(&util::BufferInitDescriptor {
            label: Some("travelling waves"),
            usage: BufferUsages::STORAGE,
            contents: bytemuck::cast_slice(&seeds),
        });
        let scratch = super::storage_buffer(device, "wave rows", modes.size());
        let texture = |name, mip_level_count| {
            device.create_texture(&TextureDescriptor {
                label: Some(name),
                size: Extent3d { width: N, height: N, depth_or_array_layers: 1 + layers },
                dimension: TextureDimension::D2,
                mip_level_count,
                sample_count: 1,
                format: HDR,
                usage: TextureUsages::TEXTURE_BINDING | TextureUsages::STORAGE_BINDING,
                view_formats: &[],
            })
        };
        let displacement = texture("wave displacement", 1).create_view(&Default::default());
        let slopes = texture("slope statistics", N.ilog2() + 1);
        let level = |mip| {
            slopes.create_view(&TextureViewDescriptor {
                base_mip_level: mip,
                mip_level_count: Some(1),
                ..Default::default()
            })
        };
        let simulation = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("wave spectrum"),
            source: ShaderSource::Wgsl([DATA, FFT].concat().into()),
        });
        let compute = |name| {
            device.create_compute_pipeline(&ComputePipelineDescriptor {
                label: Some(name),
                layout: None,
                module: &simulation,
                entry_point: Some(name),
                compilation_options: Default::default(),
                cache: None,
            })
        };
        let horizontal = Step::new(
            device,
            &compute("horizontal"),
            &[buffer(0, &parameters), buffer(1, &modes), buffer(2, &scratch)],
        );
        let vertical = Step::new(device, &compute("vertical"), &[buffer(2, &scratch), image(3, &displacement)]);
        let differentiate = Step::new(
            device,
            &compute("differentiate"),
            &[buffer(0, &parameters), image(4, &displacement), image(5, &level(0))],
        );
        let reduce = compute("reduce");
        let mips = (1..=N.ilog2())
            .map(|i| Step::new(device, &reduce, &[image(4, &level(i - 1)), image(5, &level(i))]))
            .collect();

        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("ocean surface"),
            source: ShaderSource::Wgsl(
                overlay::after_world(&[DATA, SURFACE, &super::depth_shader(SPRAY, samples)].concat()).into(),
            ),
        });
        // The last centimetres of run-up expose the underlying shore. Fade
        // the diffuse target by the same amount, including its up cosine.
        let water =
            ColorTargetState { format: HDR, blend: Some(BlendState::ALPHA_BLENDING), write_mask: ColorWrites::ALL };
        let fade = BlendComponent {
            src_factor: BlendFactor::Zero,
            dst_factor: BlendFactor::OneMinusSrcAlpha,
            operation: BlendOperation::Add,
        };
        let surface = ColorTargetState {
            format: indirect::SURFACE,
            blend: Some(BlendState { color: fade, alpha: fade }),
            write_mask: ColorWrites::ALL,
        };
        let targets = [Some(water), Some(surface)];
        let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("ocean surface"),
            layout: None,
            vertex: VertexState {
                module: &shader,
                entry_point: Some("oceanVertex"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: Some(FragmentState {
                module: &shader,
                entry_point: Some(if split { "oceanSplit" } else { "oceanColor" }),
                compilation_options: Default::default(),
                targets: &targets[..1 + usize::from(split)],
            }),
            primitive: PrimitiveState { topology: PrimitiveTopology::TriangleStrip, ..Default::default() },
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth32Float,
                depth_write_enabled: true,
                depth_compare: CompareFunction::Less,
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: MultisampleState { count: samples, ..Default::default() },
            multiview: None,
            cache: None,
        });
        let repeat = device.create_sampler(&SamplerDescriptor {
            min_filter: FilterMode::Linear,
            mag_filter: FilterMode::Linear,
            mipmap_filter: FilterMode::Linear,
            address_mode_u: AddressMode::Repeat,
            address_mode_v: AddressMode::Repeat,
            ..Default::default()
        });
        let moments = slopes.create_view(&Default::default());
        let ocean = device.create_bind_group(&BindGroupDescriptor {
            label: Some("wave fields"),
            layout: &pipeline.get_bind_group_layout(1),
            entries: &[
                buffer(0, &parameters),
                image(1, &displacement),
                image(2, &moments),
                image(3, &floor),
                sampler(4, &repeat),
            ],
        });
        Self {
            pipeline,
            spray: spray::Spray::new(shader, [displacement, moments, floor], repeat),
            world: None,
            ocean,
            parameters,
            grid,
            layers,
            horizontal,
            vertical,
            differentiate,
            mips,
            last: None,
            segments: 0,
            rings: 0,
            start: 0,
            outer: Sector::default(),
        }
    }

    pub fn unbind(&mut self) {
        self.world = None;
        self.spray.unbind();
    }

    pub fn bind(
        &mut self,
        device: &Device,
        camera: &Buffer,
        shadows: [&TextureView; 4],
        mirrors: &TextureView,
        lights: [&Buffer; 2],
        optics: &Optics,
    ) {
        if self.world.is_some() {
            return;
        }
        let compare = device.create_sampler(&SamplerDescriptor {
            compare: Some(CompareFunction::LessEqual),
            min_filter: FilterMode::Linear,
            mag_filter: FilterMode::Linear,
            ..Default::default()
        });
        let linear = device.create_sampler(&SamplerDescriptor {
            min_filter: FilterMode::Linear,
            mag_filter: FilterMode::Linear,
            ..Default::default()
        });
        let bindings = [
            buffer(0, camera),
            image(1, shadows[0]),
            sampler(2, &compare),
            image(3, mirrors),
            sampler(4, &linear),
            buffer(7, lights[0]),
            buffer(8, lights[1]),
            image(9, shadows[1]),
            image(10, shadows[2]),
        ];
        self.world = Some(
            device.create_bind_group(&BindGroupDescriptor {
                label: Some("ocean lighting"),
                layout: &self.pipeline.get_bind_group_layout(0),
                entries: &bindings
                    .into_iter()
                    .chain(optics.entries().into_iter().filter(|e| matches!(e.binding, 12 | 19 | 37..=39 | 42 | 43)))
                    .collect::<Vec<_>>(),
            }),
        );
    }

    pub fn prepare(&mut self, queue: &Queue, encoder: &mut CommandEncoder, view: &View, settings: &Ocean) {
        let seconds = view.extra[2];
        let waves = [&settings.open, settings.sheltered.as_ref().unwrap_or(&settings.open)].map(WaveField::from);
        let active = if settings.sheltered.is_some() { self.layers } else { BANDS };
        let curvature = settings.planet_radius.map_or(0., |r| 0.5 / r);
        let offset = view.eye[0].hypot(view.eye[1]);
        let height = view.eye[2] - settings.level + curvature * offset * offset;
        let hs = waves[0].wind[3].max(waves[1].wind[3]);
        let breaking = waves.iter().take((active / BANDS) as usize).any(|s| s.wind[2] > 7. && s.wind[3] >= 0.25);
        self.spray.count = if !breaking || height.abs() > 14. * hs {
            0
        } else if settings.fine {
            104 * 104
        } else {
            64 * 64
        };
        let vp = glam::Mat4::from_cols_array(&view.vp);
        let mesh = Mesh::new(vp, height, 2. * curvature * offset, view.lens[1], hs, settings.fine);
        (self.segments, self.rings, self.start) = (mesh.segments, mesh.rings, mesh.start);
        let inner = mesh.ring(16. * hs).ceil() as u32;
        self.outer = sector(vp, self.segments, inner.min(self.rings));
        let parameters = Parameters {
            waves,
            grid: self.grid,
            surface: [settings.level, curvature, f32::from(u8::from(settings.fine)), seconds],
            water: glam::Vec3::from(settings.color).extend(f32::from(u8::from(active > BANDS))).to_array(),
            loss: glam::Vec3::from(settings.attenuation).extend(RIPPLE_SPAN).to_array(),
            mesh: [self.segments as f32, mesh.focus, mesh.near, mesh.factor],
        };
        queue.write_buffer(&self.parameters, 0, bytemuck::bytes_of(&parameters));
        // A paused view, a new solar angle or another sample of a photograph
        // needs the same wave field. Camera movement never advances its phase.
        let key = (seconds, waves, active);
        if self.last == Some(key) {
            return;
        }
        self.last = Some(key);
        if waves[0].wind[3] == 0. && (active == BANDS || waves[1].wind[3] == 0.) {
            return;
        }
        let mut pass =
            encoder.begin_compute_pass(&ComputePassDescriptor { label: Some("ocean waves"), timestamp_writes: None });
        self.horizontal.run(&mut pass, N, active + 1, 1);
        self.vertical.run(&mut pass, N, active + 1, 1);
        self.differentiate.run(&mut pass, N / 8, N / 8, active + 1);
        for (i, step) in self.mips.iter().enumerate() {
            let groups = (N >> (i + 1)).div_ceil(8);
            step.run(&mut pass, groups, groups, active + 1);
        }
    }

    pub fn draw(&self, pass: &mut RenderPass) {
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, self.world.as_ref().unwrap(), &[]);
        pass.set_bind_group(1, &self.ocean, &[]);
        let Sector { ring, first, count } = self.outer;
        if ring > self.start {
            pass.draw(0..2 * (self.segments + 1), self.start..ring);
        }
        if ring < self.rings {
            pass.draw(2 * first..2 * (first + count + 1), ring.max(self.start)..self.rings);
        }
    }

    pub fn draw_spray(
        &mut self,
        device: &Device,
        encoder: &mut CommandEncoder,
        camera: &Buffer,
        optics: &Optics,
        targets: &super::Targets,
    ) {
        self.spray.draw(device, encoder, camera, &self.parameters, optics, targets);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use naga::valid::{Capabilities, ValidationFlags, Validator};

    #[test]
    fn telephoto_mesh_preserves_detail_and_covers_the_waterline() {
        use glam::{Mat4, Vec3};
        for tilt in [0_f32, 0.05, 0.61, 1.47, std::f32::consts::FRAC_PI_2] {
            let forward = Vec3::new(tilt.cos(), 0., -tilt.sin());
            let view = Mat4::look_to_rh(Vec3::ZERO, forward, Vec3::Y.cross(forward) * -1.);
            let projection = |fov| Mat4::perspective_rh(fov, 1.4, 0.1, 68000.) * view;
            for h in [0., 7., 200.] {
                let mesh = Mesh::new(projection(0.035), h, 0., 68000., 1.72, false);
                assert!(mesh.rings > 264 && mesh.factor.is_finite());
                assert!(mesh.ring(0.).abs() < 0.001);
                assert!((mesh.ring(136000.) - mesh.rings as f32).abs() < 0.01);
                if h == 0. {
                    assert_eq!(mesh.start, 0);
                }
                if tilt != 0. {
                    let center = h * tilt.cos().max(0.) / tilt.sin();
                    assert!(mesh.ring(center) >= mesh.start as f32);
                }
                if tilt < 0.1 {
                    assert!(mesh.segments > 1750);
                }
            }
        }
    }

    #[test]
    fn sector_covers_the_seam_and_falls_back_overhead() {
        use glam::{Mat4, Vec3};
        let projection = Mat4::perspective_rh(0.9, 1.5, 0.05, 70000.);
        let view = Mat4::look_at_rh(Vec3::ZERO, Vec3::X, Vec3::Z);
        let s = sector(projection * view, 360, 20);
        assert!(s.first < 325 && s.first + s.count > 395 && s.count < 150);
        assert_eq!(s.ring, 20);
        let overhead = Mat4::look_at_rh(Vec3::Z, Vec3::ZERO, Vec3::Y);
        assert_eq!(sector(projection * overhead, 360, 20).count, 360);
    }

    #[test]
    fn ocean_shaders_validate() {
        for src in [[DATA, FFT].concat(), overlay::after_world(&[DATA, SURFACE, SPRAY].concat())] {
            let module = naga::front::wgsl::parse_str(&src).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
            Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
        }
    }
}
