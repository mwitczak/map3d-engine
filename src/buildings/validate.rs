use super::contract::*;
use crate::{packs::Effects, Result, Scene};
use std::collections::BTreeSet;

fn require(ok: bool, message: &str) -> Result<()> {
    if ok { Ok(()) } else { Err(message.to_owned()) }
}

fn unique_names<'a>(items: impl Iterator<Item = &'a String>) -> Result<()> {
    let mut names = BTreeSet::new();
    for name in items {
        require(!name.trim().is_empty() && names.insert(name), "empty or duplicate identifier")?;
    }
    Ok(())
}

fn keys(items: impl Iterator<Item = u32>) -> Result<()> {
    let mut names = BTreeSet::new();
    for key in items { require(names.insert(key), "duplicate random key")?; }
    Ok(())
}

fn weights(items: impl Iterator<Item = (u32, u32)>) -> Result<()> {
    let mut total = 0u64;
    keys(items.map(|(key, weight)| { total += u64::from(weight); key }))?;
    require((1..=65535).contains(&total), "invalid weight sum")
}

fn choices(items: &[Choice]) -> Result<()> {
    weights(items.iter().map(|w| (w.random_key, w.weight)))
}

fn interval([lo, hi]: Range, min: u32, max: u32) -> Result<()> {
    require(lo >= min && lo <= hi && hi <= max, "invalid dimension interval")
}

fn slope(b: &Option<RoofBreak>, shape: RoofForm) -> Result<()> {
    if let Some(b) = b {
        require(b.run1000 > 0 && b.run1000 < b.rise1000 && b.rise1000 < 1000 &&
            matches!(shape, RoofForm::Hipped | RoofForm::Gabled), "invalid roof break")?;
    }
    Ok(())
}

fn predicate(p: &Predicate, depth: usize, vocab: &BTreeSet<&str>) -> Result<()> {
    use Predicate::*;
    require(depth <= 8, "predicate nesting exceeds 8")?;
    let field = match p {
        All { terms } | Any { terms } => {
            require(!terms.is_empty() && terms.len() <= 64, "invalid predicate term count")?;
            for term in terms { predicate(term, depth + 1, vocab)?; }
            return Ok(());
        }
        Not { term } => return predicate(term, depth + 1, vocab),
        Range { field, value: [lo, hi] } => { require(lo <= hi, "reversed predicate interval")?; field }
        In { field, values } => { require(!values.is_empty(), "empty predicate set")?; field }
        Missing { field } | Present { field } | Eq { field, .. } | Lt { field, .. } | Le { field, .. }
        | Gt { field, .. } | Ge { field, .. } => field,
    };
    require(vocab.contains(field.as_str()), &format!("undeclared predicate field {field}"))
}

fn terms(list: &[ScoreTerm], vocab: &BTreeSet<&str>) -> Result<()> {
    require(list.len() <= 64, "too many score terms")?;
    for t in list {
        require(t.points.unsigned_abs() <= 1_000_000, "score out of range")?;
        predicate(&t.when, 1, vocab)?;
    }
    Ok(())
}

fn supported_anchor(a: &AttachmentTemplate) -> bool {
    use Anchor::*;
    use AttachmentOp::*;
    match a.op {
        Box => matches!(a.anchor, Bay | Section | Corner | Floor | Edge),
        Column => matches!(a.anchor, Section | Corner | Floor | Edge),
        Canopy | Balcony | Recess => matches!(a.anchor, Bay | Section),
        Band => matches!(a.anchor, Floor | Edge),
        Parapet | Soffit => a.anchor == Edge,
        RoofBox => a.anchor == Roof,
        Dormer | RoofLight => matches!(a.anchor, Roof | Slope),
        Stack => matches!(a.anchor, Roof | Slope | Ridge),
    }
}

pub(super) fn program(r: &BuildingProgram, scene: &Scene, effects: &Effects) -> Result<()> {
    require(r.format == 1 && (1..=32).contains(&r.contexts.len()) && (1..=128).contains(&r.classes.len())
        && r.groups.len() <= 32 && (1..=128).contains(&r.templates.len()) && r.fields.len() <= 128,
        "unsupported program or rule count")?;
    require(r.patch_size_cm != Some(0), "invalid patch size")?;
    unique_names(r.vocabulary.iter())?;
    let vocab: BTreeSet<_> = r.vocabulary.iter().map(String::as_str).collect();
    let check = |p| predicate(p, 1, &vocab);
    let material = |name: &str| require(scene.materials.contains_key(name), &format!("unresolved building material {name}"));
    let palette = |name: &str| if r.palettes.contains_key(name) { Ok(()) } else { material(name) };
    for (name, _) in &effects.grids {
        require(!scene.materials.keys().any(|m| m.split_once('/').is_some_and(|(g, wall)| g == name && scene.materials.contains_key(wall))),
            "literal material shadows a window grid")?;
    }
    for (name, set) in &r.palettes {
        require(!name.is_empty() && !scene.materials.contains_key(name), "ambiguous palette")?;
        choices(set)?;
        for w in set { material(&w.value)?; }
    }
    for name in r.wall_materials.values().chain(r.roof_materials.values()).chain(&r.flat_set).chain(&r.pitched_set) {
        palette(name)?;
    }
    for name in r.equipment_materials.values() { material(name)?; }
    for form in r.roof_forms.values() { slope(&form.slope_break, form.shape)?; }
    unique_names(r.fields.iter().map(|d| &d.id))?;
    for d in &r.fields {
        require((1..=64).contains(&d.choices.len()), "invalid field alternatives")?;
        for c in &d.choices { check(&c.when)?; }
    }
    for rules in [&r.contexts, &r.classes] {
        unique_names(rules.iter().map(|c| &c.id))?;
        keys(rules.iter().map(|c| c.random_key))?;
        for rule in rules {
            require(rule.base.unsigned_abs() <= 1_000_000, "base score out of range")?;
            check(&rule.eligible)?;
            for p in rule.tie.iter().chain(&rule.protected) { check(p)?; }
            terms(&rule.terms, &vocab)?;
        }
    }
    if let Some(id) = &r.fallback { require(r.classes.iter().any(|c| c.id == *id), "missing fallback class")?; }
    for c in &r.classes {
        require(r.templates.contains_key(&c.template), "unknown class template")?;
        if !c.variants.is_empty() {
            choices(&c.variants)?;
            for w in &c.variants { require(r.templates.contains_key(&w.value), "unknown variant template")?; }
        }
    }
    unique_names(r.groups.iter().map(|g| &g.id))?;
    keys(r.groups.iter().map(|g| g.random_key))?;
    for g in &r.groups {
        require(g.max_members != Some(0) && g.max_span_cm != Some(0)
            && (g.mode != GroupMode::Patch || g.patch_size_cm.unwrap_or_default() > 0
                && g.max_span_cm.is_none() && g.max_members.is_none() && !g.share_roof)
            && (g.mode != GroupMode::AnchorAssignment || g.anchor.is_some())
            && g.inheritance.values().all(|n| *n <= 1000), "invalid group limits")?;
        check(&g.member)?;
        for p in g.anchor.iter().chain(&g.pair) { check(p)?; }
        terms(&g.terms, &vocab)?;
    }
    keys(r.templates.values().map(|t| t.random_key))?;
    for (id, t) in &r.templates {
        require(!id.is_empty() && *id == t.id && t.bands.len() <= 24 && t.attachments.len() <= 48
            && (1..=200).contains(&t.max_rows), "invalid template ID or limit")?;
        interval(t.storey_height_cm, 1, 10000)?;
        interval(t.level_range, 1, 200)?;
        if let Some(range) = t.ground_height_cm { interval(range, 1, 10000)?; }
        if let Some(range) = t.plinth_cm { interval(range, 0, 10000)?; }
        for (key, chance) in &t.group_inheritance {
            require(*chance <= 1000 && r.groups.iter().any(|g| *key == g.id), "invalid group inheritance")?;
        }
        for name in t.seam_material.iter().chain(&t.accent_material).chain(&t.parapet_material) { material(name)?; }
        weights(t.roofs.iter().map(|w| (w.random_key, w.weight)))?;
        for choice in &t.roofs {
            let roof = &choice.value;
            palette(&roof.material_set)?;
            if let Some(range) = roof.pitch_deg10 { interval(range, 0, 899)?; }
            if let Some(range) = roof.rise_cm { interval(range, 0, 10000)?; }
            require(roof.eaves_cm <= 1000 && roof.parapet_cm <= 1000 && roof.max_rise_cm != Some(0), "invalid roof dimensions")?;
            slope(&roof.slope_break, roof.form)?;
        }
        choices(&t.walls)?;
        for w in &t.walls { palette(&w.value)?; }
        unique_names(t.attachments.iter().map(|a| &a.id))?;
        keys(t.attachments.iter().map(|a| a.random_key))?;
        let mut count = 0;
        for a in &t.attachments {
            require(!a.id.starts_with("mapped/") && supported_anchor(a), "reserved attachment ID or incompatible anchor")?;
            if matches!(a.anchor, Anchor::Roof | Anchor::Slope | Anchor::Ridge) {
                require(a.offset_cm.is_none_or(|v| v[2] == 0), "roof attachment must sit on its support")?;
            }
            if let Some(p) = &a.when { check(p)?; }
            material(&a.material)?;
            if let Some(m) = &a.secondary_material { material(m)?; }
            if let Some(m) = &a.model {
                let model = scene.models.get(m).ok_or("unknown attachment model")?;
                // This unit volume reserves the support checked by the city and
                // keeps the prototype clear of the renderer's ground-foot plane.
                require(a.op == AttachmentOp::RoofBox && model.distant.is_none() && model.reach.is_none()
                    && (1..=8).contains(&model.parts.len())
                    && model.parts.iter().any(|p| (p.center[2] - p.size[2] / 2. - 1.).abs() < 1e-6)
                    && model.parts.iter().all(|p| matches!(p.shape, crate::Shape::Box) && p.repeat == 1
                        && p.taper >= 0. && scene.materials.contains_key(&p.material)
                        && effects.surfaces.get(&p.material).is_none_or(|s| s >> 3 < 12)
                        && !effects.emitters.contains_key(&p.material) && p.sides.is_none() && p.flare.is_none()
                        && p.yaw == 0. && p.tilt == 0. && p.size.iter().all(|s| *s > 0.)
                        && [0., 0., 1.5].iter().enumerate().all(|(i, v)| (p.center[i] - v).abs() + p.size[i] / 2. <= 0.500001)),
                    "attachment model must be 1..8 axis-aligned boxes in a unit cube based at z=1")?;
            }
            require(a.size_cm.iter().all(|n| (1..=10000).contains(n)) && a.probability1000 <= 1000
                && a.every != Some(0) && (1..=512).contains(&a.max_count) && a.clearance_cm <= 10000
                && a.offset_cm.is_none_or(|v| v.into_iter().all(|n| n.unsigned_abs() <= 10000)), "invalid attachment dimensions or repeat")?;
            count += a.max_count;
        }
        require(count <= 512, "more than 512 attachments")?;
        for band in &t.bands {
            if let Some(p) = &band.when { check(p)?; }
            if let Some(name) = &band.material_set { palette(name)?; }
            require(!band.faces.is_empty() && (1..=32).contains(&band.pattern.len()) && band.nominal_bay_cm > 0
                && band.floors.last.is_none_or(|n| n >= band.floors.first) && band.height_cm != Some(0), "invalid facade band")?;
            let ground = t.ground_height_cm.unwrap_or(t.storey_height_cm)[0];
            let upper = t.storey_height_cm[0];
            let min = if band.floors.first > 0 { upper } else if band.floors.last == Some(0) { ground } else { upper.min(ground) };
            for bay in &band.pattern {
                require((1..=10000).contains(&bay.width_cm), "invalid bay width")?;
                if let Some(name) = &bay.wall_role { material(name)?; }
                if let Some(name) = &bay.attachment {
                    require(bay.opening.is_some() && bay.role != BayRole::Blank
                        && t.attachments.iter().any(|a| a.id == *name && a.anchor == Anchor::Bay), "unknown or incompatible bay attachment")?;
                }
                if let Some(w) = &bay.opening {
                    require(w.width_cm > 0 && w.width_cm < bay.width_cm && w.height_cm > 0 &&
                        w.height_cm.saturating_add(w.sill_cm) < min.min(band.height_cm.unwrap_or(min)), &format!("invalid opening in {id}"))?;
                    require(w.grid.is_some() || w.glass.is_some(), "missing opening material")?;
                    if let Some(name) = &w.glass { material(name)?; }
                    if let Some(name) = &w.grid { require(effects.grids.iter().any(|(g, _)| g == name), "unknown building grid")?; }
                }
            }
        }
    }
    Ok(())
}

fn valid_number(f: &Option<NumberFact>, min: i64, max: i64) -> bool {
    f.as_ref().is_none_or(|f| (min..=max).contains(&f.value))
}

/// One verified register release per feature, whether the source was
/// attached to the record as a whole or only to individual observations.
pub(super) fn register_source(b: &BuildingEvidence) -> Result<Option<&str>> {
    let mut source = match b.attributes.get("registerSource") {
        Some(Scalar::Text(s)) if !s.trim().is_empty() => Some(s.as_str()),
        None => None,
        _ => return Err("invalid register provenance".into()),
    };
    if ["registerEra", "registerUse", "registerLevels10"].iter().any(|k| b.attributes.contains_key(*k)) {
        require(source.is_some(), "missing register provenance")?;
    }
    let observations = [&b.year, &b.levels10, &b.min_level10, &b.roof_levels10, &b.roof_median_cm,
        &b.wall_height_cm, &b.height_cm, &b.min_height_cm, &b.roof.height_cm, &b.roof.pitch_deg10, &b.roof.direction_deg10]
        .into_iter().flatten().map(|f| (f.origin, f.source.as_deref()))
        .chain([&b.roof.orientation, &b.roof.form, &b.roof.material, &b.wall.material, &b.roof.color, &b.wall.color]
            .into_iter().flatten().map(|f| (f.origin, f.source.as_deref())));
    for (origin, name) in observations {
        if origin == Origin::Register {
            require(name.is_some_and(|s| !s.trim().is_empty()) && (source.is_none() || source == name),
                "inconsistent register provenance")?;
            source = name;
        }
    }
    require(source.is_none() || !matches!(b.context.register_status, Some(Status::Missing | Status::Empty)),
        "unavailable register provenance")?;
    Ok(source)
}

pub(super) fn site(site: &BuildingSite) -> Result<()> {
    require(site.format == 1 && site.evidence_version == 1 && !site.frame.is_empty() && !site.release.is_empty(),
        "unsupported building site")?;
    unique_names(site.buildings.iter().map(|b| &b.key))?;
    let ids: BTreeSet<_> = site.buildings.iter().map(|b| &b.key).collect();
    const SAFE: u64 = 9_007_199_254_740_991;
    let valid = |p: &XY| p.iter().all(|n| n.unsigned_abs() <= SAFE);
    for b in &site.buildings {
        let c = &b.context;
        require(valid(&b.anchor_cm) && b.owner_anchor_cm.as_ref().is_none_or(valid)
            && b.short_cm > 0 && b.long_cm >= b.short_cm && b.perimeter_cm > 0 && (1..=SAFE).contains(&b.area_dm2)
            && b.axis_deg10 < 1800 && b.rectangularity1000 <= 1000 && b.compactness1000 <= 1000
            && b.foot_cm.is_none_or(|n| n <= b.base_cm.unwrap_or(0) && n.unsigned_abs() <= SAFE)
            && b.base_cm.unwrap_or(0).unsigned_abs() <= SAFE && b.parent.as_ref().is_none_or(|p| !p.is_empty())
            && c.land_known1000.unwrap_or_default() <= 1000 && c.coverage1000.unwrap_or_default() <= 1000
            && c.land_fractions1000.values().all(|n| *n <= 1000), "invalid footprint or context metrics")?;
        for ring in std::iter::once(&b.outline.outer).chain(&b.outline.holes) {
            require(ring.len() >= 3 && ring.iter().all(valid), "invalid building ring")?;
        }
        let mut faces = BTreeSet::new();
        for f in &b.faces {
            let path = if f.ring == 0 { Some(&b.outline.outer) } else { b.outline.holes.get(f.ring as usize - 1) };
            require(faces.insert((f.ring, f.edge)) && path.is_some_and(|p| (f.edge as usize) < p.len()) &&
                f.length_cm > 0 && (f.neighbours.is_empty() || (f.neighbours.len() == f.shared_intervals_cm.len() &&
                    f.neighbours.iter().all(|n| n != &b.key && ids.contains(n)))) &&
                f.shared_intervals_cm.iter().all(|[lo, hi]| lo < hi && *hi <= f.length_cm), "invalid face index or shared interval")?;
        }
        require(valid_number(&b.levels10, 1, 2000) && valid_number(&b.min_level10, 0, 1999)
            && valid_number(&b.roof_levels10, 0, 2000) && valid_number(&b.year, 1, 9999)
            && valid_number(&b.height_cm, 1, 100000) && valid_number(&b.roof_median_cm, 1, 100000)
            && valid_number(&b.wall_height_cm, 1, 100000) && valid_number(&b.min_height_cm, 0, 100000)
            && valid_number(&b.roof.height_cm, 0, 100000) && valid_number(&b.roof.pitch_deg10, 0, 899)
            && valid_number(&b.roof.direction_deg10, 0, 3599)
            && b.roof.orientation.as_ref().is_none_or(|v| matches!(v.value.as_str(), "across" | "along")),
            "invalid building dimensions or provenance")?;
        for obs in [&b.roof.orientation, &b.roof.form, &b.roof.material, &b.wall.material, &b.roof.color, &b.wall.color].into_iter().flatten() {
            require(!obs.value.trim().is_empty(), "invalid text observation")?;
        }
        register_source(b)?;
        unique_names(b.equipment.iter().map(|e| &e.key))?;
        require(b.equipment.len() <= 512 && b.equipment.iter().all(|e| valid(&e.at_cm)
            && e.size_cm.iter().all(|n| (1..=10000).contains(n))
            && (1..=16).contains(&e.rows.unwrap_or(1)) && (1..=16).contains(&e.columns.unwrap_or(1))), "invalid roof equipment")?;
    }
    let mut pairs = BTreeSet::new();
    for p in &site.pairs {
        require(p.a != p.b && ids.contains(&p.a) && ids.contains(&p.b) && p.axis_difference_deg10 <= 900 &&
            p.relative_depth_cm.unsigned_abs() <= SAFE && pairs.insert(if p.a < p.b { (&p.a, &p.b) } else { (&p.b, &p.a) }),
            "missing endpoint or duplicate building pair")?;
    }
    Ok(())
}
