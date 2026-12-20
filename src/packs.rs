use crate::{Pack, Result, Scene, FORMAT};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub fn content_hash(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

/// Check integrity and conflicts even for shadowed definitions. Never depend on input order.
pub(crate) fn resolve(scene: &mut Scene) -> Result<()> {
    let mut ids = BTreeSet::new();
    let mut materials = BTreeMap::new();
    let mut models = BTreeMap::new();
    for source in &scene.packs {
        if content_hash(&source.text) != source.sha256 { return Err("incorrect pack hash".into()); }
        let pack: Pack = serde_json::from_str(&source.text).map_err(|e| e.to_string())?;
        if pack.format != FORMAT || pack.id.is_empty() || pack.version.is_empty() || !ids.insert(pack.id) {
            return Err("invalid or duplicate pack".into());
        }
        for (id, value) in pack.materials {
            if id.is_empty() || scene.materials.contains_key(&id) ||
                materials.insert((source.priority, id), value).is_some() {
                return Err("material conflict".into());
            }
        }
        for (id, value) in pack.models {
            if id.is_empty() || scene.models.contains_key(&id) ||
                models.insert((source.priority, id), value).is_some() {
                return Err("model conflict".into());
            }
        }
    }
    for ((_, id), m) in materials { scene.materials.insert(id, m); }
    for ((_, id), m) in models { scene.models.insert(id, m); }
    Ok(())
}
