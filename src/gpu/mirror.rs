use super::{attachment, Inputs, Pipelines, Style, Targets, View, HDR};
use crate::geometry::Rare;
use crate::weather::Air;
use glam::{Mat4, Vec3, Vec4};
use wgpu::*;

/// The scene seen from below level water or wet ground.
pub(super) struct Mirror {
    pub color: TextureView,
    pub scratch: Option<TextureView>,
    pub index: usize,
    pub camera: Buffer,
    pub pipeline: Pipelines,
    pub air: Air,
    half: Extent3d,
    pub depth: TextureView,
}

/// What level water and wet ground show, as two layers of one texture.
pub(super) struct Reflections {
    pub size: Extent3d,
    pub view: TextureView,
    layers: [TextureView; 2],
    scratch: Option<(TextureView, TextureView)>,
}

pub(super) struct Layer<'a> {
    index: usize,
    reflections: &'a Reflections,
}

fn layered(device: &Device, half: Extent3d, layers: u32) -> Texture {
    device.create_texture(&TextureDescriptor {
        label: Some("reflections"), size: Extent3d { depth_or_array_layers: layers, ..half },
        mip_level_count: 1, sample_count: 1, dimension: TextureDimension::D2, format: HDR,
        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING, view_formats: &[],
    })
}

/// The dimension is given, since a texture with one layer would otherwise become a plain picture.
fn all(texture: &Texture) -> TextureView {
    texture.create_view(&TextureViewDescriptor { dimension: Some(TextureViewDimension::D2Array), ..Default::default() })
}

/// One pixel for scenes that reflect nothing. Both layers read it.
pub(super) fn blank(device: &Device) -> TextureView { all(&layered(device, Extent3d::default(), 1)) }

fn halved(size: Extent3d) -> Extent3d {
    Extent3d { width: size.width.div_ceil(2), height: size.height.div_ceil(2), depth_or_array_layers: 1 }
}

impl Reflections {
    pub fn new(device: &Device, size: Extent3d, photo: Option<&Targets>) -> Self {
        let texture = layered(device, halved(size), 2);
        let layers = [0, 1].map(|layer| texture.create_view(&TextureViewDescriptor {
            dimension: Some(TextureViewDimension::D2), base_array_layer: layer, array_layer_count: Some(1), ..Default::default()
        }));
        // The two reflected views finish in sequence before the main view
        // clears its attachments. Even half-resolution shots use this pair.
        let scratch = photo.map(|t| (t.hdr.clone(), t.depth.clone()));
        Self { size, view: all(&texture), layers, scratch }
    }

    pub fn layer(&self, index: usize) -> Layer<'_> { Layer { index, reflections: self } }
}

const SKIN: f32 = 0.05;
/// How far below its level wet ground may lie and still reflect whole objects, in metres.
const HOLLOW: f32 = 4.;

impl Mirror {
    #[allow(clippy::too_many_arguments)]
    pub fn new(device: &Device, shader: &ShaderModule, size: Extent3d, layer: Layer, world: Inputs, shelter: &TextureView,
               [cutouts, wires]: [bool; 2], rare: Rare, hollow: bool) -> Self {
        let half = halved(size);
        let camera = device.create_buffer(&BufferDescriptor {
            label: Some("mirror"), size: size_of::<View>() as u64, mapped_at_creation: false,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        let inputs = Inputs { camera: &camera, ..world };
        let mut pipeline = Pipelines::new(device, shader, inputs, Style { samples: 1, indirect: false, cutaway: false, hollow, rare });
        if cutouts { pipeline.support_cutouts(device, shader, inputs); }
        if wires { pipeline.support_wires(device, shader, inputs); }
        // A mirrored view draws the sky and leaves out rain and snow.
        let air = Air::new(device, shader, &camera, shelter, HDR, 1, false, world.optics);
        let index = layer.index;
        let (scratch, depth) = match &layer.reflections.scratch {
            Some((color, depth)) => (Some(color.clone()), depth.clone()),
            None => (None, attachment(device, half, TextureFormat::Depth32Float, 1)),
        };
        Self {
            color: layer.reflections.layers[index].clone(), scratch, depth, index,
            half, camera, pipeline, air,
        }
    }

    pub fn support_cutouts(&mut self, device: &Device, shader: &ShaderModule, world: Inputs) {
        let inputs = Inputs { camera: &self.camera, ..world };
        self.pipeline.support_cutouts(device, shader, inputs);
    }

    pub fn support_wires(&mut self, device: &Device, shader: &ShaderModule, world: Inputs) {
        let inputs = Inputs { camera: &self.camera, ..world };
        self.pipeline.support_wires(device, shader, inputs);
    }

    pub fn support_rare(&mut self, device: &Device, shader: &ShaderModule, world: Inputs, rare: Rare) {
        let inputs = Inputs { camera: &self.camera, ..world };
        self.pipeline.support_rare(device, shader, inputs, rare);
    }

    pub fn bind(&mut self, device: &Device, world: Inputs) {
        self.pipeline.bind(device, Inputs { camera: &self.camera, ..world });
        self.air.bind(device, &self.camera, world.shadows.unwrap()[3], world.optics);
    }

    pub fn pixels(&self) -> [f32; 2] { [2. / self.half.width as f32, 2. / self.half.height as f32] }

    pub fn photo(&self) -> bool { self.scratch.is_some() }

    pub fn pass<'a>(&self, encoder: &'a mut CommandEncoder, background: Vec3,
                    timestamp_writes: Option<RenderPassTimestampWrites>) -> RenderPass<'a> {
        let timestamp_writes = if self.photo() {
            timestamp_writes.filter(|t| t.beginning_of_pass_write_index.is_some())
                .map(|t| RenderPassTimestampWrites { end_of_pass_write_index: None, ..t })
        } else { timestamp_writes };
        let store = if self.photo() { StoreOp::Store } else { StoreOp::Discard };
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("mirror"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: self.scratch.as_ref().unwrap_or(&self.color), resolve_target: None, ops: Operations {
                    load: LoadOp::Clear(Color {
                        r: background.x as f64, g: background.y as f64, b: background.z as f64, a: 1.,
                    }), store: StoreOp::Store,
                },
            })],
            depth_stencil_attachment: Some(RenderPassDepthStencilAttachment {
                view: &self.depth, depth_ops: Some(Operations { load: LoadOp::Clear(1.), store }),
                stencil_ops: None,
            }), timestamp_writes, occlusion_query_set: None,
        });
        if self.photo() {
            pass.set_viewport(0., 0., self.half.width as f32, self.half.height as f32, 0., 1.);
            pass.set_scissor_rect(0, 0, self.half.width, self.half.height);
        }
        pass
    }
}

/// Reflect a view in level water. The near plane lies just above the water, so
/// that neither the surface nor anything below it shows up in the reflection.
pub(super) fn view(vp: Mat4, level: f32) -> Mat4 { reflect(vp, level, level + SKIN) }

/// Reflect a view in wet ground around a level. Real ground rises and falls, so the near
/// plane lies deeper, between the mirrored camera and the ground. The pipelines must be hollow.
pub(super) fn ground_view(vp: Mat4, level: f32, eye: f32) -> Mat4 {
    reflect(vp, level, level - HOLLOW.min(0.6 * (eye - level)))
}

fn reflect(vp: Mat4, level: f32, floor: f32) -> Mat4 {
    let flip = Mat4::from_translation(Vec3::Z * (2. * level)) * Mat4::from_scale(Vec3::new(1., 1., -1.));
    let mirrored = vp * flip;
    let water = Vec4::new(0., 0., 1., -floor);
    let inverse = mirrored.inverse();
    let local = inverse.transpose() * water;
    let corner = inverse * Vec4::new(local.x.signum(), local.y.signum(), 1., 1.);
    let near = water / water.dot(corner).max(1e-6);
    let rows = mirrored.transpose();
    Mat4::from_cols(rows.x_axis, rows.y_axis, near, rows.w_axis).transpose()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oblique_depth_recovers_only_the_leg_above_the_reflector() {
        let level = 2.5;
        let eye = Vec3::new(13., -60., 14.);
        let virtual_eye = Vec3::new(eye.x, eye.y, 2. * level - eye.z);
        let vp = Mat4::from_translation(Vec3::new(0.0004, -0.0007, 0.))
            * Mat4::perspective_rh(0.8, 1.6, 0.1, 2000.)
            * Mat4::look_at_rh(eye, Vec3::new(3., 5., 4.), Vec3::Z);
        for mirrored in [view(vp, level), ground_view(vp, level, eye.z)] {
            for hit in [Vec3::new(4., 8., 2.6), Vec3::new(-8., 90., 19.), Vec3::new(40., 750., 48.)] {
                let ray = (hit - virtual_eye).normalize();
                let start = virtual_eye + ray * ((level - virtual_eye.z) / ray.z);
                let depth = mirrored.project_point3(hit).z;
                let a = mirrored * start.extend(1.);
                let b = mirrored * ray.extend(0.);
                let d = (depth * a.w - a.z) / (b.z - depth * b.w);
                assert!((d - hit.distance(start)).abs() < 0.001 + 0.00002 * d);
                let full = eye.distance(start) + d;
                assert!((full - virtual_eye.distance(hit)).abs() < 0.001 + 0.00002 * full);
                assert!((mirrored.project_point3(hit).truncate() - vp.project_point3(start).truncate()).length() < 1e-5);
            }
        }
    }

    #[test]
    fn water_points_stay_in_place_and_the_scene_turns_over_around_them() {
        let vp = Mat4::perspective_rh(0.8, 1.6, 0.5, 900.)
            * Mat4::look_at_rh(Vec3::new(20., -60., 14.), Vec3::new(3., 5., 4.), Vec3::Z);
        let level = 2.5;
        let reflected = view(vp, level);
        for p in [Vec3::new(4., 8., level), Vec3::new(-9., 30., level)] {
            let (a, b) = (vp.project_point3(p), reflected.project_point3(p));
            assert!(a.truncate().distance(b.truncate()) < 1e-4);
            assert!(b.z < 0. && b.z > -0.01, "the surface itself is cut off");
        }
        let top = Vec3::new(4., 8., level + 6.);
        let below = Vec3::new(4., 8., level - 6.);
        assert!(vp.project_point3(below).truncate().distance(reflected.project_point3(top).truncate()) < 1e-4);
        let ground = ground_view(vp, level, 14.);
        for p in [top, Vec3::new(-9., 30., level), Vec3::new(4., 8., level - 3.)] {
            let (a, b) = (reflected.project_point3(p), ground.project_point3(p));
            assert!(a.truncate().distance(b.truncate()) < 1e-4, "both views agree on the picture");
            assert!((0.0..=1.0).contains(&b.z), "ground below the level stays: {b}");
        }
        assert!(ground.project_point3(Vec3::new(4., 8., level - 6.)).z < 0.);
        for eye in [level + 0.02, level + 1.2, level + 300.] {
            let low = Mat4::perspective_rh(0.8, 1.6, 0.1, 900.)
                * Mat4::look_at_rh(Vec3::new(20., -60., eye), Vec3::new(3., 5., eye - 0.5), Vec3::Z);
            assert!(ground_view(low, level, eye).is_finite(), "{eye}");
        }
        assert!((0.0..=1.0).contains(&reflected.project_point3(top).z));
        assert!(reflected.project_point3(below).z < 0.);
    }
}
