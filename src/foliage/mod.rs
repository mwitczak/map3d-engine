//! Whole plants as small records. A manifest names the forms that they can take, with a model for each distance and
//! pictures for afar. The engine knows no species: it draws whatever forms a manifest brings.
mod canopy;
mod compile;
mod plants;

pub use canopy::{CANOPY_NODES, CANOPY_SIDE};
pub(crate) use canopy::{Relief, CANOPY_STEP, RELIEF_LEVELS};
pub use compile::{compile_foliage, Compiled, Ground, Line, Route, Single, Site, Stand};
pub use plants::{pack_foliage, unpack_foliage, FoliageTile, Plant32, PlantFlags};

use crate::{content_hash, Point, Result, Source};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// What an application asks for before it uses a manifest.
pub const FOLIAGE_V1: &str = "foliageV1";
/// A record holds the number of its form in 16 bits, and shaders keep all forms in one table.
pub const MAX_FORMS: usize = 256;
/// Pictures of this many forms fit into one atlas.
pub const MAX_LAYERS: u32 = 8;
/// Spray masks in one atlas.
pub const SPRAYS: u32 = 12;

/// One form that plants can take. Lengths are metres of the models, which plants stretch to their own size.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Form {
    pub key: String,
    /// Models for the distances up to 28 m, 80 m and until pictures take over.
    pub models: [String; 3],
    /// A model for afar. Only for a form without a layer, and needed there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub far: Option<String>,
    /// Which layer of the atlas holds its pictures.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer: Option<u32>,
    /// Width, depth and height of the models.
    pub size: Point,
    /// Where the leaves are: the lower and the upper end and the radius.
    pub crown: Point,
    /// The material of the leaves, which has a card style.
    pub leaves: String,
    pub wood: Wood,
    /// The first of its spray masks and how many there are.
    pub sprays: [u32; 2],
    /// How far wind moves its tips at most.
    pub bend: f32,
    /// How much sunlight shines through its leaves, 0..1.
    pub transmission: f32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub shrub: bool,
}

/// Colours of the wood, sRGB.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Wood {
    pub foot: Point,
    pub trunk: Point,
    pub twig: Point,
    /// Up to this share of its height a stem looks like its foot.
    pub foot_height: f32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Asset {
    /// `A` leaf colour and cover, `B` normal, depth and openness, `C` wood cover and depth, `D` spray masks.
    pub role: String,
    pub hash: String,
    pub bytes: usize,
    pub width: u32,
    pub height: u32,
    pub layers: u32,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Atlas {
    /// Pictures from `2 * n * (n + 1) + 1` directions of the upper half of a sphere.
    pub n: u32,
    /// Pixels from one picture to the next.
    pub pitch: u32,
    /// Empty pixels on each side of a picture.
    pub gutter: u32,
    pub assets: Vec<Asset>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SourceRef { pub sha256: String, pub priority: i32 }

/// Pins everything that decides how plants look and where they stand. It stays outside the scene.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Manifest {
    pub schema: u32,
    pub requires: Vec<String>,
    pub min_engine: String,
    pub preset: String,
    /// The packs that hold its models and materials. The scene must have exactly these.
    pub sources: Vec<SourceRef>,
    /// Habitats and growth as JSON text, like the text of a pack.
    pub rules: String,
    pub rules_hash: String,
    /// All forms as JSON text.
    pub registry: String,
    pub registry_hash: String,
    pub atlas: Atlas,
    /// Over the registry and all assets, see `bake_hash`.
    pub bake_hash: String,
}

/// How a manifest names the outcome of a bake: a hash over a line for the registry and one for each asset.
pub fn bake_hash(manifest: &Manifest) -> String {
    let mut text = format!("registry {}\n", manifest.registry_hash);
    for a in &manifest.atlas.assets { text += &format!("{} {}x{}x{} {}\n", a.role, a.width, a.height, a.layers, a.hash); }
    content_hash(&text)
}

fn bytes_hash(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

/// Which habitats there are and how forms grow in them.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Rules {
    pub version: u32,
    pub habitats: Vec<Habitat>,
    /// Other names for forms, such as those that a map uses.
    #[serde(default)]
    pub aliases: BTreeMap<String, String>,
    pub growth: BTreeMap<String, Growth>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Habitat {
    pub role: String,
    /// From where few plants stand to where many do.
    pub stems_per_ha: [f32; 2],
    /// No two trunks stand closer, in metres.
    pub min_spacing: f32,
    /// Metres across a patch in which one form and age dominate.
    pub patch: [f32; 2],
    pub forms: Vec<Share>,
    /// Share of plants that differ from their patch.
    pub mixing: f32,
    /// Weights of young, half-grown, grown and old patches.
    pub ages: [f32; 4],
    /// What grows along the edge instead, and how deep.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fringe: Option<Fringe>,
    /// For plants in rows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row: Option<Row>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Share { pub key: String, pub weight: f32 }

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Fringe { pub role: String, pub depth: [f32; 2] }

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Row {
    pub spacing: f32,
    /// How far plants stray along the row and across it, as a share of the spacing.
    #[serde(default)]
    pub jitter: f32,
    /// Plants turn with the row, as those of a hedge do.
    #[serde(default)]
    pub aligned: bool,
    /// Share of the plants that are missing.
    #[serde(default)]
    pub gaps: f32,
}

/// Size of a grown plant in metres.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Growth { pub height: [f32; 2], pub diameter: [f32; 2] }

fn range([low, high]: [f32; 2]) -> bool { low > 0. && low <= high && high.is_finite() }

fn share(v: f32) -> bool { (0.0..=1.0).contains(&v) }

impl Rules {
    fn check(&self, forms: &[Form]) -> Result<()> {
        if self.version != 1 { return Err("unsupported foliage rules".into()); }
        let known = |key: &str| forms.iter().any(|f| f.key == key);
        let mut roles = BTreeSet::new();
        for h in &self.habitats {
            let bad = |what: &str| Err(format!("habitat {}: {what}", h.role));
            if h.role.is_empty() || !roles.insert(&h.role) { return bad("expected a role of its own"); }
            if !range(h.stems_per_ha) || h.stems_per_ha[1] > 40_000. || !range(h.patch) { return bad("invalid range"); }
            if !(h.min_spacing > 0. && h.min_spacing <= 12.) || !share(h.mixing) { return bad("invalid spacing or mixing"); }
            let weights = || h.forms.iter().map(|f| f.weight);
            if h.forms.is_empty() || !weights().chain(h.ages).all(|w| w >= 0. && w.is_finite())
                || weights().sum::<f32>() <= 0. || h.ages.iter().sum::<f32>() <= 0. { return bad("invalid weights"); }
            if let Some(f) = h.forms.iter().find(|f| !known(&f.key) || !self.growth.contains_key(&f.key)) { return bad(&format!("unknown form {}", f.key)); }
            if let Some(r) = &h.row {
                if !(r.spacing >= 0.25 && r.spacing.is_finite()) || !share(r.jitter) || !share(r.gaps) { return bad("invalid row"); }
            }
        }
        for h in &self.habitats {
            let Some(f) = &h.fringe else { continue };
            if !roles.contains(&f.role) || !range(f.depth) || f.depth[1] > 24. { return Err(format!("habitat {}: invalid fringe", h.role)); }
        }
        for (key, g) in &self.growth {
            if !known(key) || !range(g.height) || !range(g.diameter) || g.height[1] > 100. || g.diameter[1] > 40. { return Err(format!("invalid growth of {key}")); }
        }
        match self.aliases.iter().find(|(_, form)| !self.growth.contains_key(*form)) {
            Some((name, _)) => Err(format!("alias {name} names an unknown form")),
            None => Ok(()),
        }
    }
}

fn check_forms(forms: &[Form]) -> Result<()> {
    if forms.is_empty() || forms.len() > MAX_FORMS { return Err(format!("expected 1 to {MAX_FORMS} forms")); }
    let mut keys = BTreeSet::new();
    for f in forms {
        let bad = |what: &str| Err(format!("form {}: {what}", f.key));
        if f.key.is_empty() || !keys.insert(&f.key) { return bad("expected a key of its own"); }
        if !f.size.iter().all(|v| *v > 0. && *v <= 200.) { return bad("invalid size"); }
        let [low, high, radius] = f.crown;
        if !(low >= 0. && low < high && high <= f.size[2] * 1.01 && radius > 0. && radius <= 100.) { return bad("invalid crown"); }
        if f.layer.is_some() == f.far.is_some() { return bad("expected either a layer or a model for afar"); }
        if f.layer.is_some_and(|l| l >= MAX_LAYERS) { return bad("invalid layer"); }
        if f.sprays[1] == 0 || f.sprays[0].checked_add(f.sprays[1]).is_none_or(|end| end > SPRAYS) { return bad("invalid sprays"); }
        if !(0.0..=3.0).contains(&f.bend) || !share(f.transmission) || !share(f.wood.foot_height) { return bad("invalid bend, transmission or foot"); }
        if ![f.wood.foot, f.wood.trunk, f.wood.twig].as_flattened().iter().all(|c| share(*c)) { return bad("invalid wood colour"); }
    }
    Ok(())
}

/// A manifest whose own hashes and references have been checked.
#[derive(Clone, Debug)]
pub struct Foliage {
    pub manifest: Manifest,
    pub forms: Vec<Form>,
    pub rules: Rules,
}

impl Foliage {
    pub fn read(json: &str) -> Result<Self> { Self::new(serde_json::from_str(json).map_err(|e| format!("invalid foliage manifest: {e}"))?) }

    pub fn new(manifest: Manifest) -> Result<Self> {
        if manifest.schema != 1 { return Err(format!("unsupported foliage schema {}", manifest.schema)); }
        if let Some(name) = manifest.requires.iter().find(|r| *r != FOLIAGE_V1) { return Err(format!("unsupported capability {name}")); }
        if manifest.requires.is_empty() { return Err(format!("expected the capability {FOLIAGE_V1}")); }
        crate::packs::require_engine(&manifest.min_engine, "foliage manifest")?;
        for (what, text, hash) in [("rules", &manifest.rules, &manifest.rules_hash), ("registry", &manifest.registry, &manifest.registry_hash)] {
            if content_hash(text) != *hash { return Err(format!("incorrect {what} hash")); }
        }
        if bake_hash(&manifest) != manifest.bake_hash { return Err("incorrect bake hash".into()); }
        let forms: Vec<Form> = serde_json::from_str(&manifest.registry).map_err(|e| format!("invalid foliage registry: {e}"))?;
        check_forms(&forms)?;
        let rules: Rules = serde_json::from_str(&manifest.rules).map_err(|e| format!("invalid foliage rules: {e}"))?;
        rules.check(&forms)?;
        manifest.atlas.check(&forms)?;
        Ok(Self { manifest, forms, rules })
    }

    /// The scene must hold the packs that the forms were made for, and nothing may replace what they use.
    pub fn check_sources(&self, packs: &[Source]) -> Result<()> {
        for wanted in &self.manifest.sources {
            if !packs.iter().any(|p| p.sha256 == wanted.sha256 && p.priority == wanted.priority) {
                return Err(format!("the scene lacks the pack {} of the foliage manifest", wanted.sha256));
            }
        }
        Ok(())
    }
}

impl Atlas {
    /// Pictures in a row and in a column.
    pub fn grid(&self) -> [u32; 2] { if self.n == 3 { [5, 5] } else { [7, 6] } }

    /// Bytes to a pixel.
    pub(crate) fn depth(role: &str) -> usize { if role == "C" { 2 } else { 4 } }

    fn check(&self, forms: &[Form]) -> Result<()> {
        if !matches!((self.n, self.pitch), (3, 96) | (4, 128)) || self.gutter != 8 { return Err("unsupported foliage atlas".into()); }
        let roles: Vec<_> = self.assets.iter().map(|a| a.role.as_str()).collect();
        if roles != ["A", "B", "C", "D"] { return Err("expected the assets A, B, C and D".into()); }
        let layers = forms.iter().filter_map(|f| f.layer).max().map_or(1, |l| l + 1);
        let [columns, rows] = self.grid();
        for a in &self.assets {
            let wanted = if a.role == "D" { let side = if self.n == 3 { 128 } else { 256 }; [side, side, SPRAYS] }
                else { [columns * self.pitch, rows * self.pitch, layers] };
            if [a.width, a.height, a.layers] != wanted { return Err(format!("asset {}: expected {wanted:?} pixels and layers", a.role)); }
            if a.bytes != (a.width * a.height * a.layers) as usize * Self::depth(&a.role) { return Err(format!("asset {}: incorrect size", a.role)); }
        }
        Ok(())
    }

    /// Check the bytes of an asset before they are used.
    pub fn verify(&self, role: &str, bytes: &[u8]) -> Result<&Asset> {
        let asset = self.assets.iter().find(|a| a.role == role).ok_or_else(|| format!("unknown asset {role}"))?;
        if bytes.len() != asset.bytes { return Err(format!("asset {role}: expected {} bytes and got {}", asset.bytes, bytes.len())); }
        if bytes_hash(bytes) != asset.hash { return Err(format!("asset {role}: incorrect hash")); }
        Ok(asset)
    }
}
