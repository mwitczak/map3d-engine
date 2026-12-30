use crate::geometry::{Bounds, GpuVertex, Rare, instances::{Draw, Instances, Pose}};
use crate::{tiles::Passage, Result};
use glam::Vec3;
use std::{mem::size_of, ops::Range};
use wgpu::*;

const POSITION: usize = size_of::<crate::Point>();
const STRIDE: usize = size_of::<GpuVertex>();
const STYLE: usize = STRIDE - POSITION;
const PIECE: usize = 1 << 16;

fn plane<const FROM: usize, const WIDTH: usize>(out: &mut [u8], data: &[GpuVertex]) {
    for (dst, vertex) in out.chunks_exact_mut(WIDTH).zip(data) {
        dst.copy_from_slice(&bytemuck::bytes_of(vertex)[FROM..FROM + WIDTH]);
    }
}

pub(super) fn size(vertices: usize, poses: usize) -> u64 {
    (vertices * STRIDE + poses * size_of::<Pose>()).max(4) as u64
}

pub(super) fn capacity(bytes: u64, limit: u64) -> u64 {
    bytes.checked_next_power_of_two().map_or(limit, |size| size.min(limit))
}

pub(super) struct Streams {
    pub buffer: Buffer,
    vertices: usize,
    pub measured: bool,
}

impl Drop for Streams {
    fn drop(&mut self) {
        #[cfg(target_arch = "wasm32")]
        self.buffer.destroy();
    }
}

impl Streams {
    pub fn new(device: &Device, label: &'static str, vertices: usize, count: usize) -> Self {
        let mut streams = Self::reserve(device, label, size(vertices, count));
        streams.vertices = vertices;
        streams
    }

    pub fn reserve(device: &Device, label: &'static str, bytes: u64) -> Self {
        let buffer = device.create_buffer(&BufferDescriptor {
            label: Some(label), size: bytes, mapped_at_creation: false,
            usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
        });
        Self { buffer, vertices: 0, measured: true }
    }

    pub fn bind(&self, pass: &mut RenderPass, shadow: bool) {
        let attr = (self.vertices * POSITION) as u64;
        pass.set_vertex_buffer(0, self.buffer.slice(..attr));
        if !shadow {
            pass.set_vertex_buffer(1, self.buffer.slice(attr..(self.vertices * STRIDE) as u64));
        }
    }

    fn poses(&self) -> u64 { (self.vertices * STRIDE) as u64 }

    fn write_mesh(&self, queue: &Queue, start: usize, data: &[GpuVertex]) -> Result<()> {
        let attributes = self.vertices * POSITION;
        let write = |offset, width| {
            let size = BufferSize::new((data.len() * width) as u64).ok_or("empty vertex upload")?;
            queue.write_buffer_with(&self.buffer, offset as u64, size).ok_or("vertex upload failed")
        };
        if start == 0 && data.len() == self.vertices {
            let mut view = write(0, STRIDE)?;
            let (positions, styles) = view.split_at_mut(attributes);
            plane::<0, POSITION>(positions, data);
            plane::<POSITION, STYLE>(styles, data);
        } else {
            plane::<0, POSITION>(&mut *write(start * POSITION, POSITION)?, data);
            plane::<POSITION, STYLE>(&mut *write(attributes + start * STYLE, STYLE)?, data);
        }
        Ok(())
    }

    pub fn write(&mut self, queue: &Queue, vertices: &[GpuVertex], poses: &[Pose]) -> Result<()> {
        self.vertices = vertices.len();
        for (i, chunk) in vertices.chunks(PIECE).enumerate() {
            self.write_mesh(queue, i * PIECE, chunk)?;
        }
        if !poses.is_empty() {
            queue.write_buffer(&self.buffer, self.poses(), bytemuck::cast_slice(poses));
        }
        Ok(())
    }
}

pub(crate) struct VertexUpload {
    vertices: Vec<GpuVertex>,
    wires: Vec<GpuVertex>,
    poses: Vec<Pose>,
    offset: usize,
}

impl VertexUpload {
    pub(super) fn new(vertices: Vec<GpuVertex>, wires: Vec<GpuVertex>, instances: &mut Instances) -> Self {
        Self { vertices, wires, poses: std::mem::take(&mut instances.poses), offset: 0 }
    }

    pub fn write(&mut self, queue: &Queue, tile: &super::TileBuffer, sliced: bool) -> Result<bool> {
        let streams = &tile.streams;
        let count = self.vertices.len();
        let total = count + self.poses.len();
        if self.offset == 0 && !self.wires.is_empty() {
            if let Some((wires, _)) = &tile.wires {
                for (i, chunk) in self.wires.chunks(PIECE).enumerate() {
                    wires.write_mesh(queue, i * PIECE, chunk)?;
                }
            }
        }
        while self.offset < total {
            let end = if self.offset < count { count } else { total }.min(self.offset + PIECE);
            if self.offset < count {
                streams.write_mesh(queue, self.offset, &self.vertices[self.offset..end])?;
            } else {
                let i = self.offset - count;
                let at = streams.poses() + (i * size_of::<Pose>()) as u64;
                queue.write_buffer(&streams.buffer, at, bytemuck::cast_slice(&self.poses[i..end - count]));
            }
            self.offset = end;
            if sliced { break; }
        }
        Ok(self.offset == total)
    }
}

type Pipeline = (RenderPipeline, BindGroup);

#[derive(Clone, Copy)]
pub(super) struct Inputs<'a> {
    pub atlas: Option<&'a super::atlas::Pages>,
    pub camera: &'a Buffer,
    pub shadows: Option<[&'a TextureView; 4]>,
    pub mirrors: &'a TextureView,
    pub cards: &'a Buffer,
    pub grids: &'a Buffer,
    pub lights: &'a Buffer,
    pub light_cells: &'a Buffer,
    pub probes: &'a super::Probes,
    pub detail: &'a super::Detail,
    pub optics: &'a super::optics::Optics,
}

impl<'a> Inputs<'a> {
    fn mapped(self, kind: Kind, relative: bool) -> Option<&'a super::atlas::Pages> {
        if self.shadows.is_some() && !relative && matches!(kind, Kind::Mesh | Kind::Ground) { self.atlas } else { None }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Style {
    pub depth: super::Depth,
    pub samples: u32,
    pub indirect: bool,
    pub cutaway: bool,
    pub hollow: bool,
    pub rare: Rare,
}

#[derive(Clone)]
pub(super) struct Pipelines {
    actors: Option<Box<Self>>,
    relative: bool,
    mesh: Pipeline,
    ground: Option<Pipeline>,
    model: Pipeline,
    cutout: Option<Pipeline>,
    wire: Option<Pipeline>,
    blades: Option<Pipeline>,
    cover: f32,
    shadow: bool,
    style: Style,
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind { Mesh, Ground, Model, Cutout, Wire, Blades }

pub(super) enum Reads {
    All,
    Light,
    Ground,
}

impl Kind {
    fn reads(self) -> Reads {
        match self { Self::Cutout => Reads::Light, Self::Blades => Reads::Ground, _ => Reads::All }
    }

    pub fn constants(self, rare: Rare) -> [(&'static str, bool); 7] {
        let ground = self == Self::Ground;
        [("wallSurfaces", self == Self::Mesh), ("landSurfaces", matches!(self, Self::Ground | Self::Model)),
            ("plainWindows", matches!(self, Self::Mesh | Self::Model)), ("barkSurfaces", ground && rare.logs || self == Self::Model && rare.bark),
            ("blendSurfaces", ground), ("rockBlends", ground && rare.rock), ("mixedWeather", ground && rare.weather)]
    }
}

pub(super) fn model_layouts() -> [VertexBufferLayout<'static>; 2] {
    let pos = VertexBufferLayout {
        array_stride: POSITION as u64, step_mode: VertexStepMode::Vertex,
        attributes: &const { vertex_attr_array![0 => Float32x3] },
    };
    let attr = VertexBufferLayout {
        array_stride: STYLE as u64, step_mode: VertexStepMode::Vertex,
        attributes: &const { vertex_attr_array![1 => Snorm16x2, 2 => Unorm8x4, 3 => Unorm16x2, 4 => Uint8x4] },
    };
    [pos, attr]
}

fn layouts(shadow: bool, kind: Kind) -> Vec<VertexBufferLayout<'static>> {
    let [pos, attr] = model_layouts();
    let pose = VertexBufferLayout {
        array_stride: size_of::<Pose>() as u64, step_mode: VertexStepMode::Instance,
        attributes: &const { vertex_attr_array![5 => Float32x3, 6 => Float32x3, 7 => Float32x4, 8 => Uint16x4] },
    };
    let mut layouts = vec![pos];
    if !shadow || kind == Kind::Cutout { layouts.push(attr); }
    if matches!(kind, Kind::Model | Kind::Cutout | Kind::Blades) { layouts.push(pose); }
    layouts
}

impl Pipelines {
    pub fn new(device: &Device, shader: &ShaderModule, inputs: Inputs, style: Style) -> Self {
        let mut set = Self::build(device, shader, inputs, style, false);
        if style.depth == super::Depth::Reversed && !style.cutaway && !set.shadow {
            set.actors = Some(Box::new(Self::build(device, shader, inputs, style, true)));
        }
        set
    }

    fn build(device: &Device, shader: &ShaderModule, inputs: Inputs, style: Style, relative: bool) -> Self {
        let create = |kind| Self::create(device, shader, inputs, style, kind, relative);
        let shadow = inputs.shadows.is_none();
        Self { mesh: create(Kind::Mesh), ground: (!shadow).then(|| create(Kind::Ground)), model: create(Kind::Model),
            cutout: None, wire: None, blades: None, cover: 0., shadow, style, actors: None, relative }
    }

    pub fn moving(&self) -> &Self { self.actors.as_deref().unwrap_or(self) }

    pub fn set_cover(&mut self, cover: f32) {
        self.cover = cover;
        if let Some(actors) = &mut self.actors { actors.cover = cover; }
    }

    pub fn custom(create: impl Fn(&'static str, &[VertexBufferLayout]) -> Pipeline) -> Self {
        Self {
            mesh: create("vs", &layouts(false, Kind::Mesh)), ground: None, model: create("vsModel", &layouts(false, Kind::Model)),
            cutout: None, wire: None, blades: None, cover: 0., shadow: false, actors: None, relative: false,
            style: Style { samples: 1, depth: super::Depth::Forward, indirect: false, cutaway: false, hollow: false, rare: Rare { bark: true, logs: true, rock: true, weather: true, sky: false, atlas: false } },
        }
    }

    pub fn with_groups(&self, group: impl Fn(&RenderPipeline) -> BindGroup) -> Self {
        let copy = |(pipeline, _): &Pipeline| (pipeline.clone(), group(pipeline));
        Self { mesh: copy(&self.mesh), ground: self.ground.as_ref().map(copy), model: copy(&self.model), cutout: None, wire: None,
            blades: None, cover: 0., shadow: self.shadow, style: self.style, actors: None, relative: false }
    }

    pub fn support_cutouts(&mut self, device: &Device, shader: &ShaderModule, inputs: Inputs) {
        if self.cutout.is_none() {
            self.cutout = Some(Self::create(device, shader, inputs, self.style, Kind::Cutout, self.relative));
            if let Some(actors) = &mut self.actors { actors.support_cutouts(device, shader, inputs); }
        }
    }

    pub fn support_wires(&mut self, device: &Device, shader: &ShaderModule, inputs: Inputs) {
        if self.wire.is_none() && !self.shadow {
            self.wire = Some(Self::create(device, shader, inputs, self.style, Kind::Wire, false));
        }
    }

    pub fn support_blades(&mut self, device: &Device, shader: &ShaderModule, inputs: Inputs) {
        if self.blades.is_none() {
            self.blades = Some(Self::create(device, shader, inputs, self.style, Kind::Blades, self.relative));
            if let Some(actors) = &mut self.actors { actors.support_blades(device, shader, inputs); }
        }
    }

    pub fn support_rare(&mut self, device: &Device, shader: &ShaderModule, inputs: Inputs, rare: Rare) {
        let rare = self.style.rare.for_scene(rare);
        if self.style.rare == rare || self.shadow { return; }
        let bark = rare.bark != self.style.rare.bark;
        let sky = rare.sky != self.style.rare.sky;
        let mapped = !self.relative && rare.atlas != self.style.rare.atlas;
        let land = mapped || Rare { bark, atlas: false, ..rare } != Rare { bark, atlas: false, ..self.style.rare };
        self.style.rare = rare;
        if sky || mapped { self.mesh = Self::create(device, shader, inputs, self.style, Kind::Mesh, self.relative); }
        if land { self.ground = Some(Self::create(device, shader, inputs, self.style, Kind::Ground, self.relative)); }
        if bark || sky { self.model = Self::create(device, shader, inputs, self.style, Kind::Model, self.relative); }
        if let Some(actors) = &mut self.actors { actors.support_rare(device, shader, inputs, rare); }
    }

    pub fn without_cutouts(self) -> Self { Self { cutout: None, ..self } }

    pub fn has_cutouts(&self) -> bool { self.cutout.is_some() }

    pub fn has_blades(&self) -> bool { self.blades.is_some() }

    pub fn has_wires(&self) -> bool { self.wire.is_some() }

    pub fn rare(&self) -> Rare { self.style.rare }

    pub fn bind(&mut self, device: &Device, inputs: Inputs) {
        if let Some(actors) = &mut self.actors { actors.bind(device, inputs); }
        for ((pipeline, group), kind) in [(&mut self.mesh, Kind::Mesh), (&mut self.model, Kind::Model)].into_iter()
            .chain(self.ground.as_mut().map(|p| (p, Kind::Ground)))
            .chain(self.cutout.as_mut().map(|p| (p, Kind::Cutout)))
            .chain(self.wire.as_mut().map(|p| (p, Kind::Wire)))
            .chain(self.blades.as_mut().map(|p| (p, Kind::Blades))) {
            *group = Self::group(device, pipeline, inputs, kind, self.relative);
        }
    }

    pub fn twin(&self, device: &Device, camera: &Buffer, cards: &Buffer) -> Self {
        let copy = |(pipeline, _): &Pipeline, kind| (pipeline.clone(), Self::caster_group(device, pipeline, camera, cards, kind));
        Self {
            mesh: copy(&self.mesh, Kind::Mesh), ground: None, model: copy(&self.model, Kind::Model),
            actors: None, relative: false,
            cutout: self.cutout.as_ref().map(|p| copy(p, Kind::Cutout)), wire: None, blades: None, cover: 0., shadow: self.shadow, style: self.style,
        }
    }

    fn cards(cards: &Buffer, kind: Kind) -> Option<BindGroupEntry<'_>> {
        (kind == Kind::Cutout).then_some(BindGroupEntry { binding: 5, resource: cards.as_entire_binding() })
    }

    fn caster_group(device: &Device, pipeline: &RenderPipeline, camera: &Buffer, cards: &Buffer, kind: Kind) -> BindGroup {
        device.create_bind_group(&BindGroupDescriptor {
            label: None, layout: &pipeline.get_bind_group_layout(0),
            entries: &[BindGroupEntry { binding: 0, resource: camera.as_entire_binding() }].into_iter()
                .chain(Self::cards(cards, kind)).collect::<Vec<_>>(),
        })
    }

    fn group(device: &Device, pipeline: &RenderPipeline, inputs: Inputs, kind: Kind, relative: bool) -> BindGroup {
        let atlas = inputs.mapped(kind, relative).map(|p| p.entries());
        let cards = Self::cards(inputs.cards, kind);
        let extra = atlas.as_ref().map_or(cards.as_slice(), |entries| entries.as_slice());
        match inputs.shadows {
            Some(maps) => super::world_group(
                device, pipeline, inputs.camera, maps, inputs.mirrors, inputs.grids,
                inputs.lights, inputs.light_cells, inputs.probes, inputs.detail, inputs.optics, extra, kind.reads(),
            ),
            None => Self::caster_group(device, pipeline, inputs.camera, inputs.cards, kind),
        }
    }

    fn stages(shadow: bool, style: Style, kind: Kind) -> (&'static str, Option<&'static str>) {
        let entry = match (shadow, kind) {
            (true, Kind::Mesh | Kind::Ground | Kind::Wire | Kind::Blades) => "shadow", (true, Kind::Model) => "shadowModel",
            (true, Kind::Cutout) => "shadowLeaves", (false, Kind::Mesh | Kind::Ground) => "vs",
            (false, Kind::Model) => "vsModel", (false, Kind::Cutout) => "vsLeaves",
            (false, Kind::Wire) => "vsWire", (false, Kind::Blades) => "vsBlades",
        };
        let fragment = match (kind, style.indirect, style.cutaway) {
            (Kind::Cutout, ..) if shadow => Some("leafShadow"),
            _ if shadow => None,
            (Kind::Cutout, false, _) => Some(if style.samples > 1 { "shadeSoftLeaves" } else { "shadeLeaves" }),
            (Kind::Cutout, true, _) => Some(if style.samples > 1 { "shadeSplitSoftLeaves" } else { "shadeSplitLeaves" }),
            (Kind::Wire, false, false) => Some("shadeWire"), (Kind::Wire, false, true) => Some("shadeWireCut"),
            (Kind::Wire, true, false) => Some("shadeSplitWire"), (Kind::Wire, true, true) => Some("shadeSplitWireCut"),
            (Kind::Blades, false, false) => Some("shadeBlades"), (Kind::Blades, false, true) => Some("shadeBladesCut"),
            (Kind::Blades, true, false) => Some("shadeSplitBlades"), (Kind::Blades, true, true) => Some("shadeSplitBladesCut"),
            (_, false, false) => Some("shade"), (_, false, true) => Some("shadeCut"),
            (_, true, false) => Some("shadeSplit"), (_, true, true) => Some("shadeSplitCut"),
        };
        (entry, fragment)
    }

    fn create(device: &Device, shader: &ShaderModule, inputs: Inputs, style: Style, kind: Kind, relative: bool) -> Pipeline {
        let shadow = inputs.shadows.is_none();
        let (mut entry, fragment) = Self::stages(shadow, style, kind);
        let mut buffers = layouts(shadow, kind);
        if relative {
            entry = match kind {
                Kind::Mesh | Kind::Ground => "vsActor",
                Kind::Model => "vsActorModel",
                Kind::Cutout => "vsActorLeaves",
                Kind::Blades => "vsActorBlades",
                Kind::Wire => unreachable!(),
            };
            buffers.push(VertexBufferLayout {
                array_stride: POSITION as u64,
                step_mode: if matches!(kind, Kind::Mesh | Kind::Ground) { VertexStepMode::Vertex } else { VertexStepMode::Instance },
                attributes: &const { vertex_attr_array![9 => Float32x3] },
            });
        }
        let shader = inputs.mapped(kind, relative).map_or(shader, |atlas| &atlas.shader);
        let pipeline = super::world_pipeline(device, shader, style, shadow, entry, fragment, kind, &buffers);
        let group = Self::group(device, &pipeline, inputs, kind, relative);
        (pipeline, group)
    }

    pub fn draw_wires<'a>(&self, pass: &mut RenderPass, items: impl IntoIterator<Item = (&'a Streams, u32)>) {
        let Some((pipeline, group)) = &self.wire else { return };
        let mut active = false;
        for (streams, count) in items {
            if !active {
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, group, &[]);
                active = true;
            }
            streams.bind(pass, false);
            pass.draw(0..count, 0..1);
        }
    }

    pub fn draw<'a>(&self, pass: &mut RenderPass, shared: &Streams,
                    items: impl IntoIterator<Item = (&'a Streams, &'a Instances, Range<u32>)>,
                    visible: impl Fn(&Bounds) -> bool + Copy, eye: Option<Vec3>) -> crate::DrawRanges {
        self.draw_around(pass, shared, items.into_iter().map(|(streams, instances, range)| (streams, instances, range, false, 0)), visible, eye, None, None)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn draw_around<'a>(&self, pass: &mut RenderPass, shared: &Streams,
                           items: impl IntoIterator<Item = (&'a Streams, &'a Instances, Range<u32>, bool, u32)>,
                           visible: impl Fn(&Bounds) -> bool + Copy, eye: Option<Vec3>, passage: Option<(&Self, Passage)>,
                           compact_focal: Option<f32>) -> crate::DrawRanges {
        let mut counts = crate::DrawRanges::default();
        let mut active = None;
        let near = |b: &Bounds| passage.is_some_and(|(_, p)| p.meets(b));
        let mut ordered = Vec::new();
        for (streams, instances, range, inside, tile_dist) in items {
            for (draw, is_near) in instances.draws_at(range, visible, near, eye, self.cover, compact_focal) {
                let cut = is_near || inside;
                let set = passage.filter(|_| cut).map_or(self, |(set, _)| set);
                let kind = match draw {
                    Draw::Ground(_) if set.ground.is_some() => Kind::Ground,
                    Draw::Mesh(_) | Draw::Ground(_) => Kind::Mesh,
                    Draw::Wood(..) if set.cutout.is_none() => continue,
                    Draw::Model(..) | Draw::Wood(..) => Kind::Model,
                    Draw::Cutout(..) => Kind::Cutout,
                    Draw::Blades(..) => Kind::Blades,
                };
                let order = if self.shadow {
                    match kind {
                        Kind::Model => 0u8,
                        Kind::Mesh | Kind::Ground => 1,
                        Kind::Blades => 2,
                        Kind::Cutout => 3,
                        Kind::Wire => continue,
                    }
                } else {
                    match kind {
                        Kind::Mesh => 0u8,
                        Kind::Model => 1,
                        Kind::Ground => 2,
                        Kind::Blades => 3,
                        Kind::Cutout => 4,
                        Kind::Wire => continue,
                    }
                };
                ordered.push((order, cut, tile_dist, kind, streams, instances, draw));
            }
        }
        ordered.sort_by_key(|&(order, cut, dist, ..)| (order, cut, dist));
        for (_, cut, _, kind, streams, instances, draw) in ordered {
            let set = passage.filter(|_| cut).map_or(self, |(set, _)| set);
            let mesh = matches!(kind, Kind::Mesh | Kind::Ground);
            let narrow = self.shadow && kind != Kind::Cutout;
            let binding = (kind, cut, std::ptr::from_ref(streams));
            if active.map(|(kind, cut, _)| (kind, cut)) != Some((kind, cut)) {
                let (pipeline, group) = match kind {
                    Kind::Mesh => &set.mesh,
                    Kind::Ground => match &set.ground { Some(p) => p, None => continue },
                    Kind::Model => &set.model,
                    Kind::Cutout => match &set.cutout { Some(p) => p, None => continue },
                    Kind::Blades => match &set.blades { Some(p) => p, None => continue },
                    Kind::Wire => continue,
                };
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, group, &[]);
                if !mesh { shared.bind(pass, narrow); }
            }
            if active != Some(binding) {
                if mesh {
                    streams.bind(pass, narrow);
                } else {
                    pass.set_vertex_buffer(if narrow { 1 } else { 2 }, streams.buffer.slice(streams.poses()..));
                }
                if self.relative {
                    let poses = instances.poses.len();
                    let start = size(streams.vertices, poses) + if mesh { (poses * POSITION) as u64 } else { 0 };
                    pass.set_vertex_buffer(if mesh { 2 } else { 3 }, streams.buffer.slice(start..));
                }
                active = Some(binding);
            }
            if streams.measured { counts.add(&draw, kind == Kind::Ground, cut); }
            match draw {
                Draw::Mesh(vertices) | Draw::Ground(vertices) => pass.draw(vertices, 0..1),
                Draw::Model(vertices, poses) | Draw::Wood(vertices, poses) | Draw::Cutout(vertices, poses) | Draw::Blades(vertices, poses) => pass.draw(vertices, poses),
            }
        }
        counts
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    #[ignore = "requires Intel Vulkan and an isolated compiler log"]
    fn building_fragment_matrix() {
        use crate::gpu;
        let instance = Instance::new(&InstanceDescriptor { backends: Backends::VULKAN, ..Default::default() });
        let adapter = pollster::block_on(gpu::adapter(&instance, None)).unwrap();
        let info = adapter.get_info();
        assert_eq!(info.vendor, 0x8086, "Intel hardware required");
        eprintln!("MAP3D-DEVICE {info:?}");
        let (device, _queue) = pollster::block_on(gpu::request_device(&adapter, false)).unwrap();
        let base = std::env::var_os("MAP3D_BASE_WORLD").map(|path| std::fs::read_to_string(path).unwrap());
        let source = base.as_deref().unwrap_or(gpu::WORLD);
        eprintln!("MAP3D-WORLD {}", crate::content_hash(source));
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("world"), source: ShaderSource::Wgsl(source.into()),
        });
        let kind = Kind::Mesh;
        let rare = Rare::default();
        let all = Rare { bark: true, logs: true, rock: true, weather: true, sky: false, atlas: false };
        assert_eq!(kind.constants(rare), kind.constants(all));
        eprintln!("MAP3D-CONSTANTS {:?}", kind.constants(rare));
        let compile = |samples, indirect, cutaway, hollow| {
            let style = Style { samples, depth: gpu::Depth::Forward, indirect, cutaway, hollow, rare };
            let (vertex, fragment) = Pipelines::stages(false, style, kind);
            let pass = if hollow { "mirror" } else { "main" };
            let id = format!("{pass}/{samples}/{}", fragment.unwrap());
            if std::env::var("MAP3D_PIPELINE").is_ok_and(|wanted| !wanted.split(',').any(|p| p == id)) {
                return;
            }
            eprintln!("MAP3D-BEGIN {id}");
            let _pipeline = gpu::world_pipeline(&device, &shader, style, false, vertex, fragment, kind, &layouts(false, kind));
            let _ = device.poll(Maintain::Wait);
            eprintln!("MAP3D-END {id}");
        };
        for samples in [1, 4] {
            for indirect in [false, true] {
                for cutaway in [false, true] { compile(samples, indirect, cutaway, false); }
            }
        }
        compile(1, false, false, true);
    }

    #[test]
    fn split_vertex_streams_preserve_every_byte_across_upload_boundaries() {
        let bytes: Vec<u8> = (0..STRIDE * 17).map(|i| (i * 13 + 19) as u8).collect();
        let vertices: Vec<GpuVertex> = bytes.chunks_exact(STRIDE).map(bytemuck::pod_read_unaligned).collect();
        for chunk in [1, 7, 17] {
            let mut out = vec![0; bytes.len()];
            let (positions, styles) = out.split_at_mut(POSITION * vertices.len());
            for (i, data) in vertices.chunks(chunk).enumerate() {
                plane::<0, POSITION>(&mut positions[i * chunk * POSITION..], data);
                plane::<POSITION, STYLE>(&mut styles[i * chunk * STYLE..], data);
            }
            for (i, src) in bytes.chunks_exact(STRIDE).enumerate() {
                assert_eq!(&positions[i * POSITION..][..POSITION], &src[..POSITION]);
                assert_eq!(&styles[i * STYLE..][..STYLE], &src[POSITION..]);
            }
        }
    }

    #[test]
    fn a_growing_stream_gets_a_new_buffer_only_at_each_power_of_two() {
        let limit = 256 << 20;
        let (mut room, mut buffers) = (0, 0);
        for actors in 0..=500 {
            let bytes = size(400 * actors, actors);
            if bytes > room {
                room = capacity(bytes, limit);
                buffers += 1;
            }
            assert!(bytes <= room && room < 2 * bytes.max(4), "{actors} actors");
        }
        assert!(buffers <= 16, "{buffers} buffers");
    }

    #[test]
    fn capacity_never_exceeds_the_limit_of_the_device() {
        for limit in [256 << 20, (256 << 20) + 4096, u64::MAX] {
            assert_eq!(capacity(limit, limit), limit);
            assert_eq!(capacity(limit - 1, limit), limit);
        }
        assert_eq!([4, 5, 1024, 1025].map(|bytes| capacity(bytes, 1 << 20)), [4, 8, 1024, 2048]);
    }
}
