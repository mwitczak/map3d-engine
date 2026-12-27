//! Horizontal run of the broadest wing below a common pitched roof.
//! Only simple orthogonal surveys qualify. More complex outlines keep the
//! ordinary single profile. The mesher clips the planes to the original rings.
use super::Outline;

// A survey coordinate is rounded independently on each axis. Treat a spread
// of at most two centimetres as one wall in the rotated frame.
fn stations(mut values: Vec<f64>) -> Option<Vec<f64>> {
    values.sort_unstable_by(f64::total_cmp);
    let mut result = Vec::new();
    let mut i = 0;
    while i < values.len() {
        let start = values[i];
        i += 1;
        while i < values.len() && values[i] - start <= 2. { i += 1; }
        result.push((start + values[i - 1]) / 2.);
    }
    (2..=17).contains(&result.len()).then_some(result)
}

// Fill one bit per interval, toggling at each vertical edge of every ring.
// The row intersection grows narrower as a candidate rectangle gets taller.
fn broadest(rows: &[u32], xs: &[f64], ys: &[f64]) -> Option<f64> {
    let (mut width, mut count) = (0_f64, 0);
    for bottom in 0..rows.len() {
        let mut common = rows[bottom];
        for top in bottom..rows.len() {
            common &= rows[top];
            if common == 0 { break; }
            let mut cells = common;
            while cells != 0 {
                let left = cells.trailing_zeros();
                let right = left + (cells >> left).trailing_ones();
                let span = (1 << right) - (1 << left);
                cells ^= span;
                if bottom > 0 && rows[bottom - 1] & span == span ||
                    top + 1 < rows.len() && rows[top + 1] & span == span { continue; }
                count += 1;
                if count > 12 { return None; }
                let length = xs[right as usize] - xs[left as usize];
                width = width.max(length.min(ys[top + 1] - ys[bottom]));
            }
        }
    }
    (count > 1).then_some(width / 200.)
}

pub(super) fn wing_run(outline: &Outline, axis: f64) -> Option<f64> {
    let rings = || std::iter::once(&outline.outer).chain(&outline.holes);
    if outline.outer.len() <= 4 && outline.holes.is_empty() || rings().map(Vec::len).sum::<usize>() > 64 {
        return None;
    }
    // Fit a common rotation, treating parallel and perpendicular walls alike.
    let mut sum = [0.; 2];
    for ring in rings() {
        for (a, b) in ring.iter().zip(ring.iter().cycle().skip(1)) {
            let (dx, dy) = ((b[0] - a[0]) as f64, (b[1] - a[1]) as f64);
            let weight = dx * dx + dy * dy;
            let (s, c) = (4. * (dy.atan2(dx) - axis)).sin_cos();
            sum[0] += c * weight;
            sum[1] += s * weight;
        }
    }
    let correction = sum[1].atan2(sum[0]) / 4.;
    if correction.abs() > 0.005 { return None; }
    let (s, c) = (axis + correction).sin_cos();
    let [x0, y0] = outline.outer[0];
    let local = |&[x, y]: &[i64; 2]| {
        let (u, v) = ((x - x0) as f64, (y - y0) as f64);
        [u * c + v * s, v * c - u * s]
    };
    let coords = |i| stations(rings().flatten().map(|p| local(p)[i]).collect());
    let xs = coords(0)?;
    let ys = coords(1)?;
    let mut rows = vec![0_u32; ys.len() - 1];
    let index = |p| {
        let [x, y] = local(p);
        Some((xs.iter().position(|v| (v - x).abs() <= 1.000001)?,
              ys.iter().position(|v| (v - y).abs() <= 1.000001)?))
    };
    for ring in rings() {
        let mut previous = index(ring.last()?)?;
        for p in ring {
            let (a, b) = previous;
            let (x, y) = index(p)?;
            if (a == x) == (b == y) { return None; }
            if a == x {
                for row in &mut rows[b.min(y)..b.max(y)] { *row ^= (1 << x) - 1; }
            }
            previous = (x, y);
        }
    }
    broadest(&rows, &xs, &ys)
}
