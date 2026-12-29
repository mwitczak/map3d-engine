use std::borrow::Cow;
use wgpu::CompareFunction;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Depth {
    #[default]
    Forward,
    Reversed,
}

impl Depth {
    pub(crate) fn camera(close_view: bool) -> Self {
        if close_view { Self::Reversed } else { Self::Forward }
    }

    pub(crate) fn clear(self) -> f32 {
        match self { Self::Forward => 1., Self::Reversed => 0. }
    }

    pub(crate) fn nearer(self) -> CompareFunction {
        match self { Self::Forward => CompareFunction::Less, Self::Reversed => CompareFunction::Greater }
    }

    pub(crate) fn nearer_equal(self) -> CompareFunction {
        match self { Self::Forward => CompareFunction::LessEqual, Self::Reversed => CompareFunction::GreaterEqual }
    }

    pub(crate) fn shader<'a>(self, source: impl Into<Cow<'a, str>>) -> Cow<'a, str> {
        let mut source = source.into();
        if self == Self::Reversed {
            const FORWARD: &str = "const REVERSED_DEPTH: bool = false;";
            let at = source.find(FORWARD).expect("camera depth declaration");
            source.to_mut().replace_range(at..at + FORWARD.len(), "const REVERSED_DEPTH: bool = true;");
        }
        source
    }

    #[cfg(test)]
    pub(crate) fn variants<'a>(source: impl Into<Cow<'a, str>>) -> [Cow<'a, str>; 2] {
        let forward = source.into();
        let reversed = Self::Reversed.shader(forward.clone());
        [forward, reversed]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{geometry::Bounds, gpu::matrix, tiles::Frustum, Camera, CloseView};
    use glam::Vec3;

    fn camera() -> Camera {
        Camera { eye: [0.; 3], target: [0., 1., 0.], up: [0., 0., 1.], fov_y: 1.,
            near: 0.03, far: 6000., focus: 2., blur: 0., cutaway: None }
    }

    #[test]
    fn finite_camera_depth_round_trips_in_metres() {
        let c = camera();
        let close = CloseView::new([0.; 3], [0., 1., 0.], []);
        let forward = matrix(&c, 1.75, None, Depth::Forward).unwrap();
        let reverse = matrix(&c, 1.75, Some(&close), Depth::Reversed).unwrap();
        let project = |metres: f32| reverse.project_point3(Vec3::Y * metres).z;
        assert!((project(c.near) - 1.).abs() < 1e-6);
        assert!(project(c.far).abs() < 1e-10);
        assert!(project(0.02) > 1. && project(6001.) < 0.);
        for metres in [c.near, 0.35, 2., 12., 100., 977., 1000., 5999., c.far] {
            let p = Vec3::new(0.2 * metres, metres, 0.1 * metres);
            let a = forward.project_point3(p);
            let b = reverse.project_point3(p);
            assert_eq!(a.truncate(), b.truncate());
            assert!((a.z + b.z - 1.).abs() < 1e-6);
            let recover = |d: f32| c.near * c.far / (c.near + d * (c.far - c.near));
            assert!((recover(b.z) - metres).abs() < metres * 2e-6, "{metres} m");
            if metres <= 2. { assert!((recover(1. - a.z) - metres).abs() < 0.0001); }
        }
        for distance in 977..=1000 {
            assert!(project(distance as f32) > project(distance as f32 + 0.2));
        }
    }

    #[test]
    fn close_view_validates_direction_and_offsets_even_when_world_points_coincide() {
        let mut frame: crate::Frame = serde_json::from_str(include_str!("../../fixtures/frame.json")).unwrap();
        frame.camera = Camera { eye: [8192., 0., 0.], target: [8192., 0., 0.], ..camera() };
        frame.actors.clear();
        let mut close = CloseView::new([8192., 0., 0.], [8192.0001, 0., 0.], []);
        let validate = |close: Option<&CloseView>| crate::gpu::validate_view(&frame, None, close);
        assert!(validate(None).is_err());
        assert!(validate(Some(&close)).is_ok());
        close.actor_offsets.push([0.; 3]);
        assert!(validate(Some(&close)).is_err());
        close.actor_offsets.clear();
        close.direction = [0.; 3];
        assert!(validate(Some(&close)).is_err());
    }

    #[test]
    fn camera_sort_and_clip_keep_the_near_plane_first() {
        let c = camera();
        for order in [Depth::Forward, Depth::Reversed] {
            let vp = matrix(&c, 1., None, order).unwrap();
            let f = Frustum::camera(vp, order);
            let visible = |d: f32| f.meets(&Bounds { min: Vec3::Y * d, max: Vec3::Y * d });
            assert!(f.depth(Vec3::Y) < f.depth(Vec3::Y * 90.));
            assert!(!visible(-1.) && !visible(0.01));
            assert!(visible(0.031) && visible(1.) && visible(5998.));
            if order == Depth::Reversed { assert!(!visible(6100.)); }
        }
        assert_eq!(Depth::Forward.clear(), 1.);
        assert_eq!(Depth::Reversed.clear(), 0.);
        assert_eq!(Depth::Reversed.nearer(), CompareFunction::Greater);
        assert_eq!(Depth::Reversed.nearer_equal(), CompareFunction::GreaterEqual);
    }
}
