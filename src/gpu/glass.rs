use super::{streams::{capacity, Streams}, Depth, Engine, Frustum, TileBuffer, TileStore, HDR};
use crate::geometry::{glass::{Glazing, Pane}, pack_normal, InstanceState};
use crate::{CloseView, Frame, FrameDynamics, Point, Result};
use glam::{Mat4, Vec3};
use wgpu::*;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Vertex {
    position: Point,
    normal: [i16; 2],
    color: [u8; 4],
}

struct Draw<'a> {
    pane: &'a Pane,
    id: &'a str,
    actor: bool,
    order: usize,
    distance: f32,
    transform: Mat4,
    tint: Vec3,
}

impl Draw<'_> {
    fn append(self, vertices: &mut Vec<Vertex>) -> Result<()> {
        let normal = self.pane.normal(self.transform).ok_or("invalid glass normal")?;
        let normal = pack_normal(normal.to_array());
        let color = if self.pane.fixed { self.pane.color } else { self.pane.color * self.tint };
        let [r, g, b] = color.to_array().map(|x| (255. * x).round() as u8);
        let color = [r, g, b, self.pane.transmission];
        vertices.extend(self.pane.points.iter().map(|v| Vertex {
            position: self.transform.transform_point3(*v).to_array(), normal, color,
        }));
        Ok(())
    }
}

pub(super) struct Camera<'a> {
    pub clip: &'a Frustum,
    pub eye: Vec3,
    pub pupil: Vec3,
    pub forward: Vec3,
    pub close: Option<&'a CloseView>,
}

impl Camera<'_> {
    fn collect<'a>(&self, scene: &'a TileStore<TileBuffer>, frame: &'a Frame, dynamics: Option<&FrameDynamics>,
                   vertices: &mut Vec<Vertex>) -> Result<()> {
        let mut draws = Vec::new();
        let mut place = |glass: &'a Glazing, id: &'a str, world: Mat4, actor: Option<usize>, tint: Vec3| -> Result<()> {
            let mut relative = world;
            let at = match (self.close, actor) {
                (Some(view), Some(i)) => Vec3::from(view.actor_offsets[i]),
                _ => world.w_axis.truncate() - self.eye,
            };
            relative.w_axis = (at - self.pupil).extend(1.);
            let transform = if self.close.is_some() { relative } else { world };
            for (order, pane) in glass.panes.iter().enumerate() {
                let bounds = pane.transformed(world);
                if !bounds.min.is_finite() || !bounds.max.is_finite() { return Err("invalid glass transform".into()); }
                if !self.clip.meets(&bounds) { continue; }
                let center = 0.5 * pane.bounds.min + 0.5 * pane.bounds.max;
                let distance = self.forward.dot(relative.transform_point3(center));
                draws.push(Draw { pane, id, order, distance, actor: actor.is_some(), transform, tint });
            }
            Ok(())
        };
        for windows in scene.buffers().filter_map(|t| t.instances.glass.as_deref()) {
            if !self.clip.meets(&windows.bounds) { continue; }
            for item in &windows.fixed {
                let glass = scene.library.glazing(&item.model).expect("resident pane model");
                place(glass, &item.id, item.world, None, Vec3::ONE)?;
            }
        }
        for (i, actor) in frame.actors.iter().enumerate() {
            if let Some(glass) = scene.library.glazing(&actor.model) {
                let world = InstanceState::actor(actor, dynamics).world();
                place(glass, &actor.id, world, Some(i), actor.tint.into())?;
            }
        }
        draws.sort_unstable_by(|a, b| b.distance.total_cmp(&a.distance)
            .then_with(|| a.id.cmp(b.id)).then(a.actor.cmp(&b.actor)).then(a.order.cmp(&b.order)));
        vertices.clear();
        for draw in draws { draw.append(vertices)?; }
        Ok(())
    }
}

fn source(samples: u32) -> String {
    const PASS: &str = concat!(include_str!("../camera_depth.wgsl"), include_str!("../glass.wgsl"));
    super::overlay::after_world(&super::depth_shader(PASS, samples))
}

fn pipeline(device: &Device, samples: u32, depth: Depth) -> RenderPipeline {
    let shader = device.create_shader_module(ShaderModuleDescriptor {
        label: Some("glass"), source: ShaderSource::Wgsl(depth.shader(source(samples))),
    });
    let over = BlendComponent {
        src_factor: BlendFactor::One, dst_factor: BlendFactor::OneMinusSrcAlpha, operation: BlendOperation::Add,
    };
    let blend = BlendState { color: over, alpha: BlendComponent { src_factor: BlendFactor::Constant, ..over } };
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some("glass"), layout: None,
        vertex: VertexState {
            module: &shader, entry_point: Some("paneVertex"), compilation_options: Default::default(),
            buffers: &[VertexBufferLayout {
                array_stride: size_of::<Vertex>() as u64, step_mode: VertexStepMode::Vertex,
                attributes: &vertex_attr_array![0 => Float32x3, 1 => Snorm16x2, 2 => Unorm8x4],
            }],
        },
        fragment: Some(FragmentState {
            module: &shader, entry_point: Some("paneColor"),
            compilation_options: PipelineCompilationOptions {
                constants: &[("paneSamples".into(), f64::from(samples))].into(), ..Default::default()
            },
            targets: &[Some(ColorTargetState { format: HDR, blend: Some(blend), write_mask: ColorWrites::ALL })],
        }),
        primitive: PrimitiveState::default(), depth_stencil: None, multisample: Default::default(),
        multiview: None, cache: None,
    })
}

#[derive(Default)]
pub(super) struct Layer {
    vertices: Vec<Vertex>,
    stream: Option<Streams>,
    pipeline: Option<(u32, RenderPipeline)>,
    group: Option<(u32, BindGroup)>,
}

impl Layer {
    #[cfg(any(target_arch = "wasm32", test))]
    pub fn bytes(&self) -> u64 { self.stream.as_ref().map_or(0, |s| s.buffer.size()) }

    pub fn unbind(&mut self) { self.group = None; }

    pub fn draw(&mut self, engine: &Engine, encoder: &mut CommandEncoder, camera: Camera<'_>,
                frame: &Frame, dynamics: Option<&FrameDynamics>, inverted_alpha: f32) -> Result<()> {
        let scene = engine.scene.as_ref().expect("loaded scene");
        camera.collect(scene, frame, dynamics, &mut self.vertices)?;
        if self.vertices.is_empty() { return Ok(()); }

        let (device, samples) = (&engine.device, engine.samples);
        let data: &[u8] = bytemuck::cast_slice(&self.vertices);
        let bytes = data.len() as u64;
        if self.stream.as_ref().is_none_or(|s| s.buffer.size() < bytes) {
            let limit = device.limits().max_buffer_size;
            if bytes > limit { return Err("glass exceeds GPU buffer limit".into()); }
            self.stream = Some(Streams::reserve(device, "glass", capacity(bytes, limit)));
        }
        let buffer = &self.stream.as_ref().unwrap().buffer;
        engine.queue.write_buffer(buffer, 0, data);
        if self.pipeline.as_ref().is_none_or(|(n, _)| *n != samples) {
            self.pipeline = Some((samples, pipeline(device, samples, engine.depth)));
            self.group = None;
        }
        let (_, pipeline) = self.pipeline.as_ref().unwrap();
        if self.group.as_ref().is_none_or(|(n, _)| *n != samples) {
            let optics = engine.optics.entries();
            let group = device.create_bind_group(&BindGroupDescriptor {
                label: Some("glass"), layout: &pipeline.get_bind_group_layout(0),
                entries: &[
                    BindGroupEntry { binding: 0, resource: engine.camera.as_entire_binding() },
                    BindGroupEntry { binding: 68, resource: BindingResource::TextureView(&engine.targets.depth) },
                    optics[1].clone(), optics[2].clone(), optics[3].clone(), optics[4].clone(),
                ],
            });
            self.group = Some((samples, group));
        }
        let (_, group) = self.group.as_ref().unwrap();
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("glass"), color_attachments: &[Some(RenderPassColorAttachment {
                view: engine.targets.color(), resolve_target: None, ops: Operations { load: LoadOp::Load, store: StoreOp::Store },
            })],
            depth_stencil_attachment: None, timestamp_writes: None, occlusion_query_set: None,
        });
        pass.set_pipeline(pipeline);
        pass.set_blend_constant(Color { a: f64::from(inverted_alpha), ..Color::BLACK });
        pass.set_bind_group(0, group, &[]);
        pass.set_vertex_buffer(0, buffer.slice(..bytes));
        pass.draw(0..self.vertices.len() as u32, 0..1);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{geometry::Library, gpu::matrix, Actor, Source};
    use serde_json::json;

    #[test]
    fn glass_uses_only_camera_sky_and_opaque_depth_at_both_sample_counts() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        for code in [1, 4].into_iter().flat_map(|n| Depth::variants(source(n))) {
            let module = naga::front::wgsl::parse_str(&code).unwrap_or_else(|e| panic!("{}", e.emit_to_string(&code)));
            let info = Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
            let mut bindings = std::collections::BTreeSet::new();
            for (i, entry) in module.entry_points.iter().enumerate() {
                if matches!(entry.name.as_str(), "paneVertex" | "paneColor") {
                    for (handle, var) in module.global_variables.iter() {
                        if let Some(b) = &var.binding {
                            if !info.get_entry_point(i)[handle].is_empty() { bindings.insert((b.group, b.binding)); }
                        }
                    }
                }
            }
            assert!(bindings.into_iter().eq([0, 19, 37, 38, 39, 68].map(|b| (0, b))));
        }
    }

    #[test]
    fn panes_sort_by_view_depth_then_id_and_part_in_both_directions() {
        let part = |x: f32, fixed: bool| json!({
            "shape":"facets","material":"pane","size":[1,1,1],"center":[x,0,0],
            "yaw":0,"tilt":0,"taper":0,"repeat":1,"fixedColor":fixed,
            "triangles":[[[0,0,0],[0.2,0,0],[0,0,0.2]]]
        });
        let text = json!({
            "format":1,"id":"sheets","version":"1","glass":{"pane":0.94},
            "materials":{"pane":{"color":[1,1,1],"roughness":0.1,"metallic":0}},
            "models":{"pair":{"parts":[part(0., false),part(0.25, true)]}}
        }).to_string();
        let pack = Source { sha256: crate::content_hash(&text), text, priority: 0 };
        let scene = serde_json::from_value(json!({
            "format":1,"generator":1,"seed":0,"packs":[pack],"materials":{},"models":{},"tiles":[]
        })).unwrap();
        let store = TileStore::empty(Library::build(scene).unwrap().0);
        let actor = |id: &str, y, tint| Actor {
            id: id.into(), model: "pair".into(), at: [8192., y, 0.], yaw: 0., scale: [1.; 3], tint,
        };
        let actors = vec![actor("z", 2., [0., 0., 1.]), actor("a", 2., [1., 0., 0.]), actor("mid", 5., [0., 1., 0.])];
        let red = [255, 0, 0, 240];
        let green = [0, 255, 0, 240];
        let blue = [0, 0, 255, 240];
        assert_eq!(size_of::<Vertex>(), 20);
        for (y, sign, expected) in [(0., 1., [green, red, blue]), (10., -1., [red, blue, green])] {
            let camera = crate::Camera {
                eye: [8192., y, 0.], target: [8192., y + sign, 0.], up: [0., 0., 1.],
                fov_y: 1., near: 0.03, far: 6000., focus: 2., blur: 0., cutaway: None,
            };
            let frame = Frame { tick: 0, seconds: 0., camera, actors: actors.clone() };
            let view = CloseView {
                direction: [0., sign, 0.],
                actor_offsets: actors.iter().map(|a| [0.0002, a.at[1] - y, 0.]).collect(),
            };
            for close in [None, Some(&view)] {
                let depth = Depth::camera(close.is_some());
                let vp = matrix(&frame.camera, 1., close, depth).unwrap();
                let clip = Frustum::camera(vp, depth);
                let camera = Camera {
                    clip: &clip, eye: frame.camera.eye.into(), pupil: Vec3::X * 0.001, forward: vp.row(3).truncate(), close,
                };
                let mut vertices = Vec::new();
                camera.collect(&store, &frame, None, &mut vertices).unwrap();
                assert_eq!(vertices.len(), 18);
                for (pair, color) in vertices.chunks_exact(6).zip(expected) {
                    assert_eq!(pair[0].color, color);
                    assert_eq!(pair[3].color, [255, 255, 255, 240]);
                    assert_eq!(pair[0].normal, [0, -32767]);
                    let x = if close.is_some() { -0.0008 } else { 8192. };
                    assert!((pair[0].position[0] - x).abs() < 1e-6);
                }
            }
        }
    }
}
