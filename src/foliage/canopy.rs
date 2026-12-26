//! The closed canopy of a wood as one surface for afar. Its crowns stand where the plants do, so that the surface can take
//! over from their pictures. Nodes hold its height every 4 m, and a relief shows the crowns to the metre.
use super::{Form, Plant32};

/// Metres across a tile that can have a canopy. Its relief has as many texels.
pub const CANOPY_SIDE: usize = 256;
/// Metres between nodes, and nodes in a row: those of the tile, both borders and one more around them.
pub const CANOPY_STEP: usize = 4;
pub const CANOPY_NODES: usize = CANOPY_SIDE / CANOPY_STEP + 3;
/// How far the relief goes on beyond the last crowns.
pub(super) const APRON: f64 = 6.;
/// Nodes farther than this from any crown lie on the ground, so that the surface falls down to it behind the edge of a wood.
const SKIRT: f64 = 1.5;
/// A place with crowns on all sides within this distance lies inside a wood, even in a gap.
const INSIDE: f64 = 14.;
/// The largest crown that counts, as a radius in metres.
const WIDEST: f64 = 9.;
/// Crowns this far outside a tile still shape it.
pub(super) const OVERHANG: f64 = INSIDE + CANOPY_STEP as f64;

/// The upper side of a crown: round for most, and a cone for slender ones.
struct Dome { at: [f64; 2], high: f64, radius: f64, drop: f64, cone: f64 }

impl Dome {
    fn new(p: &Plant32, forms: &[Form]) -> Self {
        let f = &forms[usize::from(p.form)];
        let tall = f64::from(p.height_cm) * 0.01;
        let radius = (0.0025 * (f64::from(p.major_cm) + f64::from(p.minor_cm))).min(WIDEST);
        let crown = f64::from(f.crown[1] - f.crown[0]) * tall / f64::from(f.size[2]);
        let cone = ((crown / radius - 2.6) / 1.6).clamp(0., 1.);
        let drop = crown.min(radius) * (1. - cone) + 0.7 * crown * cone;
        Self { at: [f64::from(p.at[0]), f64::from(p.at[1])], high: f64::from(p.at[2]) + tall, radius, drop, cone }
    }

    /// Height and how far down the crown a place is: 0 at the top, 1 at its rim and up to 2 where the apron ends.
    fn over(&self, x: f64, y: f64) -> Option<(f64, f64)> {
        let (dx, dy) = (x - self.at[0], y - self.at[1]);
        let away = (dx * dx + dy * dy).sqrt();
        let r = away / self.radius;
        if r <= 1. {
            let down = (1. - (1. - r * r).sqrt()) * (1. - self.cone) + r * self.cone;
            return Some((self.high - self.drop * down, down));
        }
        let beyond = (away - self.radius) / APRON;
        (beyond < 1.).then(|| (self.high - self.drop * (1. + beyond), 1. + beyond))
    }

    /// The way out of the crown at a place, across its own height.
    fn facing(&self, x: f64, y: f64) -> [f64; 2] {
        let (u, v) = ((x - self.at[0]) / self.radius, (y - self.at[1]) / self.radius);
        let r = (u * u + v * v).sqrt().max(1e-6);
        let round = r.min(0.94);
        let slope = self.drop / self.radius * ((1. - self.cone) * round / (1. - round * round).sqrt() + self.cone);
        let long = (1. + slope * slope).sqrt();
        [u / r * slope / long, v / r * slope / long]
    }
}

/// Height of the ground in steps of 5 cm, that of the canopy above it in steps of 25 cm, then how much of the place crowns
/// cover. Without height nothing is there.
pub(super) fn nodes(west: f64, south: f64, crowns: &[Plant32], forms: &[Form], ground: impl Fn(f64, f64) -> f64) -> Option<Vec<u8>> {
    let domes: Vec<_> = crowns.iter().map(|p| Dome::new(p, forms)).collect();
    let step = CANOPY_STEP as f64;
    // Crowns by the square of 16 m in which they stand.
    let square = 16.;
    let across = (CANOPY_SIDE as f64 / square) as i64 + 4;
    let mut near = vec![Vec::new(); (across * across) as usize];
    let slot = |x: f64, y: f64| [x - west, y - south].map(|v| (v / square).floor() as i64 + 2);
    for (i, d) in domes.iter().enumerate() {
        let [u, v] = slot(d.at[0], d.at[1]);
        if (0..across).contains(&u) && (0..across).contains(&v) { near[(v * across + u) as usize].push(i); }
    }
    let mut out = Vec::with_capacity(CANOPY_NODES * CANOPY_NODES * 4);
    let mut any = false;
    for j in 0..CANOPY_NODES {
        for i in 0..CANOPY_NODES {
            let (x, y) = (west + (i as f64 - 1.) * step, south + (j as f64 - 1.) * step);
            let low = ground(x, y);
            let [u, v] = slot(x, y);
            let around: Vec<_> = (v - 1..=v + 1).flat_map(|v| (u - 1..=u + 1).map(move |u| (u, v)))
                .filter(|(u, v)| (0..across).contains(u) && (0..across).contains(v)).flat_map(|(u, v)| &near[(v * across + u) as usize]).collect();
            let top = |a: f64, b: f64| around.iter().filter_map(|d| domes[**d].over(x + a, y + b))
                .fold(None, |best: Option<(f64, f64)>, o| Some(best.filter(|b| b.0 >= o.0).unwrap_or(o)));
            let (mut sum, mut covered) = (0., 0u32);
            // The middle of the node counts as much as what is around it, so that crowns stay lumps.
            for (weight, a, b) in [(4., 0., 0.), (1., -1.4, -1.4), (1., 1.4, -1.4), (1., -1.4, 1.4), (1., 1.4, 1.4)] {
                let Some((high, down)) = top(a, b) else { continue };
                sum += (high - low).max(0.) * weight;
                covered += u32::from(down <= 1.) * 51;
            }
            if top(0., 0.).is_none_or(|(_, down)| down > 1. + SKIRT / APRON) {
                // The rim of the nearest crown to the south-west, south-east, north-west and north-east.
                let mut sides = [(INSIDE, 0.); 4];
                for d in around.iter().map(|d| &domes[**d]) {
                    let (dx, dy) = (d.at[0] - x, d.at[1] - y);
                    let (away, side) = ((dx * dx + dy * dy).sqrt(), &mut sides[usize::from(dx > 0.) + 2 * usize::from(dy > 0.)]);
                    if away < side.0 { *side = (away, d.high - d.drop); }
                }
                let inside = sides.iter().all(|s| s.0 < INSIDE);
                sum = if inside { 8. * (sides.iter().map(|s| s.1).sum::<f64>() / 4. - low).max(0.25) } else { 0. };
            }
            let height = if sum == 0. { 0 } else { (sum / 8. * 4. + 0.5).floor().clamp(1., 255.) as u8 };
            let level = (low * 20. + 0.5).floor();
            if !(-32768. ..=32767.).contains(&level) { return None; }
            any |= height > 0;
            out.extend_from_slice(&(level as i16).to_le_bytes());
            out.extend_from_slice(&[height, covered as u8]);
        }
    }
    if !any { return None; }
    // A gap between crowns is too narrow for the nodes, and only its shade shows. Between the trees around it no node is a pit
    // or a peak.
    let raw: Vec<_> = out.iter().skip(2).step_by(4).map(|h| i32::from(*h)).collect();
    let wide = CANOPY_NODES as i32;
    for j in 0..wide {
        for i in 0..wide {
            // Neighbours know the same nodes along the border that they share, so nothing beyond them may count there.
            let reach = 2.min(i - 1).min(j - 1).min(wide - 2 - i).min(wide - 2 - j).max(0);
            let reach = if reach == 0 { i32::from(i > 0 && j > 0 && i < wide - 1 && j < wide - 1) } else { reach };
            let around = || (j - reach..=j + reach).flat_map(move |v| (i - reach..=i + reach).map(move |u| (v * wide + u) as usize)).map(|k| raw[k]);
            let near = |k: i32| raw[k as usize] == 0;
            let at = j * wide + i;
            let edge = reach > 0 && [at - wide, at - 1, at + 1, at + wide].into_iter().any(near);
            if raw[at as usize] == 0 || reach == 0 || edge { continue; }
            let (sum, count) = around().filter(|h| *h > 0).fold((0, 0), |(s, c), h| (s + h, c + 1));
            let mean = sum / count;
            out[4 * at as usize + 2] = raw[at as usize].clamp(mean - 6, mean + 12) as u8;
        }
    }
    Some(out)
}

/// The two random numbers by which plants differ in colour and in time, as the shader finds them.
fn character(seed: u32) -> [u8; 2] {
    [seed, seed ^ 0x1f12_3bb5].map(|v| {
        let mut h = (v ^ (v >> 16)).wrapping_mul(0x7feb_352d);
        h = (h ^ (h >> 15)).wrapping_mul(0x846c_a68b);
        ((h ^ (h >> 16)) >> 24) as u8
    })
}

/// What the renderer samples of a canopy, at all levels of detail: facing in X and Y, how open a place is (0 for none) and the
/// first number of its plant, then the form and the second number.
pub(crate) struct Relief { pub shape: Vec<Vec<u8>>, pub kind: Vec<Vec<u8>> }
pub(crate) const RELIEF_LEVELS: u32 = 6;

impl Relief {
    pub fn new(west: f64, south: f64, crowns: &[Plant32], forms: &[Form]) -> Self {
        let side = CANOPY_SIDE;
        let mut top = vec![f64::NEG_INFINITY; side * side];
        let mut shape = [128, 128, 0, 0].repeat(side * side);
        let mut kind = vec![0; 2 * side * side];
        for p in crowns {
            let d = Dome::new(p, forms);
            let [first, second] = character(p.seed);
            let reach = d.radius + APRON;
            let span = |v: f64| ((v - reach - 0.5).ceil().max(0.) as usize, ((v + reach - 0.5).floor() + 1.).clamp(0., side as f64) as usize);
            let ((i0, i1), (j0, j1)) = (span(d.at[0] - west), span(d.at[1] - south));
            for j in j0..j1 {
                for i in i0..i1 {
                    let (x, y) = (west + i as f64 + 0.5, south + j as f64 + 0.5);
                    let Some((high, down)) = d.over(x, y) else { continue };
                    let at = j * side + i;
                    if high <= top[at] { continue; }
                    top[at] = high;
                    let byte = |v: f64| (v * 255. + 0.5) as u8;
                    let [u, v] = if down <= 1. { d.facing(x, y) } else { [0.; 2] };
                    let open = if down <= 1. { 1. - 0.55 * down } else { 0.45 - 0.4 * (down - 1.) };
                    shape[4 * at..][..4].copy_from_slice(&[byte(u * 0.5 + 0.5), byte(v * 0.5 + 0.5), byte(open), first]);
                    kind[2 * at..][..2].copy_from_slice(&[p.form as u8, second]);
                }
            }
        }
        let (mut shapes, mut kinds) = (vec![shape], vec![kind]);
        for level in 1..RELIEF_LEVELS as usize {
            let (last, forms, wide) = (&shapes[level - 1], &kinds[level - 1], side >> (level - 1));
            let (mut shape, mut kind) = (Vec::new(), Vec::new());
            for j in 0..wide / 2 {
                for i in 0..wide / 2 {
                    let at = [0, 1, wide, wide + 1].map(|o| 2 * j * wide + 2 * i + o);
                    let mean = |c: usize| at.iter().map(|a| u32::from(last[4 * a + c])).sum::<u32>();
                    shape.extend([mean(0), mean(1), mean(2), mean(3)].map(|v| ((v + 2) / 4) as u8));
                    // The one that reaches highest stands for all four.
                    let first = at.into_iter().max_by_key(|a| last[4 * a + 2]).unwrap_or(at[0]);
                    kind.extend_from_slice(&forms[2 * first..][..2]);
                }
            }
            shapes.push(shape);
            kinds.push(kind);
        }
        Self { shape: shapes, kind: kinds }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form(crown: [f32; 3]) -> Form {
        serde_json::from_value(serde_json::json!({
            "key": "f", "models": ["a", "a", "a"], "layer": 0, "size": [6, 6, 10], "crown": crown, "leaves": "l",
            "wood": { "foot": [0, 0, 0], "trunk": [0, 0, 0], "twig": [0, 0, 0], "footHeight": 0 }, "sprays": [0, 1], "bend": 0, "transmission": 0,
        })).unwrap()
    }

    fn plant(x: f32, y: f32) -> Plant32 {
        Plant32 { id_index: 0, form: 0, flags: 0, at: [x, y, 2.], height_cm: 2000, major_cm: 800, minor_cm: 800, yaw_turn: 0, seed: 7 }
    }

    #[test]
    fn crowns_are_round_or_pointed_and_fall_away_beyond_their_rim() {
        let round = Dome::new(&plant(0., 0.), &[form([5., 10., 3.])]);
        let cone = Dome::new(&plant(0., 0.), &[form([0., 10., 3.])]);
        for d in [&round, &cone] {
            assert_eq!(d.over(0., 0.), Some((22., 0.)));
            let heights: Vec<_> = (0..79).map(|i| d.over(f64::from(i) * 0.1, 0.).unwrap().0).collect();
            assert!(heights.windows(2).all(|h| h[1] < h[0] && h[0] - h[1] < 1.5), "{heights:?}");
            assert!(d.over(10.1, 0.).is_none());
        }
        let half = |d: &Dome| (22. - d.over(2., 0.).unwrap().0) / (22. - d.over(4., 0.).unwrap().0);
        assert!(half(&round) < 0.2 && half(&cone) > 0.45);
        assert!(round.facing(2., 0.)[0] > 0.3 && round.facing(-2., 0.)[0] < -0.3 && round.facing(2., 0.)[1].abs() < 1e-9);
    }

    #[test]
    fn nodes_stand_on_the_ground_and_a_relief_shows_every_crown() {
        let forms = [form([5., 10., 3.])];
        let crowns = [plant(100., 60.), plant(-3., 60.)];
        let bytes = nodes(0., 0., &crowns, &forms, |_, _| 2.).unwrap();
        assert_eq!(bytes.len(), CANOPY_NODES * CANOPY_NODES * 4);
        let node = |x: usize, y: usize| { let at = ((y / 4 + 1) * CANOPY_NODES + x / 4 + 1) * 4; &bytes[at..at + 4] };
        assert_eq!(i16::from_le_bytes([node(100, 60)[0], node(100, 60)[1]]), 40);
        assert!((76..=80).contains(&node(100, 60)[2]) && node(100, 60)[3] == 255, "{:?}", node(100, 60));
        assert!(node(0, 60)[2] > 0, "a neighbour reaches over the border");
        assert_eq!(node(200, 200)[2..], [0, 0]);
        assert!(nodes(0., 0., &[], &forms, |_, _| 2.).is_none());
        assert!(nodes(0., 0., &crowns, &forms, |_, _| 2000.).is_none(), "too high for its steps");
        let r = Relief::new(0., 0., &crowns, &forms);
        assert_eq!((r.shape.len(), r.kind.len()), (6, 6));
        let open = |x: usize, y: usize| r.shape[0][4 * (y * 256 + x) + 2];
        assert!(open(100, 60) > 240 && open(103, 60) < open(100, 60) && open(105, 60) < open(103, 60) && open(120, 60) == 0);
        assert!(open(0, 60) > 0);
        assert_eq!(r.shape[5].len(), 8 * 8 * 4);
        assert!(r.shape[5][4 * (8 + 3) + 2] > 0, "a crown shows at every level");
    }
}
