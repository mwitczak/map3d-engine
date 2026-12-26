use super::overlay::{Inputs, Recipe, Style};
use crate::Decal;
use glam::{Quat, Vec3};
use std::borrow::Cow;
use wgpu::*;

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub(super) struct Instance {
    /// Centre, then the lift towards the camera in metres.
    center: [f32; 4],
    /// Half the width as a vector, then softness.
    across: [f32; 4],
    /// Half the length as a vector, then the shape.
    along: [f32; 4],
    color: [f32; 4],
}

impl From<&Decal> for Instance {
    fn from(d: &Decal) -> Self {
        // Turn on level ground first, then lean onto the surface by the shortest way.
        let lean = d.normal.map_or(Quat::IDENTITY, |n| Quat::from_rotation_arc(Vec3::Z, Vec3::from(n).normalize()));
        let turn = lean * Quat::from_rotation_z(d.yaw);
        Self {
            center: Vec3::from(d.at).extend(d.bias).to_array(),
            across: (turn * Vec3::X * (0.5 * d.width)).extend(d.softness).to_array(),
            along: (turn * Vec3::Y * (0.5 * d.length)).extend(f32::from(d.shape as u8)).to_array(),
            color: Vec3::from(d.color).extend(d.alpha).to_array(),
        }
    }
}

/// Decals keep their order, so that a later one lies on top.
pub(super) fn collect(decals: &[Decal], out: &mut Vec<Instance>) {
    out.clear();
    out.extend(decals.iter().filter(|d| d.alpha > 0.).map(Instance::from));
}

pub(super) fn source() -> Cow<'static, str> {
    super::overlay::after_world(include_str!("../decals.wgsl")).into()
}

pub(super) fn pipeline(device: &Device, style: Style) -> RenderPipeline {
    Recipe {
        label: "decals", source: source(), vertex: "vsDecal", fragments: ["decalColor", "decalSplit"],
        blend: BlendState::ALPHA_BLENDING, stride: size_of::<Instance>(),
        attributes: &vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Float32x4, 3 => Float32x4],
    }.pipeline(device, style)
}

pub(super) fn bind(device: &Device, pipeline: &RenderPipeline, inputs: Inputs) -> Vec<BindGroup> {
    vec![super::world_group(device, pipeline, inputs.camera, inputs.shadows, inputs.mirrors,
        inputs.grids, inputs.lights, inputs.light_cells, inputs.probes, inputs.detail, inputs.optics, &[], super::Reads::All)]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decal(extra: serde_json::Value) -> Decal {
        let mut value = serde_json::json!({ "at": [1, 2, 3], "width": 2, "length": 6 });
        value.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }

    fn near(a: &[f32], b: [f32; 3]) {
        assert!(Vec3::from_slice(a).distance(b.into()) < 1e-5, "{a:?} {b:?}");
    }

    #[test]
    fn a_decal_becomes_half_vectors_with_the_length_along_the_heading() {
        assert_eq!(size_of::<Instance>(), 64);
        let flat = Instance::from(&decal(serde_json::json!({})));
        assert_eq!(flat, Instance { center: [1., 2., 3., 0.02], across: [1., 0., 0., 0.], along: [0., 3., 0., 0.], color: [0., 0., 0., 1.] });
        // The same turn that points the front of an actor towards -X.
        let turned = Instance::from(&decal(serde_json::json!({
            "yaw": std::f32::consts::FRAC_PI_2, "shape": "track", "softness": 0.5, "alpha": 0.25, "color": [0.5, 0.25, 1], "bias": 0,
        })));
        near(&turned.across, [0., 1., 0.]);
        near(&turned.along, [-3., 0., 0.]);
        assert_eq!((turned.center[3], turned.across[3], turned.along[3]), (0., 0.5, 2.));
        assert_eq!(turned.color, [0.5, 0.25, 1., 0.25]);
    }

    #[test]
    fn a_decal_leans_onto_its_surface_with_a_normal_of_any_length() {
        for normal in [[0., 0., 5.], [0., -3., 3.], [2., 0., 0.], [0., 0., -1.], [0.3, 0.4, 0.2]] {
            let d = Instance::from(&decal(serde_json::json!({ "normal": normal, "yaw": 0.7 })));
            let (across, along) = (Vec3::from_slice(&d.across), Vec3::from_slice(&d.along));
            assert!((across.length() - 1.).abs() < 1e-5 && (along.length() - 3.).abs() < 1e-5);
            near(&across.cross(along).normalize().to_array(), Vec3::from(normal).normalize().to_array());
        }
        // Uphill stays uphill on a slope that rises towards +Y.
        let slope = Instance::from(&decal(serde_json::json!({ "normal": [0, -1, 1] })));
        assert!(slope.along[1] > 2. && slope.along[2] > 2.);
    }

    #[test]
    fn decals_keep_their_order_and_clear_ones_are_left_out() {
        let marks = [0.4, 0., 0.9].map(|alpha| decal(serde_json::json!({ "alpha": alpha })));
        let mut out = vec![Instance::from(&marks[1]); 5];
        collect(&marks, &mut out);
        assert_eq!(out.iter().map(|d| d.color[3]).collect::<Vec<_>>(), [0.4, 0.9]);
        collect(&[], &mut out);
        assert!(out.is_empty());
    }
}
