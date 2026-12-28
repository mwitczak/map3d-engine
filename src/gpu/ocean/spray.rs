use super::{buffer, image, sampler, Optics, HDR};
use wgpu::*;

pub(super) struct Spray {
    shader: ShaderModule,
    textures: [TextureView; 3],
    repeat: Sampler,
    bounded: bool,
    pipeline: Option<RenderPipeline>,
    bindings: Option<(TextureView, [BindGroup; 2])>,
    pub count: u32,
}

impl Spray {
    pub fn new(shader: ShaderModule, textures: [TextureView; 3], repeat: Sampler, bounded: bool) -> Self {
        Self { shader, textures, repeat, bounded, pipeline: None, bindings: None, count: 0 }
    }

    pub fn unbind(&mut self) {
        self.bindings = None;
    }

    pub fn draw(
        &mut self,
        device: &Device,
        encoder: &mut CommandEncoder,
        camera: &Buffer,
        parameters: &Buffer,
        optics: &Optics,
        targets: &super::super::Targets,
    ) {
        if self.count == 0 {
            return;
        }
        let pipeline = self.pipeline.get_or_insert_with(|| {
            device.create_render_pipeline(&RenderPipelineDescriptor {
                label: Some("sea spray"),
                layout: None,
                vertex: VertexState {
                    module: &self.shader,
                    entry_point: Some("sprayVertex"),
                    buffers: &[],
                    compilation_options: PipelineCompilationOptions {
                        constants: &[("boundedWater".into(), f64::from(self.bounded))].into(),
                        ..Default::default()
                    },
                },
                fragment: Some(FragmentState {
                    module: &self.shader,
                    entry_point: Some("sprayColor"),
                    compilation_options: Default::default(),
                    targets: &[Some(ColorTargetState {
                        format: HDR,
                        blend: Some(BlendState::ALPHA_BLENDING),
                        write_mask: ColorWrites::ALL,
                    })],
                }),
                primitive: PrimitiveState { topology: PrimitiveTopology::TriangleStrip, ..Default::default() },
                depth_stencil: None,
                multisample: MultisampleState::default(),
                multiview: None,
                cache: None,
            })
        });
        if self.bindings.as_ref().is_none_or(|(depth, _)| depth != &targets.depth) {
            let group = |n, entries| {
                device.create_bind_group(&BindGroupDescriptor {
                    label: Some("sea spray"),
                    layout: &pipeline.get_bind_group_layout(n),
                    entries,
                })
            };
            let linear = device.create_sampler(&SamplerDescriptor {
                min_filter: FilterMode::Linear,
                mag_filter: FilterMode::Linear,
                ..Default::default()
            });
            let world = [buffer(0, camera), sampler(4, &linear)]
                .into_iter()
                .chain(optics.entries().into_iter().filter(|e| matches!(e.binding, 12 | 38 | 39)))
                .collect::<Vec<_>>();
            let waves = [
                buffer(0, parameters),
                image(1, &self.textures[0]),
                image(2, &self.textures[1]),
                image(3, &self.textures[2]),
                sampler(4, &self.repeat),
                image(5, &targets.depth),
            ];
            self.bindings = Some((targets.depth.clone(), [group(0, &world), group(1, &waves)]));
        }
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("sea spray"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: targets.color(),
                resolve_target: None,
                ops: Operations { load: LoadOp::Load, store: StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        pass.set_pipeline(pipeline);
        for (i, group) in self.bindings.as_ref().unwrap().1.iter().enumerate() {
            pass.set_bind_group(i as u32, group, &[]);
        }
        pass.draw(0..4, 0..self.count);
    }
}
