//! Ordered atmospheric composition. Only the volume profile allocates the
//! half-size history, the froxel grid and the multisample edge resolve.
use super::{attachment, capture, terrain, Engine, Optics, Part, Targets, Timer, View, HDR, PARTS, WORLD};
use crate::{Medium, Result};
use std::cell::RefCell;
use wgpu::*;

mod history;
mod overlays;
use history::{Flight, History, Update};

const FOG: Extent3d = Extent3d { width: 160, height: 90, depth_or_array_layers: 48 };
const SIDE: u32 = terrain::SIDE as u32;

fn half(size: Extent3d) -> Extent3d {
    Extent3d { width: size.width.div_ceil(2), height: size.height.div_ceil(2), ..size }
}

fn pixels(size: Extent3d) -> u64 {
    u64::from(size.width) * u64::from(size.height) * u64::from(size.depth_or_array_layers)
}

fn source(samples: u32, still: bool) -> String {
    let code = [
        WORLD,
        include_str!("../optics/volume.wgsl"),
        include_str!("../air/path.wgsl"),
        include_str!("../air/clouds.wgsl"),
        include_str!("../air/resolve.wgsl"),
        include_str!("../air/photo.wgsl"),
        include_str!("../particles.wgsl"),
        include_str!("../air/overlay.wgsl"),
    ]
    .join("\n");
    let code =
        if still { code.replace("return volumePath(uv,ray,d,false);", "return photoOverlay(clip);") } else { code };
    if samples == 1 {
        return code;
    }
    code.replace("hitDepth: texture_depth_2d", "hitDepth: texture_depth_multisampled_2d")
        .replace("const SAMPLES = 1;", "const SAMPLES = 4;")
}

fn read(binding: u32, view: &TextureView) -> BindGroupEntry<'_> {
    BindGroupEntry { binding, resource: BindingResource::TextureView(view) }
}

fn sampler(binding: u32, value: &Sampler) -> BindGroupEntry<'_> {
    BindGroupEntry { binding, resource: BindingResource::Sampler(value) }
}

fn buffer(binding: u32, value: &Buffer) -> BindGroupEntry<'_> {
    BindGroupEntry { binding, resource: value.as_entire_binding() }
}

struct Program<P> {
    name: &'static str,
    uses: &'static [u32],
    pipeline: P,
    layout: BindGroupLayout,
    groups: [Option<BindGroup>; 2],
}

impl<P> Program<P> {
    fn bind(&mut self, device: &Device, entries: &[BindGroupEntry], slot: usize) {
        if self.groups[slot].is_none() {
            self.groups[slot] = Some(self.group(device, entries));
        }
    }

    fn group(&self, device: &Device, entries: &[BindGroupEntry]) -> BindGroup {
        let entries: Vec<_> = entries.iter().filter(|e| self.uses.contains(&e.binding)).cloned().collect();
        debug_assert_eq!(entries.len(), self.uses.len(), "{}", self.name);
        device.create_bind_group(&BindGroupDescriptor {
            label: Some(self.name),
            layout: &self.layout,
            entries: &entries,
        })
    }
}

struct Timing<'a> {
    timer: Option<&'a Timer>,
    drawn: &'a mut [bool; PARTS],
}

impl Program<ComputePipeline> {
    fn compute(device: &Device, module: &ShaderModule, name: &'static str, uses: &'static [u32]) -> Self {
        let pipeline = device.create_compute_pipeline(&ComputePipelineDescriptor {
            label: Some(name),
            layout: None,
            module,
            entry_point: Some(name),
            compilation_options: Default::default(),
            cache: None,
        });
        Self { name, uses, layout: pipeline.get_bind_group_layout(0), pipeline, groups: [None, None] }
    }

    fn dispatch(&self, encoder: &mut CommandEncoder, slot: usize, work: [u32; 2], part: Part, timing: &mut Timing) {
        let mut pass = encoder.begin_compute_pass(&ComputePassDescriptor {
            label: Some(self.name),
            timestamp_writes: timing.timer.and_then(|t| t.compute(part, true, true)),
        });
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, self.groups[slot].as_ref().unwrap(), &[]);
        pass.dispatch_workgroups(work[0], work[1], 1);
        timing.drawn[part as usize] = true;
    }
}

impl Program<RenderPipeline> {
    fn render(
        device: &Device,
        module: &ShaderModule,
        name: &'static str,
        uses: &'static [u32],
        format: TextureFormat,
    ) -> Self {
        let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some(name),
            layout: None,
            vertex: VertexState {
                module,
                entry_point: Some("horizon"),
                buffers: &[],
                compilation_options: Default::default(),
            },
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            fragment: Some(FragmentState {
                module,
                entry_point: Some(name),
                compilation_options: Default::default(),
                targets: &[Some(format.into())],
            }),
            multiview: None,
            cache: None,
        });
        Self { name, uses, layout: pipeline.get_bind_group_layout(0), pipeline, groups: [None, None] }
    }

    fn draw(&self, encoder: &mut CommandEncoder, slot: usize, view: &TextureView, part: Part, timing: &mut Timing) {
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some(self.name),
            color_attachments: &[Some(RenderPassColorAttachment {
                view,
                resolve_target: None,
                ops: Operations { load: LoadOp::Clear(Color::TRANSPARENT), store: StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: timing.timer.and_then(|t| t.pass(part, true, true)),
            occlusion_query_set: None,
        });
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, self.groups[slot].as_ref().unwrap(), &[]);
        pass.draw(0..3, 0..1);
        timing.drawn[part as usize] = true;
    }
}

/// Compact checkerboard outputs occupy half the width of one complete history.
struct Volume {
    blocks: TextureView,
    fog: TextureView,
    trace: [TextureView; 2],
    history: [[TextureView; 2]; 2],
    classify: Program<RenderPipeline>,
    integrate: Program<ComputePipeline>,
    march: Program<ComputePipeline>,
    first: Program<ComputePipeline>,
    reconstruct: Program<ComputePipeline>,
}

impl Volume {
    fn new(device: &Device, module: &ShaderModule, size: Extent3d) -> Self {
        let storage = |label, size: Extent3d| {
            let dimension = if size.depth_or_array_layers == 1 { TextureDimension::D2 } else { TextureDimension::D3 };
            device
                .create_texture(&TextureDescriptor {
                    label: Some(label),
                    size,
                    dimension,
                    format: HDR,
                    sample_count: 1,
                    mip_level_count: 1,
                    usage: TextureUsages::STORAGE_BINDING | TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
                .create_view(&Default::default())
        };
        let half = half(size);
        let packed = Extent3d { width: half.width.div_ceil(2), ..half };
        let compute = |name, uses| Program::compute(device, module, name, uses);
        let march = compute("traceLow", &[4, 38, 40, 41, 42, 43, 44, 45, 48, 50, 58, 59]);
        let first = Program {
            name: march.name,
            uses: march.uses,
            pipeline: march.pipeline.clone(),
            layout: march.layout.clone(),
            groups: [None, None],
        };
        Self {
            blocks: attachment(device, half, TextureFormat::Rg16Float, 1),
            fog: storage("local air", FOG),
            trace: std::array::from_fn(|_| storage("checkerboard cloud", packed)),
            history: std::array::from_fn(|_| std::array::from_fn(|_| storage("cloud history", half))),
            classify: Program::render(device, module, "classifyHits", &[0, 38, 48, 49], TextureFormat::Rg16Float),
            integrate: compute("integrateFog", &[0, 1, 2, 4, 7, 8, 9, 10, 12, 38, 39, 44, 47, 48, 51, 52]),
            reconstruct: compute("reconstructLow", &[4, 38, 40, 41, 42, 43, 44, 45, 48, 50, 54, 55, 56, 57, 58, 59]),
            march,
            first,
        }
    }

    fn bind<'a>(&'a mut self, device: &Device, base: &mut Vec<BindGroupEntry<'a>>, index: usize) {
        base.extend([
            read(50, &self.blocks),
            read(52, &self.fog),
            read(53, &self.fog),
            read(54, &self.trace[0]),
            read(55, &self.trace[1]),
        ]);
        self.classify.bind(device, base, 0);
        self.integrate.bind(device, base, 0);
        let mark = base.len();
        base.extend([read(58, &self.trace[0]), read(59, &self.trace[1])]);
        self.march.bind(device, base, 0);
        base.truncate(mark);
        let prev = &self.history[index ^ 1];
        let now = &self.history[index];
        base.extend([read(56, &prev[0]), read(57, &prev[1]), read(58, &now[0]), read(59, &now[1])]);
        self.first.bind(device, base, index);
        self.reconstruct.bind(device, base, index);
        base.truncate(mark);
        base.extend([read(56, &now[0]), read(57, &now[1])]);
    }

    fn draw(&self, encoder: &mut CommandEncoder, size: Extent3d, index: usize, update: Update, timing: &mut Timing) {
        if update != Update::None {
            self.classify.draw(encoder, 0, &self.blocks, Part::WeatherDepth, timing);
        }
        self.integrate.dispatch(encoder, 0, [FOG.width.div_ceil(8), FOG.height.div_ceil(4)], Part::FogGrid, timing);
        let size = half(size);
        let all = [size.width.div_ceil(8), size.height.div_ceil(8)];
        match update {
            Update::All => self.first.dispatch(encoder, index, all, Part::Clouds, timing),
            Update::Alternate => {
                self.march.dispatch(encoder, 0, [size.width.div_ceil(16), all[1]], Part::Clouds, timing);
                self.reconstruct.dispatch(encoder, index, all, Part::CloudHistory, timing);
            }
            Update::None => {}
        }
    }
}

#[derive(Default)]
struct Reflected {
    groups: [Option<BindGroup>; 2],
    wire: Option<Program<RenderPipeline>>,
}

pub(super) struct WeatherView {
    reflected: RefCell<Reflected>,
    size: Extent3d,
    flight: Buffer,
    clamp: Sampler,
    comparison: Sampler,
    terrain: Texture,
    ground: TextureView,
    history: History,
    volume: Option<Volume>,
    resolve: Program<RenderPipeline>,
    overlays: overlays::Overlays,
}

impl WeatherView {
    fn new(device: &Device, size: Extent3d, samples: u32, still: bool) -> Self {
        let module = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("weather view"),
            source: ShaderSource::Wgsl(source(samples, still).into()),
        });
        let terrain = device.create_texture(&TextureDescriptor {
            label: Some("bare earth"),
            size: Extent3d { width: SIDE, height: SIDE, depth_or_array_layers: 1 },
            dimension: TextureDimension::D2,
            format: HDR,
            mip_level_count: 1,
            sample_count: 1,
            usage: TextureUsages::COPY_DST | TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        });
        let resolve = |name, uses| Program::render(device, &module, name, uses, HDR);
        let make_sampler = |compare| {
            device.create_sampler(&SamplerDescriptor {
                compare,
                min_filter: FilterMode::Linear,
                mag_filter: FilterMode::Linear,
                ..Default::default()
            })
        };
        Self {
            size,
            flight: device.create_buffer(&BufferDescriptor {
                label: Some("weather camera"),
                size: size_of::<Flight>() as u64,
                usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
                mapped_at_creation: false,
            }),
            clamp: make_sampler(None),
            comparison: make_sampler(Some(CompareFunction::LessEqual)),
            ground: terrain.create_view(&Default::default()),
            terrain,
            history: History::default(),
            volume: (!still).then(|| Volume::new(device, &module, size)),
            resolve: if still {
                resolve(
                    "resolvePhoto",
                    &[0, 1, 2, 4, 7, 8, 9, 10, 12, 38, 39, 40, 41, 42, 43, 44, 45, 46, 48, 49, 51, 68],
                )
            } else if samples == 1 {
                resolve("resolveOne", &[0, 4, 38, 39, 42, 43, 44, 46, 47, 48, 49, 50, 53, 56, 57, 68])
            } else {
                resolve("resolveFour", &[0, 4, 38, 39, 42, 43, 44, 46, 47, 48, 49, 50, 53, 56, 57, 68, 69])
            },
            reflected: RefCell::default(),
            overlays: overlays::Overlays::new(module, still),
        }
    }

    pub fn unbind(&mut self) {
        self.overlays.unbind();
        let reflected = self.reflected.get_mut();
        reflected.groups = [None, None];
        if let Some(wire) = &mut reflected.wire {
            wire.groups = [None, None];
        }
        self.resolve.groups = [None, None];
        if let Some(v) = &mut self.volume {
            v.integrate.groups = [None, None];
            v.classify.groups = [None, None];
        }
    }

    // Flight is shared with the main view. Its queue write in draw() precedes
    // this command buffer's submission. Only the camera and viewport differ.
    pub fn reflect<'a>(
        &self,
        e: &Engine,
        encoder: &mut CommandEncoder,
        mirror: &super::Mirror,
        wires: impl Iterator<Item = (&'a super::Streams, u32)>,
        times: Option<RenderPassTimestampWrites>,
    ) {
        let i = mirror.index;
        let mut wires = wires.peekable();
        let has_wires = wires.peek().is_some();
        let mut cache = self.reflected.borrow_mut();
        if cache.groups[i].is_none() || (has_wires && cache.wire.as_ref().is_none_or(|w| w.groups[i].is_none())) {
            let shadows = e.shadows.maps();
            let mut entries: Vec<_> = e
                .optics
                .entries()
                .into_iter()
                .chain([
                    buffer(0, &mirror.camera),
                    read(1, shadows[0]),
                    sampler(2, &self.comparison),
                    sampler(4, &self.clamp),
                    buffer(7, &e.light_data),
                    buffer(8, &e.light_cells),
                    read(9, shadows[1]),
                    read(10, shadows[2]),
                    buffer(48, &self.flight),
                    read(49, &mirror.depth),
                    read(51, &self.ground),
                    read(68, mirror.scratch.as_ref().unwrap()),
                ])
                .collect();
            cache.groups[i].get_or_insert_with(|| self.resolve.group(&e.device, &entries));
            if has_wires {
                entries.extend(e.gi.probes.entries());
                let wire = cache.wire.get_or_insert_with(|| self.overlays.photo_wire(&e.device));
                wire.bind(&e.device, &entries, i);
            }
        }
        let timestamp_writes = times
            .filter(|t| t.end_of_pass_write_index.is_some())
            .map(|t| RenderPassTimestampWrites { beginning_of_pass_write_index: None, ..t });
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("reflected atmosphere"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: &mirror.color,
                resolve_target: None,
                ops: Operations { load: LoadOp::Clear(Color::TRANSPARENT), store: StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes,
            occlusion_query_set: None,
        });
        pass.set_pipeline(&self.resolve.pipeline);
        pass.set_bind_group(0, cache.groups[i].as_ref().unwrap(), &[]);
        pass.draw(0..3, 0..1);
        if has_wires {
            let wire = cache.wire.as_ref().unwrap();
            pass.set_pipeline(&wire.pipeline);
            pass.set_bind_group(0, wire.groups[i].as_ref().unwrap(), &[]);
            for (streams, count) in wires {
                streams.bind(&mut pass, false);
                pass.draw(0..count, 0..1);
            }
        }
    }

    pub fn reset(&mut self) {
        self.history = History::default();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn draw<'a>(
        &mut self,
        device: &Device,
        queue: &Queue,
        encoder: &mut CommandEncoder,
        targets: &Targets,
        optics: &Optics,
        camera: &Buffer,
        shadows: [&TextureView; 4],
        lights: &Buffer,
        cells: &Buffer,
        view: &View,
        medium: &Medium,
        shot: Option<&capture::Shot>,
        timer: Option<&Timer>,
        drawn: &mut [bool; PARTS],
        probes: &super::Probes,
        particles: Option<(&Buffer, u32)>,
        wires: impl Iterator<Item = (&'a super::Streams, u32)>,
    ) {
        let (flight, update) = self.history.plan(self.size, view, medium, shot);
        queue.write_buffer(&self.flight, 0, bytemuck::bytes_of(&flight));
        let index = self.history.read;
        let mut wires = wires.peekable();
        let layers = [wires.peek().is_some(), particles.is_some(), view.weather.falls()];
        if self.resolve.groups[index].is_none() || !self.overlays.ready(layers, index) {
            let mut entries: Vec<_> = optics
                .entries()
                .into_iter()
                .chain([
                    buffer(0, camera),
                    read(1, shadows[0]),
                    sampler(2, &self.comparison),
                    sampler(4, &self.clamp),
                    buffer(7, lights),
                    buffer(8, cells),
                    read(9, shadows[1]),
                    read(10, shadows[2]),
                    read(11, shadows[3]),
                    buffer(48, &self.flight),
                    read(49, &targets.depth),
                    read(51, &self.ground),
                    read(68, targets.lit()),
                ])
                .collect();
            if let Some(image) = &targets.multisampled {
                entries.push(read(69, image));
            }
            if let Some(v) = &mut self.volume {
                v.bind(device, &mut entries, index);
            }
            self.resolve.bind(device, &entries, index);
            entries.extend(probes.entries());
            self.overlays.bind(device, &entries, index, layers);
        }
        let mut timing = Timing { timer, drawn };
        if let Some(v) = &self.volume {
            v.draw(encoder, self.size, index, update, &mut timing);
        }
        self.resolve.draw(encoder, index, targets.color(), Part::WeatherResolve, &mut timing);
        if layers.iter().any(|&active| active) {
            self.overlays.draw(
                encoder,
                index,
                targets.color(),
                wires,
                particles,
                view.weather.instances(),
                &mut timing,
            );
        }
    }
}

impl Engine {
    pub(super) fn prepare_weather(&mut self, quality: u32) {
        let changed = self.optics.quality != quality;
        if changed {
            self.targets.veil.unbind();
            self.weather = None;
            self.optics = Optics::new(&self.device, quality);
            self.gi.forget_optics();
            self.bind_world();
            if let (Some(i), Some(t)) = (&self.indirect, &mut self.targets.indirect) {
                i.rebind(
                    &self.device,
                    &self.camera,
                    &self.targets.hdr,
                    &self.targets.depth,
                    t,
                    &self.optics.entries()[4],
                );
            }
        }
        if quality >= 2 && self.weather.is_none() {
            self.weather = Some(WeatherView::new(&self.device, self.size, self.samples, quality == 3));
            self.targets.volumetrics = None;
            self.volumetrics = None;
            self.upload_terrain();
        } else if changed && quality == 1 {
            self.upload_terrain();
        }
        let targets = &mut self.targets;
        if targets.weathered.is_some() != (quality >= 2) {
            // The atmospheric input is the GI composition when present.
            // Reuse the now-dead hardware resolve. Without GI we still need
            // that image as input, so reserve a distinct destination.
            targets.weathered = (quality >= 2).then(|| {
                if targets.indirect.is_some() {
                    targets.hdr.clone()
                } else {
                    attachment(&self.device, self.size, HDR, 1)
                }
            });
            targets.bloom = None;
            targets.focus = None;
            targets.meter = None;
            targets.bind_lens(&self.device, &self.lens, &self.camera);
        }
    }

    fn upload_terrain(&mut self) {
        if let Some(v) = &mut self.weather {
            self.terrain.upload(&self.queue, &v.terrain, 0);
            v.reset();
        } else if let Some((texture, layer)) = self.optics.fast_terrain() {
            self.terrain.upload(&self.queue, texture, layer);
        }
    }

    #[cfg_attr(not(any(target_arch = "wasm32", test)), allow(dead_code))]
    pub(crate) fn set_weather_terrain(
        &mut self,
        transform: &[f32],
        heights: &[f32],
        moisture: &[f32],
        valid: &[u8],
    ) -> Result<()> {
        self.terrain = if transform.is_empty() && heights.is_empty() && moisture.is_empty() && valid.is_empty() {
            terrain::Terrain::default()
        } else {
            terrain::Terrain::new(
                transform.try_into().map_err(|_| "invalid bare-earth transform")?,
                heights,
                moisture,
                valid,
            )?
        };
        self.upload_terrain();
        Ok(())
    }

    /// Texture and buffer payloads. Allocator padding, native driver caches
    /// and presentation are intentionally outside this accounting.
    #[cfg_attr(not(any(target_arch = "wasm32", test)), allow(dead_code))]
    pub(crate) fn weather_memory(&self) -> [u64; 10] {
        let fast = u64::from(self.optics.quality == 1) * 256 * 256 * 4;
        let full = u64::from(self.weather.is_some());
        let volume = u64::from(self.weather.as_ref().is_some_and(|v| v.volume.is_some()));
        let half = half(self.size);
        let packed = Extent3d { width: half.width.div_ceil(2), ..half };
        let mut out = [
            self.optics.bytes - fast,
            fast + full * u64::from(SIDE * SIDE) * 8,
            volume * pixels(FOG) * 8,
            volume * pixels(half) * 4,
            volume * pixels(packed) * 16,
            volume * pixels(half) * 32,
            u64::from(self.targets.weathered.is_some() && self.targets.indirect.is_none()) * pixels(self.size) * 8,
            full * size_of::<Flight>() as u64,
            0,
            volume * pixels(half) * 16,
        ];
        out[8] = out[..8].iter().sum();
        out
    }

    #[cfg(any(target_arch = "wasm32", test))]
    pub(crate) fn weather_bytes(&self) -> u64 {
        self.weather_memory()[8]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use naga::valid::{Capabilities, ValidationFlags, Validator};

    #[test]
    fn all_weather_views_fit_portable_texture_limits() {
        for (samples, still) in [(1, false), (4, false), (1, true)] {
            let code = source(samples, still);
            let shader = naga::front::wgsl::parse_str(&code).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&code)));
            let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&shader).unwrap();
            let flight = shader.types.iter().find(|(_, t)| t.name.as_deref() == Some("Flight")).unwrap().1;
            let naga::TypeInner::Struct { span, .. } = flight.inner else { panic!("missing camera") };
            assert_eq!(span as usize, size_of::<Flight>());
            for (i, p) in shader.entry_points.iter().enumerate() {
                let sampled = shader
                    .global_variables
                    .iter()
                    .filter(|(id, v)| {
                        !info.get_entry_point(i)[*id].is_empty()
                            && matches!(
                                shader.types[v.ty].inner,
                                naga::TypeInner::Image {
                                    class: naga::ImageClass::Sampled { .. } | naga::ImageClass::Depth { .. },
                                    ..
                                }
                            )
                    })
                    .count();
                assert!(sampled <= 16, "{} uses {} images", p.name, sampled);
                if p.name.starts_with("resolve") {
                    assert!(sampled <= 13, "{}", p.name);
                }
            }
        }
    }
}
