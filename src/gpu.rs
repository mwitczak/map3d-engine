use crate::{geometry::{GpuVertex, Library, Rare, TileBuild}, tiles::{Casters, Frustum, Passage, TileStore}, Camera, CloseView, Frame, FrameDynamics, Result, Scene};
use crate::bloom::{self, Bloom};
use crate::indirect::{self, Indirect};
use crate::lighting::{self, Light, LightGrid, GRID_CELLS};
use crate::weather::{Air, Weather};
use glam::{Mat4, Vec3};
use std::{cell::Cell, rc::Rc};
use wgpu::*;
use crate::geometry::instances::{Instances, Models};

pub(crate) fn tile_size(count: usize, wires: usize, instances: &Instances) -> u64 {
    geometry_size(count, wires, instances.poses.len(), instances.feet.len())
}

pub(crate) fn geometry_size(count: usize, wires: usize, poses: usize, contacts: usize) -> u64 {
    streams::size(count, poses)
        + if wires > 0 { streams::size(wires, 0) } else { 0 }
        + (contacts * size_of::<crate::geometry::instances::Foot>()) as u64
}

pub(crate) mod capture;
mod depth;
pub(crate) use depth::Depth;
mod optics;
pub(crate) use optics::Optics;
mod weather_view;
mod sun_veil;
mod cutaway;
use cutaway::Opening;
mod terrain;
mod exposure;
use exposure::Meter;
mod focus;
use focus::Focus;
pub(crate) use focus::WIDEST as WIDEST_BLUR;
mod grade;
pub(crate) use grade::Table;
use grade::Lut;
mod streams;
mod atlas;
use streams::{Inputs, Kind, Pipelines, Reads, Streams, Style};
mod mirror;
mod ocean;
mod shadows;
pub(crate) use shadows::ShadowSizes;
use shadows::{spot_projection, spot_texel, sun_projection, NearCascade, Shadows, Shelter};
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
mod timer;
pub(crate) use timer::{Measured, PARTS};
use timer::{Part, Timer};
use mirror::{Mirror, Reflections};
mod volumetrics;
use volumetrics::Volumetrics;
mod decals;
mod detail;
mod canopy;
mod foliage;
pub(crate) use foliage::Assets;
use foliage::{Grove, Plants, Side};
mod roots;
mod wall_light;
mod city;
use detail::Detail;
mod gi_probes;
use gi_probes::{GiProbes, Probes};
mod overlay;
mod glass;
mod particles;
use overlay::Overlay;
pub(crate) use streams::VertexUpload;

pub(crate) struct Engine {
    pub device: Device,
    pub queue: Queue,
    pub(crate) depth: Depth,
    pipeline: Pipelines,
    cutaway: Pipelines,
    camera: Buffer,
    shadow: Pipelines,
    air: Air,
    optics: optics::Optics,
    terrain: terrain::Terrain,
    weather: Option<weather_view::WeatherView>,
    shadows: Shadows,
    blank: TextureView,
    cards: Buffer,
    grids: Buffer,
    mirror: Option<Mirror>,
    wet_mirror: Option<Mirror>,
    reflections: Option<Reflections>,
    ocean: Option<ocean::Water>,
    rare_tiles: Cell<Rare>,
    sheltered: Option<Shelter>,
    lens: Lens,
    format: TextureFormat,
    indirect: Option<Indirect>,
    bloom: Option<Bloom>,
    focus: Option<Focus>,
    meter: Option<Meter>,
    lut: Option<Lut>,
    volumetrics: Option<Volumetrics>,
    pub display_peak: f32,
    targets: Targets,
    samples: u32,
    pub size: Extent3d,
    scene: Option<TileStore<TileBuffer>>,
    atlas: Option<Box<atlas::Pages>>,
    tile_bytes: Rc<Cell<u64>>,
    peak_tile_bytes: Cell<u64>,
    budget_rejections: Cell<u32>,
    pub tile_budget_bytes: u64,
    pub vertex_limit: usize,
    timer: Option<Timer>,
    frames: u64,
    pub ranges: crate::FrameRanges,
    pub draw_tile_prefix: String,
    pub models: Models,
    shared: Streams,
    actors: Vec<GpuVertex>,
    actor_offsets: Vec<crate::Point>,
    poses: Instances,
    moving_lights: Vec<Light>,
    moving: Streams,
    light_grid: LightGrid,
    light_data: Buffer,
    light_cells: Buffer,
    city: city::City,
    overlay: Overlay,
    glass: Option<Box<glass::Layer>>,
    gi: GiProbes,
    detail: Detail,
    plants: Option<Plants>,
}

pub(crate) const HDR: TextureFormat = TextureFormat::Rgba16Float;
pub(crate) mod source;
use source::WORLD;
pub(crate) use source::depth_shader;

fn world_source(depth: Depth, sky: bool) -> std::borrow::Cow<'static, str> {
    if !sky && depth == Depth::Forward { return WORLD.into(); }
    let actors = if depth == Depth::Reversed { include_str!("actors.wgsl") } else { "" };
    let (base, response) = if sky {
        (WORLD.strip_suffix(include_str!("sky_default.wgsl")).expect("sky response"), include_str!("sky_visibility.wgsl"))
    } else { (WORLD, "") };
    depth.shader([base, response, actors].concat())
}

fn world_shader(device: &Device, depth: Depth, sky: bool) -> ShaderModule {
    device.create_shader_module(ShaderModuleDescriptor { label: Some("world"), source: ShaderSource::Wgsl(world_source(depth, sky)) })
}

const CLOUD_SPEED: f32 = 0.006;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct View {
    vp: [f32; 16],
    light_vp: [f32; 16],
    eye: [f32; 4],
    sun: [f32; 4],
    lens: [f32; 4],
    cutaway: [f32; 4],
    direct: [f32; 4],
    ambient: [f32; 4],
    light_grid: [f32; 4],
    weather: Weather,
    photo: [f32; 4],
    effects: [f32; 4],
    display: [f32; 4],
    extra: [f32; 4],
    look: [f32; 4],
    volume: [f32; 4],
    air: [f32; 4],
    near_vp: [f32; 16],
    spot_vp: [f32; 16],
    near_sun: [f32; 4],
    spot_shadow: [f32; 4],
    shelter_vp: [f32; 16],
    ground_vp: [f32; 16],
    ground: [f32; 4],
    shelter: [f32; 4],
    bokeh: [f32; 4],
    grade: [f32; 4],
    roots: [f32; 4],
    wall_light: [[f32; 4]; 2],
    veil: [f32; 4],
    disc: [f32; 4],
    opening: Opening,
    city: [f32; 4],
    street_grid: [f32; 4],
    city_map: [f32; 4],
    upward: [f32; 4],
}

fn mirrored<'a>(reflections: &'a Option<Reflections>, blank: &'a TextureView) -> &'a TextureView {
    reflections.as_ref().map_or(blank, |r| &r.view)
}

impl View {
    fn unlit(&self, vp: Mat4) -> Self {
        Self {
            vp: vp.to_cols_array(), direct: [0., 0., 0., 1.], ambient: [0.; 4], light_grid: [0.; 4],
            effects: [0.; 4], cutaway: [0.; 4], opening: Opening::default(), air: [0.; 4],
            near_vp: [0.; 16], near_sun: [0.; 4], spot_vp: [0.; 16], spot_shadow: [0.; 4],
            shelter_vp: [0.; 16], shelter: [0.; 4], ground_vp: [0.; 16], ground: [0.; 4],
            bokeh: [0.; 4], grade: [0.; 4], roots: [0.; 4], wall_light: [[0.; 4]; 2], veil: [0.; 4],
            city: [0.; 4], street_grid: [0.; 4], city_map: [0.; 4], upward: [0.; 4], ..*self
        }
    }

    fn surfaces(&self) -> [i32; 7] {
        let [wet, snow, seasons @ ..] = self.weather.cover();
        let coarse = |v: f32| (v * 16.).round() as i32;
        let [a, b, c, d] = seasons.map(coarse);
        [coarse(wet), coarse(snow), a, b, c, d, self.display[2] as i32]
    }
}

struct Targets {
    depth: TextureView,
    hdr: TextureView,
    multisampled: Option<TextureView>,
    indirect: Option<indirect::Targets>,
    bloom: Option<bloom::Targets>,
    contact: Option<(TextureView, BindGroup)>,
    group: BindGroup,
    veil: sun_veil::Veil,
    focus: Option<focus::Targets>,
    meter: Option<BindGroup>,
    finish: Option<(Finish, BindGroup)>,
    volumetrics: Option<volumetrics::Targets>,
    weathered: Option<TextureView>,
}

impl Targets {
    fn new(device: &Device, size: Extent3d, lens: &Lens, camera: &Buffer, samples: u32,
           indirect: Option<&Indirect>, optics: &optics::Optics) -> Self {
        let depth = attachment(device, size, TextureFormat::Depth32Float, samples);
        let hdr = attachment(device, size, HDR, 1);
        let multisampled = (samples > 1).then(|| attachment(device, size, HDR, samples));
        let indirect = indirect.map(|i| i.targets(device, size, camera, &hdr, &depth, samples, &optics.entries()[4]));
        let color = indirect.as_ref().map_or(&hdr, |i| &i.composed);
        let contact = lens.contact.as_ref().map(|pipeline| {
            let half = Extent3d {
                width: size.width.div_ceil(2), height: size.height.div_ceil(2), ..size
            };
            let map = attachment(device, half, TextureFormat::R8Unorm, 1);
            (map, contact_group(device, pipeline, camera, &depth))
        });
        let visibility = contact.as_ref().map_or(color, |(map, _)| map);
        let veil = sun_veil::Veil::new(device);
        let group = lens_group(device, &lens.photo, camera, color, &depth, color, visibility, None, &veil.state);
        Self { depth, hdr, multisampled, indirect, bloom: None, contact, group, veil, focus: None, meter: None, finish: None, volumetrics: None, weathered: None }
    }

    fn lit(&self) -> &TextureView { self.indirect.as_ref().map_or(&self.hdr, |i| &i.composed) }

    fn color(&self) -> &TextureView { self.weathered.as_ref().unwrap_or_else(|| self.lit()) }

    fn bind_lens(&mut self, device: &Device, lens: &Lens, camera: &Buffer) {
        let color = self.color();
        let glow = self.bloom.as_ref().map_or(color, |b| &b.glow);
        let visibility = self.contact.as_ref().map_or(color, |(map, _)| map);
        self.group = lens_group(device, &lens.photo, camera, color, &self.depth, glow, visibility, None, &self.veil.state);
        self.finish = None;
    }
}

fn contact_group(device: &Device, pipeline: &RenderPipeline, camera: &Buffer, depth: &TextureView) -> BindGroup {
    device.create_bind_group(&BindGroupDescriptor {
        label: Some("contact"), layout: &pipeline.get_bind_group_layout(0),
        entries: &[
            BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
            BindGroupEntry { binding: 2, resource: BindingResource::TextureView(depth) },
        ],
    })
}

#[allow(clippy::too_many_arguments)]
fn lens_group(device: &Device, lens: &RenderPipeline, camera: &Buffer, color: &TextureView,
              depth: &TextureView, glow: &TextureView, contact: &TextureView,
              grade: Option<(&TextureView, &Buffer)>, veil: &Buffer) -> BindGroup {
    let sampler = device.create_sampler(&SamplerDescriptor {
        min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
    });
    device.create_bind_group(&BindGroupDescriptor {
        label: Some("lens"), layout: &lens.get_bind_group_layout(0),
        entries: &[
            BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
            BindGroupEntry { binding: 1, resource: BindingResource::TextureView(color) },
            BindGroupEntry { binding: 2, resource: BindingResource::TextureView(depth) },
            BindGroupEntry { binding: 3, resource: BindingResource::TextureView(glow) },
            BindGroupEntry { binding: 4, resource: BindingResource::Sampler(&sampler) },
            BindGroupEntry { binding: 5, resource: BindingResource::TextureView(contact) },
            BindGroupEntry { binding: 11, resource: veil.as_entire_binding() },
        ].into_iter().chain(grade.into_iter().flat_map(|(table, correction)| [
            BindGroupEntry { binding: 6, resource: BindingResource::TextureView(table) },
            BindGroupEntry { binding: 7, resource: correction.as_entire_binding() },
        ])).collect::<Vec<_>>(),
    })
}

pub(crate) fn attachment(device: &Device, size: Extent3d, format: TextureFormat, samples: u32) -> TextureView {
    device.create_texture(&TextureDescriptor {
        label: None, size, mip_level_count: 1, sample_count: samples,
        dimension: TextureDimension::D2, format,
        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING, view_formats: &[],
    }).create_view(&Default::default())
}

pub(crate) struct TileBuffer {
    streams: Streams,
    windows: Vec<std::ops::Range<u32>>,
    panels: bool,
    wires: Option<(Streams, u32)>,
    instances: Instances,
    feet: Option<(Buffer, u32)>,
    light: Option<wall_light::Light>,
    grove: Option<Grove>,
    live_bytes: Rc<Cell<u64>>,
}

impl TileBuffer {
    fn with_grove(&mut self, grove: Grove, bounds: &mut crate::geometry::Bounds) {
        bounds.include(grove.bounds);
        self.grove = Some(grove);
    }

    fn all_feet(&self) -> impl Iterator<Item = &(Buffer, u32)> { self.feet.iter().chain(self.grove.as_ref().and_then(|g| g.feet.as_ref())) }
}

impl Drop for TileBuffer {
    fn drop(&mut self) {
        let wire_bytes = self.wires.as_ref().map_or(0, |(s, _)| s.buffer.size());
        let feet_bytes = self.feet.as_ref().map_or(0, |(b, _)| b.size());
        self.live_bytes.set(self.live_bytes.get() - self.streams.buffer.size() - wire_bytes - feet_bytes);
    }
}

fn cutaway(c: &Camera) -> Result<[f32; 4]> {
    let Some(area) = &c.cutaway else { return Ok([0.; 4]); };
    let center = Vec3::from(area.center);
    if !center.is_finite() || !area.radius.is_finite() || area.radius <= 0. {
        return Err("invalid camera cutaway".into());
    }
    if area.path_radius.is_some_and(|r| area.path.is_none() || !r.is_finite() || r <= 0.) {
        return Err("invalid camera cutaway path radius".into());
    }
    if let Some(path) = &area.path {
        if !(1..=cutaway::SEGMENTS).contains(&path.len()) || path.iter().flatten().any(|v| !v.is_finite()) {
            return Err("invalid camera cutaway path".into());
        }
    }
    Ok(center.extend(area.radius).to_array())
}

fn matrix(c: &Camera, aspect: f32, close: Option<&CloseView>, depth: Depth) -> Result<Mat4> {
    let (eye, target, up) = (Vec3::from(c.eye), Vec3::from(c.target), Vec3::from(c.up));
    if !(c.near > 0. && c.far > c.near && c.far.is_finite() &&
        c.fov_y > 0. && c.fov_y < std::f32::consts::PI && c.focus > 0. &&
        c.focus.is_finite() && (0.0..=24.0).contains(&c.blur)) {
        return Err("invalid camera range".into());
    }
    if !eye.is_finite() || !target.is_finite() { return Err("invalid camera target".into()); }
    let direction = close.map_or_else(|| target - eye, |v| Vec3::from(v.direction))
        .try_normalize().ok_or("invalid camera target")?;
    let up = up.try_normalize().ok_or("invalid camera up")?;
    if direction.cross(up).length_squared() < 1e-8 { return Err("parallel camera up".into()); }
    let view = if close.is_some() { Mat4::look_to_rh(eye, direction, up) }
        else { Mat4::look_at_rh(eye, target, up) };
    let mut projection = Mat4::perspective_rh(c.fov_y, aspect, c.near, c.far);
    if depth == Depth::Reversed {
        projection.z_axis.z = c.near / (c.far - c.near);
        projection.w_axis.z = c.near * (c.far / (c.far - c.near));
    }
    let matrix = projection * view;
    if !matrix.is_finite() { return Err("invalid camera matrix".into()); }
    Ok(matrix)
}

fn pyramid(c: &Camera, aspect: f32, forward: Vec3) -> [Vec3; 5] {
    let eye = Vec3::from(c.eye);
    let right = forward.cross(Vec3::from(c.up)).normalize();
    let up = right.cross(forward);
    let y = (0.5 * c.fov_y).tan();
    let corner = |a: f32, b: f32| eye + (forward + right * (a * y * aspect) + up * (b * y)) * c.far;
    [eye, corner(-1., -1.), corner(1., -1.), corner(1., 1.), corner(-1., 1.)]
}

/// Check a frame without a scene or GPU. Model lookup and device limits apply at draw time.
pub fn validate_frame(frame: &Frame, dynamics: Option<&FrameDynamics>) -> Result<()> {
    validate_view(frame, dynamics, None)
}

fn validate_view(frame: &Frame, dynamics: Option<&FrameDynamics>, close: Option<&CloseView>) -> Result<()> {
    matrix(&frame.camera, 1., close, Depth::camera(close.is_some()))?;
    check_offsets(frame, close)?;
    cutaway(&frame.camera)?;
    for i in frame.ordered_actors(dynamics)?.into_values() {
        crate::geometry::InstanceState::from(&frame.actors[i]).validate()?;
    }
    Ok(())
}

fn check_offsets(frame: &Frame, close: Option<&CloseView>) -> Result<()> {
    if let Some(view) = close {
        if view.actor_offsets.len() != frame.actors.len() || !view.actor_offsets.iter().flatten().all(|v| v.is_finite()) {
            return Err("invalid close view actor offsets".into());
        }
    }
    Ok(())
}

pub(crate) fn extent(width: u32, height: u32) -> Result<Extent3d> {
    if width == 0 || height == 0 || width.max(height) > 8192 {
        return Err("expected dimensions in 1..8192".into());
    }
    Ok(Extent3d { width, height, depth_or_array_layers: 1 })
}

pub(crate) async fn adapter(instance: &Instance, surface: Option<&Surface<'_>>) -> Result<Adapter> {
    instance.request_adapter(&RequestAdapterOptions {
        compatible_surface: surface, ..Default::default()
    }).await.ok_or_else(|| "no compatible GPU adapter".into())
}

pub(crate) async fn request_device(adapter: &Adapter, timings: bool) -> Result<(Device, Queue)> {
    let wanted = if timings { Features::TIMESTAMP_QUERY } else { Features::empty() };
    adapter.request_device(&DeviceDescriptor { required_features: adapter.features() & wanted, ..Default::default() }, None)
        .await.map_err(|e| e.to_string())
}

#[derive(Clone, Copy, Default, PartialEq)]
struct Finish {
    graded: bool,
    focused: bool,
}

struct Lens {
    photo: RenderPipeline,
    contact: Option<RenderPipeline>,
    finish: Option<(Finish, RenderPipeline)>,
}

fn lens_pipeline(device: &Device, format: TextureFormat, samples: u32, indirect: bool, depth: Depth) -> Lens {
    let half = !indirect && samples == 1;
    Lens {
        photo: photo_pipeline(device, format, samples, indirect, depth, Finish::default()),
        contact: half.then(|| lens_pass(device, samples, depth, "contactPass", TextureFormat::R8Unorm, Default::default())),
        finish: None,
    }
}

fn photo_pipeline(device: &Device, format: TextureFormat, samples: u32, indirect: bool, depth: Depth, finish: Finish) -> RenderPipeline {
    let entry = match (format.is_srgb(), finish.graded) {
        (true, false) => "linearOutput", (false, false) => "encodedOutput",
        (true, true) => "linearGraded", (false, true) => "encodedGraded",
    };
    let contact = !indirect && !finish.focused;
    lens_pass(device, samples, depth, entry, format, PipelineCompilationOptions {
        constants: &[("contact".into(), f64::from(contact)), ("halfContact".into(), f64::from(contact && samples == 1))].into(),
        ..Default::default()
    })
}

fn lens_pass(device: &Device, samples: u32, depth: Depth, entry: &str, format: TextureFormat, options: PipelineCompilationOptions) -> RenderPipeline {
    let post = device.create_shader_module(ShaderModuleDescriptor {
        label: Some("lens"), source: ShaderSource::Wgsl(depth.shader(depth_shader(source::LENS, samples))),
    });
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some(entry), layout: None,
        vertex: VertexState {
            module: &post, entry_point: Some("fullscreen"), buffers: &[],
            compilation_options: Default::default(),
        },
        fragment: Some(FragmentState {
            module: &post, entry_point: Some(entry), compilation_options: options,
            targets: &[Some(format.into())],
        }),
        primitive: PrimitiveState::default(), depth_stencil: None,
        multisample: Default::default(), multiview: None, cache: None,
    })
}

#[allow(clippy::too_many_arguments)]
fn world_pipeline(device: &Device, shader: &ShaderModule, style: Style, shadow: bool,
                  vertex: &str, fragment: Option<&str>, kind: Kind,
                  buffers: &[VertexBufferLayout]) -> RenderPipeline {
    let Style { samples, indirect, hollow, rare, .. } = style;
    let (cutout, wire) = (kind == Kind::Cutout, kind == Kind::Wire);
    let hdr = ColorTargetState {
        format: HDR,
        blend: wire.then_some(BlendState::ALPHA_BLENDING),
        write_mask: if cutout && samples > 1 { ColorWrites::COLOR } else { ColorWrites::ALL },
    };
    let surface = ColorTargetState {
        format: indirect::SURFACE,
        blend: None,
        write_mask: if wire { ColorWrites::empty() } else { ColorWrites::ALL },
    };
    let targets = [Some(hdr), Some(surface)];
    let targets = if shadow { &[] } else { &targets[..1 + usize::from(indirect)] };
    let soft = cutout && !shadow && samples > 1;
    let constants = kind.constants(rare).map(|(name, on)| (name.to_owned(), f64::from(on))).into();
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some(if shadow { "sun" } else if wire { "wire" } else { "world" }), layout: None,
        vertex: VertexState {
            module: shader, entry_point: Some(vertex),
            compilation_options: Default::default(), buffers,
        },
        fragment: fragment.map(|entry| FragmentState {
            module: shader, entry_point: Some(entry), targets,
            compilation_options: PipelineCompilationOptions { constants: &constants, ..Default::default() },
        }),
        primitive: PrimitiveState { cull_mode: (hollow && !cutout && !wire).then_some(Face::Front), ..Default::default() },
        depth_stencil: Some(DepthStencilState {
            format: TextureFormat::Depth32Float, depth_write_enabled: !wire,
            depth_compare: style.depth.nearer(), stencil: Default::default(),
            bias: if shadow { DepthBiasState { constant: 2, slope_scale: 1.5, clamp: 0. } }
                else { Default::default() },
        }),
        multisample: MultisampleState {
            count: if shadow { 1 } else { samples }, alpha_to_coverage_enabled: soft, ..Default::default()
        }, multiview: None, cache: None,
    })
}

fn world_group(device: &Device, pipeline: &RenderPipeline, camera: &Buffer,
               [shadow_map, near_map, spot_map, shelter]: [&TextureView; 4], mirrors: &TextureView,
               grids: &Buffer, lights: &Buffer, light_cells: &Buffer, probes: &Probes, detail: &Detail, optics: &optics::Optics, extra: &[BindGroupEntry], reads: Reads) -> BindGroup {
    let sampler = device.create_sampler(&SamplerDescriptor {
        compare: Some(CompareFunction::LessEqual),
        min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
    });
    let linear = device.create_sampler(&SamplerDescriptor {
        min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
    });
    device.create_bind_group(&BindGroupDescriptor {
        label: None, layout: &pipeline.get_bind_group_layout(0),
        entries: &[
            BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
            BindGroupEntry { binding: 1, resource: BindingResource::TextureView(shadow_map) },
            BindGroupEntry { binding: 2, resource: BindingResource::Sampler(&sampler) },
            BindGroupEntry { binding: 3, resource: BindingResource::TextureView(mirrors) },
            BindGroupEntry { binding: 4, resource: BindingResource::Sampler(&linear) },
            BindGroupEntry { binding: 6, resource: grids.as_entire_binding() },
            BindGroupEntry { binding: 7, resource: lights.as_entire_binding() },
            BindGroupEntry { binding: 8, resource: light_cells.as_entire_binding() },
            BindGroupEntry { binding: 9, resource: BindingResource::TextureView(near_map) },
            BindGroupEntry { binding: 10, resource: BindingResource::TextureView(spot_map) },
            BindGroupEntry { binding: 11, resource: BindingResource::TextureView(shelter) },
        ].into_iter().chain(probes.entries()).chain(detail.entries()).chain(optics.entries().into_iter().take(5))
            .chain(extra.iter().cloned())
            .filter(|e| match reads {
                Reads::All => true,
                Reads::Light => !matches!(e.binding, 3 | 6 | 11 | 19 | 32..=37),
                Reads::Ground => !matches!(e.binding, 3 | 6 | 11 | 19 | 33 | 35 | 37),
            }).collect::<Vec<_>>(),
    })
}

fn storage_buffer(device: &Device, label: &'static str, bytes: u64) -> Buffer {
    device.create_buffer(&BufferDescriptor {
        label: Some(label),
        size: bytes.max(16),
        mapped_at_creation: false,
        usage: BufferUsages::STORAGE | BufferUsages::COPY_DST,
    })
}

fn depth_pass<'a>(encoder: &'a mut CommandEncoder, label: &str, colors: &[Option<RenderPassColorAttachment>],
                  depth: &TextureView, order: Depth, timestamp_writes: Option<RenderPassTimestampWrites>) -> RenderPass<'a> {
    encoder.begin_render_pass(&RenderPassDescriptor {
        label: Some(label), color_attachments: colors,
        depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
            view: depth, depth_ops: Some(Operations { load: LoadOp::Clear(order.clear()), store: StoreOp::Store }),
            stencil_ops: None,
        }), timestamp_writes, occlusion_query_set: None,
    })
}

impl Engine {
    pub fn new(device: Device, queue: Queue, format: TextureFormat, size: Extent3d, samples: u32, indirect: bool,
               shadow_sizes: ShadowSizes, depth: Depth) -> Result<Self> {
        if !matches!(samples, 1 | 4) { return Err("expected 1 or 4 samples".into()); }
        let shader = world_shader(&device, depth, false);
        let lens = lens_pipeline(&device, format, samples, indirect, depth);
        let camera = device.create_buffer(&BufferDescriptor {
            label: Some("camera"), size: std::mem::size_of::<View>() as u64, mapped_at_creation: false,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        let cards = device.create_buffer(&BufferDescriptor {
            label: Some("cards"), size: size_of::<[crate::cards::Style; crate::cards::STYLES]>() as u64, mapped_at_creation: false,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        let grids = device.create_buffer(&BufferDescriptor {
            label: Some("window grids"), size: size_of::<[crate::grids::Style; crate::grids::STYLES]>() as u64, mapped_at_creation: false,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        let light_data = storage_buffer(&device, "lights", (256 * size_of::<Light>()) as u64);
        let light_cells = storage_buffer(&device, "light cells", ((GRID_CELLS * 2 + 16_384) * size_of::<u32>()) as u64);
        let shadows = Shadows::new(&device, shadow_sizes)?;
        let gi = GiProbes::new(&device);
        let detail = Detail::new(&device, &queue);
        let blank = mirror::blank(&device);
        let optics = optics::Optics::new(&device, 0);
        let inputs = Inputs {
            atlas: None,
            camera: &camera, shadows: Some(shadows.maps()), mirrors: &blank,
            cards: &cards, grids: &grids, lights: &light_data, light_cells: &light_cells, probes: &gi.probes, detail: &detail, optics: &optics,
        };
        let pipelines = |cutaway| Pipelines::new(&device, &shader, inputs, Style { samples, depth, indirect, cutaway, hollow: false, rare: Rare::default() });
        let (pipeline, cutaway) = (pipelines(false), pipelines(true));
        let shadow = Pipelines::new(&device, &shader, Inputs { shadows: None, ..inputs },
            Style { samples: 1, depth: Depth::Forward, indirect: false, cutaway: false, hollow: false, rare: Rare::default() });
        let split = indirect;
        let indirect = split.then(|| Indirect::new(&device, samples, depth));
        let air = Air::new(&device, &shader, &camera, shadows.maps()[3], HDR, samples, split, &optics, depth);
        Ok(Self {
            targets: Targets::new(&device, size, &lens, &camera, samples, indirect.as_ref(), &optics), moving: Streams::new(&device, "actors", 0, 4),
            shared: Streams::new(&device, "models", 0, 0), models: Models::default(),
            shadow, cutaway, shadows, blank, cards, grids, reflections: None, mirror: None, wet_mirror: None, rare_tiles: Cell::default(), sheltered: None, lens, format, bloom: None, focus: None, meter: None, lut: None, volumetrics: None, display_peak: 1.,
            air, optics, terrain: terrain::Terrain::default(), weather: None, ocean: None,
            indirect,
            device, queue, pipeline, camera, size, samples, depth, scene: None, atlas: None, actors: Vec::new(), poses: Instances::default(),
            actor_offsets: Vec::new(),
            moving_lights: Vec::new(), light_grid: LightGrid::default(), light_data, light_cells, city: city::City::default(),
            overlay: Overlay::default(), glass: None, gi, detail, plants: None,
            tile_bytes: Rc::new(Cell::new(0)), tile_budget_bytes: 0,
            vertex_limit: crate::geometry::MAX_VERTICES, timer: None, frames: 0, ranges: crate::FrameRanges::default(),
            draw_tile_prefix: String::new(),
            peak_tile_bytes: Cell::new(0), budget_rejections: Cell::new(0),
        })
    }

    #[cfg(any(target_arch = "wasm32", test))]
    pub fn reconfigure(&mut self, size: Extent3d, samples: u32,
                       format: TextureFormat, output_changed: bool) -> Result<()> {
        let samples_changed = self.samples != samples;
        let split = self.indirect.is_some();
        if samples_changed {
            if !matches!(samples, 1 | 4) { return Err("expected 1 or 4 samples".into()); }
            let shader = world_shader(&self.device, self.depth, self.pipeline.rare().sky);
            let mirrors = mirrored(&self.reflections, &self.blank);
            let inputs = Inputs {
                atlas: self.atlas.as_deref(),
                camera: &self.camera, shadows: Some(self.shadows.maps()), mirrors,
                cards: &self.cards, grids: &self.grids, lights: &self.light_data, light_cells: &self.light_cells, probes: &self.gi.probes, detail: &self.detail, optics: &self.optics,
            };
            let leaves = self.pipeline.has_cutouts();
            let wires = self.pipeline.has_wires();
            let rare = self.pipeline.rare();
            let blades = self.pipeline.has_blades();
            let pipelines = |cutaway| {
                let mut set = Pipelines::new(&self.device, &shader, inputs, Style { samples, depth: self.depth, indirect: split, cutaway, hollow: false, rare });
                if leaves { set.support_cutouts(&self.device, &shader, inputs); }
                if wires { set.support_wires(&self.device, &shader, inputs); }
                if blades { set.support_blades(&self.device, &shader, inputs); }
                set
            };
            self.pipeline = pipelines(false);
            self.cutaway = pipelines(true);
            self.air = Air::new(&self.device, &shader, &self.camera, self.shadows.maps()[3], HDR, samples, split, &self.optics, self.depth);
            self.indirect = split.then(|| Indirect::new(&self.device, samples, self.depth));
            if let Some(plants) = &mut self.plants { plants.resample(&self.device, samples, split); }
            self.samples = samples;
            self.ocean = None;
            self.focus = None;
            self.volumetrics = None;
        }
        if samples_changed || output_changed {
            self.lens = lens_pipeline(&self.device, format, samples, split, self.depth);
            self.format = format;
        }
        if samples_changed || size != self.size {
            self.size = size;
            self.targets = Targets::new(&self.device, size, &self.lens, &self.camera, samples, self.indirect.as_ref(), &self.optics);
            self.weather = None;
            self.city.unbind();
            if let Some(glass) = &mut self.glass { glass.unbind(); }
        } else if output_changed {
            if let (Some((_, group)), Some(pass)) = (&mut self.targets.contact, &self.lens.contact) {
                *group = contact_group(&self.device, pass, &self.camera, &self.targets.depth);
            }
            self.targets.bind_lens(&self.device, &self.lens, &self.camera);
        }
        Ok(())
    }

    #[cfg(target_arch = "wasm32")]
    pub fn tile_corners(&self) -> usize { self.scene.as_ref().map_or(0, TileStore::corners) }

    #[cfg(target_arch = "wasm32")]
    pub fn tile_memory(&self) -> Vec<f64> {
        vec![self.tile_bytes.get() as f64, self.peak_tile_bytes.get() as f64,
             f64::from(self.budget_rejections.get())]
    }

    /// Nominal payload of the main live resources. Excludes the swap chain,
    /// pipelines, driver allocations and temporary work such as photo jobs.
    #[cfg(target_arch = "wasm32")]
    pub fn known_gpu_bytes(&self) -> u64 {
        let pixels = |div: u32| u64::from(self.size.width.div_ceil(div)) * u64::from(self.size.height.div_ceil(div));
        let t = &self.targets;
        let samples = u64::from(self.samples);
        let colors = 1 + if t.multisampled.is_some() { samples } else { 0 };
        let mut bytes = pixels(1) * (8 * colors + 4 * samples) + t.veil.state.size();
        if t.indirect.is_some() { bytes += pixels(1) * (4 * colors + 8) + pixels(2) * 32; }
        if t.contact.is_some() { bytes += pixels(2); }
        if t.bloom.is_some() { bytes += pixels(4) * 16; }
        if t.focus.is_some() { bytes += pixels(1) * 8 + pixels(2) * 32 + pixels(32) * 4; }
        if t.volumetrics.is_some() { bytes += pixels(2) * 16; }
        if let Some(r) = &self.reflections {
            let half = u64::from(r.size.width.div_ceil(2)) * u64::from(r.size.height.div_ceil(2));
            bytes += half * 16;
            for mirror in [&self.mirror, &self.wet_mirror].into_iter().flatten() {
                bytes += mirror.camera.size();
                if mirror.scratch.is_none() { bytes += half * 4; }
            }
        }
        bytes += self.tile_bytes.get() + self.shadows.bytes() + self.weather_bytes() + self.detail.material_bytes();
        bytes += self.detail.roots.bytes() + self.detail.wall_light.bytes() + self.gi.bytes();
        bytes += self.shared.buffer.size() + self.moving.buffer.size() + self.overlay.instance_bytes();
        bytes += self.camera.size() + self.light_data.size() + self.light_cells.size() + self.cards.size() + self.grids.size();
        if let Some(timer) = &self.timer { bytes += timer.buffer_bytes(); }
        if let Some(lut) = &self.lut { bytes += lut.bytes; }
        if let Some(atlas) = &self.atlas { bytes += atlas.bytes(); }
        if let Some(glass) = &self.glass { bytes += glass.bytes(); }
        if let Some(ocean) = &self.ocean { bytes += ocean.bytes; }
        // The foliage records are already charged to the tiles.
        if let Some(plants) = &self.plants { bytes += plants.stats.bytes[1] + plants.stats.bytes[2]; }
        bytes
    }

    fn admit(&self, more: u64) -> Result<u64> {
        let total = self.tile_bytes.get() + more;
        if self.tile_budget_bytes > 0 && total > self.tile_budget_bytes {
            self.budget_rejections.set(self.budget_rejections.get().saturating_add(1));
            return Err("tile buffer budget exceeded".into());
        }
        self.peak_tile_bytes.set(self.peak_tile_bytes.get().max(total));
        Ok(total)
    }

    fn tile_buffer(&self, vertices: &[GpuVertex], wire_count: usize, mut instances: Instances, measured: bool,
                   light: Option<wall_light::Light>) -> Result<TileBuffer> {
        let count = vertices.len();
        let size = tile_size(count, wire_count, &instances);
        let feet = std::mem::take(&mut instances.feet);
        if size > self.device.limits().max_buffer_size {
            return Err("tile exceeds GPU buffer limit".into());
        }
        let total = self.admit(size)?;
        let mut streams = Streams::new(&self.device, "tile", count, instances.poses.len());
        streams.measured = measured;
        let wires = (wire_count > 0).then(|| (Streams::new(&self.device, "tile wires", wire_count, 0), wire_count as u32));
        let feet = (!feet.is_empty()).then(|| (roots::buffer(&self.device, &self.queue, &feet), feet.len() as u32));
        self.tile_bytes.set(total);
        let (windows, panels) = city::window_ranges(vertices);
        Ok(TileBuffer { streams, windows, panels, wires, instances, feet, light, grove: None, live_bytes: self.tile_bytes.clone() })
    }

    fn support(&mut self, [cutouts, wires, blades]: [bool; 3], rare: Rare) {
        let need_cutouts = cutouts && !self.pipeline.has_cutouts();
        let need_wires = wires && !self.pipeline.has_wires();
        let need_rare = self.pipeline.rare().for_scene(rare) != self.pipeline.rare();
        let need_blades = blades && !self.pipeline.has_blades();
        if !(need_cutouts || need_wires || need_rare || need_blades) { return; }
        let shader = world_shader(&self.device, self.depth, rare.sky);
        let mirrors = mirrored(&self.reflections, &self.blank);
        let inputs = Inputs {
            atlas: self.atlas.as_deref(),
            camera: &self.camera, shadows: Some(self.shadows.maps()), mirrors,
            cards: &self.cards, grids: &self.grids, lights: &self.light_data, light_cells: &self.light_cells, probes: &self.gi.probes, detail: &self.detail, optics: &self.optics,
        };
        if need_cutouts {
            self.pipeline.support_cutouts(&self.device, &shader, inputs);
            self.cutaway.support_cutouts(&self.device, &shader, inputs);
            self.shadow.support_cutouts(&self.device, &shader, Inputs { shadows: None, ..inputs });
        }
        if need_wires {
            self.pipeline.support_wires(&self.device, &shader, inputs);
            self.cutaway.support_wires(&self.device, &shader, inputs);
        }
        if need_blades {
            self.pipeline.support_blades(&self.device, &shader, inputs);
            self.cutaway.support_blades(&self.device, &shader, inputs);
        }
        if need_rare {
            self.pipeline.support_rare(&self.device, &shader, inputs, rare);
            self.cutaway.support_rare(&self.device, &shader, inputs, rare);
        }
        for m in [&mut self.mirror, &mut self.wet_mirror].into_iter().flatten() {
            let mirror_inputs = Inputs {
                atlas: self.atlas.as_deref(),
                camera: &self.camera, shadows: Some(self.shadows.maps()), mirrors: &self.blank,
                cards: &self.cards, grids: &self.grids, lights: &self.light_data, light_cells: &self.light_cells, probes: &self.gi.probes, detail: &self.detail, optics: &self.optics,
            };
            if need_cutouts { m.support_cutouts(&self.device, &shader, mirror_inputs); }
            if need_wires { m.support_wires(&self.device, &shader, mirror_inputs); }
            if need_rare { m.support_rare(&self.device, &shader, mirror_inputs, rare); }
        }
        self.shadows.follow(&self.device, &self.shadow, &self.cards);
    }

    // Use the same pipeline caches as draw. Bind groups for depth and
    // lighting must still be made against the actual presentation targets.
    #[cfg(any(target_arch = "wasm32", test))]
    pub fn prepare_pipelines(&mut self, city_lights: bool, weather: bool) -> Result<()> {
        if self.scene.is_none() { return Err("load a scene first".into()); }
        if weather { self.support([false; 3], Rare { weather: true, ..self.rare_tiles.get() }); }
        if city_lights { self.city.prepare_pass(&self.device, self.samples, self.depth); }
        Ok(())
    }

    #[cfg(all(test, not(target_arch = "wasm32")))]
    pub fn load(&mut self, scene: Scene) -> Result<()> {
        Ok(self.load_with((scene, Vec::new()), None, Some(crate::DEFAULT_ATLAS_BUDGET_BYTES), |_| Ok(None::<&[u8]>))?)
    }

    pub fn load_with<T: AsRef<[u8]>>(&mut self, (scene, inputs): (Scene, Vec<crate::TileInput>),
        foliage: Option<(crate::foliage::Foliage, Assets)>, budget: Option<u32>,
        fetch: impl FnMut(&str) -> Result<Option<T>>) -> std::result::Result<(), crate::atlas::LoadError> {
        if let Some((foliage, _)) = &foliage { foliage.check_sources(&scene.packs)?; }
        let crate::atlas::Prepared { mut library, tiles, pages } = crate::atlas::prepare(scene, budget, fetch)?;
        library.vertex_limit = self.vertex_limit;
        let (models, vertices) = Models::build(&library);
        let plants = foliage.map(|(foliage, assets)|
            Plants::new(&self.device, &self.queue, foliage, assets, &library, &models, self.samples, self.indirect.is_some(), self.depth)).transpose()?;
        let mut store = TileStore::empty(library);
        let mut shared = Streams::new(&self.device, "models", vertices.len(), 0);
        shared.write(&self.queue, &vertices, &[])?;
        drop(vertices);
        let mut rare_tiles = self.rare_tiles.get();
        let base = tiles.into_iter().map(|t| (t, crate::atlas::Coordinates::new()));
        for (tile, uv) in base.chain(inputs.into_iter().map(crate::TileInput::split)) {
            rare_tiles = rare_tiles.or(store.library.rare(&tile));
            let mut pending = crate::tiles::Pending::new(vec![tile.id.clone()], crate::tiles::Edit::Add)?;
            let mut build = TileBuild::<GpuVertex>::begin(&store.library, &tile, Some(&models))?
                .with_uv(&store.library, &tile, uv)?;
            build.expand(&store.library, &tile, usize::MAX, Some(&models))?;
            let measured = tile.id.starts_with(&self.draw_tile_prefix);
            store.stage_baked(&mut pending, tile.id, build.finish()?, |v, w, instances| {
                let light = tile.light.map(|data| wall_light::Light::new(data, None));
                let mut buffer = self.tile_buffer(&v, w.len(), instances, measured, light)?;
                VertexUpload::new(v, w, &mut buffer.instances).write(&self.queue, &buffer, false)?;
                Ok(buffer)
            })?;
            store.commit(pending)?;
        }
        let sky = store.library.has_sky_visibility();
        let previous = self.atlas.as_deref().filter(|_| sky == self.pipeline.rare().sky);
        let atlas = atlas::Pages::upload(&self.device, &self.queue, &pages, self.depth, sky, previous);
        let rebind = previous.is_some() && atlas.is_some();
        self.atlas = atlas;
        if sky != self.pipeline.rare().sky || self.atlas.is_some() != self.pipeline.rare().atlas {
            self.gi.forget_optics();
        }
        self.rare_tiles.set(Rare { sky, atlas: self.atlas.is_some(), ..rare_tiles });
        let rare = self.rare_tiles.get().or(Rare { bark: store.library.has_bark(), ..Rare::default() }).dry();
        self.support([models.any_cutout(), store.library.has_wires(), models.any_blades()], rare);
        if rebind { self.bind_world(); }
        let styles = store.library.card_styles();
        if !styles.is_empty() { self.queue.write_buffer(&self.cards, 0, bytemuck::cast_slice(styles)); }
        let styles = store.library.grid_styles();
        if !styles.is_empty() { self.queue.write_buffer(&self.grids, 0, bytemuck::cast_slice(&styles)); }
        self.models = models;
        self.plants = plants;
        self.sheltered = None;
        if let Some(meter) = &mut self.meter { meter.restart(); }
        self.targets.veil.unbind();
        self.shared = shared;
        if !store.library.has_glass() { self.glass = None; }
        self.scene = Some(store);
        self.ocean = None;
        self.terrain = terrain::Terrain::default();
        self.weather = None;
        self.detail.roots.forget();
        self.detail.wall_light.restart();
        self.city.invalidate();
        self.gi.restart();
        Ok(())
    }

    fn grove(&self, id: &str, bytes: &[u8]) -> Result<Grove> {
        let plants = self.plants.as_ref().ok_or("the scene came without a foliage manifest")?;
        plants.grow(&self.device, &self.queue, &self.models, id, bytes, &self.tile_bytes, |size| self.admit(size).map(drop))
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn plant(&mut self, id: &str, bytes: &[u8]) -> Result<()> {
        let grove = self.grove(id, bytes)?;
        let (tile, bounds) = self.scene.as_mut().ok_or("load a scene first")?.resident(id).ok_or("unknown tile ID")?;
        tile.with_grove(grove, bounds);
        self.detail.roots.forget();
        Ok(())
    }

    #[cfg(target_arch = "wasm32")]
    pub fn stage_plants(&self, pending: &mut crate::tiles::Pending<TileBuffer>, bytes: &[u8]) -> Result<()> {
        let (id, tile, bounds) = pending.last().ok_or("no tile to plant on")?;
        if tile.grove.is_some() { return Err("the tile has plants already".into()); }
        tile.with_grove(self.grove(id, bytes)?, bounds);
        Ok(())
    }

    #[cfg(target_arch = "wasm32")]
    pub fn foliage_stats(&self) -> Option<foliage::FoliageStats> { self.plants.as_ref().map(|p| p.stats) }

    #[cfg(target_arch = "wasm32")]
    pub fn library(&self) -> Result<&crate::geometry::Library> {
        Ok(&self.scene.as_ref().ok_or("load a scene first")?.library)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn check_budget(&self, pending: &crate::tiles::Pending<TileBuffer>, vertices: usize) -> Result<()> {
        self.scene.as_ref().ok_or("load a scene first")?.budget(pending, vertices)?;
        Ok(())
    }

    #[cfg(target_arch = "wasm32")]
    pub fn stage_tile(&self, pending: &mut crate::tiles::Pending<TileBuffer>, tile: crate::Tile,
                      geometry: crate::geometry::TileGeometry<GpuVertex>) -> Result<VertexUpload> {
        let scene = self.scene.as_ref().ok_or("load a scene first")?;
        self.rare_tiles.set(self.rare_tiles.get().or(scene.library.rare(&tile)));
        let mut upload = None;
        let measured = tile.id.starts_with(&self.draw_tile_prefix);
        let previous = scene.buffer(&tile.id).and_then(|buffer| buffer.light.as_ref());
        scene.stage_baked(pending, tile.id, geometry, |v, w, instances| {
            let light = tile.light.map(|data| wall_light::Light::new(data, previous));
            let mut buffer = self.tile_buffer(&v, w.len(), instances, measured, light)?;
            upload = Some(VertexUpload::new(v, w, &mut buffer.instances));
            Ok(buffer)
        })?;
        upload.ok_or_else(|| "missing tile upload".into())
    }

    #[cfg(target_arch = "wasm32")]
    pub fn commit_tile(&mut self, pending: crate::tiles::Pending<TileBuffer>) -> Result<()> {
        self.city.invalidate();
        self.sheltered = None;
        self.detail.roots.forget();
        self.detail.wall_light.touch();
        self.gi.touch();
        if let Some(weather) = &mut self.weather { weather.reset(); }
        self.support([false; 3], self.rare_tiles.get().dry());
        self.scene.as_mut().ok_or("load a scene first")?.commit(pending)
    }

    #[cfg(target_arch = "wasm32")]
    pub fn remove_tile(&mut self, id: &str) -> Result<bool> {
        if !self.scene.as_mut().ok_or("load a scene first")?.remove(id)? { return Ok(false); }
        self.city.invalidate();
        self.sheltered = None;
        self.detail.roots.forget();
        self.detail.wall_light.touch();
        self.gi.touch();
        if let Some(weather) = &mut self.weather { weather.reset(); }
        Ok(true)
    }

    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub fn set_table(&mut self, table: Option<(u32, Table)>) -> Result<()> {
        self.lut = table.map(|(size, table)| Lut::new(&self.device, &self.queue, size, table)).transpose()?;
        self.targets.finish = None;
        Ok(())
    }

    fn prepare_finish(&mut self, finish: Finish, metered: bool) {
        if finish == Finish::default() { return; }
        let indirect = self.indirect.is_some();
        if self.lens.finish.as_ref().is_none_or(|(f, _)| *f != finish) {
            self.lens.finish = Some((finish, photo_pipeline(&self.device, self.format, self.samples, indirect, self.depth, finish)));
            self.targets.finish = None;
        }
        if finish.focused && self.targets.focus.is_none() {
            let focus = self.focus.get_or_insert_with(|| Focus::new(&self.device, self.samples, indirect, self.depth));
            let (color, t) = (self.targets.color(), &self.targets);
            let visibility = t.contact.as_ref().map_or(color, |(map, _)| map);
            self.targets.focus = Some(focus.targets(&self.device, self.size, &self.camera, color, &t.depth, visibility));
        }
        if metered && self.targets.meter.is_none() {
            let meter = self.meter.get_or_insert_with(|| {
                self.targets.finish = None;
                Meter::new(&self.device, exposure::correction(&self.device))
            });
            self.targets.meter = Some(meter.source(&self.device, self.targets.color()));
        }
        if self.targets.finish.is_some() { return; }
        let Some((_, pipeline)) = &self.lens.finish else { return };
        let t = &self.targets;
        let color = t.focus.as_ref().filter(|_| finish.focused).map_or(t.color(), |f| &f.color);
        let glow = t.bloom.as_ref().map_or(color, |b| &b.glow);
        let visibility = t.contact.as_ref().map_or(color, |(map, _)| map);
        let (table, idle);
        let grade = if finish.graded {
            table = self.lut.is_none().then(|| Lut::none(&self.device));
            idle = self.meter.is_none().then(|| exposure::correction(&self.device));
            self.lut.as_ref().or(table.as_ref()).map(|l| &l.view)
                .zip(self.meter.as_ref().map(|m| &m.correction).or(idle.as_ref()))
        } else { None };
        let group = lens_group(&self.device, pipeline, &self.camera, color, &t.depth, glow, visibility, grade, &t.veil.state);
        self.targets.finish = Some((finish, group));
    }

    #[cfg(any(target_arch = "wasm32", test))]
    pub fn measure(&mut self) { self.timer = Timer::new(&self.device, &self.queue); }

    #[cfg(target_arch = "wasm32")]
    pub fn timings(&self) -> Option<[f64; PARTS]> { self.timer.as_ref()?.latest() }

    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub fn measured(&self) -> Vec<Measured> { self.timer.as_ref().map(Timer::take).unwrap_or_default() }

    fn bind_world(&mut self) {
        let world = Inputs {
            atlas: self.atlas.as_deref(),
            camera: &self.camera, shadows: Some(self.shadows.maps()), mirrors: &self.blank,
            cards: &self.cards, grids: &self.grids, lights: &self.light_data, light_cells: &self.light_cells, probes: &self.gi.probes, detail: &self.detail, optics: &self.optics,
        };
        for m in [&mut self.mirror, &mut self.wet_mirror].into_iter().flatten() { m.bind(&self.device, world); }
        let world = Inputs { mirrors: mirrored(&self.reflections, &self.blank), ..world };
        self.pipeline.bind(&self.device, world);
        self.cutaway.bind(&self.device, world);
        self.air.bind(&self.device, &self.camera, self.shadows.maps()[3], &self.optics);
        self.overlay.unbind();
        if let Some(ocean) = &mut self.ocean { ocean.unbind(); }
        if let Some(weather) = &mut self.weather { weather.unbind(); }
        if let Some(plants) = &mut self.plants { plants.unbind(); }
        self.city.unbind();
        if let Some(glass) = &mut self.glass { glass.unbind(); }
        self.targets.volumetrics = None;
    }

    fn prepare_volumetrics(&mut self, settings: &volumetrics::Settings) {
        let passes = self.volumetrics.get_or_insert_with(|| Volumetrics::new(&self.device, self.samples, self.depth));
        passes.write(&self.queue, settings);
        if self.targets.volumetrics.is_some() { return; }
        let maps = self.shadows.maps();
        let world = Inputs {
            atlas: self.atlas.as_deref(),
            camera: &self.camera, shadows: Some(maps), mirrors: &self.blank,
            cards: &self.cards, grids: &self.grids, lights: &self.light_data, light_cells: &self.light_cells, probes: &self.gi.probes, detail: &self.detail, optics: &self.optics,
        };
        self.targets.volumetrics = Some(passes.targets(&self.device, self.size, world, maps, &self.targets.depth));
    }

    fn draw_mirror(&self, encoder: &mut CommandEncoder, mirror: &Mirror, side: Side, vp: Mat4, background: Vec3, eye: Vec3,
                   times: Option<RenderPassTimestampWrites>) -> crate::DrawRanges {
        let Some(scene) = &self.scene else { return crate::DrawRanges::default() };
        let (clip, everything) = (Frustum::new(vp), Casters::default());
        let visible = |b: &crate::geometry::Bounds| clip.meets(b);
        let mut pass = mirror.pass(encoder, background, times.clone());
        let ranges = mirror.pipeline.draw(&mut pass, &self.shared, scene.visible(&clip, &everything)
            .map(|(tile, range)| (&tile.streams, &tile.instances, range)), visible, Some(eye));
        let count = (self.actors.len() + self.poses.corners) as u32;
        mirror.pipeline.draw(&mut pass, &self.shared, [(&self.moving, &self.poses, 0..count)], visible, Some(eye));
        if let Some(plants) = &self.plants { plants.draw(&mut pass, side, &self.shared); }
        if mirror.photo() {
            drop(pass);
            let wires = scene.visible_tiles(&clip).filter_map(|t| t.wires.as_ref().map(|(s, n)| (s, *n)));
            self.weather.as_ref().expect("photo atmosphere").reflect(self, encoder, mirror, wires, times);
            return ranges;
        }
        mirror.air.draw_sky(&mut pass);
        mirror.pipeline.draw_wires(&mut pass, scene.visible_tiles(&clip)
            .filter_map(|t| t.wires.as_ref().map(|(s, n)| (s, *n))));
        ranges
    }

    pub fn draw(&mut self, frame: &Frame, dynamics: Option<&FrameDynamics>, output: &TextureView,
                close: Option<&CloseView>) -> Result<()> {
        self.render(frame, dynamics, output, None, close)
    }

    fn render(&mut self, frame: &Frame, dynamics: Option<&FrameDynamics>, output: &TextureView,
              capture: Option<&capture::Shot>, close: Option<&CloseView>) -> Result<()> {
        let scene = self.scene.as_ref().ok_or("load a scene first")?;
        let aspect = self.size.width as f32 / self.size.height as f32;
        let c = &frame.camera;
        if self.depth != Depth::camera(close.is_some()) { return Err("camera depth mode mismatch".into()); }
        check_offsets(frame, close)?;
        let nominal = matrix(c, aspect, close, self.depth)?;
        let forward = nominal.row(3).truncate();
        let (eye, shift, pupil) = capture.map_or((Vec3::from(c.eye), glam::Vec2::ZERO, Vec3::ZERO),
            |shot| shot.camera(c, self.size, close.map(|_| forward)));
        let jitter = |vp: Mat4| if capture.is_some() {
            Mat4::from_translation((-shift).extend(0.)) * vp * Mat4::from_translation(-pupil)
        } else { vp };
        let vp = jitter(nominal);
        let medium = dynamics.and_then(FrameDynamics::medium);
        let quality = medium.map_or(0, |m| {
            if capture.is_some() { 3 } else if m.quality == crate::WeatherQuality::Volume { 2 } else { 1 }
        });
        let full_air = quality >= 2;
        let environment = dynamics.and_then(|d| d.environment.as_ref());
        self.moving_lights.clear();
        let night_active = environment.is_some_and(|e| e.night > 0.);
        let sources = night_active.then_some(&mut self.moving_lights);
        scene.library.moving_actors(frame, dynamics, &mut self.actors, sources, (&self.models, &mut self.poses),
                                    close.map(|view| (view, pupil, &mut self.actor_offsets)))?;
        let mut beam = None;
        if night_active {
            if let Some(explicit) = dynamics.map(|d| &d.lights) {
                let first = self.moving_lights.len();
                self.moving_lights.extend(explicit.iter().map(Light::from_local));
                beam = lighting::mark_caster(explicit, &mut self.moving_lights[first..], c.target.into());
            }
        }
        let fx = dynamics.and_then(|d| d.effects.as_ref()).cloned().unwrap_or_default();
        self.prepare_weather(quality);
        if fx.bloom > 0. && self.targets.bloom.is_none() {
            let bloom = self.bloom.get_or_insert_with(|| Bloom::new(&self.device));
            let color = self.targets.color();
            let targets = bloom.targets(&self.device, self.size, color);
            self.targets.bloom = Some(targets);
            self.targets.bind_lens(&self.device, &self.lens, &self.camera);
        }
        let bokeh = focus::uniform(fx.depth_of_field.as_ref(), c);
        if self.rare_tiles.get().weather && environment.is_some_and(Weather::settles) { self.support([false; 3], self.rare_tiles.get()); }
        let table = self.lut.as_ref().filter(|_| fx.lut > 0.).map_or(0, |l| l.size);
        let finish = Finish { graded: table > 0 || fx.auto_exposure.is_some(), focused: bokeh.is_some() };
        self.prepare_finish(finish, fx.auto_exposure.is_some());
        self.pipeline.set_cover(fx.ground_cover);
        self.cutaway.set_cover(fx.ground_cover);
        let scene = self.scene.as_ref().ok_or("load a scene first")?;
        let mut rebind = fx.surface_detail && self.detail.bake(&self.device, &self.queue);
        let has_feet = fx.ground_contact > 0. && scene.buffers().any(|t| t.all_feet().next().is_some());
        rebind |= has_feet && self.detail.roots.provide(&self.device);
        let enclosed = (fx.wall_shelter > 0. || fx.wall_bounce > 0.) && scene.buffers().any(|t| t.light.is_some());
        rebind |= enclosed && self.detail.wall_light.provide(&self.device);
        let level = fx.mirror.filter(|level| c.eye[2] > level + 0.01
            && (fx.reflections > 0. || fx.ocean.as_ref().is_some_and(|o| (level - o.level).abs() <= 0.25)));
        let [puddles, ice] = Weather::ground(environment);
        let slick = ice > 0. || environment.is_some_and(|e| e.wetness > 0.);
        let wet_level = fx.wet_mirror.filter(|level| slick && fx.reflections > 0. && c.eye[2] > level + 0.01);
        let full_mirror = capture.is_some_and(|s| s.samples >= 32);
        let mirror_size = if full_mirror {
            Extent3d { width: self.size.width * 2, height: self.size.height * 2, ..self.size }
        } else { self.size };
        if (level.is_some() || wet_level.is_some()) && self.reflections.as_ref().is_some_and(|r| r.size != mirror_size) {
            (self.reflections, self.mirror, self.wet_mirror) = (None, None, None);
        }
        for (i, (level, slot)) in [(level, &mut self.mirror), (wet_level, &mut self.wet_mirror)].into_iter().enumerate() {
            if level.is_none() || slot.is_some() { continue; }
            let shader = world_shader(&self.device, self.depth, self.pipeline.rare().sky);
            let maps = self.shadows.maps();
            let inputs = Inputs {
                atlas: self.atlas.as_deref(),
                camera: &self.camera, shadows: Some(maps), mirrors: &self.blank,
                cards: &self.cards, grids: &self.grids, lights: &self.light_data, light_cells: &self.light_cells, probes: &self.gi.probes, detail: &self.detail, optics: &self.optics,
            };
            let reflections = self.reflections.get_or_insert_with(|| Reflections::new(
                &self.device, mirror_size, (quality == 3).then_some(&self.targets)));
            *slot = Some(Mirror::new(&self.device, &shader, mirror_size, reflections.layer(i), inputs, maps[3],
                [self.pipeline.has_cutouts(), self.pipeline.has_wires()], self.pipeline.rare(), i == 1));
            rebind = true;
        }
        let mut sky = lighting::sky(environment);
        if medium.is_none() { sky.part(environment, fx.shade_tint); }
        let source = sky.direct.to_array();
        if let Some(m) = medium { sky.direct *= m.direct * m.air.solar_scale; }
        sky.ambient += volumetrics::flash(environment, c.target.into());
        let sun = capture.map_or(sky.direction, |s| s.sun(sky.direction));
        let radius = fx.shadow_range.unwrap_or((c.focus * 1.3).clamp(16., 350.));
        let sizes = self.shadows.sizes;
        let resolution = sizes.far as f32;
        let center = Vec3::from(c.target);
        let (city, street_grid, count) = if sky.night > 0. {
            self.city.prepare(&self.device, &self.queue, scene, fx.city_lights.as_ref(), center, &self.moving_lights,
                &mut self.light_grid, &mut self.light_data, &mut self.light_cells, &mut rebind)
        } else {
            ([0.; 4], [0.; 4], 0)
        };
        let light_grid = if count > 0 { self.light_grid.grid } else { [0.; 4] };
        let sunny = sky.direct != Vec3::ZERO;
        let near = fx.near_shadow_range.filter(|_| sunny).map(|range| NearCascade::new(c, sun, range, radius, sizes));
        let shelter = fx.weather_shelter.filter(|_| environment.is_some_and(|e| Weather::settles(e) || e.rain > 0. || e.snow > 0.))
            .map(|range| Shelter::new(c, range));
        rebind |= self.shadows.provide(&self.device, [near.is_some(), beam.is_some(), shelter.is_some()], &self.shadow, &self.cards)?;
        if rebind { self.bind_world(); }
        let volume = volumetrics::Settings::new(&fx, environment, center, sunny, count > 0);
        if let Some(settings) = &volume { self.prepare_volumetrics(settings); }
        let deck = volumetrics::pattern(environment);
        let scene = self.scene.as_ref().ok_or("load a scene first")?;
        let light = sun_projection(center, sun, radius, radius, sizes.far);
        let beam = beam.map(|source| spot_projection(&source, sizes.spot));
        let roots = has_feet.then(|| roots::middle(c, forward));
        let focal_pixels = self.size.height as f32 * 0.5 / (0.5 * c.fov_y).tan();
        let mirror_vp = if close.is_some() && (level.is_some() || wet_level.is_some()) {
            jitter(matrix(c, aspect, close, Depth::Forward)?)
        } else { vp };
        let reflected = level.map(|level| mirror::view(mirror_vp, level));
        let wet_view = wet_level.map(|level| mirror::ground_view(mirror_vp, level, c.eye[2]));
        let everything = Casters::default();
        let seconds = medium.map_or(frame.seconds, |m| (m.time_s % 86_400.) as f32);
        let mut weather = Weather::new(environment, seconds, sky.background, scene.library.weather_seeds(), self.size, fx.precipitation);
        if let Some(m) = medium { weather.wind(m.wind_en); }
        let slot = self.timer.as_ref().and_then(Timer::start);
        let timer = self.timer.as_ref().filter(|_| slot.is_some());
        let mut drawn = [false; PARTS];
        let mut ranges = crate::FrameRanges { frame: self.frames + 1, ..Default::default() };
        let veil = if (medium.is_some() || fx.sky > 0.) && sky.direct.max_element() > 0.
            && environment.is_none_or(|e| e.sun_elevation > 0.) {
            sun_veil::project(nominal, sky.direction, fx.sun_veil)
        } else { [0.; 4] };
        let (open, restart) = self.targets.veil.follow(frame, forward, sky.direction, medium, veil[3] > 0.,
                                                      close.is_some() && capture.is_none());
        if restart {
            if let Some(weather) = &mut self.weather { weather.reset(); }
            self.gi.cut();
        }
        let mut adapt_exposure = false;
        if let Some(meter) = &mut self.meter {
            if restart || fx.auto_exposure.is_none() { meter.restart(); }
            if let Some(options) = &fx.auto_exposure { adapt_exposure = meter.follow(&self.queue, options, frame.seconds); }
        }
        if veil[3] > 0. {
            let t = &mut self.targets;
            let color = t.weathered.as_ref().or_else(|| t.indirect.as_ref().map(|i| &i.composed)).unwrap_or(&t.hdr);
            t.veil.bind(&self.device, &self.camera, color);
        }
        let wall_light = if enclosed {
            self.detail.wall_light.update(&self.queue, c, [fx.wall_shelter, fx.wall_bounce], || scene.buffers().filter_map(|tile| tile.light.as_ref()))
        } else { [[0.; 4]; 2] };
        // Live and lens flags share a uniform slot. Stills use full shading and integrate jittered samples.
        let edge_aa = fx.edge_aa && self.samples == 1 && capture.is_none() && bokeh.is_none();
        let compact = fx.compact_shading && self.samples == 1 && capture.is_none();
        let lens_flags = u8::from(fx.agx) | (u8::from(edge_aa) << 1) | (u8::from(compact) << 2);
        let uniforms = View {
            vp: vp.to_cols_array(), light_vp: light.to_cols_array(),
            eye: eye.extend(focal_pixels).to_array(),
            sun: sun.extend(radius / resolution).to_array(),
            lens: [c.near, c.far, c.focus, if fx.depth_of_field.is_some() { 0. } else { c.blur }],
            photo: [fx.tilt, fx.focus_band, fx.exposure.exp2(), fx.saturation],
            effects: [fx.vignette, fx.bloom, fx.relief, fx.reflections],
            display: [self.display_peak, fx.warmth, u8::from(fx.srgb_input) as f32, fx.sky],
            extra: [deck.and_then(|(drift, _)| drift).unwrap_or(frame.seconds % 86_400. * CLOUD_SPEED),
                deck.map_or(fx.clouds, |(_, cover)| cover), seconds % 86_400., 0.],
            look: [fx.soft_shadows, fx.ground_variation, f32::from(lens_flags), fx.waves],
            volume: [f32::from(u8::from(level.is_some())), level.unwrap_or(0.), fx.crown_shading, fx.fog_glow],
            air: [if deck.is_some() { 1. } else { fx.cloud_depth }, f32::from(u8::from(fx.wire_aa)),
                f32::from(u8::from(deck.is_some())), f32::from(u8::from(fx.surface_detail))],
            near_vp: near.as_ref().map_or(Mat4::ZERO, |n| n.light).to_cols_array(),
            spot_vp: beam.unwrap_or(Mat4::ZERO).to_cols_array(),
            near_sun: near.as_ref().map_or([0.; 4], |n| n.filter),
            spot_shadow: [spot_texel(sizes.spot), shift.x, shift.y, capture.map_or(0., |s| s.jitter.max(f32::EPSILON))],
            shelter_vp: shelter.map_or(Mat4::ZERO, |s| s.view).to_cols_array(),
            ground_vp: wet_view.unwrap_or(Mat4::ZERO).to_cols_array(),
            ground: [puddles, ice, f32::from(u8::from(wet_level.is_some())), wet_level.unwrap_or(0.)],
            shelter: [shelter.map_or(0., |s| s.filter), fx.ground_cover, f32::from(u8::from(self.indirect.is_some())),
                environment.and_then(|e| e.clouds.as_ref()).map_or(620. * fx.cloud_depth, |d| 700. + 1900. * d.storm)],
            bokeh: bokeh.unwrap_or_default(),
            grade: [if table > 0 { fx.lut } else { 0. }, table as f32, f32::from(u8::from(fx.auto_exposure.is_some())), quality as f32],
            roots: roots.map_or([0.; 4], |at| at.extend(fx.ground_contact).to_array()),
            wall_light,
            veil,
            disc: [if medium.is_some() { 0.00465 } else { 0.01265 },
                f32::from(u8::from(!full_air && volume.is_none())), open, capture.map_or(0., |s| s.index as f32)],
            cutaway: cutaway(c)?,
            opening: Opening::project(c, vp, self.size, focal_pixels),
            direct: sky.direct.extend(sky.night).to_array(),
            ambient: sky.ambient.extend(count as f32).to_array(),
            light_grid,
            city,
            street_grid,
            city_map: self.city.emission(city),
            upward: city::outside(fx.city_lights.as_ref().filter(|_| city[0] > 0.)),
            weather,
        };
        self.queue.write_buffer(&self.camera, 0, bytemuck::bytes_of(&uniforms));
        for (vp, level, mirror) in [(reflected, level, &self.mirror), (wet_view, wet_level, &self.wet_mirror)] {
            let (Some(vp), Some(level), Some(mirror)) = (vp, level, mirror) else { continue };
            let [x, y, z, focal] = uniforms.eye;
            let mut weather = uniforms.weather;
            weather.scale_pixels(mirror.pixels());
            self.queue.write_buffer(&mirror.camera, 0, bytemuck::bytes_of(&View {
                vp: vp.to_cols_array(), eye: [x, y, 2. * level - z, if full_mirror { focal } else { 0.5 * focal }], cutaway: [0.; 4],
                opening: Opening::default(), weather,
                extra: [uniforms.extra[0], uniforms.extra[1], uniforms.extra[2],
                    if fx.ocean.is_some() && mirror.index == 0 && !mirror.photo() { 2. } else { 1. }],
                volume: [0., level, fx.crown_shading, fx.fog_glow], air: [uniforms.air[0], uniforms.air[1], 0., -uniforms.air[3]], ground: [puddles, ice, 0., 0.], roots: [0.; 4],
                wall_light: [[0.; 4]; 2], veil: [0.; 4], ..uniforms
            }));
        }
        let end = streams::size(self.actors.len(), self.poses.poses.len());
        let bytes = end + size_of_val(self.actor_offsets.as_slice()) as u64;
        let limit = self.device.limits().max_buffer_size;
        if bytes > limit { return Err("actors exceed GPU buffer limit".into()); }
        if bytes > self.moving.buffer.size() {
            self.moving = Streams::reserve(&self.device, "actors", streams::capacity(bytes, limit));
        }
        self.moving.write(&self.queue, &self.actors, &self.poses.poses)?;
        if !self.actor_offsets.is_empty() {
            self.queue.write_buffer(&self.moving.buffer, end, bytemuck::cast_slice(&self.actor_offsets));
        }
        let ahead = close.map_or_else(|| Vec3::from(c.target) - Vec3::from(c.eye), |v| Vec3::from(v.direction));
        let content = self.overlay.prepare(&self.device, &self.queue, (c.eye.into(), ahead), dynamics,
            overlay::Style { samples: self.samples, depth: self.depth, indirect: self.indirect.is_some() }, overlay::Inputs {
                camera: &self.camera, shadows: self.shadows.maps(), depth: &self.targets.depth,
                mirrors: mirrored(&self.reflections, &self.blank),
                grids: &self.grids, lights: &self.light_data, light_cells: &self.light_cells,
                probes: &self.gi.probes, detail: &self.detail, optics: &self.optics,
            });
        let mut encoder = self.device.create_command_encoder(&Default::default());
        self.optics.draw(&self.queue, &mut encoder, &uniforms, medium, &self.terrain, source, restart, timer, &mut drawn);
        if let Some(settings) = &fx.ocean {
            let ocean = self.ocean.get_or_insert_with(|| ocean::Water::new(
                &self.device, &self.queue, &scene.library, self.samples, self.indirect.is_some(), self.depth));
            ocean.bind(&self.device, &self.camera, self.shadows.maps(), mirrored(&self.reflections, &self.blank),
                [&self.light_data, &self.light_cells], &self.optics);
            ocean.prepare(&self.queue, &mut encoder, &uniforms, settings);
        }
        if let Some(at) = roots {
            (drawn[Part::RootMap as usize], ranges.contacts) = self.detail.roots.draw(&self.queue, &mut encoder, at,
                scene.visible_tiles(&roots::pillar(at)), timer);
        }
        if capture.is_some_and(|s| s.index > 1) {
            self.gi.hold();
        } else {
            self.gi.plan(&self.queue, fx.gi_probes.as_ref(), c, &uniforms,
                if count > 0 { &self.light_grid.lights } else { &[] }, medium, drawn[Part::SkyEnvironment as usize]);
        }
        if let (Some(indirect), Some(targets), true) = (&mut self.indirect, &mut self.targets.indirect, self.gi.active()) {
            indirect.provide_probes(&self.device, &self.camera, &self.targets.hdr, &self.targets.depth, targets, &self.gi.probes.entries(), &self.optics.entries()[4]);
        }
        let msaa = self.targets.multisampled.as_ref();
        let store = if self.samples > 1 && !full_air { StoreOp::Discard } else { StoreOp::Store };
        let mut colors = [Some(RenderPassColorAttachment {
            view: msaa.unwrap_or(&self.targets.hdr),
            resolve_target: msaa.map(|_| &self.targets.hdr), ops: Operations {
                load: LoadOp::Clear(if full_air { Color::TRANSPARENT } else { Color {
                    r: sky.background.x as f64, g: sky.background.y as f64,
                    b: sky.background.z as f64, a: 1.,
                } }), store,
            },
        }), self.targets.indirect.as_ref().map(|t| t.surface(store))];
        let overlay = !full_air && content.follows_world(self.indirect.is_some(), uniforms.weather.falls());
        let mut continued = colors.clone();
        if overlay {
            for (world, over) in colors.iter_mut().flatten().zip(continued.iter_mut().flatten()) {
                world.ops.store = StoreOp::Store;
                over.ops.load = LoadOp::Load;
                if self.indirect.is_none() { world.resolve_target = None; }
            }
        }
        let count = 1 + usize::from(self.indirect.is_some());
        let (colors, continued) = (&colors[..count], &continued[..count]);
        let view_clip = Frustum::camera(vp, self.depth);
        let light_clip = Frustum::new(light);
        let mut shadows = Vec::with_capacity(4);
        if sunny {
            let lit_air = full_air || volume.as_ref().is_some_and(|v| v.air());
            let (low, high) = self.actors.iter().map(|v| v.position[2])
                .fold(scene.heights(if lit_air { &light_clip } else { &view_clip }), |(low, high), z| (low.min(z), high.max(z)));
            let low = low.min(self.poses.bounds.min.z);
            let high = high.max(self.poses.bounds.max.z);
            let slack = 0.02 * radius;
            let casters = |light: &Mat4, margin| Casters::new(pyramid(c, aspect, forward), low - slack, high + slack, light, margin);
            shadows.push((&self.shadow, &self.shadows.far, light_clip, casters(&light, 8. / resolution), Some(eye), Some(Side::Far)));
            if let (Some(near), Some(target)) = (&near, &self.shadows.near) {
                target.write(&self.queue, &uniforms, near.light);
                shadows.push((&target.casters, &target.map, Frustum::new(near.light), casters(&near.light, near.margin), Some(eye), Some(Side::Near)));
            }
        }
        if let (Some(light), Some(target)) = (beam, &self.shadows.spot) {
            target.write(&self.queue, &uniforms, light);
            shadows.push((&target.casters, &target.map, Frustum::new(light), Casters::default(), Some(eye), Some(Side::Spot)));
        }
        if let (Some(wanted), Some(target)) = (shelter.filter(|s| self.sheltered != Some(*s)), &self.shadows.shelter) {
            target.write(&self.queue, &uniforms, wanted.view);
            shadows.push((&target.casters, &target.map, Frustum::new(wanted.view), Casters::default(), None, None));
        }
        if let Some(plants) = &mut self.plants {
            let mirrors = [(reflected, &self.mirror, Side::Water), (wet_view, &self.wet_mirror, Side::Ground)].into_iter()
                .filter_map(|(vp, mirror, side)| Some((Frustum::new(vp?), mirror.as_ref()?, side))).collect::<Vec<_>>();
            let sides = std::iter::once((Side::Scene, &view_clip, &everything)).chain(mirrors.iter().map(|(clip, _, side)| (*side, clip, &everything)))
                .chain(shadows.iter().filter_map(|(_, _, clip, casters, _, side)| Some(((*side)?, clip, casters)))).collect::<Vec<_>>();
            plants.plan(&self.device, &self.queue, scene.buffers().filter_map(|t| t.grove.as_ref()), &sides, eye, focal_pixels);
            let world = Inputs {
                atlas: self.atlas.as_deref(),
                camera: &self.camera, shadows: Some(self.shadows.maps()), mirrors: &self.blank,
                cards: &self.cards, grids: &self.grids, lights: &self.light_data, light_cells: &self.light_cells, probes: &self.gi.probes, detail: &self.detail, optics: &self.optics,
            };
            for (side, ..) in &sides {
                let own = |map: &'_ Option<shadows::DepthMap>| map.as_ref().map(|m| m.camera.clone());
                let camera = match side {
                    Side::Scene | Side::Far => None,
                    Side::Water | Side::Ground => mirrors.iter().find(|m| m.2 == *side).map(|m| m.1.camera.clone()),
                    Side::Near => own(&self.shadows.near), Side::Spot => own(&self.shadows.spot),
                };
                let shadows = if side.casts() { None } else { world.shadows };
                plants.bind(&self.device, *side, Inputs { camera: camera.as_ref().unwrap_or(&self.camera), shadows, ..world });
            }
        }
        let passage = c.cutaway.as_ref().map(|area| (&self.cutaway, Passage::new(area, eye)));
        let count = (self.actors.len() + self.poses.corners) as u32;
        let geometry = |pass: &mut RenderPass, set: &Pipelines, passage: Option<(&Pipelines, Passage)>, clip: &Frustum, casters: &Casters, eye: Option<Vec3>| {
            let visible = |b: &crate::geometry::Bounds| clip.meets(b) && casters.include(b);
            let counts = set.draw_around(pass, &self.shared, scene.sorted(clip, casters, passage.map(|(_, p)| p))
                .map(|(tile, bounds, range, near)| {
                    let dist = eye.map_or(0u32, |e| e.distance_squared(e.clamp(bounds.min, bounds.max)).to_bits());
                    (&tile.streams, &tile.instances, range, near, dist)
                }), visible, eye, passage, compact.then_some(focal_pixels));
            if eye.is_some() { set.moving().draw(pass, &self.shared, [(&self.moving, &self.poses, 0..count)], visible, eye); }
            counts
        };
        let last = shadows.len();
        for (i, (casters, map, clip, included, eye, side)) in shadows.iter().enumerate() {
            drawn[Part::Shadow as usize] = true;
            let times = timer.and_then(|t| t.pass(Part::Shadow, i == 0, i + 1 == last));
            let mut pass = depth_pass(&mut encoder, "shadow", &[], map, Depth::Forward, times);
            let counts = geometry(&mut pass, casters, None, clip, included, *eye);
            match side {
                Some(Side::Far) => ranges.far_shadow = counts,
                Some(Side::Near) => ranges.near_shadow = counts,
                Some(Side::Spot) => ranges.spot_shadow = counts,
                _ => ranges.weather_shelter = counts,
            }
            if let Some((plants, side)) = self.plants.as_ref().zip(*side) { plants.draw(&mut pass, side, &self.shared); }
        }
        let mut probes = ranges.probes.iter_mut();
        drawn[Part::Probes as usize] = self.gi.draw(&self.device, &self.queue, &mut encoder, &uniforms, gi_probes::Inputs {
            sky: self.pipeline.rare().sky,
            atlas: self.atlas.is_some(),
            camera: &self.camera, shadows: self.shadows.maps(), blank: &self.blank, detail: &self.detail, optics: &self.optics,
            grids: &self.grids, lights: &self.light_data, light_cells: &self.light_cells,
        }, timer, |pass, pipeline, vp| {
            let clip = Frustum::new(vp);
            let counts = pipeline.draw(pass, &self.shared, scene.visible(&clip, &everything)
                .map(|(tile, range)| (&tile.streams, &tile.instances, range)), |b| clip.meets(b), None);
            if let Some(view) = probes.next() { *view = counts; }
        });
        let views = [(reflected, &self.mirror, Side::Water), (wet_view, &self.wet_mirror, Side::Ground)].into_iter()
            .filter_map(|(vp, mirror, side)| Some((vp?, mirror.as_ref()?, side))).collect::<Vec<_>>();
        for (i, &(vp, mirror, side)) in views.iter().enumerate() {
            let times = timer.and_then(|t| t.pass(Part::Mirror, i == 0, i + 1 == views.len()));
            let counts = self.draw_mirror(&mut encoder, mirror, side, vp, sky.background, eye, times);
            if side == Side::Water { ranges.water_reflection = counts; } else { ranges.ground_reflection = counts; }
            drawn[Part::Mirror as usize] = true;
        }
        {
            drawn[Part::Scene as usize] = true;
            let times = timer.and_then(|t| t.pass(Part::Scene, true, !overlay || self.indirect.is_some()));
            let mut pass = depth_pass(&mut encoder, "geometry", colors, &self.targets.depth, self.depth, times);
            if let Some(plants) = &self.plants { plants.draw(&mut pass, Side::Scene, &self.shared); }
            ranges.main = geometry(&mut pass, &self.pipeline, passage, &view_clip, &everything, Some(eye));
            if let Some((ocean, _)) = self.ocean.as_ref().zip(fx.ocean.as_ref()) { ocean.draw(&mut pass); }
            if !full_air && (fx.sky > 0. || medium.is_some()) { self.air.draw_sky(&mut pass); }
            self.overlay.draw_decals(&mut pass);
            if !full_air {
                for (set, cut) in [(&self.pipeline, false), (&self.cutaway, true)] {
                    set.draw_wires(&mut pass, scene.sorted_tiles(&view_clip, passage.map(|(_, p)| p)).filter(|(_, near)| *near == cut)
                        .filter_map(|(t, _)| t.wires.as_ref().map(|(s, n)| (s, *n))));
                }
                if !overlay { self.air.draw_precipitation(&mut pass, &uniforms.weather); }
            }
        }
        // A depth attachment sampled in the same pass must be read-only.
        let draw_overlay = |encoder: &mut CommandEncoder, timestamp_writes| {
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("overlay"), color_attachments: continued,
                depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                    view: &self.targets.depth, depth_ops: None, stencil_ops: None,
                }), timestamp_writes, occlusion_query_set: None,
            });
            self.overlay.draw_particles(&mut pass);
            self.air.draw_precipitation(&mut pass, &uniforms.weather);
        };
        let light_timing = |first, last| timer.and_then(|t| t.pass(Part::Light, first, last));
        if let Some((indirect, targets)) = self.indirect.as_ref().zip(self.targets.indirect.as_ref()) {
            indirect.draw(&mut encoder, targets, indirect::GATHER, self.gi.active(), light_timing);
            if overlay { draw_overlay(&mut encoder, None); }
            indirect.draw(&mut encoder, targets, indirect::COMPOSE, self.gi.active(), light_timing);
            drawn[Part::Light as usize] = true;
        } else if overlay {
            draw_overlay(&mut encoder, timer.and_then(|t| t.pass(Part::Scene, false, true)));
        }
        if let (Some(volume), Some(passes), Some(targets)) = (&volume, &self.volumetrics, &self.targets.volumetrics) {
            if volume.clouds() {
                passes.draw_clouds(&mut encoder, targets, timer.and_then(|t| t.pass(Part::Clouds, true, true)));
                drawn[Part::Clouds as usize] = true;
            }
            passes.draw(&mut encoder, targets, self.targets.color(), volume.air(),
                |first, last| timer.and_then(|t| t.pass(Part::Volumetrics, first, last)));
            drawn[Part::Volumetrics as usize] = true;
        }
        if let (Some(pass), Some(m)) = (&mut self.weather, medium) {
            pass.draw(&self.device, &self.queue, &mut encoder, &self.targets, &self.optics, &self.camera,
                self.shadows.maps(), &self.light_data, &self.light_cells, &uniforms, m, capture, timer, &mut drawn,
                &self.gi.probes, self.overlay.particle_data(),
                scene.visible_tiles(&view_clip).filter_map(|t| t.wires.as_ref().map(|(s,n)| (s,*n))));
        }
        if let Some((ocean, _)) = self.ocean.as_mut().zip(fx.ocean.as_ref()) {
            ocean.draw_spray(&self.device, &mut encoder, &self.camera, &self.optics, &self.targets);
        }
        self.city.draw(&self.device, &mut encoder, self.samples, self.depth, &self.camera, &self.light_data, &self.light_cells,
            &self.optics, &self.targets, &uniforms, scene, &view_clip);
        if scene.library.has_glass() {
            let camera = glass::Camera { clip: &view_clip, eye: c.eye.into(), pupil, forward, close };
            let mut layer = self.glass.take().unwrap_or_default();
            layer.draw(self, &mut encoder, camera, frame, dynamics, uniforms.disc[1])?;
            self.glass = Some(layer);
        }
        if veil[3] > 0. {
            self.targets.veil.draw(&mut encoder, timer.and_then(|t| t.compute(Part::SunVeil, true, true)));
            drawn[Part::SunVeil as usize] = true;
        }
        if let Some(shot) = capture {
            shot.accumulate(&mut encoder, self, self.targets.color());
            drawn[Part::Exposure as usize] = true;
        }
        if capture.is_none_or(|s| s.index == s.samples) {
            if fx.bloom > 0. {
                if let (Some(bloom), Some(targets)) = (&self.bloom, &self.targets.bloom) {
                    bloom.draw(&mut encoder, targets, |first, last| timer.and_then(|t| t.pass(Part::Bloom, first, last)));
                    drawn[Part::Bloom as usize] = true;
                }
            }
            if let (Some((map, group)), Some(pipeline)) = (self.targets.contact.as_ref().filter(|_| !full_air), &self.lens.contact) {
                drawn[Part::Contact as usize] = true;
                let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                    label: Some("contact"), color_attachments: &[Some(RenderPassColorAttachment {
                        view: map, resolve_target: None, ops: Operations {
                            load: LoadOp::Clear(Color::WHITE), store: StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None, timestamp_writes: timer.and_then(|t| t.pass(Part::Contact, true, true)), occlusion_query_set: None,
                });
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, group, &[]);
                pass.draw(0..3, 0..1);
            }
            if let (Some(_), Some(focus), Some(targets)) = (bokeh, &self.focus, &self.targets.focus) {
                focus.draw(&mut encoder, targets, |first, last| timer.and_then(|t| t.pass(Part::Focus, first, last)));
                drawn[Part::Focus as usize] = true;
            }
            if let (true, Some(_), Some(meter), Some(source)) = (adapt_exposure, &fx.auto_exposure, &self.meter, &self.targets.meter) {
                meter.draw(&mut encoder, source, self.size, timer.and_then(|t| t.compute(Part::Exposure, true, true)));
                drawn[Part::Exposure as usize] = true;
            }
            {
                drawn[Part::Photo as usize] = true;
                let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                    label: Some("photo"), color_attachments: &[Some(RenderPassColorAttachment {
                        view: output, resolve_target: None, ops: Operations {
                            load: LoadOp::Clear(Color::BLACK), store: StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None, timestamp_writes: timer.and_then(|t| t.pass(Part::Photo, true, true)), occlusion_query_set: None,
                });
                let (pipeline, group) = match (&self.lens.finish, &self.targets.finish) {
                    (Some((_, pipeline)), Some((_, group))) if finish != Finish::default() => (pipeline, group),
                    _ => (&self.lens.photo, &self.targets.group),
                };
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, group, &[]);
                pass.draw(0..3, 0..1);
            }
        }
        if let Some(shot) = capture { shot.copy(&mut encoder); }
        let timed = timer.zip(slot);
        if let Some((timer, slot)) = timed { timer.resolve(&mut encoder, slot, drawn); }
        self.queue.submit(Some(encoder.finish()));
        self.frames += 1;
        self.ranges = ranges;
        if let Some((timer, slot)) = timed { timer.read(slot, self.frames, drawn); }
        if shelter.is_some() { self.sheltered = shelter; }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_world_with_retroreflective_surfaces_is_valid() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        for (depth, sky) in [Depth::Forward, Depth::Reversed].into_iter().flat_map(|d| [(d, false), (d, true)]) {
            let source = world_source(depth, sky);
            let module = naga::front::wgsl::parse_str(&source).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&source)));
            Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
            for name in ["vsActor", "vsActorModel", "vsActorLeaves", "vsActorBlades"] {
                assert_eq!(module.entry_points.iter().any(|e| e.name == name), depth == Depth::Reversed);
            }
        }
    }

    #[test]
    fn multisampled_depth_is_readable_in_the_lens_pass() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        for (source, samples) in [source::LENS, source::PLAIN, source::PROBED, source::FOCUS].into_iter().flat_map(|s| [(s, 1), (s, 4)]) {
            for source in Depth::variants(depth_shader(source, samples)) {
                assert_eq!(source.contains("texture_depth_multisampled_2d"), samples == 4);
                let module = naga::front::wgsl::parse_str(&source).unwrap();
                Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
            }
        }
    }

    #[test]
    fn shaders_that_extend_the_world_never_share_a_binding() {
        let sources = [WORLD, include_str!("gi_trace.wgsl"), include_str!("volumetrics.wgsl"), include_str!("clouds.wgsl"),
            include_str!("decals.wgsl"), include_str!("particles.wgsl"), include_str!("foliage.wgsl"), include_str!("canopy.wgsl"),
            include_str!("city.wgsl"), include_str!("glass.wgsl"), include_str!("atlas.wgsl")];
        let mut used = std::collections::BTreeSet::new();
        for line in sources.iter().flat_map(|s| s.lines()) {
            let Some(rest) = line.trim_start().strip_prefix("@group(0) @binding(") else { continue };
            assert!(used.insert(rest.split(')').next().unwrap().parse::<u32>().unwrap()), "{line}");
        }
        assert!((0..20).chain(22..40).chain(42..44).chain(60..71).eq(used));
    }

    /// WGSL requires parentheses when mixing shifts with other bitwise operators.
    fn mixes_bits(source: &str) -> Option<usize> {
        let mut open = vec![(' ', false)];
        for (number, line) in source.lines().enumerate() {
            let text: Vec<char> = line.split("//").next().unwrap().chars().chain([' ', ' ']).collect();
            let mut i = 0;
            while i + 2 < text.len() {
                let (c, next) = (text[i], text[i + 1]);
                let last = open.last_mut().unwrap();
                match c {
                    '(' | '[' => open.push((' ', false)),
                    ')' | ']' => { open.pop(); }
                    ',' | ';' | '{' | '}' => *last = (' ', false),
                    '&' | '|' if next == c => { *last = (' ', false); i += 1; }
                    '&' | '|' | '^' if next == '=' => *last = (' ', false),
                    '<' | '>' if next == c && (c == '<' || text[i + 2] == ' ') => {
                        if last.0 != ' ' { return Some(number + 1); }
                        last.1 = true;
                        i += 1;
                    }
                    '&' | '|' | '^' if next == ' ' || i + 3 == text.len() => {
                        if last.1 || (last.0 != ' ' && last.0 != c) { return Some(number + 1); }
                        last.0 = c;
                    }
                    _ => {}
                }
                i += 1;
            }
        }
        None
    }

    #[test]
    fn operators_on_bits_have_the_parentheses_that_browsers_want() {
        assert_eq!(["a | b << 8u", "(a | b) << 8u", "a | (b << 8u)", "a & b | c", "a << 1u\n | b", "x |= a << 2u;", "a << 1u && b"].map(mixes_bits),
            [Some(1), None, None, Some(1), Some(2), None, None]);
        for (name, source) in [("world", WORLD), ("trace", include_str!("gi_trace.wgsl")), ("volumetrics", include_str!("volumetrics.wgsl")),
            ("clouds", include_str!("clouds.wgsl")), ("decals", include_str!("decals.wgsl")), ("particles", include_str!("particles.wgsl")),
            ("lens", source::LENS), ("focus", include_str!("focus.wgsl")), ("exposure", include_str!("exposure.wgsl")),
            ("indirect", source::PROBED), ("roots", include_str!("roots.wgsl")), ("bloom", include_str!("bloom.wgsl")),
            ("detail", include_str!("detail_bake.wgsl")), ("foliage", include_str!("foliage.wgsl")),
            ("canopy", include_str!("canopy.wgsl")), ("city", include_str!("city.wgsl")),
            ("air", include_str!("air/path.wgsl")), ("low", include_str!("air/clouds.wgsl")),
            ("noise", include_str!("optics/noise.wgsl")), ("resolve", include_str!("air/resolve.wgsl")),
            ("overlays", include_str!("air/overlay.wgsl")), ("capture", include_str!("capture.wgsl")),
            ("stills", include_str!("air/photo.wgsl"))] { assert_eq!(mixes_bits(source), None, "{name}"); }
    }

    #[test]
    fn a_view_without_light_keeps_only_the_surfaces() {
        let mut view: View = bytemuck::Zeroable::zeroed();
        bytemuck::cast_slice_mut::<View, f32>(std::slice::from_mut(&mut view)).fill(1.);
        let bare = view.unlit(Mat4::IDENTITY);
        assert!(bare.near_vp.iter().chain(&bare.spot_vp).chain(&bare.shelter_vp).chain(&bare.ground_vp).all(|v| *v == 0.));
        for field in [bare.ambient, bare.light_grid, bare.effects, bare.cutaway, bare.air, bare.near_sun, bare.spot_shadow,
            bare.shelter, bare.ground, bare.bokeh, bare.grade, bare.roots, bare.city, bare.street_grid,
            bare.city_map, bare.upward] { assert_eq!(field, [0.; 4]); }
        assert_eq!(bare.wall_light, [[0.; 4]; 2]);
        assert!(bytemuck::bytes_of(&bare.opening).iter().all(|b| *b == 0));
        assert_eq!((bare.direct, bare.display, bare.look), ([0., 0., 0., 1.], view.display, view.look));
    }

    #[test]
    fn the_exposure_shader_is_valid() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        let module = naga::front::wgsl::parse_str(include_str!("exposure.wgsl")).unwrap();
        Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
    }

    #[test]
    fn shader_uniform_sizes_match_the_uploaded_view() {
        use std::mem::offset_of;
        macro_rules! fields {
            ($($name:ident: $field:ident),+) => { [$( (stringify!($name), offset_of!(View, $field)) ),+] };
        }
        let mut expected = Vec::from(fields!(
            vp: vp, lightVP: light_vp, eye: eye, sun: sun, lens: lens, cutaway: cutaway, direct: direct, ambient: ambient,
            lightGrid: light_grid, weather: weather, photo: photo, effects: effects, display: display, extra: extra,
            look: look, volume: volume, air: air, nearVP: near_vp, spotVP: spot_vp, nearSun: near_sun, spotShadow: spot_shadow,
            shelterVP: shelter_vp, groundVP: ground_vp, ground: ground, shelter: shelter, bokeh: bokeh, grade: grade,
            roots: roots, wallLight: wall_light, veil: veil, disc: disc
        ));
        expected.extend(Opening::SHADER_FIELDS.map(|(name, offset)| (name, offset_of!(View, opening) + offset)));
        expected.extend(fields!(city: city, streetGrid: street_grid, cityMap: city_map, upward: upward));
        for source in [WORLD, source::LENS, source::PLAIN, source::PROBED] {
            let module = naga::front::wgsl::parse_str(source).unwrap();
            let (_, view) = module.global_variables.iter().find(|(_, v)| v.name.as_deref() == Some("view")).unwrap();
            assert_eq!(view.binding, Some(naga::ResourceBinding { group: 0, binding: 0 }));
            assert_eq!(view.space, naga::AddressSpace::Uniform);
            assert_eq!(module.types[view.ty].name.as_deref(), Some("View"));
            let mut layouts = naga::proc::Layouter::default();
            layouts.update(module.to_ctx()).unwrap();
            let layout = |name: &str, fields: &[(&str, usize)]| module.types.iter().find_map(|(_, ty)| {
                if ty.name.as_deref() != Some(name) { return None; }
                let naga::TypeInner::Struct { members, span } = &ty.inner else { return None };
                assert_eq!(members.len(), fields.len(), "{name}");
                for (member, &(field, offset)) in members.iter().zip(fields) {
                    assert_eq!(member.name.as_deref(), Some(field), "{name}");
                    assert_eq!(member.offset as usize, offset, "{name}.{field}");
                    let alignment = layouts[member.ty].alignment;
                    assert_eq!(alignment, naga::proc::Alignment::SIXTEEN, "{name}.{field}");
                    assert!(alignment.is_aligned(offset as u32), "{name}.{field}");
                }
                Some(*span)
            });
            let span = layout("View", &expected);
            assert_eq!(span, Some(std::mem::size_of::<View>() as u32));
            assert_eq!(layout("Weather", &Weather::SHADER_FIELDS), Some(size_of::<Weather>() as u32));
        }
    }

    #[test]
    fn cutaway_path_has_bounded_length_and_a_positive_optional_width() {
        let frame: Frame = serde_json::from_str(include_str!("../fixtures/frame.json")).unwrap();
        let mut c = frame.camera;
        let both = crate::Cutaway { center: [1., 0., 2.], radius: 3., path: Some(vec![[4., 1., 1.]; 8]), path_radius: Some(4.) };
        c.cutaway = Some(both.clone());
        assert_eq!(cutaway(&c).unwrap(), [1., 0., 2., 3.]);
        for path in [None, Some(vec![]), Some(vec![[0.; 3]; 9]), Some(vec![[0., f32::NAN, 1.]])] {
            c.cutaway = Some(crate::Cutaway { path, ..both.clone() });
            assert!(cutaway(&c).is_err());
        }
        for radius in [0., -1., f32::INFINITY, f32::NAN] {
            c.cutaway = Some(crate::Cutaway { path_radius: Some(radius), ..both.clone() });
            assert!(cutaway(&c).is_err());
        }
    }

    #[test]
    fn cutaway_is_opt_in_and_requires_a_finite_positive_radius() {
        let frame: Frame = serde_json::from_str(include_str!("../fixtures/frame.json")).unwrap();
        let mut c = frame.camera;
        assert_eq!(cutaway(&c).unwrap(), [0.; 4]);
        assert!(serde_json::to_value(&c).unwrap().get("cutaway").is_none());
        c.cutaway = Some(crate::Cutaway { center: [1., -2., 3.], radius: 2., path: None, path_radius: None });
        assert_eq!(cutaway(&c).unwrap(), [1., -2., 3., 2.]);
        for radius in [0., -1., f32::INFINITY, f32::NAN] {
            c.cutaway.as_mut().unwrap().radius = radius;
            assert_eq!(cutaway(&c).unwrap_err(), "invalid camera cutaway");
        }
        c.cutaway = Some(crate::Cutaway { center: [0., 0., f32::NAN], radius: 1., path: None, path_radius: None });
        assert_eq!(cutaway(&c).unwrap_err(), "invalid camera cutaway");
    }
}
