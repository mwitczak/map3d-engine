use super::super::{particles, streams};
use super::{Part, Program, Timing, HDR};
use wgpu::*;

#[derive(Clone, Copy)]
enum Kind {
    Wire,
    Particle,
    Drop,
}

/// Render the late layers only when present, preserving the premultiplied
/// blend of additive and non-additive particles. The depth test in the
/// fragment reads every MSAA sample of the original depth target.
pub(super) struct Overlays {
    module: ShaderModule,
    still: bool,
    programs: [Option<Program<RenderPipeline>>; 3],
}

impl Overlays {
    pub fn new(module: ShaderModule, still: bool) -> Self {
        Self { module, still, programs: [None, None, None] }
    }

    pub(super) fn photo_wire(&self, device: &Device) -> Program<RenderPipeline> {
        make(device, &self.module, true, Kind::Wire, true)
    }

    pub fn unbind(&mut self) {
        for p in self.programs.iter_mut().flatten() {
            p.groups = [None, None];
        }
    }

    pub fn ready(&self, active: [bool; 3], index: usize) -> bool {
        self.programs.iter().zip(active).all(|(p, used)| !used || p.as_ref().is_some_and(|p| p.groups[index].is_some()))
    }

    pub fn bind(&mut self, device: &Device, entries: &[BindGroupEntry], index: usize, active: [bool; 3]) {
        for (kind, used) in [Kind::Wire, Kind::Particle, Kind::Drop].into_iter().zip(active) {
            if used {
                let p =
                    self.programs[kind as usize].get_or_insert_with(|| make(device, &self.module, self.still, kind, false));
                p.bind(device, entries, index);
            }
        }
    }

    pub fn draw<'a>(
        &self,
        encoder: &mut CommandEncoder,
        index: usize,
        target: &TextureView,
        wires: impl Iterator<Item = (&'a streams::Streams, u32)>,
        particles: Option<(&Buffer, u32)>,
        drops: std::ops::Range<u32>,
        timing: &mut Timing,
    ) {
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("weather overlay"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: target,
                resolve_target: None,
                ops: Operations { load: LoadOp::Load, store: StoreOp::Store },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: timing.timer.and_then(|t| t.pass(Part::WeatherOverlay, true, true)),
            occlusion_query_set: None,
        });
        let activate = |pass: &mut RenderPass, kind| {
            let p = self.programs[kind as usize].as_ref().unwrap();
            pass.set_pipeline(&p.pipeline);
            pass.set_bind_group(0, p.groups[index].as_ref().unwrap(), &[]);
        };
        let mut active = false;
        for (streams, count) in wires {
            if !active {
                activate(&mut pass, Kind::Wire);
                active = true;
            }
            streams.bind(&mut pass, false);
            pass.draw(0..count, 0..1);
        }
        if let Some((instances, count)) = particles {
            activate(&mut pass, Kind::Particle);
            pass.set_vertex_buffer(0, instances.slice(..));
            pass.draw(0..4, 0..count);
        }
        if !drops.is_empty() {
            activate(&mut pass, Kind::Drop);
            pass.draw(0..4, drops);
        }
        timing.drawn[Part::WeatherOverlay as usize] = true;
    }
}

fn make(device: &Device, module: &ShaderModule, still: bool, kind: Kind, mirror: bool) -> Program<RenderPipeline> {
    let (vertex, name, buffers) = match kind {
        Kind::Wire => ("vsWire", "airWire", streams::model_layouts().to_vec()),
        Kind::Particle => (
            "vsParticle",
            "airParticle",
            vec![VertexBufferLayout {
                array_stride: size_of::<particles::Instance>() as u64,
                step_mode: VertexStepMode::Instance,
                attributes: &const { vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Float32x2] },
            }],
        ),
        Kind::Drop => ("fall", "airDrop", Vec::new()),
    };
    let uses: &'static [u32] = match (still, kind) {
        (true, Kind::Drop) => &[0, 1, 2, 4, 7, 8, 9, 10, 11, 12, 38, 39, 40, 41, 42, 43, 44, 45, 46, 48, 49, 51],
        (true, _) => &[0, 1, 2, 4, 7, 8, 9, 10, 12, 17, 18, 22, 38, 39, 40, 41, 42, 43, 44, 45, 46, 48, 49, 51],
        (false, Kind::Drop) => &[0, 4, 11, 12, 38, 39, 42, 43, 44, 46, 47, 48, 49, 50, 53, 56, 57],
        (false, _) => &[0, 1, 2, 4, 7, 8, 9, 10, 12, 17, 18, 22, 38, 39, 42, 43, 44, 46, 47, 48, 49, 50, 53, 56, 57],
    };
    let color = ColorTargetState {
        format: HDR,
        // Wires and droplets attenuate the disc, additive sparks leave it alone.
        // A reflected photograph keeps range in alpha instead.
        blend: Some(BlendState {
            color: BlendState::PREMULTIPLIED_ALPHA_BLENDING.color,
            alpha: BlendComponent {
                src_factor: BlendFactor::Zero, dst_factor: BlendFactor::OneMinusSrcAlpha, operation: BlendOperation::Add,
            },
        }),
        write_mask: if mirror { ColorWrites::COLOR } else { ColorWrites::ALL },
    };
    let topology =
        if matches!(kind, Kind::Wire) { PrimitiveTopology::TriangleList } else { PrimitiveTopology::TriangleStrip };
    let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some(name),
        layout: None,
        vertex: VertexState {
            module,
            entry_point: Some(vertex),
            buffers: &buffers,
            compilation_options: Default::default(),
        },
        primitive: PrimitiveState { topology, ..Default::default() },
        depth_stencil: None,
        multisample: Default::default(),
        fragment: Some(FragmentState {
            module,
            entry_point: Some(name),
            compilation_options: Default::default(),
            targets: &[Some(color)],
        }),
        multiview: None,
        cache: None,
    });
    Program { name, uses, layout: pipeline.get_bind_group_layout(0), pipeline, groups: [None, None] }
}
