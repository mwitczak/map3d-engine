use crate::geometry::{Bounds, GpuVertex, instances::{Draw, Instances, Pose}};
use crate::Result;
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

pub(super) struct Pipelines {
    mesh: (RenderPipeline, BindGroup),
    model: (RenderPipeline, BindGroup),
    shadow: bool,
}

impl Pipelines {
    pub fn new(device: &Device, shader: &ShaderModule, camera: &Buffer, shadow_map: Option<&TextureView>,
               samples: u32, indirect: bool, cutaway: bool) -> Self {
        let shadow = shadow_map.is_none();
        let create = |model| {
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
            if !shadow { layouts.push(attr); }
            if model { layouts.push(pose); }
            let entry = match (shadow, model) {
                (true, false) => "shadow", (true, true) => "shadowModel",
                (false, false) => "vs", (false, true) => "vsModel",
            };
            let fragment = match (indirect, cutaway) {
                (false, false) => "shade", (false, true) => "shadeCut",
                (true, false) => "shadeSplit", (true, true) => "shadeSplitCut",
            };
            let pipeline = super::world_pipeline(device, shader, samples, indirect, entry,
                (!shadow).then_some(fragment), &layouts);
            let group = match shadow_map {
                Some(map) => super::world_group(device, &pipeline, camera, map),
                None => device.create_bind_group(&BindGroupDescriptor {
                    label: None, layout: &pipeline.get_bind_group_layout(0),
                    entries: &[BindGroupEntry { binding: 0, resource: camera.as_entire_binding() }],
                }),
            };
            (pipeline, group)
        };
        Self { mesh: create(false), model: create(true), shadow }
    }

    pub fn draw<'a>(&self, pass: &mut RenderPass, shared: &Streams,
                    items: impl IntoIterator<Item = (&'a Streams, &'a Instances, Range<u32>)>,
                    visible: impl Fn(&Bounds) -> bool + Copy) {
        let mut active = None;
        let draws = items.into_iter().flat_map(|(streams, instances, range)|
            instances.draws(range, visible).map(move |d| (streams, d)));
        for (streams, draw) in draws {
            let model = matches!(draw, Draw::Model(..));
            let binding = (model, std::ptr::from_ref(streams));
            if active.map(|(kind, _)| kind) != Some(model) {
                let (pipeline, group) = if model { &self.model } else { &self.mesh };
                pass.set_pipeline(pipeline);
                pass.set_bind_group(0, group, &[]);
                if model { shared.bind(pass, self.shadow); }
            }
            if active != Some(binding) {
                if model {
                    pass.set_vertex_buffer(if self.shadow { 1 } else { 2 }, streams.buffer.slice(streams.poses()..));
                } else {
                    streams.bind(pass, self.shadow);
                }
                active = Some(binding);
            }
            match draw {
                Draw::Mesh(vertices) => pass.draw(vertices, 0..1),
                Draw::Model(vertices, poses) => pass.draw(vertices, poses),
            }
        }
    }
}
