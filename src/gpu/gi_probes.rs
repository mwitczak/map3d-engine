use super::{streams::Pipelines, timer::{Part, Timer}, View, HDR};
use crate::{lighting::Light, Camera, GiProbes as Settings};
use glam::{IVec3, Mat4, Vec3, Vec3Swizzles, Vec4};
use wgpu::*;

/// Voxels of the volume along each axis. A probe stands on every second corner.
const VOXELS: IVec3 = IVec3::new(64, 64, 32);
const PROBES: IVec3 = IVec3::new(32, 32, 16);
/// Voxels that the volume moves at a time.
const STEP: IVec3 = IVec3::new(8, 8, 4);
/// Voxels from the least corner of the volume to its middle. More of it lies above than below.
const MIDDLE: IVec3 = IVec3::new(32, 32, 10);
/// The effect ends this many voxels from the middle.
const REACH: f32 = 24.;
/// The share of the radius with the full effect. The shader fades it out over the rest.
const FULL: f32 = 0.75;
/// Pixels per voxel when the scene is drawn into the volume.
const DETAIL: u32 = 4;
/// Frames between two looks at a scene that keeps changing.
const PATIENCE: u32 = 8;
/// Frames after the last change until the light has settled.
const SETTLED: u32 = 160;
/// Rounds of light between the surfaces when there is no history.
const ROUNDS: u32 = 3;
const COUNTERS: u64 = 10;

/// The part of the world that takes part, aligned to its voxels.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Volume {
    voxel: f32,
    low: IVec3,
}

impl Volume {
    /// Keep the volume while the target is near its middle, so that small moves back and forth change nothing.
    fn follow(last: Option<Self>, target: Vec3, radius: f32) -> Self {
        let voxel = radius / REACH;
        let at = target / voxel;
        let step = STEP.as_vec3();
        let mut middle = (at / step).round() * step;
        if let Some(last) = last.filter(|l| l.voxel == voxel) {
            let old = (last.low + MIDDLE).as_vec3();
            middle = Vec3::select((at - old).abs().cmple(0.65 * step), old, middle);
        }
        Self { voxel, low: middle.as_ivec3() - MIDDLE }
    }

    /// The middle of the effect: the camera target, or a place on the way to a distant one, so that the
    /// surroundings of the camera always take part. A high camera still lights the ground.
    fn middle(camera: &Camera, radius: f32) -> Vec3 {
        let (eye, target) = (Vec3::from(camera.eye), Vec3::from(camera.target));
        (eye.xy() + (target - eye).xy().clamp_length_max(FULL * radius)).extend(target.z)
    }

    fn shares_probes_with(&self, other: &Self) -> bool {
        self.voxel == other.voxel && (self.low - other.low).abs().cmplt(VOXELS).all()
    }

    /// Whether a lamp can light a voxel. The margin covers the step off a surface.
    fn meets(&self, light: &Light) -> bool {
        let [x, y, z, reach] = light.position;
        let (at, low) = (Vec3::new(x, y, z) / self.voxel, self.low.as_vec3());
        let closest = at.clamp(low - Vec3::ONE, low + VOXELS.as_vec3() + Vec3::ONE);
        at.distance(closest) * self.voxel <= reach
    }

    /// The volume seen along an axis, and the pixels that it fills.
    fn view(&self, axis: usize) -> (Mat4, [u32; 2]) {
        let size = VOXELS.as_vec3() * self.voxel;
        let low = self.low.as_vec3() * self.voxel;
        let row = |i: usize, scale: f32, shift: f32| {
            let mut row = Vec4::ZERO;
            row[i] = scale / size[i];
            row[3] = shift - low[i] * scale / size[i];
            row
        };
        let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
        let rows = Mat4::from_cols(row(u, 2., -1.), row(v, 2., -1.), row(axis, 1., 0.), Vec4::W);
        (rows.transpose(), [VOXELS[u] as u32 * DETAIL, VOXELS[v] as u32 * DETAIL])
    }
}

/// What the light depends on besides the scene and its lamps.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Sky {
    sun: Vec3,
    direct: [f32; 4],
    ambient: Vec3,
    night_boost: f32,
}

impl Sky {
    /// The shadow filter and the number of lamps share the vectors of the view. Probes use neither.
    fn new(view: &View, night_boost: f32) -> Self {
        Self { sun: Vec4::from(view.sun).truncate(), direct: view.direct, ambient: Vec4::from(view.ambient).truncate(), night_boost }
    }
}

/// What a frame has to do.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Step {
    volume: Volume,
    before: Option<Volume>,
    /// Look at the scene again.
    voxelize: bool,
    /// Let light travel.
    trace: bool,
}

/// Decides when the scene and its light are worth another look.
#[derive(Default)]
struct Tracker {
    volume: Option<Volume>,
    sky: Option<Sky>,
    surfaces: [i32; 7],
    /// The lamps that reach the volume.
    lights: Vec<Light>,
    stale: bool,
    since: u32,
    still: u32,
}

impl Tracker {
    fn advance(&mut self, target: Vec3, radius: f32, sky: Sky, surfaces: [i32; 7], lights: &[Light]) -> Step {
        let volume = Volume::follow(self.volume, target, radius);
        let before = self.volume.filter(|old| volume.shares_probes_with(old));
        self.since = self.since.saturating_add(1);
        self.stale |= surfaces != self.surfaces;
        self.surfaces = surfaces;
        let voxelize = self.volume != Some(volume) || (self.stale && self.since >= PATIENCE);
        let lights = lights.iter().filter(|l| volume.meets(l));
        let same = !voxelize && self.sky == Some(sky)
            && self.lights.iter().map(bytemuck::bytes_of).eq(lights.clone().map(bytemuck::bytes_of));
        if voxelize { (self.stale, self.since) = (false, 0); }
        if !same {
            self.sky = Some(sky);
            self.lights.clear();
            self.lights.extend(lights);
        }
        self.still = if same { self.still.saturating_add(1) } else { 0 };
        self.volume = Some(volume);
        Step { volume, before, voxelize, trace: self.still < SETTLED }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
struct Grid {
    low: [i32; 4],
    before: [i32; 4],
    center: [f32; 4],
    shape: [f32; 4],
    phase: [u32; 4],
}

/// The resources of the scene that the probes read.
#[derive(Clone, Copy)]
pub(super) struct Inputs<'a> {
    pub camera: &'a Buffer,
    pub shadows: [&'a TextureView; 4],
    /// Stands for the reflections, which nothing here shows.
    pub blank: &'a TextureView,
    /// Bound but never read, since probes gather the plain colour of surfaces.
    pub detail: &'a super::Detail,
    pub optics: &'a super::optics::Optics,
    pub grids: &'a Buffer,
    pub lights: &'a Buffer,
    pub light_cells: &'a Buffer,
}

/// Everything that exists only once a frame has asked for probes.
struct Tracer {
    /// Drawing of the static scene along each axis, without groups for the current resources.
    scene: Pipelines,
    views: [Buffer; 3],
    canvas: TextureView,
    counters: Buffer,
    solid: Buffer,
    facing: Buffer,
    sent: Buffer,
    settle: (ComputePipeline, BindGroup),
    light: ComputePipeline,
    comparison: Sampler,
    light_group: Option<(Buffer, Buffer, TextureView, BindGroup)>,
    forget: (ComputePipeline, BindGroup),
    trace: (ComputePipeline, BindGroup),
}

fn buffer(device: &Device, label: &'static str, size: u64, usage: BufferUsages) -> Buffer {
    device.create_buffer(&BufferDescriptor { label: Some(label), size, usage: usage | BufferUsages::COPY_DST, mapped_at_creation: false })
}

fn entry(binding: u32, buffer: &Buffer) -> BindGroupEntry<'_> {
    BindGroupEntry { binding, resource: buffer.as_entire_binding() }
}

impl Tracer {
    fn new(device: &Device, probes: &Probes, inputs: Inputs) -> Self {
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("probes"), source: ShaderSource::Wgsl(source().into()),
        });
        let cells = VOXELS.as_uvec3().element_product() as u64;
        let storage = |label, bytes| buffer(device, label, cells * bytes, BufferUsages::STORAGE);
        let (counters, solid) = (storage("voxel counters", 4 * COUNTERS), storage("voxels", 4));
        let (facing, sent) = (storage("voxel normals", 8), storage("voxel light", 16));
        let history = buffer(device, "probe history", PROBES.as_uvec3().element_product() as u64 * 64, BufferUsages::STORAGE);
        let size = VOXELS.max_element() as u32 * DETAIL;
        let canvas = super::attachment(device, Extent3d { width: size, height: size, depth_or_array_layers: 1 }, TextureFormat::R8Unorm, 1);
        let view = || buffer(device, "volume view", size_of::<View>() as u64, BufferUsages::UNIFORM);
        let scene = Pipelines::custom(|vertex, buffers| {
            let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
                label: Some("voxels"), layout: None,
                vertex: VertexState { module: &shader, entry_point: Some(vertex), compilation_options: Default::default(), buffers },
                fragment: Some(FragmentState {
                    module: &shader, entry_point: Some("voxelize"), compilation_options: Default::default(),
                    // A pass needs a target. Nothing is ever written to it.
                    targets: &[Some(ColorTargetState { format: TextureFormat::R8Unorm, blend: None, write_mask: ColorWrites::empty() })],
                }),
                primitive: PrimitiveState::default(), depth_stencil: None,
                multisample: Default::default(), multiview: None, cache: None,
            });
            let group = scene_group(device, &pipeline, probes, inputs, &counters);
            (pipeline, group)
        });
        let compute = |name| device.create_compute_pipeline(&ComputePipelineDescriptor {
            label: Some(name), layout: None, module: &shader, entry_point: Some(name),
            compilation_options: Default::default(), cache: None,
        });
        let group = |pipeline: &ComputePipeline, entries: &[BindGroupEntry]| device.create_bind_group(&BindGroupDescriptor {
            label: Some("probes"), layout: &pipeline.get_bind_group_layout(0), entries,
        });
        let target = BindGroupEntry { binding: 28, resource: BindingResource::TextureView(&probes.volumes) };
        let (settle, forget, trace) = (compute("settle"), compute("forget"), compute("trace"));
        Self {
            settle: (settle.clone(), group(&settle, &[entry(23, &counters), entry(24, &solid), entry(25, &facing)])),
            forget: (forget.clone(), group(&forget, &[target.clone()])),
            trace: (trace.clone(), group(&trace, &[entry(0, inputs.camera), entry(17, &probes.grid), entry(24, &solid),
                entry(25, &facing), entry(26, &sent), entry(27, &history), target, inputs.optics.entries()[4].clone()])),
            light: compute("light"), light_group: None,
            comparison: device.create_sampler(&SamplerDescriptor {
                compare: Some(CompareFunction::LessEqual),
                min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
            }),
            scene, views: [view(), view(), view()], canvas, counters, solid, facing, sent,
        }
    }

    /// The light buffers grow with the number of lights, and the spot shadow gets its map with the first lamp that casts one.
    fn bind_light(&mut self, device: &Device, probes: &Probes, inputs: Inputs) {
        let spot = inputs.shadows[2];
        if self.light_group.as_ref().is_some_and(|(a, b, c, _)| (a, b, c) == (inputs.lights, inputs.light_cells, spot)) { return; }
        let linear = device.create_sampler(&SamplerDescriptor {
            min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
        });
        let entries: Vec<_> = [entry(0, inputs.camera), entry(7, inputs.lights), entry(8, inputs.light_cells),
            BindGroupEntry { binding: 2, resource: BindingResource::Sampler(&self.comparison) },
            BindGroupEntry { binding: 4, resource: BindingResource::Sampler(&linear) },
            BindGroupEntry { binding: 10, resource: BindingResource::TextureView(spot) },
            entry(24, &self.solid), entry(25, &self.facing), entry(26, &self.sent)].into_iter().chain(probes.entries())
            .chain(inputs.optics.entries().into_iter().filter(|e| matches!(e.binding, 12 | 38 | 39))).collect();
        let group = device.create_bind_group(&BindGroupDescriptor {
            label: Some("probes"), layout: &self.light.get_bind_group_layout(0), entries: &entries,
        });
        self.light_group = Some((inputs.lights.clone(), inputs.light_cells.clone(), spot.clone(), group));
    }
}

fn scene_group(device: &Device, pipeline: &RenderPipeline, probes: &Probes, inputs: Inputs, counters: &Buffer) -> BindGroup {
    super::world_group(device, pipeline, inputs.camera, inputs.shadows, inputs.blank, inputs.grids,
        inputs.lights, inputs.light_cells, probes, inputs.detail, inputs.optics, &[entry(23, counters)], super::Reads::All)
}

fn source() -> String { super::overlay::after_world(include_str!("../gi_trace.wgsl")) }

/// What every lit surface reads. It is small and always there, so that switching
/// the probes on or off never changes a pipeline or a bind group.
pub(super) struct Probes {
    grid: Buffer,
    /// Four volumes in one texture, each with a slice more at both ends.
    volumes: TextureView,
    sampler: Sampler,
}

impl Probes {
    fn new(device: &Device) -> Self {
        let size = PROBES.as_uvec3();
        Self {
            grid: buffer(device, "probe grid", size_of::<Grid>() as u64, BufferUsages::UNIFORM),
            volumes: device.create_texture(&TextureDescriptor {
                label: Some("probes"), size: Extent3d { width: size.x, height: size.y, depth_or_array_layers: 4 * (size.z + 2) },
                mip_level_count: 1, sample_count: 1, dimension: TextureDimension::D3, format: HDR,
                usage: TextureUsages::TEXTURE_BINDING | TextureUsages::STORAGE_BINDING, view_formats: &[],
            }).create_view(&Default::default()),
            sampler: device.create_sampler(&SamplerDescriptor {
                address_mode_u: AddressMode::Repeat, address_mode_v: AddressMode::Repeat, address_mode_w: AddressMode::Repeat,
                min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
            }),
        }
    }

    pub fn entries(&self) -> [BindGroupEntry<'_>; 3] {
        [entry(17, &self.grid), BindGroupEntry { binding: 18, resource: BindingResource::TextureView(&self.volumes) },
            BindGroupEntry { binding: 22, resource: BindingResource::Sampler(&self.sampler) }]
    }
}

/// Light that the static scene sends around, kept in probes on a grid in the world.
pub(super) struct GiProbes {
    pub probes: Probes,
    tracer: Option<Tracer>,
    tracker: Option<Tracker>,
    frames: u32,
    step: Option<Step>,
    weather: Option<(crate::Medium, Vec3, f32, f32)>,
}

impl GiProbes {
    pub fn new(device: &Device) -> Self {
        Self { probes: Probes::new(device), tracer: None, tracker: None, frames: 0, step: None, weather: None }
    }

    /// Retain the completed solve during an exposure or a replay of the same sample.
    pub fn hold(&mut self) {
        if let Some(s) = &mut self.step { s.voxelize = false; s.trace = false; }
    }

    /// The tiles have changed.
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub fn touch(&mut self) {
        if let Some(tracker) = &mut self.tracker { tracker.stale = true; }
    }

    /// Optical quality changes replace the light tables bound by both trace kernels.
    pub fn forget_optics(&mut self) {
        self.tracer = None;
        self.restart();
    }

    /// Another scene has been loaded, so that nothing of the old light is left.
    pub fn restart(&mut self) {
        if let Some(tracker) = &mut self.tracker { *tracker = Tracker::default(); }
        self.weather = None;
    }

    /// Set up the frame. Without settings this only switches the lookup off, once.
    #[allow(clippy::too_many_arguments)]
    pub fn plan(&mut self, queue: &Queue, settings: Option<&Settings>, camera: &Camera, view: &View,
                lights: &[Light], medium: Option<&crate::Medium>, irradiance_changed: bool) {
        let Some(settings) = settings.filter(|s| s.intensity > 0.) else {
            self.step = None;
            self.weather = None;
            if self.tracker.take().is_some() {
                queue.write_buffer(&self.probes.grid, 0, bytemuck::bytes_of(&<Grid as bytemuck::Zeroable>::zeroed()));
            }
            return;
        };
        let middle = Volume::middle(camera, settings.radius);
        let sky = Sky::new(view, settings.night_boost);
        if let Some(m) = medium {
            if let (Some((last, target, intensity, radius)),Some(t),Some(step)) =
                (&self.weather, &self.tracker, self.step)
            {
                let repeated = m == last && middle == *target && settings.intensity == *intensity
                    && settings.radius == *radius && !t.stale && t.sky == Some(sky)
                    && view.surfaces() == t.surfaces
                    && t.lights.iter().map(bytemuck::bytes_of).eq(lights.iter()
                        .filter(|l| step.volume.meets(l)).map(bytemuck::bytes_of));
                if repeated { self.hold(); return; }
                if m.reset || m.seed != last.seed || m.sample_index < last.sample_index
                    || !(0.0..=0.25).contains(&(m.time_s-last.time_s)) {
                    self.restart();
                    self.frames = 0;
                } else if irradiance_changed {
                    // Only an actual lighting refresh wakes the probes. The
                    // simulation clock alone must allow a clear sky to settle.
                    if let Some(tracker) = &mut self.tracker { tracker.sky = None; }
                }
            }
            self.weather = Some((m.clone(),middle,settings.intensity,settings.radius));
        }
        let step = self.tracker.get_or_insert_with(Tracker::default)
            .advance(middle, settings.radius, sky, view.surfaces(), lights);
        self.frames = self.frames.wrapping_add(1);
        let before = step.before.unwrap_or(step.volume).low;
        queue.write_buffer(&self.probes.grid, 0, bytemuck::bytes_of(&Grid {
            low: step.volume.low.extend(0).to_array(),
            before: before.extend(i32::from(step.before.is_some())).to_array(),
            center: middle.extend(settings.intensity).to_array(),
            shape: [step.volume.voxel, settings.night_boost, 0., 0.],
            phase: [self.frames, 0, 0, 0],
        }));
        self.step = Some(step);
    }

    /// Whether surfaces take the light of the probes in this frame.
    pub fn active(&self) -> bool { self.step.is_some() }

    /// Update the probes. True means that the GPU had something to do.
    pub fn draw(&mut self, device: &Device, queue: &Queue, encoder: &mut CommandEncoder, view: &View, inputs: Inputs,
                timer: Option<&Timer>, mut scene: impl FnMut(&mut RenderPass, &Pipelines, Mat4)) -> bool {
        let Some(step) = self.step.filter(|s| s.voxelize || s.trace) else { return false };
        let tracer = self.tracer.get_or_insert_with(|| Tracer::new(device, &self.probes, inputs));
        tracer.bind_light(device, &self.probes, inputs);
        if step.voxelize {
            encoder.clear_buffer(&tracer.counters, 0, None);
            for (axis, camera) in tracer.views.iter().enumerate() {
                let (vp, [width, height]) = step.volume.view(axis);
                queue.write_buffer(camera, 0, bytemuck::bytes_of(&view.unlit(vp)));
                let set = tracer.scene.with_groups(|pipeline| scene_group(device, pipeline, &self.probes,
                    Inputs { camera, ..inputs }, &tracer.counters));
                let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                    label: Some("voxels"), color_attachments: &[Some(RenderPassColorAttachment {
                        view: &tracer.canvas, resolve_target: None,
                        ops: Operations { load: LoadOp::Clear(Color::BLACK), store: StoreOp::Discard },
                    })],
                    depth_stencil_attachment: None, occlusion_query_set: None,
                    timestamp_writes: timer.and_then(|t| t.pass(Part::Probes, axis == 0, false)),
                });
                pass.set_viewport(0., 0., width as f32, height as f32, 0., 1.);
                scene(&mut pass, &set, vp);
            }
        }
        let mut pass = encoder.begin_compute_pass(&ComputePassDescriptor {
            label: Some("probes"), timestamp_writes: timer.and_then(|t| t.compute(Part::Probes, !step.voxelize, true)),
        });
        let mut run = |pipeline: &ComputePipeline, group: &BindGroup, [x, y, z]: [u32; 3]| {
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, group, &[]);
            pass.dispatch_workgroups(x, y, z);
        };
        let blocks = |size: IVec3| (size / 4).as_uvec3().to_array();
        if step.voxelize {
            run(&tracer.settle.0, &tracer.settle.1, [VOXELS.element_product() as u32 / 64, 1, 1]);
        }
        let rounds = if step.before.is_some() { 1 } else {
            run(&tracer.forget.0, &tracer.forget.1, blocks(PROBES));
            ROUNDS
        };
        for _ in 0..rounds {
            if let Some((.., group)) = &tracer.light_group { run(&tracer.light, group, blocks(VOXELS)); }
            run(&tracer.trace.0, &tracer.trace.1, blocks(PROBES));
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SKY: Sky = Sky { sun: Vec3::Z, direct: [1.; 4], ambient: Vec3::ONE, night_boost: 1. };

    fn step(tracker: &mut Tracker, target: Vec3) -> Step { tracker.advance(target, 48., SKY, [0; 7], &[]) }

    #[test]
    fn the_volume_moves_in_whole_steps_and_keeps_the_effect_inside() {
        let mut volume = Volume::follow(None, Vec3::ZERO, 48.);
        assert_eq!(volume, Volume { voxel: 2., low: -MIDDLE });
        let mut moves = 0;
        for i in 0..4000 {
            let target = Vec3::new(i as f32 * 0.13, -0.07 * i as f32, 0.02 * i as f32);
            let next = Volume::follow(Some(volume), target, 48.);
            assert_eq!((next.low - volume.low) % STEP, IVec3::ZERO);
            // A probe keeps its place and its texel in every volume, so its position must be a whole cell.
            assert_eq!(next.low % 2, IVec3::ZERO);
            moves += i32::from(next != volume);
            volume = next;
            let (below, above) = (target / 2. - volume.low.as_vec3(), (volume.low + VOXELS).as_vec3() - target / 2.);
            // The lookup steps 1.25 voxels off a surface, and the outer probes stand one voxel inside.
            let margin = 1.25 + 1.;
            assert!(below.truncate().min(above.truncate()).min_element() >= REACH + margin, "{target}");
            assert!(below.z >= 5. + margin && above.z >= 17. + margin, "{target}");
        }
        assert!((50..70).contains(&moves), "{moves} moves");
    }

    #[test]
    fn the_effect_starts_at_the_camera_and_reaches_a_close_target() {
        let middle = |eye, target| {
            let camera = Camera { eye, target, up: [0., 0., 1.], fov_y: 0.8, near: 0.1, far: 900., focus: 20., blur: 0., cutaway: None };
            Volume::middle(&camera, 48.)
        };
        assert_eq!(middle([0., -20., 8.], [0., 0., 1.]), Vec3::new(0., 0., 1.));
        assert_eq!(middle([10., 0., 8.], [210., 0., 2.]), Vec3::new(46., 0., 2.));
        assert_eq!(middle([5., 5., 300.], [5., 5., 0.]), Vec3::new(5., 5., 0.));
    }

    #[test]
    fn small_moves_around_a_border_do_not_move_the_volume() {
        let start = Volume::follow(None, Vec3::new(7.9, 0., 0.), 48.);
        let mut volume = start;
        for i in 0..100 { volume = Volume::follow(Some(volume), Vec3::new(8. + 0.5 * (i % 3 - 1) as f32, 0., 0.), 48.); }
        assert_eq!(volume, start);
        // Another size starts anew.
        assert_eq!(Volume::follow(Some(volume), Vec3::ZERO, 96.).voxel, 4.);
        assert!(!volume.shares_probes_with(&Volume { voxel: 4., ..volume }));
    }

    #[test]
    fn each_view_fills_its_pixels_with_the_whole_volume() {
        let volume = Volume::follow(None, Vec3::new(1000., -500., 30.), 96.);
        let low = volume.low.as_vec3() * volume.voxel;
        let high = low + VOXELS.as_vec3() * volume.voxel;
        for axis in 0..3 {
            let (vp, pixels) = volume.view(axis);
            assert!(vp.project_point3(low).distance(Vec3::new(-1., -1., 0.)) < 1e-4);
            assert!(vp.project_point3(high).distance(Vec3::ONE) < 1e-4);
            assert_eq!(pixels, [[256, 128], [128, 256], [256, 256]][axis]);
            // The shader reads the axis from the depth row.
            let depth = vp.row(2).truncate().abs();
            assert_eq!(depth[axis], depth.max_element());
        }
    }

    #[test]
    fn a_still_scene_settles_and_any_change_wakes_the_probes() {
        let mut tracker = Tracker::default();
        let first = step(&mut tracker, Vec3::ZERO);
        assert!(first.voxelize && first.trace && first.before.is_none());
        let next = step(&mut tracker, Vec3::X);
        assert!(!next.voxelize && next.trace && next.before == Some(first.volume));
        for _ in 0..SETTLED { step(&mut tracker, Vec3::X); }
        assert!(!step(&mut tracker, Vec3::X).trace);
        // The volume moves: the scene is new at its border and older probes keep their history.
        let moved = step(&mut tracker, Vec3::X * 20.);
        assert!(moved.voxelize && moved.trace && moved.before == Some(first.volume));
        for _ in 0..=SETTLED { step(&mut tracker, Vec3::X * 20.); }
        let lamp = [lamp([0.; 3], 5.)];
        let lit = tracker.advance(Vec3::X * 20., 48., SKY, [0; 7], &lamp);
        assert!(lit.trace && !lit.voxelize);
        for _ in 0..=SETTLED { tracker.advance(Vec3::X * 20., 48., SKY, [0; 7], &lamp); }
        assert!(!tracker.advance(Vec3::X * 20., 48., SKY, [0; 7], &lamp).trace);
        assert!(tracker.advance(Vec3::X * 20., 48., Sky { night_boost: 2., ..SKY }, [0; 7], &lamp).trace);
        // Far away nothing of the old light is of use.
        assert_eq!(step(&mut tracker, Vec3::X * 500.).before, None);
    }

    fn lamp([x, y, z]: [f32; 3], reach: f32) -> Light {
        Light { position: [x, y, z, reach], ..bytemuck::Zeroable::zeroed() }
    }

    /// Settles under some lamps, then tells whether others wake the probes.
    fn wakes(before: &[Light], after: &[Light]) -> bool {
        let mut tracker = Tracker::default();
        let mut advance = |lights: &[Light]| tracker.advance(Vec3::ZERO, 48., SKY, [0; 7], lights);
        for _ in 0..=SETTLED { advance(before); }
        assert!(!advance(before).trace);
        let step = advance(after);
        assert!(!step.voxelize);
        step.trace
    }

    #[test]
    fn only_lamps_that_reach_the_volume_wake_the_probes() {
        // The volume ends 64 metres from the middle, and its margin is one voxel of two metres.
        let near = lamp([10., 0., 5.], 8.);
        let far = |x| lamp([x, 0., 5.], 20.);
        assert!(!wakes(&[near, far(90.)], &[near, far(95.)]), "a distant lamp moves");
        assert!(!wakes(&[near], &[far(90.), near, far(-200.)]), "distant lamps appear");
        assert!(wakes(&[near, far(90.)], &[lamp([10.5, 0., 5.], 8.), far(90.)]), "a near lamp moves");
        assert!(wakes(&[near, far(90.)], &[far(90.)]), "a near lamp goes out");
        assert!(wakes(&[far(90.)], &[far(85.)]), "the light of a lamp reaches the margin");
        assert!(wakes(&[far(85.)], &[far(90.)]), "the light of a lamp leaves the margin");
        let shadowed = Light { radiance: [0., 0., 0., 1.], ..near };
        assert!(wakes(&[near], &[shadowed]), "a lamp gets a shadow");
    }

    #[test]
    fn the_shadow_filter_and_the_number_of_lamps_do_not_wake_the_probes() {
        let mut view: View = bytemuck::Zeroable::zeroed();
        (view.sun, view.ambient, view.direct) = ([0., 0., 1., 0.01], [0.2, 0.3, 0.4, 3.], [1., 1., 1., 0.5]);
        let sky = Sky::new(&view, 1.);
        (view.sun[3], view.ambient[3]) = (0.02, 7.);
        assert_eq!(Sky::new(&view, 1.), sky);
        assert_ne!(Sky::new(&view, 2.), sky);
        for change in [|v: &mut View| v.sun[0] = 0.1, |v: &mut View| v.ambient[2] = 0.5,
            |v: &mut View| v.direct[0] = 0.9, |v: &mut View| v.direct[3] = 0.4] {
            let mut view = view;
            change(&mut view);
            assert_ne!(Sky::new(&view, 1.), sky);
        }
    }

    #[test]
    fn changing_tiles_are_looked_at_every_few_frames() {
        let mut tracker = Tracker::default();
        let looks = (0..4 * PATIENCE).filter(|_| {
            tracker.stale = true;
            step(&mut tracker, Vec3::ZERO).voxelize
        }).count();
        assert_eq!(looks, 4);
        // Snow on the ground changes its colour.
        for _ in 0..PATIENCE { tracker.advance(Vec3::ZERO, 48., SKY, [0; 7], &[]); }
        assert!(!step(&mut tracker, Vec3::ZERO).voxelize);
        assert!(tracker.advance(Vec3::ZERO, 48., SKY, [1; 7], &[]).voxelize);
    }

    #[test]
    fn the_shader_is_valid_and_agrees_on_the_layout() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        let module = naga::front::wgsl::parse_str(&source()).unwrap();
        Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
        let span = module.types.iter().find_map(|(_, ty)| match &ty.inner {
            naga::TypeInner::Struct { span, .. } if ty.name.as_deref() == Some("ProbeGrid") => Some(*span),
            _ => None,
        });
        assert_eq!(span, Some(size_of::<Grid>() as u32));
        for line in [format!("VOXELS = vec3i({}, {}, {})", VOXELS.x, VOXELS.y, VOXELS.z),
            format!("PROBES = vec3i({}, {}, {})", PROBES.x, PROBES.y, PROBES.z), format!("COUNTERS = {COUNTERS}u")] {
            assert!(source().contains(&line), "{line}");
        }
    }
}
