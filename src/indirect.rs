use crate::gpu::{attachment, depth_shader, HDR};
use std::ops::Range;
use wgpu::*;

pub(crate) const SURFACE: TextureFormat = TextureFormat::Rgba8UnormSrgb;
const GEOMETRY: TextureFormat = TextureFormat::Rgba32Float;

/// Without probes the even light depends on the slope alone.
pub(crate) const PLAIN: &str = concat!(include_str!("indirect.wgsl"), "
fn fillAt(p: vec2i, z: f32, n: vec3f, up: f32) -> vec3f { return fill(up); }
fn fillAcross(p: vec2i, up: f32) -> vec3f { return fill(up); }
");
pub(crate) const PROBED: &str = concat!(include_str!("indirect.wgsl"), include_str!("gi_probes.wgsl"), include_str!("indirect_probes.wgsl"));
pub(crate) const GATHER: Range<usize> = 0..2;
pub(crate) const COMPOSE: Range<usize> = 2..3;

/// Frames with and without probes use different pipelines, so that probes never touch the plain image.
struct Fill {
    prepare: RenderPipeline,
    compose: RenderPipeline,
}

pub(crate) struct Indirect {
    samples: u32,
    plain: Fill,
    probed: Option<Fill>,
    gather: RenderPipeline,
}

struct Groups {
    prepare: BindGroup,
    compose: BindGroup,
}

pub(crate) struct Targets {
    surface: TextureView,
    multisampled: Option<TextureView>,
    geometry: TextureView,
    radiance: TextureView,
    gathered: TextureView,
    pub composed: TextureView,
    plain: Groups,
    probed: Option<Groups>,
    gather: BindGroup,
}

fn half(size: Extent3d) -> Extent3d {
    Extent3d { width: size.width.div_ceil(2), height: size.height.div_ceil(2), ..size }
}

fn shader(device: &Device, source: &'static str, samples: u32) -> ShaderModule {
    device.create_shader_module(ShaderModuleDescriptor {
        label: Some("indirect"), source: ShaderSource::Wgsl(depth_shader(source, samples)),
    })
}

fn pass(device: &Device, shader: &ShaderModule, samples: u32, name: &str, formats: &[TextureFormat]) -> RenderPipeline {
    let targets: Vec<_> = formats.iter().map(|&f| Some(f.into())).collect();
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some(name), layout: None,
        vertex: VertexState {
            module: shader, entry_point: Some("fullscreen"), buffers: &[],
            compilation_options: Default::default(),
        },
        fragment: Some(FragmentState {
            module: shader, entry_point: Some(name), targets: &targets,
            compilation_options: PipelineCompilationOptions {
                constants: &[("depthSamples".into(), f64::from(samples))].into(),
                ..Default::default()
            },
        }),
        primitive: PrimitiveState::default(), depth_stencil: None,
        multisample: Default::default(), multiview: None, cache: None,
    })
}

/// Automatic layouts hold only the bindings that a pass reads.
fn group(device: &Device, pipeline: &RenderPipeline, camera: &Buffer, views: &[(u32, &TextureView)],
         probes: &[BindGroupEntry]) -> BindGroup {
    let entries: Vec<_> = [BindGroupEntry { binding: 0, resource: camera.as_entire_binding() }].into_iter()
        .chain(views.iter().map(|&(binding, view)| BindGroupEntry { binding, resource: BindingResource::TextureView(view) }))
        .chain(probes.iter().cloned()).collect();
    device.create_bind_group(&BindGroupDescriptor {
        label: Some("indirect"), layout: &pipeline.get_bind_group_layout(0), entries: &entries,
    })
}

impl Fill {
    fn new(device: &Device, shader: &ShaderModule, samples: u32) -> Self {
        Self {
            prepare: pass(device, shader, samples, "prepare", &[GEOMETRY, HDR]),
            compose: pass(device, shader, samples, "compose", &[HDR]),
        }
    }

    fn groups(&self, device: &Device, camera: &Buffer, [hdr, depth, surface, geometry, gathered]: [&TextureView; 5],
              probes: &[BindGroupEntry]) -> Groups {
        let seen = [(1, hdr), (2, depth), (3, surface)];
        Groups {
            prepare: group(device, &self.prepare, camera, &seen, probes),
            compose: group(device, &self.compose, camera, &[seen[0], seen[1], seen[2], (4, geometry), (6, gathered)], probes),
        }
    }
}

impl Indirect {
    pub fn new(device: &Device, samples: u32) -> Self {
        let shader = shader(device, PLAIN, samples);
        Self {
            samples, plain: Fill::new(device, &shader, samples), probed: None,
            gather: pass(device, &shader, samples, "gather", &[HDR]),
        }
    }

    pub fn rebind(&self, device: &Device, camera: &Buffer, hdr: &TextureView, depth: &TextureView,
                  targets: &mut Targets, sky: &BindGroupEntry) {
        targets.plain = self.plain.groups(device, camera, [hdr, depth, &targets.surface, &targets.geometry, &targets.gathered],
            std::slice::from_ref(sky));
        targets.probed = None;
    }

    /// Prepare `targets` for a frame with probes.
    pub fn provide_probes(&mut self, device: &Device, camera: &Buffer, hdr: &TextureView, depth: &TextureView,
                          targets: &mut Targets, probes: &[BindGroupEntry], sky: &BindGroupEntry) {
        if targets.probed.is_some() { return; }
        let fill = self.probed.get_or_insert_with(|| Fill::new(device, &shader(device, PROBED, self.samples), self.samples));
        let bindings: Vec<_> = probes.iter().chain([sky]).cloned().collect();
        targets.probed = Some(fill.groups(device, camera, [hdr, depth, &targets.surface, &targets.geometry, &targets.gathered], &bindings));
    }

    pub fn targets(&self, device: &Device, size: Extent3d, camera: &Buffer, hdr: &TextureView,
                   depth: &TextureView, samples: u32, sky: &BindGroupEntry) -> Targets {
        let surface = attachment(device, size, SURFACE, 1);
        let multisampled = (samples > 1).then(|| attachment(device, size, SURFACE, samples));
        let geometry = attachment(device, half(size), GEOMETRY, 1);
        let radiance = attachment(device, half(size), HDR, 1);
        let gathered = attachment(device, half(size), HDR, 1);
        let composed = attachment(device, size, HDR, 1);
        Targets {
            plain: self.plain.groups(device, camera, [hdr, depth, &surface, &geometry, &gathered], std::slice::from_ref(sky)), probed: None,
            gather: group(device, &self.gather, camera, &[(4, &geometry), (5, &radiance)], &[]),
            surface, multisampled, geometry, radiance, gathered, composed,
        }
    }

    /// Draw some of the steps: `GATHER` reads the light of the scene and `COMPOSE` adds the result to it.
    /// `probes` asks for their light, after `provide_probes`.
    pub fn draw<'a>(&self, encoder: &mut CommandEncoder, t: &Targets, steps: Range<usize>, probes: bool,
                    timing: impl Fn(bool, bool) -> Option<RenderPassTimestampWrites<'a>>) {
        let probed = self.probed.as_ref().zip(t.probed.as_ref()).filter(|_| probes);
        let (fill, groups) = probed.unwrap_or((&self.plain, &t.plain));
        for (i, (label, pipeline, group, outputs)) in [
            ("prepare", &fill.prepare, &groups.prepare, &[&t.geometry, &t.radiance][..]),
            ("gather", &self.gather, &t.gather, &[&t.gathered]),
            ("compose", &fill.compose, &groups.compose, &[&t.composed]),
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
