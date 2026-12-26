/// Keep weather declarations and material functions identical across the
/// world, plant, legacy air and native validation pipelines.
macro_rules! world {
    ($($extra:literal),*) => {
        concat!(
            include_str!("../world.wgsl"),
            include_str!("../detail.wgsl"),
            include_str!("../gi_probes.wgsl"),
            include_str!("../optics/common.wgsl"),
            include_str!("../optics/sheets.wgsl"),
            include_str!("../air/analytic.wgsl"),
            $(include_str!($extra),)*
        )
    };
}

pub(crate) const WORLD: &str = world!();
pub(crate) const PLANTS: &str = world!("../foliage.wgsl", "../canopy.wgsl");
pub(crate) const LEGACY_AIR: &str = world!("../volumetrics.wgsl", "../clouds.wgsl");
