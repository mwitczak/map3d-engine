use crate::gpu::{attachment, HDR};
use wgpu::*;

pub(crate) struct Bloom {
    extract: RenderPipeline,
    spread: RenderPipeline,
}

pub(crate) struct Targets {
    scene: BindGroup,
    bright: TextureView,
    highlights: BindGroup,
    pub glow: TextureView,
}

impl Bloom {
    pub fn new(device: &Device) -> Self {
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("bloom"), source: ShaderSource::Wgsl(include_str!("bloom.wgsl").into()),
        });
        let pass = |name| device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some(name), layout: None,
            vertex: VertexState {
                module: &shader, entry_point: Some("fullscreen"), buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(FragmentState {
                module: &shader, entry_point: Some(name), targets: &[Some(HDR.into())],
                compilation_options: Default::default(),
            }),
            primitive: PrimitiveState::default(), depth_stencil: None,
            multisample: Default::default(), multiview: None, cache: None,
        });
        Self { extract: pass("extract"), spread: pass("spread") }
    }

    pub fn targets(&self, device: &Device, size: Extent3d, color: &TextureView) -> Targets {
        let quarter = Extent3d {
            width: size.width.div_ceil(4), height: size.height.div_ceil(4), ..size
        };
        let bright = attachment(device, quarter, HDR, 1);
        let glow = attachment(device, quarter, HDR, 1);
        let bind = |pass: &RenderPipeline, view: &TextureView| {
            device.create_bind_group(&BindGroupDescriptor {
                label: Some("bloom"), layout: &pass.get_bind_group_layout(0),
                entries: &[BindGroupEntry { binding: 0, resource: BindingResource::TextureView(view) }],
            })
        };
        Targets { scene: bind(&self.extract, color), highlights: bind(&self.spread, &bright), bright, glow }
    }

    pub fn draw<'a>(&self, encoder: &mut CommandEncoder, t: &Targets,
                    timing: impl Fn(bool, bool) -> Option<RenderPassTimestampWrites<'a>>) {
        for (i, (pipeline, group, view)) in [
            (&self.extract, &t.scene, &t.bright),
            (&self.spread, &t.highlights, &t.glow),
        ].into_iter().enumerate() {
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("bloom"), color_attachments: &[Some(RenderPassColorAttachment {
                    view, resolve_target: None, ops: Operations {
                        load: LoadOp::Clear(Color::BLACK), store: StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None, timestamp_writes: timing(i == 0, i == 1), occlusion_query_set: None,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, group, &[]);
            pass.draw(0..3, 0..1);
        }
    }
}
