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
);

pub(crate) const LENS: &str = concat!(include_str!("../view.wgsl"), include_str!("../lens.wgsl"));
pub(crate) const FOCUS: &str = concat!(include_str!("../view.wgsl"), include_str!("../lens.wgsl"), include_str!("../focus.wgsl"));
pub(crate) const SUN_VEIL: &str = concat!(include_str!("../view.wgsl"), include_str!("../lens.wgsl"), include_str!("../sun_veil.wgsl"));

pub(crate) const PLAIN: &str = concat!(include_str!("../view.wgsl"), include_str!("../indirect.wgsl"), "
fn fillAt(p: vec2i, z: f32, n: vec3f, up: f32) -> vec3f { return fill(up); }
fn fillAcross(p: vec2i, up: f32) -> vec3f { return fill(up); }
");
pub(crate) const PROBED: &str = concat!(include_str!("../view.wgsl"), include_str!("../indirect.wgsl"),
    include_str!("../gi_probes.wgsl"), include_str!("../indirect_probes.wgsl"));

pub(crate) fn plants() -> String {
    [WORLD, include_str!("../foliage.wgsl"), include_str!("../canopy.wgsl")].concat()
}

pub(crate) fn legacy_air(samples: u32) -> String {
    const AIR: &str = concat!(include_str!("../volumetrics.wgsl"), include_str!("../clouds.wgsl"));
    if samples == 1 { [WORLD, AIR].concat() }
    else { [WORLD, &AIR.replace("sceneDepth: texture_depth_2d", "sceneDepth: texture_depth_multisampled_2d")].concat() }
}
