use super::{decals, particles, HDR};
use crate::{indirect, FrameDynamics};
use wgpu::*;

#[derive(Clone, Copy)]
pub(super) struct Inputs<'a> {
    pub camera: &'a Buffer,
    pub shadows: [&'a TextureView; 4],
    pub mirrors: &'a TextureView,
    pub grids: &'a Buffer,
    pub lights: &'a Buffer,
    pub light_cells: &'a Buffer,
    pub depth: &'a TextureView,
    pub probes: &'a super::Probes,
    pub detail: &'a super::Detail,
    pub optics: &'a super::optics::Optics,
}

impl Inputs<'_> {
    fn keep(&self) -> Bound {
        Bound {
            buffers: [self.camera, self.grids, self.lights, self.light_cells].map(Clone::clone),
            views: self.shadows.into_iter().chain([self.mirrors]).chain([self.depth]).chain(self.detail.changing()).cloned().collect(),
        }
    }
}

#[derive(PartialEq)]
struct Bound {
    buffers: [Buffer; 4],
    views: Vec<TextureView>,
}

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Style {
    pub depth: super::Depth,
    pub samples: u32,
    pub indirect: bool,
}

pub(super) fn after_world(source: &str) -> String { [super::WORLD, source].concat() }

pub(super) struct Recipe<'a> {
    pub label: &'static str,
    pub source: std::borrow::Cow<'a, str>,
    pub vertex: &'static str,
    pub fragments: [&'static str; 2],
    pub blend: BlendState,
    pub stride: usize,
    pub attributes: &'a [VertexAttribute],
}

impl Recipe<'_> {
    pub fn pipeline(self, device: &Device, style: Style) -> RenderPipeline {
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some(self.label), source: ShaderSource::Wgsl(style.depth.shader(self.source)),
        });
        let color = ColorTargetState { format: HDR, blend: Some(self.blend), write_mask: ColorWrites::ALL };
        let surface = ColorTargetState { format: indirect::SURFACE, write_mask: ColorWrites::COLOR, ..color.clone() };
        let split = usize::from(style.indirect);
        device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some(self.label), layout: None,
            vertex: VertexState {
                module: &shader, entry_point: Some(self.vertex), compilation_options: Default::default(),
                buffers: &[VertexBufferLayout {
                    array_stride: self.stride as u64, step_mode: VertexStepMode::Instance, attributes: self.attributes,
                }],
            },
            fragment: Some(FragmentState {
                module: &shader, entry_point: Some(self.fragments[split]), compilation_options: Default::default(),
                targets: &[Some(color), Some(surface)][..1 + split],
            }),
            primitive: PrimitiveState { topology: PrimitiveTopology::TriangleStrip, ..Default::default() },
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth32Float, depth_write_enabled: false,
                depth_compare: style.depth.nearer_equal(), stencil: Default::default(), bias: Default::default(),
            }),
            multisample: MultisampleState { count: style.samples, ..Default::default() }, multiview: None, cache: None,
        })
    }
}

#[derive(Default)]
struct Layer {
    pipeline: Option<(Style, RenderPipeline)>,
    groups: Option<(Bound, Vec<BindGroup>)>,
    instances: Option<Buffer>,
    count: u32,
}

fn capacity(count: usize) -> usize { count.next_power_of_two().max(64) }

impl Layer {
    fn prepare<T: bytemuck::Pod>(&mut self, device: &Device, queue: &Queue, instances: &[T], style: Style, inputs: Inputs,
                                 pipeline: impl FnOnce(&Device, Style) -> RenderPipeline,
                                 bind: impl FnOnce(&Device, &RenderPipeline, Inputs) -> Vec<BindGroup>) {
        self.count = instances.len() as u32;
        if instances.is_empty() { return; }
        let bytes: &[u8] = bytemuck::cast_slice(instances);
        if self.instances.as_ref().is_none_or(|b| b.size() < bytes.len() as u64) {
            self.instances = Some(device.create_buffer(&BufferDescriptor {
                label: Some("overlay"), size: (capacity(instances.len()) * size_of::<T>()) as u64,
                usage: BufferUsages::VERTEX | BufferUsages::COPY_DST, mapped_at_creation: false,
            }));
        }
        if let Some(buffer) = &self.instances { queue.write_buffer(buffer, 0, bytes); }
        if self.pipeline.as_ref().is_none_or(|(made, _)| *made != style) {
            self.pipeline = Some((style, pipeline(device, style)));
            self.groups = None;
        }
        let bound = inputs.keep();
        if self.groups.as_ref().is_none_or(|(made, _)| *made != bound) {
            self.groups = self.pipeline.as_ref().map(|(_, pipeline)| (bound, bind(device, pipeline, inputs)));
        }
    }

    fn draw(&self, pass: &mut RenderPass) {
        if self.count == 0 { return; }
        let (Some((_, pipeline)), Some((_, groups)), Some(instances)) = (&self.pipeline, &self.groups, &self.instances) else { return };
        pass.set_pipeline(pipeline);
        for (i, group) in groups.iter().enumerate() { pass.set_bind_group(i as u32, group, &[]); }
        pass.set_vertex_buffer(0, instances.slice(..));
        pass.draw(0..4, 0..self.count);
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Content {
    pub decals: bool,
    pub particles: bool,
}

impl Content {
    pub fn follows_world(self, indirect: bool, precipitation: bool) -> bool {
        self.particles || (indirect && self.decals && precipitation)
    }
}

#[derive(Default)]
pub(super) struct Overlay {
    decals: Layer,
    marks: Vec<decals::Instance>,
    particles: Layer,
    puffs: Vec<particles::Instance>,
}

impl Overlay {
    #[cfg(any(target_arch = "wasm32", test))]
    pub fn instance_bytes(&self) -> u64 {
        [&self.decals, &self.particles].into_iter()
            .filter_map(|layer| layer.instances.as_ref()).map(Buffer::size).sum()
    }

    pub fn unbind(&mut self) {
        self.decals.groups = None;
        self.particles.groups = None;
    }

    pub fn prepare(&mut self, device: &Device, queue: &Queue, camera: (glam::Vec3, glam::Vec3), dynamics: Option<&FrameDynamics>,
                   style: Style, inputs: Inputs) -> Content {
        decals::collect(dynamics.map_or(&[], |d| &d.decals), &mut self.marks);
        particles::collect(dynamics.map_or(&[], |d| &d.particles), camera, &mut self.puffs);
        self.decals.prepare(device, queue, &self.marks, style, inputs, decals::pipeline, decals::bind);
        self.particles.prepare(device, queue, &self.puffs, style, inputs, particles::pipeline, particles::bind);
        Content { decals: !self.marks.is_empty(), particles: !self.puffs.is_empty() }
    }

    pub fn draw_decals(&self, pass: &mut RenderPass) { self.decals.draw(pass); }

    pub fn particle_data(&self) -> Option<(&Buffer,u32)> {
        let p = &self.particles;
        p.instances.as_ref().filter(|_| p.count>0).map(|buffer| (buffer,p.count))
    }

    pub fn draw_particles(&self, pass: &mut RenderPass) { self.particles.draw(pass); }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buffers_grow_in_steps_and_hold_every_instance() {
        assert_eq!([1, 64, 65, 1000].map(capacity), [64, 64, 128, 1024]);
        assert_eq!(capacity(crate::MAX_PARTICLES), crate::MAX_PARTICLES);
    }

    #[test]
    fn only_particles_and_rain_over_decals_in_indirect_light_follow_the_world() {
        for i in 0..16 {
            let [decals, particles, indirect, rain] = [1, 2, 4, 8].map(|bit| i & bit != 0);
            let expected = particles || (decals && indirect && rain);
            assert_eq!(Content { decals, particles }.follows_world(indirect, rain), expected, "{i:04b}");
        }
    }

    #[test]
    fn overlay_shaders_are_valid_for_both_depth_formats() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        for source in [decals::source(), particles::source(1), particles::source(4)].into_iter().flat_map(crate::gpu::Depth::variants) {
            let module = naga::front::wgsl::parse_str(&source).unwrap();
            Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
        }
        assert_eq!(particles::source(4).matches("texture_depth_multisampled_2d").count(), 2);
        assert!(!particles::source(1).contains("texture_depth_multisampled_2d"));
    }
}
