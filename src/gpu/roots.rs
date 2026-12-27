//! Where trunks, posts and shrubs stand, seen from straight above. The ground reads it to grow darker around them.

use super::{timer::{Part, Timer}, Frustum, TileBuffer};
use crate::{geometry::instances::Foot, Camera};
use glam::{Mat4, Vec3};
use wgpu::*;

/// Texels to a side, and the metres that they cover. The shader holds the second number too.
const SIZE: u32 = 1024;
const SPAN: f32 = 192.;
/// The map moves in steps of whole texels, so that nothing on it shifts against the ground.
const STEP: f32 = 6.;
/// The map lies this far ahead of the camera, since nothing behind it shows.
const AHEAD: f32 = 48.;
/// Occlusion, then the height of the foot above that of the map.
const FORMAT: TextureFormat = TextureFormat::Rg16Float;

#[derive(Clone)]
pub(super) struct Roots {
    view: TextureView,
    /// What draws the map, from the first frame that asks for it.
    maker: Option<(RenderPipeline, Buffer, BindGroup)>,
    /// The middle of the map as it was drawn last.
    drawn: Option<Vec3>,
}

/// The feet of a tile, which stay on the GPU as long as the tile does.
pub(super) fn buffer(device: &Device, queue: &Queue, feet: &[Foot]) -> Buffer {
    let buffer = device.create_buffer(&BufferDescriptor {
        label: Some("feet"), size: size_of_val(feet) as u64, mapped_at_creation: false,
        usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
    });
    queue.write_buffer(&buffer, 0, bytemuck::cast_slice(feet));
    buffer
}

fn texture(device: &Device, size: u32) -> TextureView {
    device.create_texture(&TextureDescriptor {
        label: Some("roots"), size: Extent3d { width: size, height: size, depth_or_array_layers: 1 },
        mip_level_count: 1, sample_count: 1, dimension: TextureDimension::D2, format: FORMAT,
        usage: TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT, view_formats: &[],
    }).create_view(&Default::default())
}

/// The middle of the map for a camera. The height keeps the numbers in the map small.
pub(super) fn middle(c: &Camera) -> Vec3 {
    let eye = Vec3::from(c.eye);
    let ahead = (Vec3::from(c.target) - eye).normalize_or_zero() * AHEAD;
    let snap = |v: f32, step: f32| (v / step).round() * step;
    Vec3::new(snap(eye.x + ahead.x, STEP), snap(eye.y + ahead.y, STEP), snap(eye.z, 32.))
}

/// A pillar around the map, as high as any land. Tiles outside it have nothing to add.
pub(super) fn pillar(at: Vec3) -> Frustum {
    let half = 0.5 * SPAN;
    Frustum::new(Mat4::orthographic_rh(-half, half, -half, half, 0., 4e4) * Mat4::look_to_rh(at + 2e4 * Vec3::Z, Vec3::NEG_Z, Vec3::Y))
}

impl Roots {
    /// One pixel, until a frame needs more.
    pub fn new(device: &Device) -> Self { Self { view: texture(device, 1), maker: None, drawn: None } }

    pub fn view(&self) -> &TextureView { &self.view }

    #[cfg(any(target_arch = "wasm32", test))]
    pub fn added_bytes(&self, before: &Self) -> u64 {
        match (&self.maker, &before.maker) {
            (Some((_, place, _)), None) => u64::from(SIZE * SIZE * 4) + place.size(),
            _ => 0,
        }
    }

    /// Draw the map again, because the scene changed.
    pub fn forget(&mut self) { self.drawn = None; }

    /// Create the map once. True means that it is new, so that bind groups must follow.
    pub fn provide(&mut self, device: &Device) -> bool {
        if self.maker.is_some() { return false; }
        let shader = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("roots"), source: ShaderSource::Wgsl(include_str!("../roots.wgsl").into()),
        });
        let most = BlendComponent { src_factor: BlendFactor::One, dst_factor: BlendFactor::One, operation: BlendOperation::Max };
        let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("roots"), layout: None,
            vertex: VertexState {
                module: &shader, entry_point: Some("vsFoot"), compilation_options: Default::default(),
                buffers: &[VertexBufferLayout {
                    array_stride: size_of::<Foot>() as u64, step_mode: VertexStepMode::Instance,
                    attributes: &vertex_attr_array![0 => Float32x3, 1 => Float32x3, 2 => Float32x3],
                }],
            },
            fragment: Some(FragmentState {
                module: &shader, entry_point: Some("shadeFoot"), compilation_options: Default::default(),
                targets: &[Some(ColorTargetState {
                    format: FORMAT, blend: Some(BlendState { color: most, alpha: most }), write_mask: ColorWrites::ALL,
                })],
            }),
            primitive: PrimitiveState { topology: PrimitiveTopology::TriangleStrip, ..Default::default() },
            depth_stencil: None, multisample: Default::default(), multiview: None, cache: None,
        });
        let place = device.create_buffer(&BufferDescriptor {
            label: Some("roots"), size: 16, mapped_at_creation: false, usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        let group = device.create_bind_group(&BindGroupDescriptor {
            label: Some("roots"), layout: &pipeline.get_bind_group_layout(0),
            entries: &[BindGroupEntry { binding: 0, resource: place.as_entire_binding() }],
        });
        self.view = texture(device, SIZE);
        self.maker = Some((pipeline, place, group));
        self.drawn = None;
        true
    }

    /// Draw the map if its middle moved on or the scene changed. True means that it was drawn.
    pub fn draw<'a>(&mut self, queue: &Queue, encoder: &mut CommandEncoder,
                    at: Vec3, tiles: impl Iterator<Item = &'a TileBuffer>, timer: Option<&Timer>) -> (bool, u32) {
        let Some((pipeline, place, group)) = self.maker.as_ref().filter(|_| self.drawn != Some(at)) else { return (false, 0) };
        let half = 0.5 * SPAN;
        queue.write_buffer(place, 0, bytemuck::cast_slice(&[at.x, at.y, at.z, half]));
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("roots"), color_attachments: &[Some(RenderPassColorAttachment {
                view: &self.view, resolve_target: None,
                ops: Operations { load: LoadOp::Clear(Color { r: 0., g: -1000., b: 0., a: 0. }), store: StoreOp::Store },
            })], depth_stencil_attachment: None,
            timestamp_writes: timer.and_then(|t| t.pass(Part::RootMap, true, true)), occlusion_query_set: None,
        });
        // Without feet the pass only clears the map.
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, group, &[]);
        let mut submissions = 0;
        for tile in tiles {
            for (buffer, count) in tile.all_feet() {
                pass.set_vertex_buffer(0, buffer.slice(..));
                pass.draw(0..4, 0..*count);
                submissions += u32::from(tile.streams.measured);
            }
        }
        drop(pass);
        self.drawn = Some(at);
        (true, submissions)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn camera(eye: [f32; 3], target: [f32; 3]) -> Camera {
        serde_json::from_value(serde_json::json!({ "eye": eye, "target": target, "up": [0, 0, 1], "fovY": 0.8,
            "near": 0.1, "far": 1000, "focus": 10, "blur": 0 })).unwrap()
    }

    #[test]
    fn the_map_moves_in_whole_texels_and_keeps_the_view_in_its_middle() {
        assert_eq!(STEP * SIZE as f32 / SPAN % 1., 0.);
        let source = include_str!("../roots.wgsl");
        assert!(include_str!("../world.wgsl").contains(&format!("const ROOTS_SPAN: f32 = {SPAN:.1};")) && source.contains("place.w"));
        for i in 0..200 {
            let [x, y] = [i as f32 * 1.7 - 90., 60. - i as f32 * 0.9];
            let (s, c) = (i as f32 * 0.37).sin_cos();
            let at = middle(&camera([x, y, 5.], [x + 50. * c, y + 50. * s, 4.]));
            // What the shader still shades: 120 metres from the eye, 40 degrees to each side.
            for turn in [-0.7f32, 0., 0.7] {
                let (ts, tc) = (i as f32 * 0.37 + turn).sin_cos();
                let far = Vec3::new(x + 120. * tc, y + 120. * ts, 0.);
                assert!((far - at).truncate().abs().max_element() < 0.5 * SPAN, "{i} {far} {at}");
            }
            assert_eq!([at.x % STEP, at.y % STEP], [0., 0.]);
        }
    }

    #[test]
    fn the_shader_is_valid() {
        use naga::valid::{Capabilities, ValidationFlags, Validator};
        let module = naga::front::wgsl::parse_str(include_str!("../roots.wgsl")).unwrap();
        Validator::new(ValidationFlags::all(), Capabilities::empty()).validate(&module).unwrap();
    }
}
