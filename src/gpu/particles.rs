use super::overlay::{Inputs, Recipe, Style};
use crate::{Blend, Camera, Particle};
use glam::Vec3;
use std::borrow::Cow;
use wgpu::*;

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub(super) struct Instance {
    /// Centre, then radius.
    center: [f32; 4],
    color: [f32; 4],
    /// Metres over which the particle fades in front of a surface, then 1 for an additive one.
    look: [f32; 2],
}

impl From<&Particle> for Instance {
    fn from(p: &Particle) -> Self {
        Self {
            center: Vec3::from(p.at).extend(0.5 * p.size).to_array(),
            color: Vec3::from(p.color).extend(p.alpha).to_array(),
            look: [p.softness.unwrap_or(0.5 * p.size), f32::from(u8::from(p.blend == Blend::Additive))],
        }
    }
}

/// Sort from back to front. Premultiplied colour lets both kinds of blending share one
/// draw, so that smoke covers the sparks behind it and not those in front.
pub(super) fn collect(particles: &[Particle], camera: &Camera, out: &mut Vec<Instance>) {
    out.clear();
    out.extend(particles.iter().filter(|p| p.alpha > 0.).map(Instance::from));
    let eye = Vec3::from(camera.eye);
    let ahead = Vec3::from(camera.target) - eye;
    let depth = |p: &Instance| (Vec3::from_slice(&p.center) - eye).dot(ahead);
    out.sort_by(|a, b| depth(b).total_cmp(&depth(a)));
}

pub(super) fn source(samples: u32) -> Cow<'static, str> {
    super::overlay::after_world(&super::depth_shader(include_str!("../particles.wgsl"), samples)).into()
}

pub(super) fn pipeline(device: &Device, style: Style) -> RenderPipeline {
    Recipe {
        label: "particles", source: source(style.samples), vertex: "vsParticle",
        fragments: ["particleColor", "particleSplit"],
        blend: BlendState::PREMULTIPLIED_ALPHA_BLENDING, stride: size_of::<Instance>(),
        attributes: &vertex_attr_array![0 => Float32x4, 1 => Float32x4, 2 => Float32x2],
    }.pipeline(device, style)
}

pub(super) fn bind(device: &Device, pipeline: &RenderPipeline, inputs: Inputs) -> Vec<BindGroup> {
    let [far, near, spot, _] = inputs.shadows;
    let linear = device.create_sampler(&SamplerDescriptor {
        min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
    });
    let comparison = device.create_sampler(&SamplerDescriptor {
        compare: Some(CompareFunction::LessEqual),
        min_filter: FilterMode::Linear, mag_filter: FilterMode::Linear, ..Default::default()
    });
    let group = |index, entries: &[BindGroupEntry]| device.create_bind_group(&BindGroupDescriptor {
        label: Some("particles"), layout: &pipeline.get_bind_group_layout(index), entries,
    });
    vec![
        group(0, &[
            BindGroupEntry { binding: 0, resource: inputs.camera.as_entire_binding() },
            BindGroupEntry { binding: 1, resource: BindingResource::TextureView(far) },
            BindGroupEntry { binding: 2, resource: BindingResource::Sampler(&comparison) },
            BindGroupEntry { binding: 4, resource: BindingResource::Sampler(&linear) },
            BindGroupEntry { binding: 7, resource: inputs.lights.as_entire_binding() },
            BindGroupEntry { binding: 8, resource: inputs.light_cells.as_entire_binding() },
            BindGroupEntry { binding: 9, resource: BindingResource::TextureView(near) },
            BindGroupEntry { binding: 10, resource: BindingResource::TextureView(spot) },
        ].into_iter().chain(inputs.probes.entries()).chain(inputs.optics.entries().into_iter().filter(|e| matches!(e.binding, 12 | 38 | 39))).collect::<Vec<_>>()),
        group(1, &[BindGroupEntry { binding: 0, resource: BindingResource::TextureView(inputs.depth) }]),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn particle(value: serde_json::Value) -> Particle { serde_json::from_value(value).unwrap() }

    #[test]
    fn a_particle_becomes_a_radius_and_fades_over_it_by_default() {
        assert_eq!(size_of::<Instance>(), 40);
        let smoke = particle(json!({ "at": [1, 2, 3], "size": 4, "color": [0.5, 0.6, 0.7] }));
        assert_eq!(Instance::from(&smoke), Instance { center: [1., 2., 3., 2.], color: [0.5, 0.6, 0.7, 1.], look: [2., 0.] });
        let spark = particle(json!({ "at": [0, 0, 0], "size": 0.1, "color": [8, 4, 1], "alpha": 0.5, "softness": 0, "blend": "additive" }));
        assert_eq!(Instance::from(&spark), Instance { center: [0., 0., 0., 0.05], color: [8., 4., 1., 0.5], look: [0., 1.] });
    }

    #[test]
    fn particles_are_sorted_from_back_to_front_and_ties_keep_their_order() {
        let frame: crate::Frame = serde_json::from_str(include_str!("../../fixtures/frame.json")).unwrap();
        let mut camera = frame.camera;
        (camera.eye, camera.target) = ([0., -10., 2.], [0., 0., 2.]);
        let at = |y: f32, alpha: f32, blend: &str| particle(json!({ "at": [0, y, 2], "size": 1, "color": [1, 1, 1], "alpha": alpha, "blend": blend }));
        let mut out = Vec::new();
        collect(&[at(0., 0.1, "alpha"), at(5., 0.2, "additive"), at(9., 0., "alpha"), at(0., 0.3, "additive"), at(-4., 0.4, "alpha")], &camera, &mut out);
        assert_eq!(out.iter().map(|p| p.color[3]).collect::<Vec<_>>(), [0.2, 0.1, 0.3, 0.4]);
        collect(&[], &camera, &mut out);
        assert!(out.is_empty());
    }
}
