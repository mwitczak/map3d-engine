use crate::{cards, grids, lighting::emission, Emitter, Finish, Trigger, PackInput, Region, Result, Scene, Source, FORMAT};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub fn content_hash(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}

fn release(text: &str) -> Option<[u32; 3]> {
    let mut parts = text.split('.');
    let mut version = [0; 3];
    for n in &mut version {
        let part = parts.next()?;
        if part.starts_with('+') || (part.len() > 1 && part.starts_with('0')) { return None; }
        *n = part.parse().ok()?;
    }
    parts.next().is_none().then_some(version)
}

pub(crate) fn require_engine(min: &str, what: &str) -> Result<()> {
    let required = release(min).ok_or("invalid minEngine")?;
    let current = release(env!("CARGO_PKG_VERSION")).ok_or("expected a stable engine release")?;
    if current < required { return Err(format!("{what} requires engine {min} or newer")); }
    Ok(())
}

/// Checks one source hash. The scene loader checks conflicts, overrides and model references.
pub fn read_pack(source: &Source) -> Result<PackInput> {
    if content_hash(&source.text) != source.sha256 { return Err("incorrect pack hash".into()); }
    let pack: PackInput = serde_json::from_str(&source.text).map_err(|e| e.to_string())?;
    if pack.format != FORMAT || pack.id.is_empty() || pack.version.is_empty() {
        return Err("invalid or duplicate pack".into());
    }
    if let Some(min) = &pack.min_engine { require_engine(min, &format!("pack {}", pack.id))?; }
    // JSON numbers can overflow f32. Serialization then turns nonfinite values into null.
    let materials_ok = pack.materials.values().all(|m| {
        m.color.into_iter().all(f32::is_finite) && m.roughness.is_finite() && m.metallic.is_finite()
    });
    let models_ok = pack.models.values().all(|m| {
        m.reach.is_none_or(f32::is_finite) && m.distant.as_ref().is_none_or(|d| d.from.is_finite())
            && m.parts.iter().all(|p| {
                p.center.into_iter().chain(p.size).chain([p.yaw, p.tilt, p.taper]).chain(p.flare).all(f32::is_finite)
                    && p.triangles.iter().flatten().all(|face| face.iter().flatten().all(|v| v.is_finite()))
            })
    });
    if !materials_ok || !models_ok { return Err("nonfinite pack number".into()); }
    for (id, page) in &pack.atlas_v1 {
        if id.is_empty() || !pack.materials.contains_key(id) {
            return Err(format!("atlasV1: unknown material {id} in pack {}", pack.id));
        }
        if !crate::atlas::valid_digest(&page.sha256) {
            return Err(format!("atlasV1 {}/{id} needs a lowercase SHA-256 digest", pack.id));
        }
    }
    for (field, map) in [("glass", &pack.glass), ("skyVisibility", &pack.sky_visibility)] {
        for (id, value) in map {
            if id.is_empty() || !pack.materials.contains_key(id) {
                return Err(format!("{field}: unknown material {id} in pack {}", pack.id));
            }
            if !(0.0..=1.0).contains(value) {
                return Err(format!("{field} for material {id} must be in [0, 1], got {value}"));
            }
        }
    }
    for id in pack.sky_visibility.keys() {
        if pack.glass.contains_key(id) || pack.finishes.contains_key(id) || pack.cards.contains_key(id)
            || pack.lighting.as_ref().is_some_and(|l| l.emitters.contains_key(id))
            || pack.rail.as_ref().is_some_and(|r| r.wire == *id) {
            return Err(format!("skyVisibility requires a plain solid material, got {id}"));
        }
    }
    if let Some(s) = &pack.streets {
        for id in [&s.road, &s.sidewalk, &s.kerb, &s.lane, &s.crossing].into_iter().chain(&s.cycleway) {
            if id.is_empty() || !pack.materials.contains_key(id) {
                return Err("unknown street material".into());
            }
        }
        let lengths = [s.sidewalk_width, s.kerb_width, s.kerb_height, s.line_width,
            s.dash_length, s.dash_gap, s.crossing_width, s.stripe_width, s.stripe_gap];
        if !lengths.into_iter().all(|v| v.is_finite() && v > 0.)
            || !s.junction_clearance.is_finite() || s.junction_clearance < 0. {
            return Err("invalid street dimension".into());
        }
    }
    if let Some(a) = &pack.architecture {
        let materials = [&a.flat_roof, &a.pitched_roof, &a.glazing, &a.trim].into_iter()
            .chain(&a.wall_palette).chain(a.facades.values()).chain(a.roof_materials.values())
            .chain(a.inferred_roof.iter().flat_map(|roof| &roof.palette));
        for id in materials {
            if id.is_empty() || !pack.materials.contains_key(id) {
                return Err("unknown architecture material".into());
            }
        }
        if let Some(roof) = &a.inferred_roof {
            if !(roof.max_rise > 0. && roof.max_rise.is_finite())
                || roof.flat_from_level == 0 || roof.palette.is_empty() {
                return Err("invalid inferred roof".into());
            }
        }
        if let Some(occupied) = &a.occupied {
            if occupied.glazing.is_empty() || !pack.materials.contains_key(&occupied.glazing)
                || !(0.0..=1.0).contains(&occupied.fraction) {
                return Err("invalid occupied glazing".into());
            }
        }
        let dimensions = [a.balcony_depth, a.bay_width, a.storey_height,
            a.window_width, a.window_height, a.sill_height, a.roof_slope];
        if a.wall_palette.is_empty() || a.balcony_every == 0
            || a.facades.keys().chain(a.roof_materials.keys()).chain(&a.balcony_kinds).any(String::is_empty)
            || !dimensions.into_iter().all(|n| n.is_finite() && n > 0.)
            || a.window_width >= a.bay_width || a.sill_height + a.window_height >= a.storey_height {
            return Err("invalid architecture profile".into());
        }
        if a.window_grid.iter().chain(&a.arched_window_grid).any(|name| !pack.window_grids.contains_key(name)) {
            return Err("unknown window grid".into());
        }
        if (a.arched_window_grid.is_some() && a.window_grid.is_none())
            || a.town_house_levels.is_some_and(|[least, most]| least > most)
            || a.max_window_rows == Some(0) {
            return Err("invalid architecture profile".into());
        }
    }
    let glazed = |id: &String| pack.finishes.get(id).copied()
        .filter(|f| matches!(f, Finish::Window | Finish::ArchedWindow) && pack.materials.contains_key(id));
    for (name, grid) in &pack.window_grids {
        let finish = glazed(&grid.glazing);
        if name.is_empty() || name.contains('/') || finish.is_none() || grid.occupied.as_ref().is_some_and(|o|
            glazed(&o.glazing) != finish || !(0.0..=1.0).contains(&o.fraction)) {
            return Err("invalid window grid".into());
        }
    }
    if let Some(v) = &pack.vegetation {
        for id in [&v.terrain, &v.park, &v.garden].into_iter().chain(v.cover.values()) {
            if id.is_empty() || !pack.materials.contains_key(id) {
                return Err("unknown vegetation material".into());
            }
        }
        let forms = v.species.values().map(|form| &form.model);
        for id in [&v.broadleaf, &v.conifer, &v.shrub].into_iter().chain(forms) {
            if id.is_empty() || !pack.models.contains_key(id) {
                return Err("unknown vegetation model".into());
            }
        }
        if !(0.0..=1.0).contains(&v.variation) || v.cover.keys().any(String::is_empty)
            || v.species.iter().any(|(id, f)| id.is_empty() || !(f.spread > 0. && f.spread.is_finite())) {
            return Err("invalid vegetation profile".into());
        }
    }
    if let Some(b) = &pack.bridges {
        for id in [&b.slab, &b.parapet] {
            if id.is_empty() || !pack.materials.contains_key(id) {
                return Err("unknown bridge material".into());
            }
        }
        if ![b.thickness, b.parapet_height].into_iter().chain(b.pier_spacing)
            .all(|n| n.is_finite() && n > 0.) {
            return Err("invalid bridge dimension".into());
        }
    }
    if let Some(r) = &pack.rail {
        for id in [&r.ballast, &r.steel, &r.wire] {
            if id.is_empty() || !pack.materials.contains_key(id) {
                return Err("unknown rail material".into());
            }
        }
        for id in [&r.mast, &r.tram, &r.train] {
            if id.is_empty() || !pack.models.contains_key(id) {
                return Err("unknown rail model".into());
            }
        }
        let dimensions = [r.gauge, r.rail_width, r.rail_height, r.bed_margin,
            r.wire_width, r.wire_height, r.mast_offset, r.mast_spacing];
        if !dimensions.into_iter().all(|n| n.is_finite() && n > 0.)
            || r.rail_width >= r.gauge || 2. * r.bed_margin <= r.rail_width
            || r.wire_height <= r.wire_width || r.mast_offset <= r.gauge / 2. + r.bed_margin
        {
            return Err("invalid rail dimensions".into());
        }
    }
    if let Some(lighting) = &pack.lighting {
        for (alias, model) in &lighting.fixtures {
            if alias.is_empty() || model.is_empty() || !pack.models.contains_key(model) {
                return Err("invalid lighting fixture".into());
            }
        }
        for (id, emitter) in &lighting.emitters {
            if id.is_empty() || !pack.materials.contains_key(id) {
                return Err("unknown emissive material".into());
            }
            if !emitter.radiance.iter().all(|v| (0.0..=8.0).contains(v))
                || !emitter.reach.is_finite() || emitter.reach < 0.
                || (emitter.reach > 0. && !matches!(emitter.trigger,
                    Trigger::Night | Trigger::Downlight | Trigger::Headlights)) {
                return Err("invalid emission".into());
            }
        }
    }
    if let Some(weather) = &pack.weather {
        for list in [&weather.wet, &weather.snow] {
            let mut seen = BTreeSet::new();
            for id in list {
                if id.is_empty() || !pack.materials.contains_key(id) || !seen.insert(id) {
                    return Err("invalid weather material".into());
                }
            }
        }
    }
    if pack.finishes.keys().any(|id| id.is_empty() || !pack.materials.contains_key(id)) {
        return Err("unknown finish material".into());
    }
    for (id, turn) in &pack.rows {
        if !turn.is_finite() || !pack.finishes.get(id).is_some_and(|f| f.has_rows()) {
            return Err(format!("material {id} has no rows to turn"));
        }
    }
    for (id, style) in &pack.cards {
        if id.is_empty() || !pack.materials.contains_key(id) { return Err("unknown card material".into()); }
        if pack.finishes.contains_key(id) || pack.lighting.as_ref().is_some_and(|l| l.emitters.contains_key(id)) {
            return Err(format!("card material {id} has a finish or an emitter"));
        }
        style.validate().map_err(|e| format!("card material {id}: {e}"))?;
    }
    if let Some((id, _)) = pack.finishes.iter().find(|(id, f)| **f == Finish::Bark
        && pack.lighting.as_ref().is_some_and(|l| l.emitters.contains_key(*id))) {
        return Err(format!("bark material {id} has an emitter"));
    }
    if let Some((id, _)) = pack.finishes.iter().find(|(id, f)| **f == Finish::Retroreflective
        && pack.lighting.as_ref().is_some_and(|l| l.emitters.contains_key(*id))) {
        return Err(format!("retroreflective material {id} has an emitter"));
    }
    validate_regions(&pack)?;
    Ok(pack)
}

fn validate_regions(pack: &PackInput) -> Result<()> {
    let material = |id: &String| !id.is_empty() && pack.materials.contains_key(id);
    let roles = |cover: &BTreeMap<String, String>, placements: &BTreeMap<String, String>| {
        cover.iter().all(|(role, id)| !role.is_empty() && material(id)) &&
            placements.iter().all(|(role, id)|
                !role.is_empty() && !id.is_empty() && pack.models.contains_key(id))
    };
    for (name, b) in &pack.biomes {
        if name.is_empty() || !material(&b.terrain) || !roles(&b.cover, &b.placements) {
            return Err("invalid biome".into());
        }
    }
    for (name, r) in &pack.regions {
        if name.is_empty() || !pack.biomes.contains_key(&r.biome) ||
            !roles(&r.cover, &r.placements) ||
            r.road.as_ref().is_some_and(|id| pack.streets.is_none() || !material(id)) ||
            r.wall_palette.as_ref().is_some_and(|ids|
                pack.architecture.is_none() || ids.is_empty() || !ids.iter().all(material)) ||
            r.climate.as_ref().is_some_and(|a| !a.valid()) {
            return Err("invalid regional preset".into());
        }
    }
    Ok(())
}

/// Resolves a regional preset from one verified source without a GPU.
pub fn read_region(source: &Source, name: &str) -> Result<Region> {
    let mut pack = read_pack(source)?;
    let preset = pack.regions.get(name).ok_or("unknown regional preset")?;
    let biome = pack.biomes.get(&preset.biome).ok_or("unknown biome")?;
    let mut placements = biome.placements.clone();
    placements.extend(preset.placements.clone());
    let mut cover = pack.vegetation.as_ref().map(|v| v.cover.clone()).unwrap_or_default();
    cover.extend(biome.cover.clone());
    cover.extend(preset.cover.clone());
    if let Some(v) = &mut pack.vegetation {
        v.terrain.clone_from(&biome.terrain);
        v.cover.clone_from(&cover);
        if let Some(id) = cover.get("park") { v.park.clone_from(id); }
        if let Some(id) = cover.get("garden") { v.garden.clone_from(id); }
        if let Some(id) = placements.get("broadleaf") { v.broadleaf.clone_from(id); }
        if let Some(id) = placements.get("conifer") { v.conifer.clone_from(id); }
        if let Some(id) = placements.get("shrub") { v.shrub.clone_from(id); }
    }
    if let (Some(s), Some(road)) = (&mut pack.streets, &preset.road) {
        s.road.clone_from(road);
    }
    if let (Some(a), Some(palette)) = (&mut pack.architecture, &preset.wall_palette) {
        a.wall_palette.clone_from(palette);
    }
    Ok(Region {
        biome: preset.biome.clone(), terrain: biome.terrain.clone(), cover, placements,
        climate: preset.climate.clone(), pack,
    })
}

#[derive(Default)]
pub(crate) struct Effects {
    pub atlas: crate::atlas::Layout,
    pub glass: BTreeMap<String, u8>,
    pub sky_visibility: BTreeMap<String, u8>,
    pub emitters: BTreeMap<String, Emitter>,
    pub surfaces: BTreeMap<String, u8>,
    pub wires: BTreeSet<String>,
    pub barks: BTreeSet<String>,
    pub variants: BTreeMap<String, u8>,
    pub cards: Vec<cards::Style>,
    pub grids: Vec<(String, grids::Style)>,
}

pub(crate) fn resolve(scene: &mut Scene) -> Result<Effects> {
    resolve_with(scene, |_, _| {})
}

pub(crate) fn resolve_with(scene: &mut Scene, mut inspect: impl FnMut(&Source, &PackInput)) -> Result<Effects> {
    let mut ids = BTreeSet::new();
    let mut materials = BTreeMap::new();
    let mut pages = BTreeMap::new();
    let mut models = BTreeMap::new();
    let mut windows = BTreeMap::new();
    for source in &scene.packs {
        let pack = read_pack(source)?;
        inspect(source, &pack);
        for (id, page) in pack.atlas_v1 {
            pages.insert((source.priority, id), crate::atlas::Page::new(&pack.id, page.sha256));
        }
        if !ids.insert(pack.id) {
            return Err("invalid or duplicate pack".into());
        }
        let mut emitters = pack.lighting.map(|s| s.emitters).unwrap_or_default();
        let mut flags = BTreeMap::<String, u8>::new();
        let mut pack_wires = BTreeSet::new();
        let mut non_wire_finishes = BTreeSet::new();
        let (mut barks, mut variants) = (BTreeSet::new(), BTreeMap::new());
        for (id, finish) in pack.finishes {
            if finish == Finish::Wire {
                pack_wires.insert(id.clone());
                flags.entry(id).or_default();
            } else {
                non_wire_finishes.insert(id.clone());
                if finish == Finish::Bark { barks.insert(id.clone()); }
                if finish.variant() > 0 {
                    let turn = pack.rows.get(&id).map_or(0, |a| (a / 22.5).round().rem_euclid(8.) as u8 % 8);
                    variants.insert(id.clone(), finish.variant() | turn << 5);
                }
                flags.insert(id, finish.tag() << 3);
            }
        }
        if let Some(rail) = &pack.rail {
            if !non_wire_finishes.contains(&rail.wire) && !pack.cards.contains_key(&rail.wire) {
                pack_wires.insert(rail.wire.clone());
            }
        }
        if let Some(weather) = pack.weather {
            for id in weather.wet { *flags.entry(id).or_default() |= 2; }
            for id in weather.snow { *flags.entry(id).or_default() |= 4; }
        }
        let mut leaves = pack.cards;
        let (mut glass, mut sky) = (pack.glass, pack.sky_visibility);
        for (id, value) in pack.materials {
            let wire_flag = pack_wires.remove(&id);
            let effect = (emitters.remove(&id), flags.remove(&id), leaves.remove(&id), wire_flag, barks.remove(&id), variants.remove(&id));
            let byte = |v: f64| (v * 255.).round() as u8;
            let optical = (glass.remove(&id).map(byte), sky.remove(&id).filter(|v| *v < 1.).map(byte));
            if id.is_empty() || scene.materials.contains_key(&id) ||
                materials.insert((source.priority, id), (value, effect, optical)).is_some() {
                return Err("material conflict".into());
            }
        }
        for (name, grid) in pack.window_grids {
            if windows.insert((source.priority, name), grid).is_some() {
                return Err("window grid conflict".into());
            }
        }
        for (id, value) in pack.models {
            if id.is_empty() || scene.models.contains_key(&id) ||
                models.insert((source.priority, id), value).is_some() {
                return Err("model conflict".into());
            }
        }
    }
    let mut effects = Effects::default();
    let mut leafy = BTreeMap::new();
    for (key, (m, (emitter, flags, leaves, is_wire, is_bark, variant), (glass, sky))) in materials {
        let page = pages.remove(&key);
        let (_, id) = key;
        effects.atlas.resolve(&id, page);
        if let Some(t) = glass { effects.glass.insert(id.clone(), t); } else { effects.glass.remove(&id); }
        if let Some(f) = sky { effects.sky_visibility.insert(id.clone(), f); } else { effects.sky_visibility.remove(&id); }
        if is_bark { effects.barks.insert(id.clone()); } else { effects.barks.remove(&id); }
        match variant {
            Some(v) => effects.variants.insert(id.clone(), v),
            None => effects.variants.remove(&id),
        };
        if let Some(e) = emitter {
            effects.emitters.insert(id.clone(), e);
        } else {
            effects.emitters.remove(&id);
        }
        if let Some(f) = flags {
            effects.surfaces.insert(id.clone(), f);
        } else {
            effects.surfaces.remove(&id);
        }
        if let Some(style) = leaves {
            leafy.insert(id.clone(), cards::Style::from(&style));
        } else {
            leafy.remove(&id);
        }
        if is_wire { effects.wires.insert(id.clone()); } else { effects.wires.remove(&id); }
        scene.materials.insert(id, m);
    }
    effects.atlas.assign_slots();
    for (id, style) in leafy {
        let slot = effects.cards.iter().position(|s| *s == style).unwrap_or(effects.cards.len());
        if slot == cards::STYLES { return Err("more than eight card styles".into()); }
        if slot == effects.cards.len() { effects.cards.push(style); }
        *effects.surfaces.entry(id).or_default() |= (cards::FIRST + slot as u8) << 3;
    }
    for ((_, id), m) in models { scene.models.insert(id, m); }
    let windows: BTreeMap<_, _> = windows.into_iter().map(|((_, name), grid)| (name, grid)).collect();
    if windows.len() > grids::STYLES { return Err("more than eight window grids".into()); }
    for (name, grid) in windows {
        let glass = |id: &str, share| {
            let material = scene.materials.get(id).ok_or("unknown material")?;
            let tag = effects.surfaces.get(id).map_or(0, |s| s >> 3);
            let arched = (Finish::ArchedWindow as u8..cards::FIRST).contains(&tag);
            Ok::<_, String>(grids::Glass::new(material, emission(effects.emitters.get(id), None, 0.), arched, share))
        };
        let dark = glass(&grid.glazing, 0.)?;
        let lit = match &grid.occupied {
            Some(o) => glass(&o.glazing, o.fraction)?,
            None => dark,
        };
        effects.grids.push((name, grids::Style { dark, lit }));
    }
    Ok(effects)
}
