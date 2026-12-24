use crate::gpu::{attachment, depth_shader, HDR};
use std::ops::Range;
use wgpu::*;

pub(crate) const SURFACE: TextureFormat = TextureFormat::Rgba8UnormSrgb;
const GEOMETRY: TextureFormat = TextureFormat::Rgba32Float;

pub(crate) const GATHER: Range<usize> = 0..2;
pub(crate) const COMPOSE: Range<usize> = 2..3;

pub(crate) struct Indirect {
    prepare: RenderPipeline,
    gather: RenderPipeline,
    compose: RenderPipeline,
}

pub(crate) struct Targets {
    surface: TextureView,
    multisampled: Option<TextureView>,
    geometry: TextureView,
    radiance: TextureView,
    gathered: TextureView,
    pub composed: TextureView,
    prepare: BindGroup,
    gather: BindGroup,
    compose: BindGroup,
}

fn half(size: Extent3d) -> Extent3d {
    Extent3d { width: size.width.div_ceil(2), height: size.height.div_ceil(2), ..size }
}

impl Indirect {
    pub fn new(device: &Device, samples: u32) -> Self {
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("indirect"),
            source: ShaderSource::Wgsl(depth_shader(include_str!("indirect.wgsl"), samples)),
        });
        let pass = |name, formats: &[TextureFormat]| {
            let targets: Vec<_> = formats.iter().map(|&f| Some(f.into())).collect();
            device.create_render_pipeline(&RenderPipelineDescriptor {
                label: Some(name), layout: None,
                vertex: VertexState {
                    module: &shader, entry_point: Some("fullscreen"), buffers: &[],
                    compilation_options: Default::default(),
                },
                fragment: Some(FragmentState {
                    module: &shader, entry_point: Some(name), targets: &targets,
                    compilation_options: PipelineCompilationOptions {
                        constants: &[("depthSamples".into(), f64::from(samples))].into(),
                        ..Default::default()
                    },
                }),
                primitive: PrimitiveState::default(), depth_stencil: None,
                multisample: Default::default(), multiview: None, cache: None,
            })
        };
        Self {
            prepare: pass("prepare", &[GEOMETRY, HDR]),
            gather: pass("gather", &[HDR]),
            compose: pass("compose", &[HDR]),
        }
    }

    pub fn targets(&self, device: &Device, size: Extent3d, camera: &Buffer, hdr: &TextureView,
                   depth: &TextureView, samples: u32) -> Targets {
        let surface = attachment(device, size, SURFACE, 1);
        let multisampled = (samples > 1).then(|| attachment(device, size, SURFACE, samples));
        let geometry = attachment(device, half(size), GEOMETRY, 1);
        let radiance = attachment(device, half(size), HDR, 1);
        let gathered = attachment(device, half(size), HDR, 1);
        let composed = attachment(device, size, HDR, 1);
        let views = [hdr, depth, &surface, &geometry, &radiance, &gathered];
        // Automatic layouts hold only the bindings that a pass reads.
        let group = |pipeline: &RenderPipeline, used: &[u32]| {
            let mut entries = vec![BindGroupEntry { binding: 0, resource: camera.as_entire_binding() }];
            entries.extend(used.iter().map(|&binding| BindGroupEntry {
                binding, resource: BindingResource::TextureView(views[binding as usize - 1]),
            }));
            device.create_bind_group(&BindGroupDescriptor {
                label: Some("indirect"), layout: &pipeline.get_bind_group_layout(0), entries: &entries,
            })
        };
        Targets {
            prepare: group(&self.prepare, &[1, 2, 3]),
            gather: group(&self.gather, &[4, 5]),
            compose: group(&self.compose, &[1, 2, 3, 4, 6]),
            surface, multisampled, geometry, radiance, gathered, composed,
        }
    }

    /// Draw some of the steps: `GATHER` reads the light of the scene and `COMPOSE` adds the result to it.
    pub fn draw<'a>(&self, encoder: &mut CommandEncoder, t: &Targets, steps: Range<usize>,
                    timing: impl Fn(bool, bool) -> Option<RenderPassTimestampWrites<'a>>) {
        for (i, (label, pipeline, group, outputs)) in [
            ("prepare", &self.prepare, &t.prepare, &[&t.geometry, &t.radiance][..]),
            ("gather", &self.gather, &t.gather, &[&t.gathered]),
            ("compose", &self.compose, &t.compose, &[&t.composed]),
        ].into_iter().enumerate().take(steps.end).skip(steps.start) {
            let attachments: Vec<_> = outputs.iter().map(|view| Some(RenderPassColorAttachment {
                view, resolve_target: None,
                ops: Operations { load: LoadOp::Clear(Color::TRANSPARENT), store: StoreOp::Store },
            })).collect();
            // A pass in the middle has no timestamp, and WebGPU rejects an empty set of them.
            let timestamp_writes = if i == 1 { None } else { timing(i == 0, i == 2) };
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some(label), color_attachments: &attachments,
                depth_stencil_attachment: None, timestamp_writes, occlusion_query_set: None,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, group, &[]);
            pass.draw(0..3, 0..1);
        }
    }
}

impl Targets {
    /// Second color target of the geometry pass. The background reflects nothing.
    pub fn surface(&self, store: StoreOp) -> RenderPassColorAttachment<'_> {
        let resolved = &self.surface;
        RenderPassColorAttachment {
            view: self.multisampled.as_ref().unwrap_or(resolved),
            resolve_target: self.multisampled.as_ref().map(|_| resolved),
            ops: Operations { load: LoadOp::Clear(Color::TRANSPARENT), store },
        }
    }
}
