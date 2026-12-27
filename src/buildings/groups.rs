use super::{contract::*, evaluate::{matches, score, Facts}};
use std::{cmp::Reverse, collections::BTreeSet};
use Scalar::{Bool, Number, Text};

type Members = Map<Vec<String>>;
type Assignments = Map<Map<String>>;

fn pair_facts(pair: &BuildingPair, flipped: bool, a: &Facts, b: &Facts) -> Facts {
    let mut f = pair.attributes.clone();
    for (field, n) in [
        ("axisDifferenceDeg10", i64::from(pair.axis_difference_deg10)),
        ("gapCm", pair.gap_cm.into()), ("sharedCm", pair.shared_cm.into()),
        ("relativeDepthCm", if flipped { -pair.relative_depth_cm } else { pair.relative_depth_cm }),
    ] { f.insert(field.into(), Number(n)); }
    f.insert("barrier".into(), Bool(!pair.barriers.is_empty()));
    for name in &pair.barriers { f.insert(format!("barrier.{name}"), Bool(true)); }
    for (prefix, item) in [("a", a), ("b", b)] {
        for (key, v) in item { f.insert(format!("{prefix}.{key}"), v.clone()); }
    }
    f
}

fn span(members: &[String], index: &Map<&BuildingEvidence>) -> u64 {
    let mut low = [i64::MAX; 2];
    let mut high = [i64::MIN; 2];
    for key in members {
        for p in &index[key].outline.outer {
            for i in 0..2 {
                low[i] = low[i].min(p[i]);
                high[i] = high[i].max(p[i]);
            }
        }
    }
    (0..2).map(|i| high[i].abs_diff(low[i])).max().unwrap_or_default()
}

// The difference between two measurements on the same address constrains
// the roof, but is not a new mapped roof tag.
pub(super) fn surveyed_rise(b: &BuildingEvidence) -> Option<u32> {
    let total = b.height_cm.as_ref().filter(|v| v.origin.confirmed())?;
    let wall = b.wall_height_cm.as_ref().filter(|v| v.origin.confirmed())?;
    u32::try_from(total.value - wall.value).ok()
}

// A rise and a pitch are different fields but both can contradict a form.
// Only the program knows which mapped names describe a flat surface.
pub(super) fn roof_conflict(r: &BuildingProgram, facts: &RoofEvidence, surveyed: Option<u32>) -> bool {
    let form = facts.form.as_ref().filter(|v| v.origin.confirmed())
        .and_then(|v| r.roof_forms.get(&v.value)).map(|f| f.shape == RoofForm::Flat);
    let zero = |n: &Option<NumberFact>| n.as_ref().filter(|v| v.origin.confirmed()).map(|v| v.value == 0);
    let indicators = [form, zero(&facts.height_cm), zero(&facts.pitch_deg10), surveyed.map(|v| v == 0)];
    indicators.contains(&Some(true)) && indicators.contains(&Some(false))
}

// Pairwise compatibility alone cannot detect two conflicting ends of a row
// connected by untagged houses. Merge confirmed facts over the entire component.
pub(super) fn roof_evidence<'a>(r: &BuildingProgram, members: impl Iterator<Item = &'a BuildingEvidence>) -> Option<RoofEvidence> {
    let mut row = None;
    let mut surveyed = None;
    let mut count = 0;
    for member in members {
        count += 1;
        if let Some(value) = surveyed_rise(member) {
            if surveyed.is_some_and(|previous| previous != value) { return None; }
            surveyed = Some(value);
        }
        let b = &member.roof;
        // An inferred rise on the first address must not become a
        // measurement for every later member of the row.
        let facts = row.get_or_insert_with(|| RoofEvidence {
            form: None, height_cm: None, pitch_deg10: None, direction_deg10: None,
            orientation: None, material: None, color: None,
        });
        macro_rules! merge {
            ($name:ident) => {
                if let Some(value) = &b.$name {
                    if value.origin.confirmed() {
                        if facts.$name.as_ref().is_some_and(|v| v.value != value.value) { return None; }
                        facts.$name = Some(value.clone());
                    }
                }
            }
        }
        merge!(form);
        merge!(height_cm);
        merge!(pitch_deg10);
        merge!(direction_deg10);
        merge!(orientation);
        merge!(material);
        merge!(color);
    }
    // Let an isolated address keep its own conflicting observations for
    // the resolver to diagnose. Do not spread them to other addresses.
    row.filter(|b| count == 1 || (!roof_conflict(r, b, surveyed)
        && surveyed.zip(b.height_cm.as_ref()).is_none_or(|(rise, tag)| i64::from(rise) == tag.value)))
}

fn group(r: &BuildingProgram, g: &GroupRule, index: &Map<&BuildingEvidence>, pairs: &[BuildingPair], facts: &Map<Facts>, assigned: &Assignments) -> Members {
    let eligible = |id: &String, p| index[id].context.complete && !assigned[id].contains_key(&g.id) && matches(p, &facts[id]);
    let members: BTreeSet<_> = index.keys().filter(|id| eligible(id, &g.member)).cloned().collect();
    let mut sets = Members::new();
    if let Some(size) = g.patch_size_cm.filter(|_| g.mode == GroupMode::Patch) {
        for key in members {
            let [x, y] = index[&key].anchor_cm.map(|v| v.div_euclid(i64::from(size)));
            sets.entry(format!("{x},{y}")).or_default().push(key);
        }
        return sets;
    }
    let anchors = g.mode == GroupMode::AnchorAssignment;
    let mut edges = vec![];
    for pair in pairs {
        let (mut a, mut b) = (&pair.a, &pair.b);
        if anchors {
            let filter = g.anchor.as_ref().unwrap();
            if !eligible(a, filter) || !members.contains(b) {
                std::mem::swap(&mut a, &mut b);
                if !eligible(a, filter) || !members.contains(b) { continue; }
            }
        } else {
            if !members.contains(a) || !members.contains(b) { continue; }
            if a > b { std::mem::swap(&mut a, &mut b); }
        }
        let f = pair_facts(pair, a != &pair.a, &facts[a], &facts[b]);
        if g.pair.as_ref().is_some_and(|p| !matches(p, &f)) { continue; }
        let points = score(&g.terms, &f);
        if points >= g.threshold.unwrap_or_default() { edges.push((Reverse(points), pair.gap_cm, a, b)); }
    }
    edges.sort_unstable();
    let max = g.max_members.unwrap_or(4096) as usize;
    let compatible = |group: &[String]| {
        g.max_span_cm.is_none_or(|n| span(group, index) <= u64::from(n))
            && (!g.share_roof || roof_evidence(r, group.iter().map(|k| index[k])).is_some())
    };
    if anchors {
        let mut taken = BTreeSet::new();
        for (_, _, a, b) in edges {
            if taken.contains(a) || sets.contains_key(b) || taken.contains(b) { continue; }
            // The limit counts matching auxiliaries. An anchor is a separate
            // role, though it participates in the span and roof constraints.
            if sets.get(a).is_some_and(|s| s.len() - 1 >= max) { continue; }
            let mut candidates = sets.remove(a).unwrap_or_else(|| vec![a.clone()]);
            candidates.push(b.clone());
            if !compatible(&candidates) {
                candidates.pop();
                if candidates.len() > 1 { sets.insert(a.clone(), candidates); }
                continue;
            }
            sets.insert(a.clone(), candidates);
            taken.insert(b);
        }
    } else {
        let mut owner = Map::new();
        for id in members {
            sets.insert(id.clone(), vec![id.clone()]);
            owner.insert(id.clone(), id);
        }
        for (_, _, a, b) in edges {
            let (mut x, mut y) = (&owner[a], &owner[b]);
            if x == y { continue; }
            if x > y { std::mem::swap(&mut x, &mut y); }
            if sets[x].len() + sets[y].len() > max { continue; }
            let mut merged = sets[x].clone();
            merged.extend_from_slice(&sets[y]);
            if !compatible(&merged) { continue; }
            let key = x.clone();
            for id in sets.remove(y).unwrap() { owner.insert(id, key.clone()); }
            sets.insert(key, merged);
        }
        sets.retain(|_, v| v.len() >= 2);
    }
    sets
}

/// Run in declaration order. A later rule may refer to a previously established structural group.
pub(super) fn resolve(r: &BuildingProgram, index: &Map<&BuildingEvidence>, site: &BuildingSite, facts: &mut Map<Facts>) -> Assignments {
    let mut assigned: Assignments = index.iter().map(|(key, b)| (key.clone(), b.context.groups.clone())).collect();
    for g in &r.groups {
        let sets = group(r, g, index, &site.pairs, facts, &assigned);
        for (leader, mut members) in sets {
            members.sort_unstable();
            let identity = if g.mode == GroupMode::Patch {
                format!("{}:{leader}", g.random_key)
            } else {
                let key = serde_json::to_string(&(&leader, &members)).expect("string identifiers");
                format!("{}:{}", g.random_key, crate::content_hash(&key))
            };
            for id in &members {
                assigned.get_mut(id).unwrap().insert(g.id.clone(), identity.clone());
                let f = facts.get_mut(id).unwrap();
                f.insert(format!("group.{}.size", g.id), Number(members.len() as i64));
                if g.mode == GroupMode::AnchorAssignment {
                    f.insert(format!("group.{}.anchor", g.id), Bool(id == &leader));
                }
            }
        }
        for (key, values) in &assigned {
            if let Some(group) = values.get(&g.id) {
                facts.get_mut(key).unwrap().insert(format!("group.{}", g.id), Text(group.clone()));
            }
        }
    }
    assigned
}
