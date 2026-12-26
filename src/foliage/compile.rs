//! Decides which plants stand where. Every decision depends on a name and a place in the world alone, so tiles agree
//! about their borders in whatever order they are made. Only sums, products, quotients and roots are used, because
//! other functions differ in their last digits between machines.
use super::{canopy::{nodes, CANOPY_SIDE, OVERHANG}, plants::owns, Foliage, FoliageTile, Habitat, Plant32, PlantFlags};
use crate::{decision, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

type At = [f64; 2];
type Ring = Vec<At>;

/// Plants this far outside a tile still have a say in it, in metres: twice the largest spacing and what a place can stray.
const HALO: f64 = 32.;

/// Woods with this many layers of crowns on average close over the ground, all but a third of it.
/// Length of a piece of an aligned row as a share of the way to the next one.
const OVERLAP: f64 = 1.3;
const CLOSED: f64 = 0.9;
/// Metres behind the edge of a wood from which plants belong to its canopy, on top of the depth of the edge itself.
const BEHIND: f64 = 5.;
/// Nobody within reach of a neighbour looks farther than this for an edge.
const BEHIND_MOST: f64 = HALO - OVERHANG - 1.;

/// What is known about a piece of land. The names of roles belong to the rules of a manifest.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Site {
    /// The tile to plant.
    pub id: String,
    pub revision: String,
    pub terrain_revision: String,
    pub origin_id: String,
    /// West, south, east and north of the tile.
    pub bounds: [f32; 4],
    /// Heights of the ground. It lies at zero without them.
    #[serde(default)]
    pub ground: Option<Ground>,
    #[serde(default)]
    pub stands: Vec<Stand>,
    #[serde(default)]
    pub rows: Vec<Line>,
    #[serde(default)]
    pub plants: Vec<Single>,
    /// Glades and clearings, where nothing is scattered. Rows and single plants may stand in them.
    #[serde(default)]
    pub openings: Vec<Ring>,
    /// Roads, paths and ditches. No trunk stands on them.
    #[serde(default)]
    pub routes: Vec<Route>,
    /// Houses and water. No trunk stands in them.
    #[serde(default)]
    pub solids: Vec<Ring>,
}

/// A grid of heights, from west to east and then northwards.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Ground { pub at: At, pub step: f64, pub columns: usize, pub rows: usize, pub values: Vec<f32> }

/// An area of rings: an outline and its holes, by the even-odd rule.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Stand { pub key: String, pub role: String, pub rings: Vec<Ring> }

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Line { pub key: String, pub role: String, pub line: Vec<At> }

/// `clearance` is what stays free on each side of the width.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Route { pub line: Vec<At>, pub width: f64, #[serde(default = "metre")] pub clearance: f64 }
fn metre() -> f64 { 1. }

/// A plant that somebody has seen. What is left out follows the rules.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Single {
    pub key: String,
    pub at: At,
    #[serde(default)]
    pub role: Option<String>,
    /// The key of a form or one of its other names.
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub height: Option<f32>,
    #[serde(default)]
    pub diameter: Option<[f32; 2]>,
    #[serde(default)]
    pub yaw: Option<f64>,
    #[serde(default)]
    pub landmark: bool,
}

/// The plants of a tile and the single plants that had to give way to a road, a house or water.
pub struct Compiled { pub tile: FoliageTile, pub dropped: Vec<String> }

fn length(x: f64, y: f64) -> f64 { (x * x + y * y).sqrt() }
fn mix([a, b]: [f32; 2], t: f64) -> f64 { f64::from(a) + (f64::from(b) - f64::from(a)) * t }

fn to_segment([x, y]: At, a: At, b: At) -> f64 {
    let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
    let square = dx * dx + dy * dy;
    let t = if square > 0. { (((x - a[0]) * dx + (y - a[1]) * dy) / square).clamp(0., 1.) } else { 0. };
    length(x - a[0] - dx * t, y - a[1] - dy * t)
}

fn edges(ring: &[At]) -> impl Iterator<Item = (At, At)> + '_ { (0..ring.len()).map(|i| (ring[i], ring[(i + 1) % ring.len()])) }

/// A turn from 0 to 1 for a direction, by a polynomial that is exact to a thousandth of a degree.
fn turn(x: f64, y: f64) -> f64 {
    let (a, b) = (x.abs(), y.abs());
    if a + b == 0. { return 0.; }
    let t = a.min(b) / a.max(b);
    let s = t * t;
    let arc = t * (0.999_866 + s * (-0.330_299_5 + s * (0.180_141 + s * (-0.085_133 + s * 0.020_835_1)))) / std::f64::consts::TAU;
    let arc = if b > a { 0.25 - arc } else { arc };
    let arc = if x < 0. { 0.5 - arc } else { arc };
    if y < 0. { 1. - arc } else { arc }.rem_euclid(1.)
}

/// Something with corners and the box around them, to skip it quickly.
struct Shape<'a> { rings: Vec<&'a [At]>, low: At, high: At, closed: bool }

impl<'a> Shape<'a> {
    fn new(rings: Vec<&'a [At]>, closed: bool) -> Result<Self> {
        let (mut low, mut high) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
        for p in rings.iter().copied().flatten() {
            if !p.iter().all(|v| v.is_finite()) { return Err("invalid coordinates in a site".into()); }
            for i in 0..2 { (low[i], high[i]) = (low[i].min(p[i]), high[i].max(p[i])); }
        }
        if rings.iter().any(|r| r.len() < if closed { 3 } else { 2 }) { return Err("a site has an area or a line with too few points".into()); }
        Ok(Self { rings, low, high, closed })
    }

    fn near(&self, p: At, reach: f64) -> bool { (0..2).all(|i| p[i] >= self.low[i] - reach && p[i] <= self.high[i] + reach) }

    fn holds(&self, p: At) -> bool {
        self.near(p, 0.) && self.rings.iter().flat_map(|r| edges(r))
            .filter(|(a, b)| (a[1] > p[1]) != (b[1] > p[1]) && p[0] < a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0])).count() % 2 == 1
    }

    /// Distance to the outline or the line, no matter how far beyond `most`.
    fn away(&self, p: At, most: f64) -> f64 {
        if !self.near(p, most) { return most; }
        self.rings.iter().flat_map(|r| edges(r).take(if self.closed { r.len() } else { r.len() - 1 }))
            .fold(most, |least, (a, b)| least.min(to_segment(p, a, b)))
    }
}

/// A place that somebody may take.
struct Candidate { id: String, at: At, rank: u32, spacing: f64, plant: Plant32 }

/// Candidates by the square in which they stand.
struct Near<'a> { cells: HashMap<(i64, i64), Vec<&'a Candidate>> }

impl<'a> Near<'a> {
    /// As large as the largest spacing.
    const CELL: f64 = 12.;

    fn new(items: impl IntoIterator<Item = &'a Candidate>) -> Self {
        let mut cells = HashMap::<_, Vec<_>>::new();
        for c in items { cells.entry(Self::cell(c.at)).or_default().push(c); }
        Self { cells }
    }

    fn cell(p: At) -> (i64, i64) { ((p[0] / Self::CELL).floor() as i64, (p[1] / Self::CELL).floor() as i64) }

    fn around(&self, p: At) -> impl Iterator<Item = &'a Candidate> + '_ {
        let (i, j) = Self::cell(p);
        (-1..=1).flat_map(move |v| (-1..=1).map(move |u| (i + u, j + v))).filter_map(|key| self.cells.get(&key)).flatten().copied()
    }
}

/// Of those that stand too close, the one with the highest rank stays. Nobody asks whether a neighbour with a higher
/// rank had to go as well, which keeps the answer local.
fn crowded(own: &Candidate, near: &Near, share: f64) -> bool {
    near.around(own.at).any(|other| other.id != own.id && (other.rank, &other.id) > (own.rank, &own.id)
        && length(other.at[0] - own.at[0], other.at[1] - own.at[1]) < share * own.spacing.max(other.spacing))
}

struct Compiler<'a> {
    foliage: &'a Foliage,
    habitats: BTreeMap<&'a str, &'a Habitat>,
    seed: u32,
    ground: Option<&'a Ground>,
    openings: Vec<Shape<'a>>,
    solids: Vec<Shape<'a>>,
    routes: Vec<(Shape<'a>, f64)>,
}

/// What decides about a single plant besides its place.
struct Kind<'a> { habitat: &'a Habitat, form: usize, tall: f64, wide: f64, flags: u16 }

impl<'a> Compiler<'a> {
    fn draw(&self, key: &str, domain: &str) -> f64 { f64::from(decision(self.seed, key, domain, 0) >> 8) / f64::from(1u32 << 24) }

    fn habitat(&self, role: &str) -> Result<&'a Habitat> { self.habitats.get(role).copied().ok_or_else(|| format!("unknown habitat {role}")) }

    fn height(&self, [x, y]: At) -> Result<f64> {
        let Some(g) = self.ground else { return Ok(0.) };
        let (u, v) = ((x - g.at[0]) / g.step, (y - g.at[1]) / g.step);
        if !(u >= 0. && v >= 0. && u <= (g.columns - 1) as f64 && v <= (g.rows - 1) as f64) { return Err("the ground of a site is smaller than its tile".into()); }
        let (i, j) = ((u as usize).min(g.columns - 2), (v as usize).min(g.rows - 2));
        let at = |i: usize, j: usize| f64::from(g.values[j * g.columns + i]);
        let (u, v) = (u - i as f64, v - j as f64);
        let row = |j| at(i, j) + (at(i + 1, j) - at(i, j)) * u;
        Ok(row(j) + (row(j + 1) - row(j)) * v)
    }

    /// The height of the ground, or that at its border for what lies beyond it.
    fn level(&self, x: f64, y: f64) -> f64 {
        let Some(g) = self.ground else { return 0. };
        let within = |v: f64, i: usize, count: usize| v.clamp(g.at[i], g.at[i] + (count - 1) as f64 * g.step);
        self.height([within(x, 0, g.columns), within(y, 1, g.rows)]).unwrap_or_default()
    }

    /// Whether roads, houses and water leave room for a trunk.
    fn free(&self, p: At) -> bool {
        !self.routes.iter().any(|(line, half)| line.away(p, *half) < *half) && !self.solids.iter().any(|s| s.holds(p))
    }

    /// The patch around a place: which one of the uneven cells of a grid is nearest.
    fn patch(&self, h: &Habitat, p: At) -> String {
        let size = 0.5 * (f64::from(h.patch[0]) + f64::from(h.patch[1]));
        let stray = 0.5 * (1. - f64::from(h.patch[0]) / f64::from(h.patch[1])) + 0.25;
        let (i, j) = ((p[0] / size).floor() as i64, (p[1] / size).floor() as i64);
        let mut best = (f64::INFINITY, String::new());
        for v in j - 1..=j + 1 {
            for u in i - 1..=i + 1 {
                let key = format!("patch/{}/{u},{v}", h.role);
                let at = |i: i64, domain| (i as f64 + 0.5 + stray.min(0.9) * (self.draw(&key, domain) - 0.5)) * size;
                let away = length(at(u, "x") - p[0], at(v, "y") - p[1]);
                if away < best.0 { best = (away, key); }
            }
        }
        best.1
    }

    fn pick(&self, h: &Habitat, key: &str) -> usize {
        let mut rest = self.draw(key, "form") * h.forms.iter().map(|f| f64::from(f.weight)).sum::<f64>();
        let chosen = h.forms.iter().filter(|f| f.weight > 0.).find(|f| { rest -= f64::from(f.weight); rest < 0. });
        let share = chosen.or(h.forms.iter().rfind(|f| f.weight > 0.));
        self.foliage.forms.iter().position(|f| share.is_some_and(|s| s.key == f.key)).unwrap_or_default()
    }

    /// The age of a patch as a share of the full height.
    fn age(&self, h: &Habitat, key: &str) -> f64 {
        const SPANS: [[f32; 2]; 4] = [[0.18, 0.5], [0.5, 0.82], [0.82, 1.05], [0.88, 1.1]];
        let mut rest = self.draw(key, "age") * h.ages.iter().map(|w| f64::from(*w)).sum::<f64>();
        let i = (0..4).filter(|i| h.ages[*i] > 0.).find(|i| { rest -= f64::from(h.ages[*i]); rest < 0. }).unwrap_or(2);
        mix(SPANS[i], self.draw(key, "years"))
    }

    fn kind(&self, h: &'a Habitat, id: &str, p: At, form: Option<usize>, flags: u16) -> Kind<'a> {
        let patch = self.patch(h, p);
        let own = self.draw(id, "mixing") < f64::from(h.mixing);
        let form = form.unwrap_or_else(|| self.pick(h, if own { id } else { &patch }));
        let f = &self.foliage.forms[form];
        let growth = &self.foliage.rules.growth[&f.key];
        // Most grown plants of a kind come close to the middle of its range.
        let middle = 0.5 * (self.draw(&patch, "tall") + self.draw(id, "tall"));
        let tall = mix(growth.height, middle) * self.age(h, &patch) * (0.92 + 0.16 * self.draw(id, "residual"));
        // The width follows the height to the power of 0.75.
        let part = (tall / mix(growth.height, 0.5)).sqrt();
        let wide = mix(growth.diameter, self.draw(id, "wide")) * part * part.sqrt();
        // In the open a crown spreads, and between others it does not.
        let wide = wide * if flags & PlantFlags::ISOLATED != 0 { 1.12 } else if flags & PlantFlags::FRINGE != 0 { 1. } else { 0.9 };
        Kind { habitat: h, form, tall, wide, flags: if f.shrub { flags & !PlantFlags::CANOPY | PlantFlags::SHRUB } else { flags } }
    }

    fn candidate(&self, id: String, at: At, kind: &Kind, yaw: Option<f64>) -> Candidate {
        let cm = |v: f64| (v * 100.).round().clamp(1., 65_535.) as u16;
        let uneven = 0.86 + 0.28 * self.draw(&id, "shape");
        let yaw = yaw.unwrap_or_else(|| self.draw(&id, "yaw"));
        Candidate {
            rank: decision(self.seed, &id, "rank", 0), at, spacing: f64::from(kind.habitat.min_spacing),
            plant: Plant32 {
                id_index: 0, form: kind.form as u16, flags: kind.flags, at: [at[0] as f32, at[1] as f32, 0.],
                height_cm: cm(kind.tall), major_cm: cm(kind.wide * uneven), minor_cm: cm(kind.wide / uneven),
                yaw_turn: ((yaw * 65_536.).round() as i64 & 0xffff) as u16, seed: decision(self.seed, &id, "seed", 0),
            },
            id,
        }
    }

    fn single(&self, s: &Single) -> Result<Candidate> {
        let bad = |what: &str| format!("plant {}: {what}", s.key);
        let rules = &self.foliage.rules;
        let key = s.kind.as_ref().map(|k| rules.aliases.get(k).unwrap_or(k));
        let form = key.map(|k| self.foliage.forms.iter().position(|f| f.key == *k && rules.growth.contains_key(k)).ok_or_else(|| bad("unknown kind"))).transpose()?;
        let role = match (&s.role, form) {
            (Some(role), _) => self.habitat(role)?,
            // Without a role any habitat of this form will do.
            (None, Some(i)) => rules.habitats.iter().find(|h| h.forms.iter().any(|f| f.key == self.foliage.forms[i].key)).ok_or_else(|| bad("no habitat"))?,
            (None, None) => return Err(bad("expected a role or a kind")),
        };
        let id = format!("plant/{}", s.key);
        let mut kind = self.kind(role, &id, s.at, form, PlantFlags::ISOLATED | if s.landmark { PlantFlags::LANDMARK } else { 0 });
        let sizes = s.height.into_iter().chain(s.diameter.into_iter().flatten());
        if !sizes.into_iter().all(|v| v > 0. && v <= 200.) || !s.at.iter().chain(&s.yaw).all(|v| v.is_finite()) { return Err(bad("invalid size or place")); }
        if let Some(tall) = s.height { kind.tall = f64::from(tall); }
        let mut c = self.candidate(id, s.at, &kind, s.yaw.map(|y| (y / std::f64::consts::TAU).rem_euclid(1.)));
        if let Some(wide) = s.diameter { [c.plant.major_cm, c.plant.minor_cm] = wide.map(|v| (v * 100.).round().max(1.) as u16); }
        c.rank = u32::MAX;
        Ok(c)
    }

    fn row(&self, row: &Line, inside: impl Fn(At) -> bool, out: &mut Vec<Candidate>) -> Result<()> {
        let h = self.habitat(&row.role)?;
        let r = h.row.as_ref().ok_or_else(|| format!("habitat {} has no rows", h.role))?;
        let parts: Vec<_> = row.line.windows(2).map(|p| (p[0], p[1], length(p[1][0] - p[0][0], p[1][1] - p[0][1]))).filter(|p| p.2 > 0.).collect();
        let total: f64 = parts.iter().map(|p| p.2).sum();
        let step = f64::from(r.spacing);
        let count = (total / step + 1e-9).floor() as u64 + 1;
        if count > 1_000_000 { return Err(format!("row {} is too long", row.key)); }
        let first = 0.5 * (total - (count - 1) as f64 * step);
        let (mut part, mut start) = (0, 0.);
        for k in 0..count {
            let along = first + k as f64 * step;
            while part + 1 < parts.len() && start + parts[part].2 <= along { start += parts[part].2; part += 1; }
            let Some(&(a, b, long)) = parts.get(part) else { break };
            let (dx, dy) = ((b[0] - a[0]) / long, (b[1] - a[1]) / long);
            let middle = [a[0] + dx * (along - start), a[1] + dy * (along - start)];
            if !inside(middle) { continue; }
            let id = format!("row/{}/{k:06}", row.key);
            if self.draw(&id, "gap") < f64::from(r.gaps) { continue; }
            let stray = |domain| step * f64::from(r.jitter) * (self.draw(&id, domain) - 0.5);
            let (s, t) = (stray("along"), stray("across"));
            let at = [middle[0] + dx * s - dy * t, middle[1] + dy * s + dx * t];
            if !self.free(at) { continue; }
            let kind = self.kind(h, &id, at, None, 0);
            // A plant that turns with its row may still show either side.
            let yaw = r.aligned.then(|| turn(dx, dy) + if self.draw(&id, "side") < 0.5 { 0.5 } else { 0. });
            let mut piece = self.candidate(id, at, &kind, yaw);
            // Pieces of a hedge reach into each other, whatever its thickness.
            if r.aligned { [piece.plant.major_cm, piece.plant.minor_cm] = [step * OVERLAP, kind.wide].map(|v| (v * 100.).round().clamp(1., 65_535.) as u16); }
            out.push(piece);
        }
        Ok(())
    }

    /// Whether grown crowns close over the ground in a habitat.
    fn closed(&self, h: &Habitat) -> bool {
        let (mut area, mut all) = (0., 0.);
        for share in &h.forms {
            let wide = 0.9 * mix(self.foliage.rules.growth[&share.key].diameter, 0.5);
            area += f64::from(share.weight) * 0.25 * std::f64::consts::PI * wide * wide;
            all += f64::from(share.weight);
        }
        area / all * mix(h.stems_per_ha, 0.5) / 10_000. >= CLOSED
    }

    fn stand(&self, stand: &'a Stand, inside: impl Fn(At) -> bool, [low, high]: [At; 2], out: &mut Vec<Candidate>) -> Result<()> {
        let h = self.habitat(&stand.role)?;
        let fringe = h.fringe.as_ref().map(|f| Ok::<_, String>((self.habitat(&f.role)?, f))).transpose()?;
        let area = Shape::new(stand.rings.iter().map(Vec::as_slice).collect(), true)?;
        let closed = self.closed(h);
        let most = f64::from(h.stems_per_ha[1]).max(fringe.map_or(0., |(h, _)| f64::from(h.stems_per_ha[1])));
        let cell = (10_000. / most).sqrt();
        let span = |i: usize| ((low[i].max(area.low[i]) / cell).floor() as i64 - 1, (high[i].min(area.high[i]) / cell).floor() as i64 + 1);
        let ((i0, i1), (j0, j1)) = (span(0), span(1));
        for j in j0..=j1 {
            for i in i0..=i1 {
                let id = format!("stand/{}/{i},{j}", stand.key);
                let place = |i: i64, domain| (i as f64 + 0.5 + 0.86 * (self.draw(&id, domain) - 0.5)) * cell;
                let at = [place(i, "x"), place(j, "y")];
                if !inside(at) || !area.holds(at) || self.openings.iter().any(|o| o.holds(at)) || !self.free(at) { continue; }
                let depth = fringe.map_or(0., |(_, f)| {
                    // The edge is uneven over tens of metres and has some stragglers.
                    let patch = self.patch(h, [2.3 * at[0], 2.3 * at[1]]);
                    mix(f.depth, 0.7 * self.draw(&patch, "depth") + 0.3 * self.draw(&id, "depth"))
                });
                let near = |most: f64| self.openings.iter().chain([&area]).any(|s| s.away(at, most) < most);
                let (role, flags) = match fringe {
                    Some((edge, _)) if near(depth) => (edge, PlantFlags::FRINGE),
                    _ => {
                        // Along roads and around houses trees stay trees as well.
                        let behind = (depth + BEHIND).min(BEHIND_MOST);
                        let inner = closed && !near(behind) && !self.solids.iter().any(|s| s.away(at, behind) < behind)
                            && !self.routes.iter().any(|(line, half)| line.away(at, half + 2. * BEHIND) < half + 2. * BEHIND);
                        (h, if inner { PlantFlags::CANOPY } else { 0 })
                    }
                };
                let dense = mix(role.stems_per_ha, self.draw(&self.patch(role, at), "dense")) / most;
                if self.draw(&id, "density") >= dense { continue; }
                let kind = self.kind(role, &id, at, None, flags);
                out.push(self.candidate(id, at, &kind, None));
            }
        }
        Ok(())
    }
}

fn unique<'a>(what: &str, keys: impl Iterator<Item = &'a String>) -> Result<()> {
    let mut seen = std::collections::BTreeSet::new();
    for key in keys { if key.is_empty() || !seen.insert(key) { return Err(format!("duplicate or empty {what} key {key:?}")); } }
    Ok(())
}

/// Plant one tile. Single plants come first, then rows, then what is scattered over stands, and each gives way to those
/// before it. The same site with other bounds gives the plants beyond the border.
pub fn compile_foliage(site: &Site, foliage: &Foliage, seed: u32) -> Result<Compiled> {
    unique("stand", site.stands.iter().map(|s| &s.key))?;
    unique("row", site.rows.iter().map(|s| &s.key))?;
    unique("plant", site.plants.iter().map(|s| &s.key))?;
    if !site.bounds.iter().all(|v| v.is_finite()) { return Err("invalid bounds of a site".into()); }
    if let Some(g) = &site.ground {
        if g.columns < 2 || g.rows < 2 || g.columns.checked_mul(g.rows) != Some(g.values.len()) || !(g.step > 0. && g.step.is_finite())
            || !g.at.iter().all(|v| v.is_finite()) || !g.values.iter().all(|v| v.is_finite()) { return Err("invalid ground of a site".into()); }
    }
    let shapes = |rings| -> Result<Vec<Shape>> { <[Ring]>::iter(rings).map(|r| Shape::new(vec![r.as_slice()], true)).collect() };
    let compiler = Compiler {
        foliage, seed, ground: site.ground.as_ref(), habitats: foliage.rules.habitats.iter().map(|h| (h.role.as_str(), h)).collect(),
        openings: shapes(&site.openings)?, solids: shapes(&site.solids)?,
        routes: site.routes.iter().map(|r| {
            let half = 0.5 * r.width + r.clearance;
            if !(r.width > 0. && r.clearance >= 0. && half.is_finite()) { return Err("invalid width of a route".to_string()); }
            Ok((Shape::new(vec![r.line.as_slice()], false)?, half))
        }).collect::<Result<_>>()?,
    };
    let [west, south, east, north] = site.bounds.map(f64::from);
    let (low, high) = ([west - HALO, south - HALO], [east + HALO, north + HALO]);
    let inside = |p: At| (0..2).all(|i| p[i] >= low[i] && p[i] < high[i]);
    let owned = |c: &Candidate| owns(site.bounds, c.plant.at[0], c.plant.at[1]);

    let (mut singles, mut dropped) = (Vec::new(), Vec::new());
    for s in &site.plants {
        let c = compiler.single(s)?;
        if !inside(s.at) { continue; }
        if compiler.free(s.at) { singles.push(c); } else if owned(&c) { dropped.push(s.key.clone()); }
    }
    dropped.sort_unstable();
    let mut rows = Vec::new();
    for row in &site.rows {
        Shape::new(vec![row.line.as_slice()], false)?;
        compiler.row(row, inside, &mut rows)?;
    }
    // A row keeps its own distances, but not those to another row or to a single plant.
    let first = Near::new(&singles);
    rows.retain(|c| !crowded(c, &first, 0.5));
    let of = |c: &Candidate| c.id.rfind('/').map_or(0, |i| i);
    let all = Near::new(&rows);
    let keep: Vec<_> = rows.iter().map(|c| !all.around(c.at).any(|o| o.id[..of(o)] != c.id[..of(c)]
        && (o.rank, &o.id) > (c.rank, &c.id) && length(o.at[0] - c.at[0], o.at[1] - c.at[1]) < 0.5 * c.spacing.min(o.spacing))).collect();
    drop(all);
    let mut keep = keep.into_iter();
    rows.retain(|_| keep.next().unwrap_or(false));

    let mut scattered = Vec::new();
    for stand in &site.stands { compiler.stand(stand, inside, [low, high], &mut scattered)?; }
    let fixed = Near::new(singles.iter().chain(&rows));
    scattered.retain(|c| !fixed.around(c.at).any(|o| length(o.at[0] - c.at[0], o.at[1] - c.at[1]) < c.spacing));
    let others = Near::new(&scattered);
    let wide = OVERHANG;
    let around = |c: &Candidate| c.at[0] >= west - wide && c.at[0] < east + wide && c.at[1] >= south - wide && c.at[1] < north + wide;
    let square = east - west == CANOPY_SIDE as f64 && north - south == CANOPY_SIDE as f64;
    let over = |c: &Candidate| square && c.plant.flags == PlantFlags::CANOPY && around(c);
    let (scattered, beyond): (Vec<_>, Vec<_>) = scattered.iter().filter(|c| (owned(c) || over(c)) && !crowded(c, &others, 1.)).partition(|c| owned(c));

    let mut plants: Vec<_> = singles.iter().chain(&rows).filter(|c| owned(c)).chain(scattered).map(|c| (c.id.clone(), c.plant)).collect();
    plants.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    for (i, (_, p)) in plants.iter_mut().enumerate() {
        p.id_index = i as u32;
        p.at[2] = compiler.height([f64::from(p.at[0]), f64::from(p.at[1])])? as f32;
    }
    let (ids, plants): (Vec<_>, Vec<_>) = plants.into_iter().unzip();
    let mut overhang: Vec<_> = beyond.into_iter().map(|c| (&c.id, c.plant)).collect();
    overhang.sort_unstable_by(|a, b| a.0.cmp(b.0));
    let mut overhang: Vec<_> = overhang.into_iter().map(|(_, p)| p).collect();
    for p in &mut overhang { p.at[2] = compiler.level(p.at[0].into(), p.at[1].into()) as f32; }
    let crowns: Vec<_> = plants.iter().filter(|p| p.flags & PlantFlags::CANOPY != 0).chain(&overhang).copied().collect();
    let canopy = if square && !crowns.is_empty() { nodes(west, south, &crowns, &foliage.forms, |x, y| compiler.level(x, y)).unwrap_or_default() } else { Vec::new() };
    if canopy.is_empty() { overhang.clear(); }
    let tile = FoliageTile {
        id: site.id.clone(), revision: site.revision.clone(), terrain_revision: site.terrain_revision.clone(), origin_id: site.origin_id.clone(),
        registry_hash: foliage.manifest.registry_hash.clone(), bounds: site.bounds, ids, plants, overhang, canopy,
    };
    Ok(Compiled { tile, dropped })
}
