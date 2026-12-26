use super::{attachment, extent, streams::Pipelines, View};
use crate::{lighting::{Light, SPOT_EDGE}, Camera, Result};
use glam::{Mat4, Vec3, Vec3Swizzles};
use wgpu::*;

/// Widths of the square shadow maps in pixels.
#[derive(Clone, Copy)]
pub(crate) struct ShadowSizes {
    pub far: u32,
    pub near: u32,
    pub spot: u32,
}

#[cfg(not(target_arch = "wasm32"))]
impl Default for ShadowSizes {
    fn default() -> Self { Self { far: 1536, near: 1536, spot: 1024 } }
}

/// Surfaces closer than this to a spot light let its light through, so that a lamp can sit inside its housing.
const SPOT_NEAR: f32 = 0.3;
/// Texels around the cone, for the filter at its edge.
const SPOT_BORDER: f32 = 4.;
/// Largest filter radius of each cascade in texels. The shader holds the first one too.
const WIDEST_FAR: f32 = 7.;
const WIDEST_NEAR: f32 = 10.;

/// A depth map with its own copy of the view, in which `light_vp` belongs to this map.
#[derive(Clone)]
pub(super) struct DepthMap {
    pub map: TextureView,
    pub camera: Buffer,
    pub casters: Pipelines,
}

impl DepthMap {
    fn new(device: &Device, label: &'static str, size: u32, casters: &Pipelines, cards: &Buffer) -> Result<Self> {
        let camera = device.create_buffer(&BufferDescriptor {
            label: Some(label), size: size_of::<View>() as u64, mapped_at_creation: false,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        });
        let casters = casters.twin(device, &camera, cards);
        Ok(Self { map: depth(device, size)?, camera, casters })
    }

    pub fn write(&self, queue: &Queue, view: &View, light: Mat4) {
        queue.write_buffer(&self.camera, 0, bytemuck::bytes_of(&View { light_vp: light.to_cols_array(), ..*view }));
    }
}

fn depth(device: &Device, size: u32) -> Result<TextureView> {
    Ok(attachment(device, extent(size, size)?, TextureFormat::Depth32Float, 1))
}

/// The far cascade of the sun, and maps that exist from the first frame that needs them.
#[derive(Clone)]
pub(super) struct Shadows {
    pub sizes: ShadowSizes,
    pub far: TextureView,
    pub near: Option<DepthMap>,
    pub spot: Option<DepthMap>,
    /// The highest surface over each place, without leaf cards and actors.
    pub shelter: Option<DepthMap>,
    unused: TextureView,
}

impl Shadows {
    pub fn new(device: &Device, sizes: ShadowSizes) -> Result<Self> {
        for size in [sizes.near, sizes.spot] { extent(size, size)?; }
        Ok(Self { sizes, far: depth(device, sizes.far)?, near: None, spot: None, shelter: None, unused: depth(device, 1)? })
    }

    /// The far, near, spot and shelter maps for the shaders that read them.
    pub fn maps(&self) -> [&TextureView; 4] {
        let [near, spot, shelter] = [&self.near, &self.spot, &self.shelter].map(|m| m.as_ref().map_or(&self.unused, |m| &m.map));
        [&self.far, near, spot, shelter]
    }

    /// Texture and camera payload allocated on demand by the offscreen view.
    #[cfg(any(target_arch = "wasm32", test))]
    pub fn added_bytes(&self, before: &Self) -> u64 {
        [
            (&self.near, &before.near, self.sizes.near),
            (&self.spot, &before.spot, self.sizes.spot),
            (&self.shelter, &before.shelter, SHELTER_SIZE),
        ].into_iter().map(|(new, old, size)| match (new, old) {
            (Some(map), None) => u64::from(size).pow(2) * 4 + map.camera.size(),
            _ => 0,
        }).sum()
    }

    /// Create the maps that a frame needs. True when the shaders must be bound again.
    pub fn provide(&mut self, device: &Device, [near, spot, shelter]: [bool; 3], casters: &Pipelines, cards: &Buffer) -> Result<bool> {
        let mut created = false;
        for (wanted, slot, label, size) in [
            (near, &mut self.near, "near shadow", self.sizes.near), (spot, &mut self.spot, "spot shadow", self.sizes.spot),
        ] {
            if wanted && slot.is_none() {
                *slot = Some(DepthMap::new(device, label, size, casters, cards)?);
                created = true;
            }
        }
        if shelter && self.shelter.is_none() {
            let map = DepthMap::new(device, "shelter", SHELTER_SIZE, casters, cards)?;
            self.shelter = Some(DepthMap { casters: map.casters.without_cutouts(), ..map });
            created = true;
        }
        Ok(created)
    }

    /// Follow a change of the pipelines that draw the far cascade.
    pub fn follow(&mut self, device: &Device, casters: &Pipelines, cards: &Buffer) {
        for slot in [&mut self.near, &mut self.spot].into_iter().flatten() {
            slot.casters = casters.twin(device, &slot.camera, cards);
        }
    }
}

/// Sunlight on a square of `radius` around a centre, moved in whole texels. Casters
/// count up to twice the `reach` towards the sun, and surfaces as far behind the centre.
pub(super) fn sun_projection(center: Vec3, sun: Vec3, radius: f32, reach: f32, size: u32) -> Mat4 {
    let up = if sun.z.abs() > 0.999 { Vec3::Y } else { Vec3::Z };
    let mut light = Mat4::orthographic_rh(-radius, radius, -radius, radius, 0.1, 4. * reach)
        * Mat4::look_to_rh(center + sun * (2. * reach), -sun, up);
    let scale = size as f32 * 0.5;
    light.w_axis.x = (light.w_axis.x * scale).round() / scale;
    light.w_axis.y = (light.w_axis.y * scale).round() / scale;
    light
}

/// The detailed cascade in front of the camera.
pub(super) struct NearCascade {
    pub light: Mat4,
    /// Offset along the normal in metres, depth bias, filter texels per unit of depth, and the widest filter in texels.
    pub filter: [f32; 4],
    /// Border for casters just outside, in clip units.
    pub margin: f32,
}

impl NearCascade {
    pub fn new(c: &Camera, sun: Vec3, range: f32, far_range: f32, sizes: ShadowSizes) -> Self {
        let radius = range.min(far_range);
        // The same depth as in the far cascade, so that both hold the same tall casters.
        let light = sun_projection(near_center(c, radius), sun, radius, far_range, sizes.near);
        let texel = 2. * radius / sizes.near as f32;
        let far_texel = 2. * far_range / sizes.far as f32;
        let widest = (WIDEST_FAR * far_texel / texel).clamp(WIDEST_FAR, WIDEST_NEAR);
        let depth = 4. * far_range;
        Self { light, filter: [texel, 0.5 * texel / depth, depth / texel, widest], margin: 2. * (widest + 2.) / sizes.near as f32 }
    }
}

/// The square starts where the lower edge of the picture meets the level of the
/// target, and does not go past the target. A low camera gets the ground ahead of it.
fn near_center(c: &Camera, radius: f32) -> Vec3 {
    let (eye, target) = (Vec3::from(c.eye), Vec3::from(c.target));
    let ahead = (target - eye).xy();
    let distance = ahead.length();
    let height = eye.z - target.z;
    let down = height.atan2(distance) + 0.5 * c.fov_y;
    let start = if height <= 0. || down >= std::f32::consts::FRAC_PI_2 { 0. }
        else if down <= 0. { distance } else { height / down.tan() };
    let along = (start + 0.9 * radius).min(distance);
    if distance < 1e-3 { return target; }
    (eye.xy() + ahead * (along / distance)).extend(target.z)
}

/// Width of the shelter map in pixels.
const SHELTER_SIZE: u32 = 2048;
/// Rain and snow fall up to this far from the camera, in metres.
const PRECIPITATION: f32 = 28.;
/// Radius in metres in which something must cover most of the ground to keep it dry. Wires and poles do not.
const COVER: f32 = 0.6;

/// The ground around the camera from straight above. It moves in large steps, so one map lasts many frames.
#[derive(Clone, Copy, PartialEq)]
pub(super) struct Shelter {
    pub view: Mat4,
    /// Filter radius in the units of `uv`.
    pub filter: f32,
}

impl Shelter {
    pub fn new(c: &Camera, range: f32) -> Self {
        let step = range / 8.;
        let (eye, target) = (Vec3::from(c.eye), Vec3::from(c.target));
        // As far ahead as the precipitation around the camera allows.
        let ahead = (target - eye).xy().clamp_length_max((range - PRECIPITATION - step).max(0.));
        let center = ((eye.xy() + ahead) / step).round() * step;
        let height = (target.z / 16.).round() * 16.;
        Self { view: sun_projection(center.extend(height), Vec3::Z, range, range.max(150.), SHELTER_SIZE), filter: 0.5 * COVER / range }
    }
}

/// The view from a spot light over its whole cone, up to its reach.
pub(super) fn spot_projection(light: &Light, size: u32) -> Mat4 {
    let (at, forward) = (Vec3::from_slice(&light.position), Vec3::from_slice(&light.forward));
    let reach = light.position[3];
    let up = if forward.z.abs() > 0.99 { Vec3::Y } else { Vec3::Z };
    let near = SPOT_NEAR.min(0.5 * reach);
    Mat4::perspective_rh(2. * spot_slope(size).atan(), 1., near, reach) * Mat4::look_to_rh(at, forward, up)
}

/// Half the width of the spot map at a distance of one metre.
fn spot_slope(size: u32) -> f32 {
    SPOT_EDGE.acos().tan() / (1. - 2. * SPOT_BORDER / size as f32)
}

/// Width of a texel of the spot map in metres, per metre of distance.
pub(super) fn spot_texel(size: u32) -> f32 { 2. * spot_slope(size) / size as f32 }

#[cfg(test)]
mod tests {
    use super::*;

    const SUN: Vec3 = Vec3::new(-0.6, -0.48, 0.64);
    const SIZES: ShadowSizes = ShadowSizes { far: 4096, near: 2048, spot: 1024 };

    fn camera(eye: [f32; 3], target: [f32; 3]) -> Camera {
        let frame: crate::Frame = serde_json::from_str(include_str!("../../fixtures/frame.json")).unwrap();
        Camera { eye, target, fov_y: 0.6, ..frame.camera }
    }

    fn inside(light: Mat4, p: Vec3) -> bool {
        let q = light.project_point3(p);
        q.x.abs() < 1. && q.y.abs() < 1. && (0.0..=1.0).contains(&q.z)
    }

    #[test]
    fn shadow_translation_moves_by_whole_texels() {
        let (radius, size) = (48., 1536);
        let texel = 2. * radius / size as f32;
        let projection = |fraction| sun_projection(Vec3::X * (texel * fraction), Vec3::Z, radius, radius, size);
        assert_eq!(projection(0.), projection(0.45));
        let step = (projection(0.55).w_axis.x - projection(0.).w_axis.x).abs();
        assert_eq!(step, 2. / size as f32);
    }

    #[test]
    fn a_moving_near_cascade_keeps_every_place_at_the_same_point_of_a_texel() {
        let fraction = |x: f32| {
            let c = camera([x, 0.37 * x, 7.], [x + 8., 60. + 0.37 * x, 2.]);
            let p = NearCascade::new(&c, SUN, 40., 180., SIZES).light.project_point3(Vec3::new(12., 40., 1.));
            (p.truncate() * SIZES.near as f32 * 0.5).to_array()
        };
        let still = fraction(0.);
        for x in [0.013, 0.31, 2.7, 11.9] {
            for (a, b) in fraction(x).into_iter().zip(still) {
                let moved = a - b;
                assert!((moved - moved.round()).abs() < 0.02, "{x}: {moved}");
            }
        }
    }

    #[test]
    fn the_near_cascade_covers_the_ground_ahead_of_a_low_camera_with_smaller_texels() {
        let c = camera([0., 0., 7.5], [0., 60., 2.]);
        let near = NearCascade::new(&c, SUN, 40., 180., SIZES);
        let far = sun_projection(Vec3::from(c.target), SUN, 180., 180., SIZES.far);
        for y in [16., 30., 50., 80.] {
            assert!(inside(near.light, Vec3::new(0., y, 2.)), "{y}");
        }
        assert!(!inside(near.light, Vec3::new(0., 160., 2.)));
        assert!(inside(far, Vec3::new(0., 160., 2.)), "the far cascade takes over");
        let width = |m: Mat4, size: u32| 2. / (m.row(0).truncate().length() * size as f32);
        assert!((width(near.light, SIZES.near) - 80. / 2048.).abs() < 1e-6);
        assert!(width(near.light, SIZES.near) < 0.5 * width(far, SIZES.far));
        assert_eq!(near.filter[0], 80. / 2048.);
    }

    #[test]
    fn both_cascades_hold_the_same_tall_casters() {
        let c = camera([0., 0., 7.5], [0., 60., 2.]);
        let near = NearCascade::new(&c, SUN, 20., 180., SIZES).light;
        let center = near_center(&c, 20.);
        for along in [-300., 0., 300.] {
            assert!(inside(near, center + SUN * along), "{along}");
        }
    }

    #[test]
    fn the_near_center_stays_between_the_camera_and_the_target() {
        let target = [30., 40., 5.];
        assert_eq!(near_center(&camera([30., 40., 90.], target), 40.), Vec3::from(target), "straight down");
        assert_eq!(near_center(&camera([27., 36., 9.], target), 40.), Vec3::from(target), "a close target");
        let far = near_center(&camera([-270., -360., 60.], target), 40.);
        let on_line = (far.x + 270.) / 300. - (far.y + 360.) / 400.;
        assert!(on_line.abs() < 1e-5 && far.z == 5. && far.x < 30.);
        let below = near_center(&camera([0., 0., 1.], [0., 100., 5.]), 40.);
        assert!((below.y - 36.).abs() < 1e-4, "looking up starts at the camera");
        for (eye, up) in [([0., 0., 40.], [0., 0., 40.]), ([0., 0., 3.], [0., 400., 2.])] {
            assert!(near_center(&camera(eye, up), 40.).is_finite());
        }
    }

    #[test]
    fn a_near_range_beyond_the_far_one_is_limited_to_it() {
        let c = camera([0., 0., 7.5], [0., 60., 2.]);
        let near = NearCascade::new(&c, SUN, 500., 100., SIZES);
        assert_eq!(near.filter[0], 200. / 2048.);
        assert!((WIDEST_FAR..=WIDEST_NEAR).contains(&near.filter[3]));
    }

    #[test]
    fn the_shelter_map_looks_straight_down_and_holds_the_precipitation_around_the_camera() {
        let c = camera([10., -20., 6.], [40., 90., 2.]);
        let shelter = Shelter::new(&c, 80.);
        for (x, y) in [(-15., -20.), (35., -20.), (10., -45.), (10., 5.), (30., 60.)] {
            for z in [-20., 2., 120.] { assert!(inside(shelter.view, Vec3::new(x, y, z)), "{x} {y} {z}"); }
        }
        let depth = |z| shelter.view.project_point3(Vec3::new(20., 10., z));
        assert!(depth(9.).z < depth(2.).z && depth(9.).truncate() == depth(2.).truncate(), "a deck covers the road below it");
        let width = 2. / shelter.view.row(0).truncate().length();
        assert!((shelter.filter * width - COVER).abs() < 1e-4);
    }

    #[test]
    fn the_shelter_map_stays_the_same_for_small_moves() {
        let at = |x: f32| Shelter::new(&camera([x, 0., 6.], [x, 60., 2.]), 80.);
        assert!(at(0.) == at(3.) && at(0.) == at(-4.9));
        assert!(at(0.) != at(7.) && at(0.) != Shelter::new(&camera([0., 0., 6.], [0., 60., 2.]), 100.));
        for range in [1., 20., 4000.] {
            assert!(Shelter::new(&camera([5., 5., 50.], [5., 5., 0.]), range).view.is_finite(), "{range}");
        }
    }

    fn spot(at: Vec3, forward: Vec3, reach: f32) -> Light {
        Light { position: at.extend(reach).to_array(), radiance: [1., 1., 1., 1.], forward: forward.normalize().extend(0.).to_array() }
    }

    #[test]
    fn the_spot_map_covers_the_whole_cone_and_nothing_behind_the_lamp() {
        for forward in [Vec3::new(0., 1., -0.1), Vec3::X, Vec3::NEG_Z, Vec3::new(0.05, 0., 1.)] {
            let (at, forward) = (Vec3::new(5., -3., 1.), forward.normalize());
            let light = spot_projection(&spot(at, forward, 40.), 1024);
            assert!(light.is_finite());
            let side = forward.any_orthonormal_vector();
            let edge = SPOT_EDGE.acos();
            for turn in 0..8 {
                let across = glam::Quat::from_axis_angle(forward, turn as f32 * 0.785) * side;
                let ray = forward * edge.cos() + across * edge.sin();
                assert!(inside(light, at + ray * 20.), "{forward} {turn}");
            }
            assert!(inside(light, at + forward * 39.) && !inside(light, at + forward * 41.));
            assert!(!inside(light, at + forward * 0.2), "the housing of the lamp");
            assert!((light * (at - forward * 5.).extend(1.)).w < 0.);
        }
    }

    #[test]
    fn a_wall_is_closer_to_the_spot_than_the_street_behind_it() {
        let light = spot_projection(&spot(Vec3::Z, Vec3::Y, 60.), 1024);
        let (wall, street) = (light.project_point3(Vec3::new(1., 10., 1.)), light.project_point3(Vec3::new(3., 30., 1.)));
        assert!(wall.truncate().distance(street.truncate()) < 1e-5 && wall.z < street.z);
        let texel = spot_texel(1024) * 10.;
        let step = light.project_point3(Vec3::new(1. + texel, 10., 1.)).x - wall.x;
        assert!((step - 2. / 1024.).abs() < 1e-5);
    }

    #[test]
    fn a_short_reach_still_gives_a_valid_spot_view() {
        for reach in [0.01, 0.3, 0.6, 5000.] {
            assert!(spot_projection(&spot(Vec3::ZERO, Vec3::Y, reach), 256).is_finite(), "{reach}");
        }
    }
}
