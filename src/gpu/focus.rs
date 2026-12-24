use super::{attachment, depth_shader, HDR};
use crate::{Camera, DepthOfField};
use wgpu::*;

/// Side of a tile in `focus.wgsl`. The widest blur in layer pixels fits into one.
const TILE: u32 = 16;
/// Largest blur radius in output pixels.
pub(crate) const WIDEST: f32 = 2. * TILE as f32;

/// Blur with separate layers in front of the focus and behind it.
pub(super) struct Focus {
    separate: RenderPipeline,
    widest: RenderPipeline,
    around: RenderPipeline,
    gather: RenderPipeline,
    soften: RenderPipeline,
    focused: RenderPipeline,
}

pub(super) struct Targets {
    /// Back and front layer, twice, because a pass cannot read what it writes.
    layers: [[TextureView; 2]; 2],
    tiles: [TextureView; 2],
    groups: [BindGroup; 6],
    pub color: TextureView,
}

/// Focus distance and largest radius, then the falloff in front of the focus and behind it.
/// Nothing when no pixel can get blurred.
pub(super) fn uniform(options: Option<&DepthOfField>, camera: &Camera) -> Option<[f32; 4]> {
    options.filter(|o| o.radius > 0.)
        .map(|o| [o.focus.unwrap_or(camera.focus), o.radius, o.near_falloff, o.far_falloff])
}

fn smaller(size: Extent3d, by: u32) -> Extent3d {
    Extent3d { width: size.width.div_ceil(by), height: size.height.div_ceil(by), ..size }
}

impl Focus {
    pub fn new(device: &Device, samples: u32, indirect: bool) -> Self {
        let source = concat!(include_str!("../lens.wgsl"), include_str!("../focus.wgsl"));
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("focus"), source: ShaderSource::Wgsl(depth_shader(source, samples)),
        });
        let constants = [("contact".into(), f64::from(!indirect)), ("halfContact".into(), f64::from(!indirect && samples == 1)),
            ("depthSamples".into(), f64::from(samples))].into();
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
                    compilation_options: PipelineCompilationOptions { constants: &constants, ..Default::default() },
                }),
                primitive: PrimitiveState::default(), depth_stencil: None,
                multisample: Default::default(), multiview: None, cache: None,
            })
        };
        Self {
            separate: pass("separate", &[HDR, HDR]),
            widest: pass("widest", &[TextureFormat::R16Float]),
            around: pass("around", &[TextureFormat::R16Float]),
            gather: pass("gather", &[HDR, HDR]),
            soften: pass("soften", &[HDR, HDR]),
            focused: pass("focused", &[HDR]),
        }
    }

    pub fn targets(&self, device: &Device, size: Extent3d, camera: &Buffer, color: &TextureView,
                   depth: &TextureView, contact: &TextureView) -> Targets {
        let half = smaller(size, 2);
        let layers = [(); 2].map(|()| [(); 2].map(|()| attachment(device, half, HDR, 1)));
        let tiles = [(); 2].map(|()| attachment(device, smaller(half, TILE), TextureFormat::R16Float, 1));
        let sampler = device.create_sampler(&SamplerDescriptor {
            min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
        });
        // Automatic layouts hold only the bindings that a pass reads.
        let group = |pipeline: &RenderPipeline, scene: bool, views: &[(u32, &TextureView)]| {
            let mut entries: Vec<_> = views.iter().map(|&(binding, view)| BindGroupEntry {
                binding, resource: BindingResource::TextureView(view),
            }).collect();
            if scene {
                entries.extend([
                    BindGroupEntry { binding: 0, resource: camera.as_entire_binding() },
                    BindGroupEntry { binding: 1, resource: BindingResource::TextureView(color) },
                    BindGroupEntry { binding: 2, resource: BindingResource::TextureView(depth) },
                    BindGroupEntry { binding: 4, resource: BindingResource::Sampler(&sampler) },
                    BindGroupEntry { binding: 5, resource: BindingResource::TextureView(contact) },
                ]);
            }
            device.create_bind_group(&BindGroupDescriptor {
                label: Some("focus"), layout: &pipeline.get_bind_group_layout(0), entries: &entries,
            })
        };
        let [[back, front], [wide_back, wide_front]] = &layers;
        let groups = [
            group(&self.separate, true, &[]),
            group(&self.widest, false, &[(9, front)]),
            group(&self.around, false, &[(10, &tiles[0])]),
            group(&self.gather, false, &[(8, back), (9, front), (10, &tiles[1])]),
            group(&self.soften, false, &[(8, wide_back), (9, wide_front), (10, &tiles[1])]),
            group(&self.focused, true, &[(8, back), (9, front)]),
        ];
        Targets { groups, color: attachment(device, size, HDR, 1), layers, tiles }
    }

    pub fn draw<'a>(&self, encoder: &mut CommandEncoder, t: &Targets,
                    timing: impl Fn(bool, bool) -> Option<RenderPassTimestampWrites<'a>>) {
        let [[back, front], [wide_back, wide_front]] = &t.layers;
        let passes = [
            (&self.separate, &[back, front][..]),
            (&self.widest, &[&t.tiles[0]]),
            (&self.around, &[&t.tiles[1]]),
            (&self.gather, &[wide_back, wide_front]),
            (&self.soften, &[back, front]),
            (&self.focused, &[&t.color]),
        ];
        let last = passes.len() - 1;
        for (i, ((pipeline, outputs), group)) in passes.into_iter().zip(&t.groups).enumerate() {
            let attachments: Vec<_> = outputs.iter().map(|view| Some(RenderPassColorAttachment {
                view, resolve_target: None,
                ops: Operations { load: LoadOp::Clear(Color::TRANSPARENT), store: StoreOp::Store },
            })).collect();
            let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
                label: Some("focus"), color_attachments: &attachments,
                depth_stencil_attachment: None, timestamp_writes: timing(i == 0, i == last), occlusion_query_set: None,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, group, &[]);
            pass.draw(0..3, 0..1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_focus_follows_the_camera_and_no_radius_means_no_passes() {
        let frame: crate::Frame = serde_json::from_str(include_str!("../../fixtures/frame.json")).unwrap();
        let camera = &frame.camera;
        assert_eq!(uniform(None, camera), None);
        let mut options: DepthOfField = serde_json::from_str("{}").unwrap();
        assert_eq!(uniform(Some(&options), camera), Some([camera.focus, 8., 0.85, 0.85]));
        (options.focus, options.near_falloff) = (Some(40.), 0.3);
        assert_eq!(uniform(Some(&options), camera), Some([40., 8., 0.3, 0.85]));
        options.radius = 0.;
        assert_eq!(uniform(Some(&options), camera), None);
    }

    #[test]
    fn the_widest_blur_stays_within_the_neighbouring_tiles() {
        let source = include_str!("../focus.wgsl");
        assert!(source.contains(&format!("const TILE = {TILE};")));
        assert!(0.5 * WIDEST <= TILE as f32);
    }
}
