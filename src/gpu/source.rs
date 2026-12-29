// A const would embed another copy of this text at every use.
pub(crate) static WORLD: &str = concat!(
    include_str!("../local_light.wgsl"),
    include_str!("../view.wgsl"),
    include_str!("../world.wgsl"),
    include_str!("../detail.wgsl"),
    include_str!("../gi_probes.wgsl"),
    include_str!("../optics/common.wgsl"),
    include_str!("../optics/sheets.wgsl"),
    include_str!("../air/analytic.wgsl"),
    include_str!("../atlas_default.wgsl"),
    include_str!("../sky_default.wgsl"),
);

pub(crate) const LENS: &str = concat!(include_str!("../view.wgsl"), include_str!("../camera_depth.wgsl"), include_str!("../lens.wgsl"));
pub(crate) const FOCUS: &str = concat!(include_str!("../view.wgsl"), include_str!("../camera_depth.wgsl"), include_str!("../lens.wgsl"), include_str!("../focus.wgsl"));
pub(crate) const SUN_VEIL: &str = concat!(include_str!("../view.wgsl"), include_str!("../camera_depth.wgsl"), include_str!("../lens.wgsl"), include_str!("../sun_veil.wgsl"));

pub(crate) const PLAIN: &str = concat!(include_str!("../view.wgsl"), include_str!("../camera_depth.wgsl"), include_str!("../indirect.wgsl"), "
fn fillAt(p: vec2i, z: f32, n: vec3f, up: f32) -> vec3f { return fill(up); }
fn fillAcross(p: vec2i, up: f32) -> vec3f { return fill(up); }
");
pub(crate) const PROBED: &str = concat!(include_str!("../view.wgsl"), include_str!("../camera_depth.wgsl"), include_str!("../indirect.wgsl"),
    include_str!("../gi_probes.wgsl"), include_str!("../indirect_probes.wgsl"));

pub(crate) fn plants() -> String {
    [WORLD, include_str!("../foliage.wgsl"), include_str!("../canopy.wgsl")].concat()
}

pub(crate) fn depth_shader(source: &'static str, samples: u32) -> std::borrow::Cow<'static, str> {
    if samples == 1 { source.into() }
    else { source.replace("texture_depth_2d", "texture_depth_multisampled_2d").into() }
}

pub(crate) fn legacy_air(samples: u32) -> String {
    const AIR: &str = concat!(include_str!("../camera_depth.wgsl"), include_str!("../volumetrics.wgsl"), include_str!("../clouds.wgsl"));
    [WORLD, &depth_shader(AIR, samples)].concat()
}
