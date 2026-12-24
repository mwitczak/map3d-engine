//! How cards become leaves. A pack chooses the shape and the colours; the shader only draws them.
use glam::Vec3;
use crate::{CardShape, CardStyle, Point, Result, SeasonTints, SeasonWeights};

/// The first material tag of a card style. Five bits leave room for eight styles.
pub(crate) const FIRST: u8 = 24;
pub(crate) const STYLES: usize = 8;

/// One card style as the shader reads it.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Style {
    /// Shape, spread in time, whether there is an accent and spread in colour.
    form: [f32; 4],
    turning: [f32; 4],
    bare: [f32; 4],
    tint: [[f32; 4]; 4],
    turned: [[f32; 4]; 3],
    /// Colour, then how even in height the blades are.
    accent: [f32; 4],
}

impl Style {
    /// Upright blades stand on their own. Other cards belong to a crown.
    pub fn has_crown(&self) -> bool { self.form[0] != f32::from(CardShape::Blades as u8) }
}

fn color(c: Point) -> [f32; 4] { [c[0], c[1], c[2], 0.] }

fn weights(s: &Option<SeasonWeights>) -> [f32; 4] {
    s.as_ref().map_or([0.; 4], |s| [s.spring, s.summer, s.autumn, s.winter])
}

fn tints(t: &SeasonTints) -> [Point; 4] { [t.spring, t.summer, t.autumn, t.winter] }

impl From<&CardStyle> for Style {
    fn from(s: &CardStyle) -> Self {
        let last = s.turned.len().saturating_sub(1);
        Self {
            form: [f32::from(s.shape as u8), s.staggered, f32::from(u8::from(s.accent.is_some())), s.variation],
            turning: weights(&s.turning), bare: weights(&s.bare),
            tint: s.tint.as_ref().map_or([[1.; 3]; 4], tints).map(color),
            turned: [0, 1, 2].map(|i| color(s.turned.get(i.min(last)).copied().unwrap_or_default())),
            accent: Vec3::from(s.accent.unwrap_or_default()).extend(s.even).to_array(),
        }
    }
}

impl CardStyle {
    pub(crate) fn validate(&self) -> Result<()> {
        let unit = |v: &f32| (0.0..=1.0).contains(v);
        let bright = |c: &Point| c.iter().all(|v| (0.0..=4.0).contains(v));
        let tinted = self.tint.as_ref().is_none_or(|t| tints(t).iter().all(bright));
        if !tinted || !self.turned.iter().chain(&self.accent).all(bright) { return Err("expected colours in 0..4".into()); }
        if self.turned.len() > 3 || self.turning.is_some() == self.turned.is_empty() {
            return Err("turned needs one to three colours together with turning".into());
        }
        if !weights(&self.turning).iter().chain(&weights(&self.bare)).chain([&self.staggered, &self.variation, &self.even]).all(unit) {
            return Err("expected shares in 0..1".into());
        }
        if self.shape == CardShape::Blades && self.bare.is_some() { return Err("blades do not fall".into()); }
        if self.shape != CardShape::Blades && self.even != 0. { return Err("even needs blades".into()); }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::packs::{content_hash, resolve};
    use crate::{Scene, Source};
    use serde_json::json;

    fn source(id: &str, priority: i32, extra: serde_json::Value) -> Source {
        let mut pack = json!({"format": 1, "id": id, "version": "1", "models": {}, "materials": {
            "ash": {"color": [0.3, 0.4, 0.2], "roughness": 0.9, "metallic": 0},
            "fir": {"color": [0.2, 0.3, 0.2], "roughness": 0.9, "metallic": 0}}});
        pack.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        let text = pack.to_string();
        Source { sha256: content_hash(&text), text, priority }
    }

    #[test]
    fn the_pack_that_wins_a_material_also_decides_its_card_style() {
        let tags = |packs: Vec<Source>| {
            let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
            scene.packs = packs;
            let effects = resolve(&mut scene).unwrap();
            (["ash", "fir"].map(|id| effects.surfaces.get(id).map(|s| s >> 3)), effects.cards.len())
        };
        let low = || source("low", 1, json!({"cards": {"ash": {"shape": "spray"}, "fir": {"shape": "branch"}}}));
        assert_eq!(tags(vec![low()]), ([Some(FIRST), Some(FIRST + 1)], 2));
        assert_eq!(tags(vec![low(), source("same", 2, json!({"cards": {"ash": {"shape": "branch"}, "fir": {"shape": "branch"}}}))]),
            ([Some(FIRST), Some(FIRST)], 1));
        assert_eq!(tags(vec![low(), source("solid", 2, json!({"finishes": {"ash": "foliage"}}))]), ([Some(8), None], 0));
    }
}
