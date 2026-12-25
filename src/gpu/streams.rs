use crate::geometry::{Bounds, GpuVertex, Rare, instances::{Draw, Instances, Pose}};
use crate::Result;
use glam::Vec3;
use std::{mem::size_of, ops::Range};
use wgpu::*;

const POSITION: usize = size_of::<crate::Point>();
const STRIDE: usize = size_of::<GpuVertex>();
const STYLE: usize = STRIDE - POSITION;
const PIECE: usize = 1 << 16;

pub(super) fn size(vertices: usize, poses: usize) -> u64 {
    (vertices * STRIDE + poses * size_of::<Pose>()).max(4) as u64
}

/// Bytes to reserve for a stream that keeps growing. Steps of powers of two keep new buffers rare.
/// `bytes` must fit into `limit`.
pub(super) fn capacity(bytes: u64, limit: u64) -> u64 {
    bytes.checked_next_power_of_two().map_or(limit, |size| size.min(limit))
}

pub(super) struct Streams {
    pub buffer: Buffer,
    vertices: usize,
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

    /// An empty stream with room for some bytes. `write` sets its layout.
    pub fn reserve(device: &Device, label: &'static str, bytes: u64) -> Self {
        let buffer = device.create_buffer(&BufferDescriptor {
            label: Some(label), size: bytes, mapped_at_creation: false,
            usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
        });
        Self { buffer, vertices: 0 }
    }

    fn bind(&self, pass: &mut RenderPass, shadow: bool) {
        let attr = (self.vertices * POSITION) as u64;
        pass.set_vertex_buffer(0, self.buffer.slice(..attr));
        if !shadow {
            pass.set_vertex_buffer(1, self.buffer.slice(attr..(self.vertices * STRIDE) as u64));
        }
    }

    fn poses(&self) -> u64 { (self.vertices * STRIDE) as u64 }

    fn write_mesh(&self, queue: &Queue, start: usize, data: &[GpuVertex]) -> Result<()> {
        let attributes = self.vertices * POSITION;
        for (src, width, base) in [(0, POSITION, 0), (POSITION, STYLE, attributes)] {
            let len = BufferSize::new((data.len() * width) as u64).ok_or("empty vertex upload")?;
            let mut view = queue.write_buffer_with(&self.buffer, (base + start * width) as u64, len)
                .ok_or("vertex upload failed")?;
            for (dst, v) in view.chunks_exact_mut(width).zip(data) {
                dst.copy_from_slice(&bytemuck::bytes_of(v)[src..src + width]);
            }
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

/// Everything that a pipeline set needs besides the shader.
#[derive(Clone, Copy)]
pub(super) struct Inputs<'a> {
    pub camera: &'a Buffer,
    /// The far, near and spot shadow maps and the shelter map, or nothing for the passes that draw them.
    pub shadows: Option<[&'a TextureView; 4]>,
    /// The scene in level water and in wet ground.
    pub mirrors: [&'a TextureView; 2],
    /// The card styles of the scene, for leaf cards only.
    pub cards: &'a Buffer,
    /// The window grids of the scene.
    pub grids: &'a Buffer,
    /// Local lights storage buffer.
    pub lights: &'a Buffer,
    /// 2D spatial light cell CSR storage buffer.
    pub light_cells: &'a Buffer,
    pub probes: &'a super::Probes,
    pub detail: &'a super::Detail,
}

#[derive(Clone, Copy)]
pub(super) struct Style {
    pub samples: u32,
    pub indirect: bool,
    pub cutaway: bool,
    /// Leave out surfaces that a mirrored view sees from behind.
    pub hollow: bool,
    /// What surfaces other than models with leaf cards can have.
    pub rare: Rare,
}

pub(super) struct Pipelines {
    mesh: Pipeline,
    model: Pipeline,
    cutout: Option<Pipeline>,
    wire: Option<Pipeline>,
    /// Only what the camera sees directly has blades.
    blades: Option<Pipeline>,
    /// The share of their reach that blades keep.
    pub cover: f32,
    shadow: bool,
    style: Style,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind { Mesh, Model, Cutout, Wire, Blades }

fn layouts(shadow: bool, kind: Kind) -> Vec<VertexBufferLayout<'static>> {
    let pos = VertexBufferLayout {
        array_stride: POSITION as u64, step_mode: VertexStepMode::Vertex,
        attributes: &const { vertex_attr_array![0 => Float32x3] },
    };
    let attr = VertexBufferLayout {
        array_stride: STYLE as u64, step_mode: VertexStepMode::Vertex,
        attributes: &const { vertex_attr_array![1 => Snorm16x2, 2 => Unorm8x4, 3 => Unorm16x2, 4 => Uint8x4] },
    };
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
        let create = |kind| Self::create(device, shader, inputs, style, kind);
        Self { mesh: create(Kind::Mesh), model: create(Kind::Model), cutout: None, wire: None, blades: None, cover: 0., shadow: inputs.shadows.is_none(), style }
    }

    /// A set for a pass of its own, without leaf cards. It gets the vertex shader and layout of each kind.
    pub fn custom(create: impl Fn(&'static str, &[VertexBufferLayout]) -> Pipeline) -> Self {
        Self {
            mesh: create("vs", &layouts(false, Kind::Mesh)), model: create("vsModel", &layouts(false, Kind::Model)),
            cutout: None, wire: None, blades: None, cover: 0., shadow: false,
            style: Style { samples: 1, indirect: false, cutaway: false, hollow: false, rare: Rare { bark: true, rock: true, weather: true } },
        }
    }

    /// The same pipelines with other resources.
    pub fn with_groups(&self, group: impl Fn(&RenderPipeline) -> BindGroup) -> Self {
        let copy = |(pipeline, _): &Pipeline| (pipeline.clone(), group(pipeline));
        Self { mesh: copy(&self.mesh), model: copy(&self.model), cutout: None, wire: None, blades: None, cover: 0., shadow: self.shadow, style: self.style }
    }

    /// Leaf cards need their own shaders. Build them once a scene has any.
    pub fn support_cutouts(&mut self, device: &Device, shader: &ShaderModule, inputs: Inputs) {
        if self.cutout.is_none() {
            self.cutout = Some(Self::create(device, shader, inputs, self.style, Kind::Cutout));
        }
    }

    /// Wires use dedicated coverage-preserving anti-aliased shaders. Build them when a scene has wires.
    pub fn support_wires(&mut self, device: &Device, shader: &ShaderModule, inputs: Inputs) {
        if self.wire.is_none() && !self.shadow {
            self.wire = Some(Self::create(device, shader, inputs, self.style, Kind::Wire));
        }
    }

    /// Build the pipeline for blades once a scene has any.
    pub fn support_blades(&mut self, device: &Device, shader: &ShaderModule, inputs: Inputs) {
        if self.blades.is_none() { self.blades = Some(Self::create(device, shader, inputs, self.style, Kind::Blades)); }
    }

    /// Build the pipelines without leaf cards again, once a scene has rare surfaces on something that they draw.
    pub fn support_rare(&mut self, device: &Device, shader: &ShaderModule, inputs: Inputs, rare: Rare) {
        let rare = self.style.rare.or(rare);
        if self.style.rare == rare || self.shadow { return; }
        let bark = rare.bark != self.style.rare.bark;
        self.style.rare = rare;
        self.mesh = Self::create(device, shader, inputs, self.style, Kind::Mesh);
        // Models cannot blend.
        if bark { self.model = Self::create(device, shader, inputs, self.style, Kind::Model); }
    }

    /// Drop the leaf cards from what this set draws.
    pub fn without_cutouts(self) -> Self { Self { cutout: None, ..self } }

    pub fn has_cutouts(&self) -> bool { self.cutout.is_some() }

    pub fn has_blades(&self) -> bool { self.blades.is_some() }

    pub fn has_wires(&self) -> bool { self.wire.is_some() }

    pub fn rare(&self) -> Rare { self.style.rare }

    /// Point the shaders at new textures.
    pub fn bind(&mut self, device: &Device, inputs: Inputs) {
        for ((pipeline, group), kind) in [(&mut self.mesh, Kind::Mesh), (&mut self.model, Kind::Model)].into_iter()
            .chain(self.cutout.as_mut().map(|p| (p, Kind::Cutout)))
            .chain(self.wire.as_mut().map(|p| (p, Kind::Wire)))
            .chain(self.blades.as_mut().map(|p| (p, Kind::Blades))) {
            *group = Self::group(device, pipeline, inputs, kind);
        }
    }

    /// The same shadow pipelines for the view of another light.
    pub fn twin(&self, device: &Device, camera: &Buffer, cards: &Buffer) -> Self {
        let copy = |(pipeline, _): &Pipeline, kind| (pipeline.clone(), Self::caster_group(device, pipeline, camera, cards, kind));
        Self {
            mesh: copy(&self.mesh, Kind::Mesh), model: copy(&self.model, Kind::Model),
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

    fn group(device: &Device, pipeline: &RenderPipeline, inputs: Inputs, kind: Kind) -> BindGroup {
        match inputs.shadows {
            Some(maps) => super::world_group(
                device, pipeline, inputs.camera, maps, inputs.mirrors, inputs.grids,
                inputs.lights, inputs.light_cells, inputs.probes, inputs.detail, Self::cards(inputs.cards, kind), kind == Kind::Blades,
            ),
            None => Self::caster_group(device, pipeline, inputs.camera, inputs.cards, kind),
        }
    }

    fn create(device: &Device, shader: &ShaderModule, inputs: Inputs, style: Style, kind: Kind) -> Pipeline {
        let shadow = inputs.shadows.is_none();
        let entry = match (shadow, kind) {
            (true, Kind::Mesh | Kind::Wire | Kind::Blades) => "shadow", (true, Kind::Model) => "shadowModel",
            (true, Kind::Cutout) => "shadowLeaves", (false, Kind::Mesh) => "vs",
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
        let pipeline = super::world_pipeline(device, shader, style, shadow, entry, fragment,
            [kind == Kind::Cutout, kind == Kind::Wire, kind == Kind::Mesh], &layouts(shadow, kind));
        let group = Self::group(device, &pipeline, inputs, kind);
        (pipeline, group)
    }

    pub fn draw_wires<'a>(&self, pass: &mut RenderPass, items: impl IntoIterator<Item = (&'a Streams, u32)>) {
        let Some((pipeline, group)) = &self.wire else { return };
        let mut active = false;
        for (streams, count) in items {
            if count == 0 { continue; }
            if !active {
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, group, &[]);
                active = true;
            }
            streams.bind(pass, false);
            pass.draw(0..count, 0..1);
        }
    }

    /// Each model takes the detail for its distance from the eye, or full detail without one.
    pub fn draw<'a>(&self, pass: &mut RenderPass, shared: &Streams,
                    items: impl IntoIterator<Item = (&'a Streams, &'a Instances, Range<u32>)>,
                    visible: impl Fn(&Bounds) -> bool + Copy, eye: Option<Vec3>) {
        let mut active = None;
        let draws = items.into_iter().flat_map(|(streams, instances, range)|
            instances.draws(range, visible, eye, self.cover).map(move |d| (streams, d)));
        for (streams, draw) in draws {
            let kind = match draw {
                Draw::Mesh(_) => Kind::Mesh, Draw::Model(..) => Kind::Model, Draw::Cutout(..) => Kind::Cutout, Draw::Blades(..) => Kind::Blades,
            };
            let narrow = self.shadow && kind != Kind::Cutout;
            let binding = (kind, std::ptr::from_ref(streams));
            if active.map(|(kind, _)| kind) != Some(kind) {
                let (pipeline, group) = match kind {
                    Kind::Mesh => &self.mesh,
                    Kind::Model => &self.model,
                    Kind::Cutout => match &self.cutout { Some(p) => p, None => continue },
                    Kind::Blades => match &self.blades { Some(p) => p, None => continue },
                    Kind::Wire => continue,
                };
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, group, &[]);
                if kind != Kind::Mesh { shared.bind(pass, narrow); }
            }
            if active != Some(binding) {
                if kind == Kind::Mesh {
                    streams.bind(pass, narrow);
                } else {
                    pass.set_vertex_buffer(if narrow { 1 } else { 2 }, streams.buffer.slice(streams.poses()..));
                }
                active = Some(binding);
            }
            match draw {
                Draw::Mesh(vertices) => pass.draw(vertices, 0..1),
                Draw::Model(vertices, poses) | Draw::Cutout(vertices, poses) | Draw::Blades(vertices, poses) => pass.draw(vertices, poses),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        // The limit itself may lie between two powers of two.
        for limit in [256 << 20, (256 << 20) + 4096, u64::MAX] {
            assert_eq!(capacity(limit, limit), limit);
            assert_eq!(capacity(limit - 1, limit), limit);
        }
        assert_eq!([4, 5, 1024, 1025].map(|bytes| capacity(bytes, 1 << 20)), [4, 8, 1024, 2048]);
    }
}
