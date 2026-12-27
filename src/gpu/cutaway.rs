use crate::{tiles::Passage, Camera};
use glam::{Mat4, Vec2, Vec3};
use wgpu::Extent3d;

pub(super) const SEGMENTS: usize = 8;

#[repr(C)]
#[derive(Clone, Copy, Default, bytemuck::Pod, bytemuck::Zeroable)]
pub(super) struct Opening {
    // Segment count, radius times focal length, lowest elevation and farthest depth.
    info: [f32; 4],
    bounds: [f32; 4],
    points: [[f32; 4]; SEGMENTS + 1],
}

impl Opening {
    /// Project once per view. Keep the pixel coordinates multiplied by depth so
    /// that interpolation follows a straight line in metres, even towards the eye.
    pub fn project(camera: &Camera, vp: Mat4, size: Extent3d, focal: f32) -> Self {
        let mut result = Self::default();
        let Some(area) = &camera.cutaway else { return result };
        let Some(path) = &area.path else { return result };
        let screen = Vec2::new(size.width as f32, size.height as f32);
        let (mut low, mut high) = (screen, Vec2::ZERO);
        let radius = area.path_radius.unwrap_or(area.radius) * focal;
        // A foreground wall can open up to 1.5 times as wide on screen.
        let reach = radius * 1.5 * Passage::PATH_EDGE;
        result.info = [path.len() as f32, radius, area.center[2], 0.];
        for (out, &p) in result.points.iter_mut().zip(std::iter::once(&area.center).chain(path)) {
            let clip = vp * Vec3::from(p).extend(1.);
            let xy = Vec2::new(clip.x + clip.w, clip.w - clip.y) * 0.5 * screen;
            *out = [xy.x, xy.y, clip.w, p[2]];
            result.info[2] = result.info[2].min(p[2]);
            result.info[3] = result.info[3].max(clip.w);
            if clip.w <= camera.near {
                // A segment crossing the eye plane has no finite screen bounds.
                low = Vec2::ZERO;
                high = screen;
            } else {
                low = low.min((xy - reach) / clip.w);
                high = high.max((xy + reach) / clip.w);
            }
        }
        result.bounds = [low.x, low.y, high.x, high.y];
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Cutaway, Frame};

    #[test]
    fn projection_keeps_metric_width_across_a_bend_and_the_eye_plane() {
        let frame: Frame = serde_json::from_str(include_str!("../../fixtures/frame.json")).unwrap();
        let mut camera = Camera {
            eye: [0., 0., 2.], target: [0., 1., 2.], fov_y: std::f32::consts::FRAC_PI_2,
            ..frame.camera
        };
        let vp = super::super::matrix(&camera, 2.).unwrap();
        let size = super::super::extent(800, 400).unwrap();
        let project = |c: &Camera| Opening::project(c, vp, size, 200.);
        assert_eq!(project(&camera).info, [0.; 4]);
        camera.cutaway = Some(Cutaway { center: [0., 10., 2.], radius: 1., path: None, path_radius: None });
        assert_eq!(project(&camera).info, [0.; 4]);
        let area = camera.cutaway.as_mut().unwrap();
        area.path = Some(vec![[0., 20., 1.], [5., 20., 1.]]);
        area.path_radius = Some(2.);
        let opening = project(&camera);
        assert_eq!(opening.info, [2., 400., 1., 20.]);
        assert_eq!(opening.points[0], [4000., 2000., 10., 2.]);
        let [x, y, d, z] = opening.points[2];
        assert!((x / d - 450.).abs() < 0.001 && (y / d - 210.).abs() < 0.001 && z == 1.);
        let [left, top, right, bottom] = opening.bounds;
        assert!(left < 360. && top < 160. && right > 470. && bottom > 240.);
        camera.cutaway.as_mut().unwrap().path = Some(vec![[0., -1., 2.]]);
        let bounds = project(&camera).bounds;
        assert!(bounds[0] <= 0. && bounds[1] <= 0. && bounds[2] >= 800. && bounds[3] >= 400.);
    }
}
