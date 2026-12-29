mod spectrum;
mod spray;
#[cfg(all(test, not(target_arch = "wasm32")))]
mod coverage;

use super::{indirect, optics::Optics, overlay, wall_light::half, Library, View, HDR};
use crate::{Ocean, SeaFloor, SeaState};
use spectrum::{N, RIPPLE_SPAN, SPANS};
use std::f32::consts::TAU;
use wgpu::{util::DeviceExt, *};

const DATA: &str = include_str!("ocean/data.wgsl");
const FFT: &str = include_str!("ocean/fft.wgsl");
const SURFACE: &str = include_str!("ocean/surface.wgsl");
const SPRAY: &str = concat!(include_str!("../camera_depth.wgsl"), include_str!("ocean/spray.wgsl"));
const BANDS: u32 = SPANS.len() as u32;
const CREST_BANDS: u32 = 2;

fn statistic_layers(bands: u32) -> u32 {
    1 + bands + (bands / BANDS) * CREST_BANDS
}

fn surface_shader(samples: u32) -> String {
    overlay::after_world(&[DATA, SURFACE, &super::depth_shader(SPRAY, samples)].concat())
}

type Row = [f32; 4];

#[repr(C)]
#[derive(Clone, Copy, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct WaveField {
    wind: Row,
    span: Row,
    shape: Row,
    breaking: Row,
    foam: Row,
}

fn whitecap_fraction(speed: f32) -> f32 {
    (3.84e-6 * speed.powf(3.41)).min(0.75)
}

fn breaking_threshold(fraction: f32, width: f32) -> f32 {
    let p = fraction.sqrt();
    let t = (-2. * p.min(1. - p).max(1e-12).ln()).sqrt();
    let z = t - (2.515517 + t * (0.802853 + t * 0.010328))
        / (1. + t * (1.432788 + t * (0.189269 + t * 0.001308)));
    z.copysign(0.5 - p) * (1. + width * width / 5.).sqrt()
}

impl WaveField {
    fn new(state: &SeaState, breaking: Row) -> Self {
        let v = glam::Vec2::from(state.wind_en);
        let speed = v.length();
        let d = v.try_normalize().unwrap_or(glam::Vec2::X);
        let length = 9.81 * state.peak_period.powi(2) / TAU;
        let steep = state.significant_height / length;
        let chop = 1.55 / (1. + 13. * (steep - 0.045).max(0.));
        let tail = if state.significant_height == 0. { 0. } else { (speed * 0.00033).min(0.009) };
        let width = 0.52;
        let fraction = whitecap_fraction(speed);
        let threshold = breaking_threshold(fraction, width);
        Self {
            wind: [d.x, d.y, speed, state.significant_height],
            span: SPANS.map(|span| span * length),
            shape: [TAU / state.peak_period, length, chop, tail],
            breaking,
            foam: [threshold, width, spectrum::CREST_WEIGHT, fraction],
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

fn bottom(device: &Device, queue: &Queue, map: Option<&SeaFloor>) -> (TextureView, Row, u64) {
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
    let data = bytemuck::cast_slice(&pixels);
    queue.write_texture(
        texture.as_image_copy(),
        data,
        TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(width * 4), rows_per_image: None },
        size,
    );
    (texture.create_view(&Default::default()), grid, data.len() as u64)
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
    #[cfg_attr(not(any(target_arch = "wasm32", test)), allow(dead_code))]
    pub(super) bytes: u64,
    pipeline: RenderPipeline,
    spray: spray::Spray,
    world: Option<BindGroup>,
    ocean: BindGroup,
    #[cfg(all(test, not(target_arch = "wasm32")))]
    probe_maps: (TextureView, Sampler),
    parameters: Buffer,
    grid: Row,
    layers: u32,
    breaking: [Row; 2],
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

#[derive(Default)]
struct Sector {
    ring: u32,
    first: u32,
    count: u32,
}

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
    let center = horizontal.y.atan2(horizontal.x);
    let scale = segments as f32 / TAU;
    let first = ((center + lo - 0.21) * scale).floor() as i32;
    let end = ((center + hi + 0.21) * scale).ceil() as i32;
    Sector { ring, first: first.rem_euclid(segments as i32) as u32, count: (end - first) as u32 }
}

impl Water {
    pub fn new(device: &Device, queue: &Queue, library: &Library, samples: u32, split: bool, depth: super::Depth) -> Self {
        let map = library.sea_floor.as_ref();
        let bounded = map.is_some_and(|f| f.bounded);
        let layers = if map.is_some_and(|f| !f.exposure.is_empty()) { 2 * BANDS } else { BANDS };
        let (floor, grid, mut bytes) = bottom(device, queue, map);
        let parameters = device.create_buffer(&BufferDescriptor {
            label: Some("sea state"),
            size: size_of::<Parameters>() as u64,
            mapped_at_creation: false,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        let mut seeds = spectrum::ripples(library.seed);
        let mut breaking = [[0.; 4]; 2];
        for i in 0..(layers / BANDS) as usize {
            let field = spectrum::modes(library.seed ^ [0, 0x9186_3ac5][i]);
            breaking[i] = spectrum::breaking_scales(&field);
            seeds.extend(field);
        }
        let modes = device.create_buffer_init(&util::BufferInitDescriptor {
            label: Some("travelling waves"),
            usage: BufferUsages::STORAGE,
            contents: bytemuck::cast_slice(&seeds),
        });
        let scratch = super::storage_buffer(device, "wave rows", modes.size());
        bytes += parameters.size() + modes.size() + scratch.size();
        let mut texture = |name, mip_level_count: u32, depth_or_array_layers| {
            for level in 0..mip_level_count {
                bytes += u64::from((N >> level).pow(2) * depth_or_array_layers) * 8;
            }
            device.create_texture(&TextureDescriptor {
                label: Some(name),
                size: Extent3d { width: N, height: N, depth_or_array_layers },
                dimension: TextureDimension::D2,
                mip_level_count,
                sample_count: 1,
                format: HDR,
                usage: TextureUsages::TEXTURE_BINDING | TextureUsages::STORAGE_BINDING,
                view_formats: &[],
            })
        };
        let displacement = texture("wave displacement", 1, 1 + layers).create_view(&Default::default());
        let slopes = texture("slope and crest statistics", N.ilog2() + 1, statistic_layers(layers));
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
            source: ShaderSource::Wgsl(depth.shader(surface_shader(samples))),
        });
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
                compilation_options: PipelineCompilationOptions {
                    constants: &[("boundedWater".into(), f64::from(bounded))].into(),
                    ..Default::default()
                },
                targets: &targets[..1 + usize::from(split)],
            }),
            primitive: PrimitiveState { topology: PrimitiveTopology::TriangleStrip, ..Default::default() },
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth32Float,
                depth_write_enabled: true,
                depth_compare: depth.nearer(),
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
            bytes,
            pipeline,
            #[cfg(all(test, not(target_arch = "wasm32")))]
            probe_maps: (moments.clone(), repeat.clone()),
            spray: spray::Spray::new(shader, [displacement, moments, floor], repeat, bounded),
            world: None,
            ocean,
            parameters,
            grid,
            layers,
            breaking,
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
        let waves = [
            WaveField::new(&settings.open, self.breaking[0]),
            WaveField::new(settings.sheltered.as_ref().unwrap_or(&settings.open), self.breaking[1]),
        ];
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
            step.run(&mut pass, groups, groups, statistic_layers(active));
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
    fn existing_sea_floors_stay_unbounded() {
        let grid = serde_json::json!({
            "origin": [0., 0.], "columnStep": [1., 0.], "columns": 2, "rows": 2, "depth": [2., 2., 2., 2.]
        });
        let floor: SeaFloor = serde_json::from_value(grid.clone()).unwrap();
        assert!(!floor.bounded);
        assert_eq!(serde_json::to_value(floor).unwrap(), grid);
    }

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
    fn breaking_masks_follow_wind_and_remain_finite() {
        let scales = spectrum::breaking_scales(&spectrum::modes(1410));
        assert!(scales.iter().all(|v| v.is_finite() && *v > 0.));
        assert_eq!(whitecap_fraction(0.), 0.);
        assert_eq!(whitecap_fraction(75.), 0.75);
        for speed in [0., 2.4, 6.7, 9.8, 12.3, 15.5, 18.9, 30.5, 35., 75.] {
            let state = SeaState { wind_en: [speed, 0.], significant_height: speed * 0.1, peak_period: 7. };
            let wave = WaveField::new(&state, scales);
            assert!(bytemuck::cast_slice::<WaveField, f32>(&[wave]).iter().all(|v| v.is_finite()));
            let [cut, width, _, target] = wave.foam;
            let admitted: f32 = (-1024..1024).map(|i| {
                let x = (i as f32 + 0.5) / 128.;
                let t = ((x - cut + width) / (2. * width)).clamp(0., 1.);
                t*t*(3. - 2.*t) * (-0.5*x*x).exp() / (128. * TAU.sqrt())
            }).sum();
            let expected = whitecap_fraction(speed);
            assert_eq!(target, expected);
            assert!((admitted.powi(2) - expected).abs() < 0.000002 + 0.006 * expected, "wind {speed}");
        }
    }

    #[test]
    fn ocean_shaders_validate() {
        for src in [
            [DATA, FFT].concat(),
            surface_shader(1),
            surface_shader(4),
            crate::gpu::Depth::Reversed.shader(surface_shader(1)).into_owned(),
            crate::gpu::Depth::Reversed.shader(surface_shader(4)).into_owned(),
            #[cfg(not(target_arch = "wasm32"))]
            overlay::after_world(&[DATA, SURFACE, coverage::PROBE].concat()),
        ] {
            let module = naga::front::wgsl::parse_str(&src).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&src)));
            Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    #[ignore = "needs a GPU"]
    fn calm_lake_keeps_the_misty_horizon_and_reflected_wall_inside_the_survey() {
        use serde_json::json;
        let scene = serde_json::from_value(json!({
            "format": 1, "generator": 1, "seed": 3, "packs": [], "models": {},
            "materials": { "red": { "color": [1,0,0], "roughness": 1, "metallic": 0 } },
            "seaFloor": { "origin": [8,3], "columnStep": [0,8], "columns": 17, "rows": 3,
                "depth": vec![30; 51], "bounded": true },
            "tiles": [{ "id": "bank", "instances": [], "meshes": [{ "id": "wall", "material": "red",
                "vertices": [[-25,15,0],[-5,15,0],[-5,15,6],[-25,15,6]], "indices": [0,1,2,0,2,3] }] }]
        })).unwrap();
        let frame = serde_json::from_value(json!({
            "tick": 0, "seconds": 0, "actors": [],
            "camera": { "eye": [0,0,1], "target": [0,10,1], "up": [0,0,1],
                "fovY": 2. * 0.5_f32.atan(), "near": 0.1, "far": 300, "focus": 10, "blur": 0 }
        })).unwrap();
        let dynamics = serde_json::from_value(json!({
            "version": 1, "signals": {},
            "environment": { "sunAzimuth": 2, "sunElevation": 0.7, "daylight": 1, "night": 0,
                "wetness": 0, "rain": 0, "snow": 0,
                "atmosphere": { "fog": 0.3, "wind": 0, "sunScale": 0, "snowCover": 0 },
                "heightFog": { "base": 0, "scale": 9, "haze": 0.25 } },
            "effects": { "mirror": 0, "sky": 1, "clouds": 0.3, "cloudDepth": 1,
                "ocean": { "open": { "windEN": [0,0], "significantHeight": 0, "peakPeriod": 1.25 } } }
        })).unwrap();
        let mut bytes = Vec::new();
        crate::save_png_with_dynamics(scene, &frame, Some(&dynamics), 256, 128, &mut bytes).unwrap();
        let mut reader = png::Decoder::new(bytes.as_slice()).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size()];
        reader.next_frame(&mut pixels).unwrap();
        let rg = |x: usize, y: usize| {
            let i = (256 * y + x) * 4;
            [i32::from(pixels[i]), i32::from(pixels[i + 1])]
        };
        let sky = rg(128, 61)[1];
        assert!((sky - rg(128, 66)[1]).abs() < 20, "dark band below the horizon");
        assert!(sky - rg(128, 96)[1] > 30, "missing foreground water");
        assert!((sky - rg(128, 120)[1]).abs() < 8, "water beyond the south edge");
        assert!((sky - rg(1, 76)[1]).abs() < 8, "water beyond the west edge");
        let [red, green] = rg(1, 90);
        assert!(red - green > 30, "missing reflected wall at the left edge");
        assert!((red - rg(16, 90)[0]).abs() < 15, "mirror fades inside the frame");
    }
}
