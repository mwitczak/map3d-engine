//! Window grids. One panel on a wall stands for a rectangle of equal windows,
//! and the shader splits it into panes.
use glam::Vec3;
use crate::{Material, Point};

pub(crate) const STYLES: usize = 8;
/// The most columns or rows of panes on one panel. Each count has four bits.
const PANES: f32 = 16.;

/// One kind of glass as the shader reads it.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Glass {
    /// Colour as in a vertex, then roughness.
    color: [f32; 4],
    /// Radiance, then whether it follows the night.
    glow: [f32; 4],
    /// Metallic, whether the panes are arched and the share of panes with this glass.
    form: [f32; 4],
}

impl Glass {
    /// Round to the steps of a vertex, so that a pane looks like a single window.
    pub fn new(material: &Material, emission: [u8; 4], arched: bool, share: f32) -> Self {
        let [r, g, b] = material.color.map(|c| (c * 255.).round() / 255.);
        let step = |v: f32| (v * 65535.).round() / 65535.;
        let [x, y, z, night] = emission;
        let [x, y, z] = [x, y, z].map(|v| f32::from(v) * (8. / 255.));
        Self {
            color: [r, g, b, step(material.roughness)],
            glow: [x, y, z, f32::from(night & 1)],
            form: [step(material.metallic), f32::from(u8::from(arched)), share, 0.],
        }
    }
}

/// The unlit and lit glass of one grid.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Style {
    pub dark: Glass,
    pub lit: Glass,
}

/// The layout of the panes on one panel.
#[derive(Debug, PartialEq)]
pub(crate) struct Panel {
    /// Columns minus one in the low four bits, rows minus one in the high ones.
    pub counts: u8,
    /// How much of the distance from pane to pane is glass, across and up, in 1/255.
    pub share: [u8; 2],
}

/// Read a panel from its six vertices: the lower left, lower right, upper right
/// and upper left corners, the upper right corner of the first pane and the
/// lower left corner of the pane one column right and one row up.
pub(crate) fn panel(vertices: &[Point]) -> Option<Panel> {
    let [origin, right, _, up, pane, next] = <[Point; 6]>::try_from(vertices).ok()?.map(Vec3::from);
    let axis = |end: Vec3| {
        let length = (end - origin).length();
        let along = (end - origin) / length;
        let (pane, step) = ((pane - origin).dot(along), (next - origin).dot(along));
        let valid = pane > 0. && pane.is_finite() && step.is_finite() && step >= 0.999 * pane;
        valid.then(|| {
            let count = (((length - pane) / step).round() + 1.).clamp(1., PANES);
            (count as u8 - 1, (pane / step * 255.).round().clamp(1., 255.) as u8)
        })
    };
    let ((columns, across), (rows, high)) = (axis(right)?, axis(up)?);
    Some(Panel { counts: columns | (rows << 4), share: [across, high] })
}

/// A number that stays with a panel, from the scene seed and its lower left corner.
pub(crate) fn seed(scene: u32, corner: Point) -> u8 {
    let hash = corner.iter().fold(scene, |hash, &v| {
        // Adding zero gives -0 and 0 the same bits.
        let mixed = (hash ^ (v + 0.).to_bits()).wrapping_mul(0x9e37_79b1);
        mixed ^ (mixed >> 15)
    });
    (hash.wrapping_mul(0x85eb_ca6b) >> 24) as u8
}

/// Optional mesh ID component immediately before /window-grid. The key belongs
/// to the canonical facade batch, never to its tile or local vertex positions.
pub(crate) fn batch_key(id: &str) -> Option<u32> {
    let (_, part) = id.strip_suffix("/window-grid")?.rsplit_once("/~grid1-")?;
    if part.len() != 8 || !part.bytes().all(|c| c.is_ascii_hexdigit()) { return None; }
    u32::from_str_radix(part, 16).ok()
}

pub(crate) fn pane_seed(scene: u32, key: Option<u32>, index: u32, corner: Point) -> u8 {
    let Some(key) = key else { return seed(scene, corner); };
    let v = (scene ^ key ^ index.wrapping_mul(0x9e3779b9)).wrapping_mul(0x85ebca6b);
    ((v ^ (v >> 13)).wrapping_mul(0xc2b2ae35) >> 24) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A panel along X with its first pane and its step from pane to pane.
    fn corners([w, h]: [f32; 2], pane: [f32; 2], step: [f32; 2]) -> [Point; 6] {
        [[0., 0.], [w, 0.], [w, h], [0., h], pane, step].map(|[x, z]| [1. + x, -0.045, 1. + z])
    }

    #[test]
    fn guide_points_give_the_counts_and_shares() {
        let read = |p: [Point; 6]| panel(&p);
        assert_eq!(read(corners([10., 4.5], [2., 1.5], [4., 3.])), Some(Panel { counts: 2 | (1 << 4), share: [128, 128] }));
        assert_eq!(read(corners([2., 1.5], [2., 1.5], [2., 1.5])), Some(Panel { counts: 0, share: [255, 255] }));
        assert_eq!(read(corners([99., 99.], [1., 1.], [2., 2.])), Some(Panel { counts: 255, share: [128, 128] }));
        for (pane, step) in [([0., 1.], [2., 2.]), ([1., -1.], [2., 2.]), ([1., 1.], [0., 2.]),
                             ([1., 1.], [2., 0.99]), ([f32::NAN, 1.], [2., 2.])] {
            assert_eq!(read(corners([3., 3.], pane, step)), None, "{pane:?} {step:?}");
        }
        assert_eq!(read(corners([0., 3.], [1., 1.], [2., 2.])), None);
        assert_eq!(panel(&corners([3., 3.], [1., 1.], [2., 2.])[..5]), None);
    }

    #[test]
    fn a_seed_follows_the_scene_and_the_corner() {
        assert_eq!(seed(7, [0., 1., 2.]), seed(7, [-0., 1., 2.]));
        let seeds: std::collections::BTreeSet<_> = (0..64).map(|i| seed(7, [i as f32, 0., 1.])).collect();
        assert!(seeds.len() > 48);
        assert!((0..16).any(|i| seed(1, [i as f32, 0., 0.]) != seed(2, [i as f32, 0., 0.])));
    }
}
