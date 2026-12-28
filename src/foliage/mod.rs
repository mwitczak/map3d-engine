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

pub const FOLIAGE_V1: &str = "foliageV1";
pub const MAX_FORMS: usize = 256;
/// Maximum number of form layers per atlas.
pub const MAX_LAYERS: u32 = 8;
/// Spray masks in one atlas.
pub const SPRAYS: u32 = 12;

/// Model dimensions are in metres before scaling to each plant.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Form {
    pub key: String,
    /// Models for distances up to 28 m, up to 80 m and beyond until atlas images take over.
    pub models: [String; 3],
    /// A distant model is required exactly when the form has no atlas layer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub far: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer: Option<u32>,
    /// Model width, depth and height.
    pub size: Point,
    /// Lower and upper crown heights, then radius.
    pub crown: Point,
    /// Leaf material must have a card style.
    pub leaves: String,
    pub wood: Wood,
    /// First spray mask and mask count.
    pub sprays: [u32; 2],
    /// Maximum wind displacement of the tips.
    pub bend: f32,
    /// Fraction of sunlight transmitted by the leaves, from 0 to 1.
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
    /// Fraction of stem height with the foot's appearance.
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
    /// The upper hemisphere has `2 * n * (n + 1) + 1` views.
    pub n: u32,
    /// Pixel spacing between views.
    pub pitch: u32,
    /// Border in pixels on each side of a view.
    pub gutter: u32,
    pub assets: Vec<Asset>,
}

pub use crate::SourceRef;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Manifest {
    pub schema: u32,
    pub requires: Vec<String>,
    pub min_engine: String,
    pub preset: String,
    /// The scene must include these packs with matching hashes and priorities.
    pub sources: Vec<SourceRef>,
    /// Habitat and growth rules as JSON text.
    pub rules: String,
    pub rules_hash: String,
    /// Form registry as JSON text.
    pub registry: String,
    pub registry_hash: String,
    pub atlas: Atlas,
    pub bake_hash: String,
}

/// Hash of the registry line followed by one line per atlas asset in manifest order.
pub fn bake_hash(manifest: &Manifest) -> String {
    let mut text = format!("registry {}\n", manifest.registry_hash);
    for a in &manifest.atlas.assets { text += &format!("{} {}x{}x{} {}\n", a.role, a.width, a.height, a.layers, a.hash); }
    content_hash(&text)
}

fn bytes_hash(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Rules {
    pub version: u32,
    pub habitats: Vec<Habitat>,
    /// Alternate names for forms.
    #[serde(default)]
    pub aliases: BTreeMap<String, String>,
    pub growth: BTreeMap<String, Growth>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Habitat {
    pub role: String,
    /// Stem density range from sparse to dense.
    pub stems_per_ha: [f32; 2],
    /// Minimum distance between trunks in metres.
    pub min_spacing: f32,
    /// Patch width range in metres for a dominant form and age.
    pub patch: [f32; 2],
    pub forms: Vec<Share>,
    /// Fraction of plants that differ from their patch.
    pub mixing: f32,
    /// Weights for young, half-grown, mature and old patches.
    pub ages: [f32; 4],
    /// Replacement vegetation and depth at the edge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fringe: Option<Fringe>,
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
    /// Maximum displacement along and across the row as a fraction of spacing.
    #[serde(default)]
    pub jitter: f32,
    /// Orient plants along the row.
    #[serde(default)]
    pub aligned: bool,
    /// Fraction of missing plants.
    #[serde(default)]
    pub gaps: f32,
}

/// Mature plant size in metres.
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

/// Manifest with verified hashes and references.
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

    /// The scene must supply the original packs without overriding resources the forms use.
    pub fn check_sources(&self, packs: &[Source]) -> Result<()> {
        let mut pinned = Vec::new();
        for wanted in &self.manifest.sources {
            let source = packs.iter().find(|p| p.sha256 == wanted.sha256 && p.priority == wanted.priority)
                .ok_or_else(|| format!("the scene lacks the pack {} of the foliage manifest", wanted.sha256))?;
            pinned.push(source);
        }
        pinned.sort_by_key(|s| s.priority);
        let Some(first) = pinned.first() else { return Ok(()) };
        let extra: Vec<_> = packs.iter().filter(|p| p.priority > first.priority
            && !pinned.iter().any(|s| s.priority == p.priority && s.sha256 == p.sha256)).collect();
        if extra.is_empty() { return Ok(()); }
        let names: BTreeSet<_> = self.forms.iter().flat_map(|f| f.models.iter().chain(&f.far)).collect();
        let mut models = BTreeMap::new();
        let mut materials = BTreeMap::new();
        for source in pinned {
            let pack = crate::read_pack(source)?;
            materials.extend(pack.materials.into_keys().map(|name| (name, source.priority)));
            for (name, model) in pack.models {
                if names.contains(&name) { models.insert(name, (source.priority, model)); }
            }
        }
        let mut used: BTreeSet<_> = self.forms.iter().map(|f| &f.leaves).collect();
        used.extend(models.values().flat_map(|(_, model)| model.parts.iter().map(|p| &p.material)));
        for source in extra {
            let pack = crate::read_pack(source)?;
            if pack.models.keys().any(|id| models.get(id).is_some_and(|(priority, _)| *priority < source.priority)) {
                return Err("model conflict".into());
            }
            if pack.materials.keys().any(|id| used.contains(id) && materials.get(id).is_some_and(|priority| *priority < source.priority)) {
                return Err("material conflict".into());
            }
        }
        Ok(())
    }
}

impl Atlas {
    /// Views per row and per column.
    pub fn grid(&self) -> [u32; 2] { if self.n == 3 { [5, 5] } else { [7, 6] } }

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

    /// Checks asset length and hash against the manifest.
    pub fn verify(&self, role: &str, bytes: &[u8]) -> Result<&Asset> {
        let asset = self.assets.iter().find(|a| a.role == role).ok_or_else(|| format!("unknown asset {role}"))?;
        if bytes.len() != asset.bytes { return Err(format!("asset {role}: expected {} bytes and got {}", asset.bytes, bytes.len())); }
        if bytes_hash(bytes) != asset.hash { return Err(format!("asset {role}: incorrect hash")); }
        Ok(asset)
    }
}
