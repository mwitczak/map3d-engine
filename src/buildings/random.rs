//! Independent, length-framed domains. Never hash display names, a local origin or a tile.
pub(super) fn draw(seed: u32, preset: u32, subject: &str, domain: &str, slot: u32) -> u32 {
    let mut h = 2166136261u32;
    let mut add = |b| h = (h ^ u32::from(b)).wrapping_mul(16777619);
    for word in [1, seed, preset] { word.to_le_bytes().into_iter().for_each(&mut add); }
    for text in [subject, domain] {
        (text.len() as u32).to_le_bytes().into_iter().for_each(&mut add);
        text.bytes().for_each(&mut add);
    }
    slot.to_le_bytes().into_iter().for_each(add);
    h = (h ^ (h >> 16)).wrapping_mul(2246822507);
    h = (h ^ (h >> 13)).wrapping_mul(3266489909);
    h ^ (h >> 16)
}

pub(super) fn bucket(hash: u32, n: u32) -> u32 { ((u64::from(hash) * u64::from(n)) >> 32) as u32 }

pub(super) fn between(hash: u32, [a, b]: [u32; 2]) -> u32 { a + bucket(hash, b - a + 1) }

pub(super) fn choose<T>(items: &[T], hash: u32, weight: impl Fn(&T) -> u32) -> &T {
    let mut k = bucket(hash, items.iter().map(&weight).sum());
    items.iter().find(|item| {
        let w = weight(item);
        if k < w { true } else { k -= w; false }
    }).expect("validated nonempty weights")
}

/// A continuous, globally anchored palette bias. The 10-bit result changes weights, never geometry.
pub(super) fn field(seed: u32, preset: u32, at: [i64; 2], size: u32) -> i32 {
    let size = i64::from(size);
    let [x, y] = at.map(|a| a.div_euclid(size));
    let [u, v] = at.map(|a| {
        let t = a.rem_euclid(size) as f64 / size as f64;
        t * t * (3. - 2. * t)
    });
    let corner = |x, y| f64::from(draw(seed, preset, &format!("{x},{y}"), "architecture.patch", 0)) / 4294967296.;
    let line = |y| (1. - u) * corner(x, y) + u * corner(x + 1, y);
    (((1. - v) * line(y) + v * line(y + 1) - 0.5) * 1024.).round() as i32
}
