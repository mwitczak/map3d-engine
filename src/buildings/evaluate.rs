use super::contract::*;
use Scalar::{Bool, Number, Text};
use std::cmp::Reverse;

pub(super) type Facts = Map<Scalar>;

pub(super) fn matches(p: &Predicate, f: &Facts) -> bool {
    use Predicate::*;
    match p {
        Present { field } => f.contains_key(field),
        Missing { field } => !f.contains_key(field),
        Eq { field, value } => f.get(field) == Some(value),
        In { field, values } => f.get(field).is_some_and(|v| values.contains(v)),
        Range { field, value: [lo, hi] } => matches!(f.get(field), Some(Number(n)) if lo <= n && n <= hi),
        Lt { field, value } => matches!(f.get(field), Some(Number(n)) if n < value),
        Le { field, value } => matches!(f.get(field), Some(Number(n)) if n <= value),
        Gt { field, value } => matches!(f.get(field), Some(Number(n)) if n > value),
        Ge { field, value } => matches!(f.get(field), Some(Number(n)) if n >= value),
        All { terms } => terms.iter().all(|t| matches(t, f)),
        Any { terms } => terms.iter().any(|t| matches(t, f)),
        Not { term } => !matches(term, f),
    }
}

pub(super) fn score(terms: &[ScoreTerm], facts: &Facts) -> i32 {
    terms.iter().filter(|t| matches(&t.when, facts)).map(|t| t.points).sum()
}

fn origin(value: Origin) -> Scalar {
    Text(match value {
        Origin::Mapped => "mapped", Origin::Measured => "measured", Origin::Register => "register",
        Origin::Estimated => "estimated", Origin::Derived => "derived", Origin::Default => "default",
    }.into())
}

pub(super) fn facts(b: &BuildingEvidence, r: &BuildingProgram) -> Facts {
    let c = &b.context;
    let mut f = b.attributes.clone();
    if c.complete { f.extend(c.group_facts.clone()); }
    let ratio = (1000 * u64::from(b.long_cm) + u64::from(b.short_cm / 2)) / u64::from(b.short_cm);
    for (key, n) in [
        ("areaDm2", b.area_dm2 as i64), ("longCm", b.long_cm.into()), ("shortCm", b.short_cm.into()),
        ("perimeterCm", b.perimeter_cm.into()), ("aspect1000", ratio as i64),
        ("compactness1000", b.compactness1000.into()), ("rectangularity1000", b.rectangularity1000.into()),
        ("axisDeg10", b.axis_deg10.into()),
    ] { f.insert(key.into(), Number(n)); }
    for (key, fact) in [
        ("levels10", &b.levels10), ("minLevel10", &b.min_level10), ("roofLevels10", &b.roof_levels10),
        ("heightCm", &b.height_cm), ("wallHeightCm", &b.wall_height_cm), ("roofMedianCm", &b.roof_median_cm),
        ("minHeightCm", &b.min_height_cm), ("year", &b.year), ("roof.heightCm", &b.roof.height_cm),
        ("roof.pitchDeg10", &b.roof.pitch_deg10), ("roof.directionDeg10", &b.roof.direction_deg10),
    ] {
        if let Some(v) = fact {
            f.insert(key.into(), Number(v.value));
            f.insert(format!("{key}.origin"), origin(v.origin));
        }
    }
    for (key, fact) in [
        ("roof.form", &b.roof.form), ("roof.material", &b.roof.material), ("roof.color", &b.roof.color),
        ("roof.orientation", &b.roof.orientation), ("wall.material", &b.wall.material), ("wall.color", &b.wall.color),
    ] {
        if let Some(v) = fact {
            f.insert(format!("{key}.origin"), origin(v.origin));
            if !matches!(v.origin, Origin::Derived | Origin::Default) { f.insert(key.into(), Text(v.value.clone())); }
        }
    }
    if let Some(v) = b.wall_height_cm.as_ref().or(b.height_cm.as_ref()).or(b.roof_median_cm.as_ref()) {
        f.insert("elevationCm".into(), Number(v.value));
    }
    if !b.outline.holes.is_empty() || b.faces.iter().any(|face| face.role_hints.iter().any(|s| s == "court")) {
        f.insert("courtyard".into(), Bool(true));
    }
    if b.faces.iter().any(|face| !face.shared_intervals_cm.is_empty()) { f.insert("party".into(), Bool(true)); }
    if let Some(n) = b.faces.iter().filter_map(|face| face.street_distance_cm).min() {
        f.insert("streetDistanceCm".into(), Number(i64::from(n)));
    }
    f.insert("complete".into(), Bool(c.complete));
    if c.complete {
        if let Some(n) = c.neighbour_count { f.insert("neighbourCount".into(), Number(n.into())); }
        if let Some(n) = c.coverage1000 { f.insert("coverage1000".into(), Number(n.into())); }
        if let Some(v) = &c.district { f.insert("district".into(), Text(v.clone())); }
        let minimum = *r.thresholds.get("landKnown1000").unwrap_or(&600);
        if i64::from(c.land_known1000.unwrap_or(1000)) >= i64::from(minimum) && !matches!(c.land_status, Some(Status::Missing | Status::Empty)) {
            for (key, n) in &c.land_fractions1000 { f.insert(format!("land.{key}"), Number(i64::from(*n))); }
            for (key, aliases) in &r.land_groups {
                let sum: i64 = aliases.iter().filter_map(|a| c.land_fractions1000.get(a)).map(|&n| i64::from(n)).sum();
                if sum > 0 { f.insert(format!("land.{key}"), Number(sum.min(1000))); }
            }
        }
    }
    // A field is the first matching value in declaration order. There is no recursive expansion.
    for field in &r.fields {
        if let Some(d) = field.choices.iter().find(|d| matches(&d.when, &f)) {
            f.insert(field.id.clone(), d.value.clone());
        }
    }
    f
}

pub(super) struct Winner<'a> {
    pub rule: &'a ClassRule,
    pub score: i32,
    pub margin: i32,
    pub reasons: Vec<String>,
}

fn select<'a>(rules: &'a [ClassRule], f: &Facts, fallback: Option<&str>, minimum: i32) -> crate::Result<Winner<'a>> {
    let mut ranked: Vec<_> = rules.iter().filter(|c| matches(&c.eligible, f)).map(|c| {
        let priority = c.protected.as_ref().is_some_and(|p| matches(p, f));
        let tie = c.tie.as_ref().is_some_and(|p| matches(p, f));
        (priority, c.base + score(&c.terms, f), tie, c)
    }).collect();
    ranked.sort_by_key(|&(priority, n, tie, c)| (Reverse(priority), Reverse(n), Reverse(tie), c.rank, c.random_key));
    let &(protected, n, _, rule) = ranked.first().ok_or("no eligible architecture rule")?;
    let margin = ranked.get(1).filter(|c| c.0 == protected).map_or(n.max(0), |c| n - c.1);
    if !protected && n < minimum {
        if let Some((_, points, _, neutral)) = ranked.iter().find(|c| Some(c.3.id.as_str()) == fallback) {
            return Ok(Winner { rule: neutral, score: *points, margin: 0, reasons: vec!["below-threshold".into()] });
        }
    }
    let reasons = rule.terms.iter().filter(|t| matches(&t.when, f)).filter_map(|t| t.reason.clone()).collect();
    Ok(Winner { rule, score: n, margin, reasons })
}

pub(super) fn classify<'a>(r: &'a BuildingProgram, f: &mut Facts) -> crate::Result<(Winner<'a>, Winner<'a>)> {
    let context = select(&r.contexts, f, None, i32::MIN)?;
    f.insert("context".into(), Text(context.rule.id.clone()));
    f.insert("contextMargin".into(), Number(context.margin.into()));
    let class = select(&r.classes, f, r.fallback.as_deref(), *r.thresholds.get("minimumScore").unwrap_or(&0))?;
    f.insert("class".into(), Text(class.rule.id.clone()));
    Ok((context, class))
}
