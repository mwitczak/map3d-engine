use super::{contract::*, evaluate::{classify, facts, matches, Facts}, groups,
    materials::{surface, Bank}, random::{between, bucket, choose, draw, field}, Program};
use crate::Result;
use std::f64::consts::PI;

fn metres(cm: u32) -> f64 { f64::from(cm) / 100. }
fn position(cm: XY) -> [f64; 2] { cm.map(|n| n as f64 / 100.) }
fn radians(tenths: i64) -> f64 { tenths as f64 * (PI / 1800.) }
fn number(value: &Option<NumberFact>) -> Option<u32> { value.as_ref().map(|f| f.value as u32) }
fn confirmed(value: &Option<NumberFact>) -> Option<u32> {
    value.as_ref().filter(|v| v.origin.confirmed()).map(|f| f.value as u32)
}
fn explicit(value: &Option<TextFact>) -> Option<&str> {
    value.as_ref().filter(|v| v.origin.confirmed()).map(|v| v.value.as_str())
}

struct Decisions<'a> {
    r: &'a BuildingProgram,
    seed: u32,
    b: &'a BuildingEvidence,
    observed: &'a BuildingEvidence,
    groups: &'a Map<String>,
}

impl Decisions<'_> {
    fn hash(&self, domain: &str, slot: u32, template: Option<&BuildingTemplate>) -> u32 {
        let r = self.r;
        for g in &r.groups {
            let Some(group) = self.groups.get(&g.id) else { continue; };
            let chance = template.and_then(|t| t.group_inheritance.get(&g.id))
                .or_else(|| g.inheritance.get(domain)).copied().unwrap_or_default();
            if chance == 1000 || (chance > 0 && bucket(draw(self.seed, r.random_key, &self.b.key, domain, g.random_key), 1000) < chance) {
                return draw(self.seed, r.random_key, group, domain, slot);
            }
        }
        draw(self.seed, r.random_key, &self.b.key, domain, slot)
    }
}

fn extent<'a>(axis: [f64; 2], points: impl Iterator<Item = &'a XY>) -> Extent {
    let [u, v] = axis;
    let mut along = [f64::INFINITY, f64::NEG_INFINITY];
    let mut across = along;
    for &[x, y] in points {
        let [x, y] = position([x, y]);
        let (s, t) = (u * x + v * y, u * y - v * x);
        along = [along[0].min(s), along[1].max(s)];
        across = [across[0].min(t), across[1].max(t)];
    }
    Extent { along, across }
}

fn observed_rise(b: &BuildingEvidence) -> Option<u32> {
    confirmed(&b.roof.height_cm).or_else(|| groups::surveyed_rise(b))
}

// A relative direction refers to the longest outside wall, which can
// differ from the long side of the minimum-area rectangle. Break ties in
// survey order using the same centimetre lengths as the city roof frame.
fn roof_axis(b: &BuildingEvidence, direction: Option<f64>, orientation: Option<&str>) -> f64 {
    if let Some(d) = direction { return -d; }
    let Some(relative) = orientation else { return radians(b.axis_deg10.into()); };
    let ring = &b.outline.outer;
    let mut angle = 0.;
    let mut longest = 0.;
    for (a, c) in ring.iter().zip(ring.iter().cycle().skip(1)) {
        let [x, y] = [(c[0] - a[0]) as f64, (c[1] - a[1]) as f64];
        let d = x * x + y * y;
        if d > longest { longest = d; angle = y.atan2(x); }
    }
    if relative == "across" { angle + PI / 2. } else { angle }
}

fn roof(d: &Decisions, choice: &RoofTemplate, r: &BuildingProgram, min_height: f64, reasons: &mut Vec<String>) -> Roof {
    let b = d.b;
    let mapped = explicit(&b.roof.form);
    let form = mapped.and_then(|name| r.roof_forms.get(name));
    let mut shape = form.map_or(choice.form, |f| f.shape);
    let mut slope_break = if let Some(form) = form { &form.slope_break } else { &choice.slope_break };
    if mapped.is_some() && form.is_none() { reasons.push("roof.unsupported".into()); }
    if groups::roof_conflict(r, &b.roof, groups::surveyed_rise(b)) { reasons.push("roof.conflict".into()); }
    let pitch = confirmed(&b.roof.pitch_deg10);
    let direction = confirmed(&b.roof.direction_deg10).map(|d| radians(d.into()));
    let orientation = explicit(&b.roof.orientation).map(str::to_owned);
    let rise = observed_rise(b);
    if form.is_none() {
        if rise.or(pitch) == Some(0) { shape = RoofForm::Flat; }
        else if pitch.is_some() || rise.is_some() || direction.is_some() || orientation.is_some() {
            if shape == RoofForm::Flat { shape = RoofForm::Pitched; }
        } else if (b.rectangularity1000 as i32) < *r.thresholds.get("irregular1000").unwrap_or(&0) {
            shape = RoofForm::Flat;
            reasons.push("roof.irregular".into());
        }
        if b.rectangularity1000 < 750 { slope_break = &None; }
    }
    if shape == RoofForm::Pitched { shape = if u64::from(b.long_cm) * 2 < u64::from(b.short_cm) * 3 { RoofForm::Hipped } else { RoofForm::Gabled }; }
    let axis = roof_axis(b, direction, orientation.as_deref());
    let vector = [axis.cos(), axis.sin()];
    let across = extent(vector, b.outline.outer.iter()).across;
    let mut run = (across[1] - across[0]) * if shape == RoofForm::Skillion { 1. } else { 0.5 };
    let mut wings = None;
    if matches!(shape, RoofForm::Gabled | RoofForm::Hipped | RoofForm::HalfHipped)
        && direction.is_none() && orientation.is_none() && rise.is_none()
        && (b.outline.outer.len() > 4 || !b.outline.holes.is_empty()) {
        // A re-entrant corner or courtyard can leave much less horizontal
        // room for a measured slope than the bounding rectangle suggests.
        if let Some(width) = super::run::wing_run(&b.outline, axis) { run = width; }
        else if pitch.is_some() { wings = Some(false); }
    }
    let hash = d.hash("architecture.pitch", 0, None);
    let mut angle = pitch.unwrap_or_else(|| between(hash, choice.pitch_deg10.unwrap_or([300, 300])));
    // A flat template cannot cancel a confirmed shape, direction or rise.
    if angle == 0 && shape != RoofForm::Flat {
        if pitch.is_some() { reasons.push("roof.pitch-conflict".into()); }
        angle = r.thresholds.get("pitchedDeg10").copied().unwrap_or(300).clamp(1, 899) as u32;
    }
    let slope = radians(angle.into()).tan();
    let inferred = choice.rise_cm.filter(|_| pitch.is_none()).map(|v| metres(between(hash, v)))
        .filter(|n| *n > 0.).unwrap_or(run * slope);
    let preferred = if pitch.is_some() { inferred } else { inferred.min(metres(choice.max_rise_cm.unwrap_or(800))) };
    let mut height = rise.filter(|n| *n > 0).map_or(preferred, metres);
    if let Some(h) = number(&b.height_cm) {
        let available = metres(h) - min_height;
        let remaining = if rise.is_some() { 0.01 } else { 2. };
        if available < remaining + height && shape != RoofForm::Flat { reasons.push("height.constrained".into()); }
        height = height.min((available - remaining).max(0.));
    }
    if shape == RoofForm::Flat || height <= 0. { height = 0.; shape = RoofForm::Flat; slope_break = &None; }
    Roof { shape, height, slope, wings, direction, orientation: orientation.clone(),
        ridge: (direction.is_none() && orientation.is_none() && shape != RoofForm::Flat).then_some(Ridge { axis: vector, extent: None }),
        slope_break: slope_break.as_ref().map(|s| SlopeBreak { run: f64::from(s.run1000) / 1000., rise: f64::from(s.rise1000) / 1000. }) }
}

fn material(d: &Decisions, p: &Program, set: &str, domain: &str, t: &BuildingTemplate) -> String {
    let bias = if !d.r.groups.iter().any(|g| d.groups.contains_key(&g.id) && g.inheritance.contains_key(domain)) {
        p.rules.patch_size_cm.map_or(0, |size| field(d.seed, p.rules.random_key, d.b.anchor_cm, size))
    } else { 0 };
    surface(p, set, d.hash(domain, 0, Some(t)), bias)
}

fn band(b: &FacadeBand, d: &Decisions, program: &Program, template: &BuildingTemplate, ops: &[ResolvedAttachment]) -> Band {
    Band {
        floors: b.floors.clone(), nominal_bay: metres(b.nominal_bay_cm), margin: metres(b.margin_cm),
        repeat: b.repeat, align: b.align, height: b.height_cm.map(metres),
        material: b.material_set.as_ref().map(|m| material(d, program, m, "architecture.band", template)),
        pattern: b.pattern.iter().map(|v| Bay {
            role: v.role, width: metres(v.width_cm), wall_role: v.wall_role.clone(),
            attachment: v.attachment.as_ref().filter(|id| ops.iter().any(|a| a.key == id.as_str())).cloned(),
            opening: v.opening.as_ref().map(|w| Opening {
                width: metres(w.width_cm), height: metres(w.height_cm), sill: metres(w.sill_cm),
                surround: metres(w.surround_cm.unwrap_or(0)), grid: w.grid.clone(), glass: w.glass.clone(),
            }),
        }).collect(),
    }
}

// A frontage can meet several neighbours. The longest single gap matters
// for a doorway, even when individual intervals overlap or arrive unsorted.
fn exposed_width(face: &FaceEvidence) -> u32 {
    if face.shared_intervals_cm.is_empty() { return face.length_cm; }
    let mut spans = face.shared_intervals_cm.clone();
    spans.sort_unstable();
    let (mut width, mut end) = (0, 0);
    for [left, right] in spans {
        width = width.max(left.saturating_sub(end));
        end = end.max(right);
    }
    width.max(face.length_cm - end)
}

fn role_hint(face: &FaceEvidence) -> Option<FaceRole> {
    face.role_hints.iter().find_map(|s| Some(match s.as_str() {
        "street" => FaceRole::Street, "rear" => FaceRole::Rear, "side" => FaceRole::Side,
        "end" => FaceRole::End, "court" => FaceRole::Court, "party" => FaceRole::Party, _ => return None,
    }))
}

fn frontage(b: &BuildingEvidence, t: &BuildingTemplate, f: &Facts) -> usize {
    // Match the shortest ground pattern accepted by fitBays in the city
    // package. A tiny bevel can be much closer to the road than the entrance.
    let minimum = t.bands.iter().find(|v| v.floors.first == 0 && v.faces.contains(&FaceRole::Street)
        && v.when.as_ref().is_none_or(|p| matches(p, f))).map_or(0, |v| {
        let bay = v.pattern.iter().find(|a| matches!(a.role, BayRole::Entrance | BayRole::Door | BayRole::Stair))
            .unwrap_or(&v.pattern[v.pattern.len() / 2]);
        2 * u64::from(v.margin_cm) + u64::from(82 * bay.width_cm).div_ceil(100)
    });
    b.faces.iter().filter(|a| a.ring == 0).filter_map(|a| {
        let explicit = match role_hint(a) { Some(FaceRole::Street) => true, Some(_) => return None, None => false };
        let width = u64::from(exposed_width(a));
        if width < 10 && !explicit { return None; }
        // Prefer a broad, directly facing run over a short oblique return.
        // Use integer ranks so native and browser plans break ties alike.
        let facing = a.facing1000.unwrap_or(1000).clamp(0, 1000) as u64;
        let distance = a.street_distance_cm.unwrap_or(100).max(100);
        let projected = width * facing / u64::from(distance);
        Some((explicit, width >= minimum, a.street_distance_cm.is_some(), projected, width, std::cmp::Reverse(a.edge)))
    }).max().map_or(0, |(.., edge)| edge.0 as usize)
}

fn faces(d: &Decisions, f: &Facts, program: &Program, t: &BuildingTemplate, ops: &[ResolvedAttachment]) -> Vec<ResolvedFace> {
    let b = d.b;
    let outer = &b.outline.outer;
    let edge = |i: usize| (outer[i], outer[(i + 1) % outer.len()]);
    let vector = |i| {
        let ([x, y], [u, v]) = edge(i);
        [(u - x) as f64, (v - y) as f64]
    };
    let front = frontage(b, t, f);
    let [x, y] = vector(front);
    let mut faces = Vec::new();
    for (ring, path) in std::iter::once(outer).chain(&b.outline.holes).enumerate() {
        for i in 0..path.len() {
            let a = path[i];
            let z = path[(i + 1) % path.len()];
            let info = b.faces.iter().find(|face| face.ring as usize == ring && face.edge as usize == i);
            let mut role = if ring != 0 { FaceRole::Court } else if i == front { FaceRole::Street } else {
                let [u, v] = vector(i);
                let length = u.hypot(v);
                let alignment = (x * u + y * v) / (x.hypot(y) * length);
                let width = f64::from(b.short_cm);
                if alignment < -0.75 { FaceRole::Rear }
                else if alignment.abs() < 0.25 && (0.75 * width..=1.15 * width).contains(&length) { FaceRole::End }
                else { FaceRole::Side }
            };
            let mut covered_intervals = vec![];
            if let Some(info) = info {
                if let Some(hint) = role_hint(info) { role = hint; }
                if info.neighbours.is_empty() { covered_intervals = info.shared_intervals_cm.iter().map(|v| v.map(metres)).collect(); }
            }
            let bands = t.bands.iter().filter(|v| v.faces.contains(&role) && v.when.as_ref().is_none_or(|p| matches(p, f)))
                .map(|v| band(v, d, program, t, ops)).collect();
            faces.push(ResolvedFace {
                key: format!("{}/{ring}/{},{}/{},{}", b.key, a[0], a[1], z[0], z[1]),
                ring: ring as u32, edge: i as u32, role, bands, covered_intervals, obstructions: vec![],
            });
        }
    }
    faces
}

fn attachments(d: &Decisions, t: &BuildingTemplate, facts: &Facts, confident: bool, program: &Program) -> Result<Vec<ResolvedAttachment>> {
    let mut list = Vec::new();
    for a in &d.b.equipment {
        let (op, name) = match a.kind {
            EquipmentKind::Solar => (AttachmentOp::RoofLight, "solar"),
            EquipmentKind::Window => (AttachmentOp::RoofLight, "window"),
            EquipmentKind::Dormer => (AttachmentOp::Dormer, "dormer"),
            EquipmentKind::Stack => (AttachmentOp::Stack, "stack"),
            EquipmentKind::Service => (AttachmentOp::RoofBox, "service"),
        };
        let material = d.r.equipment_materials.get(name).ok_or_else(|| format!("no material for mapped {name}"))?;
        let secondary_material = match a.kind {
            EquipmentKind::Dormer => d.r.equipment_materials.get("window").cloned(),
            _ => None,
        };
        list.push(ResolvedAttachment {
            key: format!("mapped/{}", a.key), op, material: material.clone(), anchor: Anchor::Roof,
            at: Some(position(a.at_cm)), size: a.size_cm.map(metres), offset: [0.; 3], clearance: 0.1,
            minimum_detail: Detail::Middle, probability1000: 1000, seed: 0, priority: i32::MAX, max_count: 1,
            secondary_material, faces: None, style: None, model: None, first_floor: 0, every: 1,
            columns: a.columns, rows: a.rows, model_parts: None,
        });
    }
    let mut left = 512 - list.len() as u32;
    for a in &t.attachments {
        if (a.optional == Some(true) && !confident) || !a.when.as_ref().is_none_or(|p| matches(p, facts)) { continue; }
        let max_count = a.max_count.min(left);
        if max_count == 0 { continue; }
        left -= max_count;
        let domain = match a.op {
            AttachmentOp::Dormer => "architecture.dormer", AttachmentOp::Stack => "architecture.chimney",
            AttachmentOp::Balcony | AttachmentOp::Recess => "architecture.balcony", _ => "architecture.attachment",
        };
        list.push(ResolvedAttachment {
            key: a.id.clone(), op: a.op, anchor: a.anchor, size: a.size_cm.map(metres),
            offset: a.offset_cm.unwrap_or_default().map(|n| f64::from(n) / 100.),
            material: a.material.clone(), priority: a.priority, minimum_detail: a.minimum_detail,
            clearance: metres(a.clearance_cm), max_count, probability1000: a.probability1000,
            seed: d.hash(domain, a.random_key, None), first_floor: a.first_floor.unwrap_or(0), every: a.every.unwrap_or(1),
            secondary_material: a.secondary_material.clone(), style: a.style, faces: a.faces.clone(),
            model: a.model.clone(), at: None, columns: None, rows: None,
            model_parts: a.model.as_ref().map(|m| program.equipment[m].clone()),
        });
    }
    list.sort_by_key(|a| (std::cmp::Reverse(a.priority), a.seed, a.key.clone()));
    Ok(list)
}

fn resolve(d: &Decisions, facts: &mut Facts, program: &Program, site: &BuildingSite, part: u32,
           bank: &mut Bank, limit: u32) -> Result<BuildingPlan> {
    let (b, r) = (d.b, d.r);
    let (context, class) = classify(r, facts)?;
    let confident = class.margin >= *r.thresholds.get("minimumMargin").unwrap_or(&0);
    let mut reasons = context.reasons;
    reasons.extend(class.reasons);
    if !b.context.complete { reasons.push("context.incomplete".into()); }
    if !confident { reasons.push("class.ambiguous".into()); }
    let rule = class.rule;
    let key = if rule.variants.is_empty() { &rule.template } else {
        &choose(&rule.variants, d.hash("architecture.family", 0, None), |w| w.weight).value
    };
    let t = &r.templates[key];
    let choice = &choose(&t.roofs, d.hash("architecture.roof", 0, Some(t)), |w| w.weight).value;
    let draw = |domain| d.hash(domain, 0, Some(t));
    let storey = metres(between(draw("architecture.storey"), t.storey_height_cm));
    let ground = t.ground_height_cm.map_or(storey, |h| metres(between(draw("architecture.ground"), h)));
    let lowest = number(&b.min_level10).unwrap_or_default();
    let min_height = number(&b.min_height_cm).map_or(f64::from(lowest) / 10. * storey, metres);
    let plinth = if min_height > 0. { 0. } else { t.plinth_cm.map_or(0., |v| metres(between(draw("architecture.plinth"), v))) };
    let roof = roof(d, choice, r, min_height, &mut reasons);
    let total = number(&b.height_cm).map(metres);
    let measured = number(&b.wall_height_cm).map(metres);
    let median = number(&b.roof_median_cm).map(metres);
    let known = total.map(|h| h - roof.height).or(measured).or_else(|| median.map(|m| m - roof.height / 2.));
    if total.zip(measured).is_some_and(|(h, wall)| (h - roof.height - wall).abs() > 0.02) {
        reasons.push("height.conflict".into());
    }
    let levels = number(&b.levels10).map(|n| n.saturating_sub(lowest) / 10).unwrap_or_else(|| {
        known.map_or_else(|| between(draw("architecture.levels"), t.level_range),
            |z| ((z - min_height - plinth - ground) / storey + 1.).round().clamp(1., 200.) as u32)
    }).max(1);
    let roof_levels = number(&b.roof_levels10).map_or_else(
        || u32::from(number(&b.levels10).unwrap_or(0) % 10 >= 5), |v| v.div_ceil(10));
    let desired = ground + storey * f64::from(levels - 1);
    let eaves = known.unwrap_or(min_height + plinth + desired);
    if eaves <= min_height { return Err(format!("{}: minimum height reaches the eaves", b.key)); }
    let plinth = plinth.min((eaves - min_height) * 0.3);
    let scale = (eaves - min_height - plinth) / desired;
    if !(0.7..=1.35).contains(&scale) { reasons.push("height.storey-mismatch".into()); }
    let storey_heights = (0..levels).map(|i| (if i == 0 { ground } else { storey }) * scale).collect();
    let wall_set = explicit(&b.wall.material).and_then(|id| r.wall_materials.get(id))
        .unwrap_or_else(|| &choose(&t.walls, draw("architecture.renovation"), |w| w.weight).value);
    let flat = roof.shape == RoofForm::Flat;
    let roof_set = explicit(&b.roof.material).and_then(|id| r.roof_materials.get(id))
        .or_else(|| if flat && choice.form != RoofForm::Flat { r.flat_set.as_ref() }
            else if !flat && choice.form == RoofForm::Flat { r.pitched_set.as_ref() } else { None })
        .unwrap_or(&choice.material_set);
    let wall_material = bank.color(program, limit, material(d, program, wall_set, "architecture.wall", t), &b.wall.color, &mut reasons);
    let roof_material = bank.color(program, limit, material(d, program, roof_set, "architecture.cover", t), &b.roof.color, &mut reasons);
    let attachments = attachments(d, t, facts, confident, program)?;
    let overhang = if flat { 0. } else { metres(choice.eaves_cm) };
    // Include the corner mitre, entrance step and the outermost trim of a
    // projected bay. Roof furniture is supported entirely inside the footprint.
    let maximum_projection = attachments.iter()
        .filter(|a| !matches!(a.anchor, Anchor::Roof | Anchor::Slope | Anchor::Ridge))
        .map(|a| a.size[1] + a.offset[1].abs() + 0.15)
        .fold((overhang * 2.).max(0.36), f64::max);
    let base = b.base_cm.unwrap_or(0) as f64 / 100.;
    Ok(BuildingPlan {
        key: b.key.clone(), part, source_key: b.source_key.clone().unwrap_or_else(|| b.key.clone()),
        parent: b.parent.clone().unwrap_or_else(|| b.key.clone()), owner_anchor_cm: b.owner_anchor_cm.unwrap_or(b.anchor_cm),
        context: context.rule.id.clone(), archetype: rule.id.clone(), template: t.id.clone(), groups: d.groups.clone(),
        levels, roof_levels, storey_heights, plinth, base, foot: b.foot_cm.map_or(base - 1., |h| h as f64 / 100.), min_height,
        wall_material, roof_material, roof, eaves: overhang, parapet: if flat { metres(choice.parapet_cm) } else { 0. },
        faces: faces(d, facts, program, t, &attachments), attachments, maximum_projection,
        height: total, wall_height: total.is_none().then_some(eaves),
        max_rows: t.max_rows, seam_material: t.seam_material.clone(), accent_material: t.accent_material.clone(),
        parapet_material: t.parapet_material.clone(), panel_seed: d.hash("architecture.section", 0, None),
        provenance: Provenance {
            generator: 1, program_version: program.version.clone(), program_digest: program.manifest.rules_hash.clone(),
            evidence_version: site.evidence_version, source_release: site.release.clone(), confidence: class.margin, score: class.score,
            context_score: context.score, context_margin: context.margin, reasons, year: b.year.clone(),
            register_source: super::validate::register_source(d.observed)?.map(str::to_owned),
            register_era: b.attributes.get("registerEra").cloned(),
            mapped_roof: explicit(&d.observed.roof.form).map(str::to_owned),
        },
    })
}

fn wall_height(plan: &BuildingPlan) -> f64 {
    plan.wall_height.unwrap_or_else(|| plan.height.unwrap() - plan.roof.height)
}

/// Complete, compatible rows share a roof envelope. Explicit heights and clearances stay authoritative.
fn rows(r: &BuildingProgram, buildings: &Map<&BuildingEvidence>, plans: &mut [BuildingPlan]) {
    for group in r.groups.iter().filter(|g| g.share_roof) {
        let mut rows: Map<Vec<usize>> = Map::new();
        for (i, p) in plans.iter().enumerate() {
            if let Some(id) = p.groups.get(&group.id) { rows.entry(id.clone()).or_default().push(i); }
        }
        for members in rows.values().filter(|v| v.len() > 1) {
            let main = *members.iter().max_by_key(|&&i| {
                let b = buildings[&plans[i].key];
                (groups::surveyed_rise(b).is_some(), b.height_cm.is_some() || b.wall_height_cm.is_some()
                    || b.roof_median_cm.is_some(), std::cmp::Reverse(i))
            }).unwrap();
            let mut roof = plans[main].roof.clone();
            let material = plans[main].roof_material.clone();
            let mut level = wall_height(&plans[main]);
            let base = members.iter().map(|&i| plans[i].base).fold(f64::NEG_INFINITY, f64::max);
            let foot = members.iter().map(|&i| plans[i].foot).fold(f64::INFINITY, f64::min);
            if roof.shape != RoofForm::Flat {
                let angle = roof_axis(buildings[&plans[main].key], roof.direction, roof.orientation.as_deref());
                let mut axis = [angle.cos(), angle.sin()];
                let points = || members.iter().flat_map(|&i| buildings[&plans[i].key].outline.outer.iter());
                let mut bounds = extent(axis, points());
                if roof.direction.is_none() && roof.orientation.is_none() && bounds.across[1] - bounds.across[0] > bounds.along[1] - bounds.along[0] {
                    axis = [-axis[1], axis[0]];
                    bounds = extent(axis, points());
                }
                // A shared ridge can turn or span a deeper return. Preserve
                // an observed rise first, otherwise use the final row run.
                let addresses = || members.iter().map(|&i| buildings[&plans[i].key]);
                if addresses().any(|b| confirmed(&b.roof.pitch_deg10).is_some_and(|v| v > 0))
                    && addresses().all(|b| observed_rise(b).is_none()) {
                    let width = bounds.across[1] - bounds.across[0];
                    let run = if roof.shape == RoofForm::Skillion { width } else { width * 0.5 };
                    let cap = members.iter().filter_map(|&i| plans[i].height.map(|h| h - plans[i].min_height - 2.))
                        .fold(f64::INFINITY, f64::min);
                    if cap > 0. {
                        roof.height = (run * roof.slope).min(cap);
                        if let Some(h) = plans[main].height { level = h - roof.height; }
                        else if let Some(h) = number(&buildings[&plans[main].key].roof_median_cm) {
                            level = metres(h) - roof.height / 2.;
                        }
                    }
                }
                roof.direction = None;
                roof.orientation = None;
                roof.ridge = Some(Ridge { axis, extent: Some(bounds) });
            }
            for &i in members {
                let p = &mut plans[i];
                let b = buildings[&p.key];
                p.base = base;
                p.foot = foot;
                let eaves = if let Some(h) = p.height { h - roof.height }
                    else if let Some(h) = number(&b.wall_height_cm) { metres(h) }
                    else if let Some(h) = number(&b.roof_median_cm) { metres(h) - roof.height / 2. }
                    else { level };
                if eaves > p.min_height + p.plinth {
                    let scale = (eaves - p.min_height - p.plinth) / p.storey_heights.iter().sum::<f64>();
                    for h in &mut p.storey_heights { *h *= scale; }
                    if p.height.is_none() { p.wall_height = Some(eaves); }
                    p.roof = roof.clone();
                    p.roof_material = material.clone();
                    if roof.shape == RoofForm::Flat { p.eaves = 0.; } else { p.parapet = 0.; }
                } else {
                    p.provenance.reasons.push("height.incompatible-row".into());
                }
            }
        }
    }
}

fn exposure(index: &Map<&BuildingEvidence>, plans: &mut [BuildingPlan]) {
    let heights: Map<_> = plans.iter().map(|p| (p.key.clone(), (p.base + p.min_height, p.base + wall_height(p)))).collect();
    for plan in plans {
        let (low, high) = heights[&plan.key];
        for source in &index[&plan.key].faces {
            let face = plan.faces.iter_mut().find(|f| f.ring == source.ring && f.edge == source.edge).unwrap();
            for (interval, key) in source.shared_intervals_cm.iter().zip(&source.neighbours) {
                let Some(&(bottom, top)) = heights.get(key) else { continue; };
                let interval = interval.map(metres);
                face.obstructions.push(Obstruction { interval, bottom, top, key: key.clone() });
                if bottom <= low && top >= high { face.covered_intervals.push(interval); }
            }
            if face.covered_intervals.iter().any(|v| v[0] < 0.1 && v[1] > metres(source.length_cm) - 0.1) {
                face.role = FaceRole::Party;
                face.bands.clear();
            }
        }
    }
}

pub(super) fn compile(site: &BuildingSite, program: &Program, seed: u32, limit: u32) -> Result<CompiledBuildings> {
    let r = &program.rules;
    let index: Map<_> = site.buildings.iter().map(|b| (b.key.clone(), b)).collect();
    let mut evidence = index.iter().map(|(key, b)| (key.clone(), facts(b, r))).collect();
    let assignments = groups::resolve(r, &index, site, &mut evidence);
    let mut inherited = Map::new();
    for group in r.groups.iter().filter(|g| g.share_roof) {
        let mut members = Map::<Vec<_>>::new();
        for (key, values) in &assignments {
            if let Some(id) = values.get(&group.id) { members.entry(id.clone()).or_default().push(index[key]); }
        }
        for row in members.values() {
            let roof = groups::roof_evidence(r, row.iter().copied()).ok_or("contradictory roof group")?;
            for b in row { inherited.insert(b.key.clone(), roof.clone()); }
        }
    }
    let mut bank = Bank::default();
    let mut parts = Map::new();
    let mut plans = Vec::with_capacity(index.len());
    for (key, b) in &index {
        let count = parts.entry(b.parent.as_ref().unwrap_or(key).clone()).or_insert(0);
        let shared = inherited.remove(key).map(|roof| BuildingEvidence { roof, ..(*b).clone() });
        let d = Decisions { r, seed, b: shared.as_ref().unwrap_or(b), observed: b, groups: &assignments[key] };
        let plan = resolve(&d, evidence.get_mut(key).unwrap(), program, site, *count, &mut bank, limit)?;
        plans.push(plan);
        *count += 1;
    }
    rows(r, &index, &mut plans);
    exposure(&index, &mut plans);
    let m = &program.manifest;
    let color_source = bank.finish();
    let mut sources = program.sources.clone();
    if let Some(source) = &color_source {
        sources.push(source.into());
        sources.sort_by(|a, b| a.priority.cmp(&b.priority).then(a.sha256.cmp(&b.sha256)));
    }
    let revision = ArchitectureRevision {
        evidence_version: site.evidence_version, source_release: site.release.clone(), frame: site.frame.clone(),
        program_version: program.version.clone(), program_digest: m.rules_hash.clone(), preset_key: r.random_key,
        pack_hash: m.pack_hash.clone(), sources, profile: m.profile.clone(), world_seed: seed,
        group_revision: site.group_revision.clone().unwrap_or_else(|| site.release.clone()),
    };
    Ok(CompiledBuildings { format: 1, generator: 1, revision, plans, color_source })
}
