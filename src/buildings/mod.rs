//! Bounded, data-driven architecture. A release is compiled once, before visibility or LOD.
mod contract;
mod evaluate;
mod groups;
mod materials;
mod plan;
mod random;
mod run;
mod validate;
pub use contract::*;
use crate::{content_hash, packs, Material, Scene, Source, SourceRef, FORMAT, GENERATOR};
use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind { Integrity, Resources, Rules, Evidence }

#[derive(Debug)]
pub struct BuildingError {
    pub kind: ErrorKind,
    pub message: String,
}

impl fmt::Display for BuildingError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(out, "{:?}: {}", self.kind, self.message)
    }
}
impl std::error::Error for BuildingError {}
fn error(kind: ErrorKind, message: impl ToString) -> BuildingError {
    BuildingError { kind, message: message.to_string() }
}

/// Reusable validated rules and the same winning resources as the renderer.
pub struct Program {
    rules: BuildingProgram,
    version: String,
    manifest: BuildingManifest,
    sources: Vec<SourceRef>,
    materials: Map<Material>,
    equipment: Map<Vec<crate::Part>>,
    surfaces: Map<materials::Surface>,
}

impl Program {
    pub fn rules(&self) -> &BuildingProgram { &self.rules }
    pub fn materials(&self) -> &Map<Material> { &self.materials }
    pub fn manifest(&self) -> &BuildingManifest { &self.manifest }
}

pub fn read_building_program(manifest: &BuildingManifest, sources: &[Source]) -> Result<Program, BuildingError> {
    use ErrorKind::*;
    if manifest.format != FORMAT || manifest.generator != GENERATOR || manifest.preset.is_empty()
        || !matches!(manifest.profile.as_str(), "medium" | "high") || manifest.rules.len() > 2 * 1024 * 1024 {
        return Err(error(Integrity, "invalid manifest or program size"));
    }
    packs::require_engine(&manifest.min_engine, "building program").map_err(|e| error(Integrity, e))?;
    if content_hash(&manifest.rules) != manifest.rules_hash { return Err(error(Integrity, "incorrect rules hash")); }
    let rules: BuildingProgram = serde_json::from_str(&manifest.rules).map_err(|e| error(Rules, e))?;
    let mut scene = Scene { format: FORMAT, generator: GENERATOR, seed: 0, packs: sources.to_vec(),
        materials: Map::new(), models: Map::new(), tiles: vec![], sea_floor: None };
    let mut version = None;
    let mut surfaces = Map::new();
    scene.packs.sort_by(|a, b| a.priority.cmp(&b.priority).then(a.sha256.cmp(&b.sha256)));
    let effects = packs::resolve_with(&mut scene, |source, pack| {
        let primary = pack.id == manifest.pack_id && source.sha256 == manifest.pack_hash;
        if primary { version = Some(pack.version.clone()); }
        for id in pack.materials.keys() {
            surfaces.insert(id.clone(), materials::Surface {
                primary, finish: pack.finishes.get(id).copied(), rows: pack.rows.get(id).copied(),
                weather: pack.weather.as_ref().map_or([false; 2], |w| [w.wet.contains(id), w.snow.contains(id)]),
                emissive: pack.lighting.as_ref().is_some_and(|l| l.emitters.contains_key(id)),
            });
        }
    }).map_err(|e| error(Resources, e))?;
    let version = version.ok_or_else(|| error(Integrity, "missing building pack or incorrect pack hash"))?;
    validate::program(&rules, &scene, &effects).map_err(|e| error(Rules, e))?;
    let equipment = rules.templates.values().flat_map(|t| &t.attachments).filter_map(|a| a.model.as_ref())
        .filter_map(|id| scene.models.remove(id).map(|m| (id.clone(), m.parts))).collect();
    let sources = scene.packs.iter().map(SourceRef::from).collect();
    Ok(Program { rules, version, manifest: manifest.clone(), materials: scene.materials, equipment, surfaces, sources })
}

pub fn compile_buildings(site: &BuildingSite, program: &Program, seed: u32) -> Result<CompiledBuildings, BuildingError> {
    compile_with_colors(site, program, seed, 0)
}

/// Reserve up to `limit` material declarations for explicit colours before loading the scene.
/// Zero works with an already loaded scene and selects the nearest compatible existing material.
pub fn compile_with_colors(site: &BuildingSite, program: &Program, seed: u32, limit: u32) -> Result<CompiledBuildings, BuildingError> {
    validate::site(site).map_err(|e| error(ErrorKind::Evidence, e))?;
    if limit > 4096 { return Err(error(ErrorKind::Resources, "colour bank limit exceeds 4096")); }
    plan::compile(site, program, seed, limit).map_err(|e| error(ErrorKind::Evidence, e))
}
