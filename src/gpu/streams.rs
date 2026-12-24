use crate::geometry::{Bounds, GpuVertex, instances::{Draw, Instances, Pose}};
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
        let buffer = device.create_buffer(&BufferDescriptor {
            label: Some(label), size: size(vertices, count), mapped_at_creation: false,
            usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
        });
        Self { buffer, vertices }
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
    poses: Vec<Pose>,
    offset: usize,
}

impl VertexUpload {
    pub(super) fn new(vertices: Vec<GpuVertex>, instances: &mut Instances) -> Self {
        Self { vertices, poses: std::mem::take(&mut instances.poses), offset: 0 }
    }

    pub fn write(&mut self, queue: &Queue, tile: &super::TileBuffer, sliced: bool) -> Result<bool> {
        let streams = &tile.streams;
        let count = self.vertices.len();
        let total = count + self.poses.len();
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
    /// The shadow map, or nothing for the pass that draws it.
    pub shadow_map: Option<&'a TextureView>,
    pub mirror: &'a TextureView,
    /// The card styles of the scene, for leaf cards only.
    pub cards: &'a Buffer,
    /// The window grids of the scene.
    pub grids: &'a Buffer,
    /// Local lights storage buffer.
    pub lights: &'a Buffer,
    /// 2D spatial light cell CSR storage buffer.
    pub light_cells: &'a Buffer,
}

#[derive(Clone, Copy)]
pub(super) struct Style {
    pub samples: u32,
    pub indirect: bool,
    pub cutaway: bool,
}

pub(super) struct Pipelines {
    mesh: Pipeline,
    model: Pipeline,
    cutout: Option<Pipeline>,
    shadow: bool,
    style: Style,
}

#[derive(Clone, Copy, PartialEq)]
enum Kind { Mesh, Model, Cutout }

impl Pipelines {
    pub fn new(device: &Device, shader: &ShaderModule, inputs: Inputs, style: Style) -> Self {
        let create = |kind| Self::create(device, shader, inputs, style, kind);
        Self { mesh: create(Kind::Mesh), model: create(Kind::Model), cutout: None, shadow: inputs.shadow_map.is_none(), style }
    }

    /// Leaf cards need their own shaders. Build them once a scene has any.
    pub fn support_cutouts(&mut self, device: &Device, shader: &ShaderModule, inputs: Inputs) {
        if self.cutout.is_none() {
            self.cutout = Some(Self::create(device, shader, inputs, self.style, Kind::Cutout));
        }
    }

    pub fn has_cutouts(&self) -> bool { self.cutout.is_some() }

    /// Point the shaders at new textures.
    pub fn bind(&mut self, device: &Device, inputs: Inputs) {
        for ((pipeline, group), kind) in [(&mut self.mesh, Kind::Mesh), (&mut self.model, Kind::Model)].into_iter()
            .chain(self.cutout.as_mut().map(|p| (p, Kind::Cutout))) {
            *group = Self::group(device, pipeline, inputs, kind);
        }
    }

    fn group(device: &Device, pipeline: &RenderPipeline, inputs: Inputs, kind: Kind) -> BindGroup {
        let cards = (kind == Kind::Cutout).then_some(BindGroupEntry { binding: 5, resource: inputs.cards.as_entire_binding() });
        match inputs.shadow_map {
            Some(map) => super::world_group(
                device, pipeline, inputs.camera, map, inputs.mirror, inputs.grids,
                inputs.lights, inputs.light_cells, cards,
            ),
            None => device.create_bind_group(&BindGroupDescriptor {
                label: None, layout: &pipeline.get_bind_group_layout(0),
                entries: &[BindGroupEntry { binding: 0, resource: inputs.camera.as_entire_binding() }].into_iter()
                    .chain(cards).collect::<Vec<_>>(),
            }),
        }
    }

    fn create(device: &Device, shader: &ShaderModule, inputs: Inputs, style: Style, kind: Kind) -> Pipeline {
        let shadow = inputs.shadow_map.is_none();
        let pos = VertexBufferLayout {
            array_stride: POSITION as u64, step_mode: VertexStepMode::Vertex,
            attributes: &vertex_attr_array![0 => Float32x3],
        };
        let attr = VertexBufferLayout {
            array_stride: STYLE as u64, step_mode: VertexStepMode::Vertex,
            attributes: &vertex_attr_array![1 => Snorm16x2, 2 => Unorm8x4, 3 => Unorm16x2, 4 => Uint8x4],
        };
        let pose = VertexBufferLayout {
            array_stride: size_of::<Pose>() as u64, step_mode: VertexStepMode::Instance,
            attributes: &vertex_attr_array![5 => Float32x3, 6 => Float32x3, 7 => Float32x4, 8 => Uint16x4],
        };
        let mut layouts = vec![pos];
        if !shadow || kind == Kind::Cutout { layouts.push(attr); }
        if kind != Kind::Mesh { layouts.push(pose); }
        let entry = match (shadow, kind) {
            (true, Kind::Mesh) => "shadow", (true, Kind::Model) => "shadowModel",
            (true, Kind::Cutout) => "shadowLeaves", (false, Kind::Mesh) => "vs",
            (false, Kind::Model) => "vsModel", (false, Kind::Cutout) => "vsLeaves",
        };
        let fragment = match (kind, style.indirect, style.cutaway) {
            (Kind::Cutout, ..) if shadow => Some("leafShadow"),
            _ if shadow => None,
            (Kind::Cutout, false, _) => Some(if style.samples > 1 { "shadeSoftLeaves" } else { "shadeLeaves" }),
            (Kind::Cutout, true, _) => Some(if style.samples > 1 { "shadeSplitSoftLeaves" } else { "shadeSplitLeaves" }),
            (_, false, false) => Some("shade"), (_, false, true) => Some("shadeCut"),
            (_, true, false) => Some("shadeSplit"), (_, true, true) => Some("shadeSplitCut"),
        };
        let pipeline = super::world_pipeline(device, shader, style, shadow, entry, fragment,
            kind == Kind::Cutout, &layouts);
        let group = Self::group(device, &pipeline, inputs, kind);
        (pipeline, group)
    }

    pub fn draw<'a>(&self, pass: &mut RenderPass, shared: &Streams,
                    items: impl IntoIterator<Item = (&'a Streams, &'a Instances, Range<u32>)>,
                    visible: impl Fn(&Bounds) -> bool + Copy, eye: Vec3) {
        let mut active = None;
        let draws = items.into_iter().flat_map(|(streams, instances, range)|
            instances.draws(range, visible, Some(eye)).map(move |d| (streams, d)));
        for (streams, draw) in draws {
            let kind = match draw {
                Draw::Mesh(_) => Kind::Mesh, Draw::Model(..) => Kind::Model, Draw::Cutout(..) => Kind::Cutout,
            };
            let narrow = self.shadow && kind != Kind::Cutout;
            let binding = (kind, std::ptr::from_ref(streams));
            if active.map(|(kind, _)| kind) != Some(kind) {
                let (pipeline, group) = match kind {
                    Kind::Mesh => &self.mesh,
                    Kind::Model => &self.model,
                    Kind::Cutout => match &self.cutout { Some(p) => p, None => continue },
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
                Draw::Model(vertices, poses) | Draw::Cutout(vertices, poses) => pass.draw(vertices, poses),
            }
        }
    }
}
