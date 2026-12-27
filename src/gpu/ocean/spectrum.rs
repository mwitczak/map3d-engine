//! Directional JONSWAP density sampled on four disjoint grids. Frequency,
//! length and height are in units of the peak frequency, peak wavelength and
//! significant height, so changing sea state does not regenerate random phases.
use std::f64::consts::TAU;

pub(super) const N: u32 = 128;
pub(super) const SPANS: [f32; 4] = [11.81, 1.589, 0.2227, 0.0311];
pub(super) const RIPPLE_SPAN: f32 = 0.32;
const CUTOFF: f64 = 38.;

// Independent streams for the two water bodies, with no mutable RNG state.
fn uniform(mut n: u32) -> f64 {
    n = (n ^ (n >> 16)).wrapping_mul(0x7feb_352d);
    n = (n ^ (n >> 15)).wrapping_mul(0x846c_a68b);
    (f64::from(n ^ (n >> 16)) + 0.5) / 4294967296.
}

fn signed(v: u32) -> f64 {
    f64::from(v) - if v < N / 2 { 0. } else { f64::from(N) }
}

// The capillary scale depends on the water, not on the fetch. Share one
// physical band between seas, rotating it into each local wind frame.
// The gravity-capillary dispersion relation is omega² = g k + (T/rho) k³.
fn ripple_frequency(k: f64) -> f64 {
    (k * (9.81 + 7.3e-5 * k * k)).sqrt()
}

pub(super) fn ripples(seed: u32) -> Vec<[f32; 4]> {
    let mut modes = vec![[0.; 4]; (N * N) as usize];
    let mut variance = 0.;
    for y in 0..N {
        for x in 0..N {
            let r = signed(x).hypot(signed(y));
            if !(3.0..=CUTOFF).contains(&r) {
                continue;
            }
            let k = r * TAU / f64::from(RIPPLE_SPAN);
            let omega = ripple_frequency(k);
            // Weight short waves near the minimum of phase velocity.
            let rolloff = (-0.25 * (k / 367. - 1.).powi(2)).exp();
            let direction = (0.5 * (1. + signed(x) / r)).powi(5);
            let i = y * N + x;
            let key = seed ^ 0xc36a_d879 ^ (i * 2);
            let a = (-2. * uniform(key).ln() * rolloff * direction / (omega * k.powi(3))).sqrt();
            let (s, c) = (TAU * uniform(key ^ 1)).sin_cos();
            modes[i as usize] = [(a * c) as f32, (a * s) as f32, omega as f32, 0.];
            // Match the centred differences used to make the slope map.
            let derivative = |v| (TAU * signed(v) / f64::from(N)).sin() * f64::from(N) / f64::from(RIPPLE_SPAN);
            variance += 2. * a * a * (derivative(x).powi(2) + derivative(y).powi(2));
        }
    }
    let gain = variance.sqrt().recip() as f32;
    for v in &mut modes {
        v[0] *= gain;
        v[1] *= gain;
    }
    modes
}

fn density(ratio: f64, cosine: f64) -> f64 {
    // Change variables from frequency and direction to the Cartesian
    // wave-number plane. f/sqrt(g/2pi) grows as sqrt(k).
    let f = ratio.sqrt();
    let sigma = if f < 1. { 0.07 } else { 0.09 };
    let peak = (-0.5 * ((f - 1.) / sigma).powi(2)).exp();
    let radial = (-1.25 / ratio.powi(2)).exp() * 3.3_f64.powf(peak) / ratio.powi(4);
    // Short, young waves fan out on either side of the wind.
    let spread = 1.5 + 13. * (-2.2 * (f - 1.).abs()).exp();
    let angle = (0.5 * (1. + cosine)).powf(spread) * (spread + 0.25).sqrt();
    radial * angle
}

/// Real and imaginary parts of the travelling mode, angular frequency
/// relative to the peak and the time lag for the decaying crest field.
pub(super) fn modes(seed: u32) -> Vec<[f32; 4]> {
    let mut modes = vec![[0.; 4]; (N * N) as usize * SPANS.len()];
    let mut low = 0.;
    let mut energy = 0.;
    for (band, span) in SPANS.into_iter().map(f64::from).enumerate() {
        let high = CUTOFF / span;
        for y in 0..N {
            for x in 0..N {
                let k = signed(x).hypot(signed(y));
                let ratio = k / span;
                if ratio <= low || ratio > high {
                    continue;
                }
                let i = band as u32 * N * N + y * N + x;
                let key = seed ^ (i * 2);
                // Box–Muller in polar form. The area represented by a bin
                // scales with the square of the spacing between modes.
                let a = (-2. * uniform(key).ln() * density(ratio, signed(x) / k)).sqrt() / span;
                let (s, c) = (TAU * uniform(key ^ 1)).sin_cos();
                modes[i as usize] =
                    [(a * c) as f32, (a * s) as f32, ratio.sqrt() as f32, (0.82 * ratio.sqrt().min(2.2)) as f32];
                energy += a * a;
            }
        }
        low = high;
    }
    // A real wave has amplitude 2|h0|. Its variance is 2|h0|².
    // Normalize across all four bands, not independently per grid.
    let norm = (32. * energy).sqrt().recip() as f32;
    for v in &mut modes {
        v[0] *= norm;
        v[1] *= norm;
    }
    modes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capillary_scale_is_in_metres() {
        let speed = |k| ripple_frequency(k) / k;
        assert!(speed(367.) < speed(200.) && speed(367.) < speed(700.));
        let field = ripples(11);
        assert_eq!(field[0], [0.; 4]);
        let mut variance = 0.;
        for (i, [a, b, frequency, _]) in field.into_iter().enumerate() {
            if frequency == 0. {
                continue;
            }
            let dx = (TAU * signed(i as u32 % N) / f64::from(N)).sin();
            let dy = (TAU * signed(i as u32 / N) / f64::from(N)).sin();
            variance += 2. * f64::from(a * a + b * b) * (dx * dx + dy * dy);
        }
        assert!((variance.sqrt() * f64::from(N) / f64::from(RIPPLE_SPAN) - 1.).abs() < 1e-5);
    }

    #[test]
    fn normalized_directional_spectrum() {
        let waves = modes(9);
        let mut variance = 0.;
        let mut downwind = 0.;
        let mut previous = 0.;
        for band in waves.chunks_exact((N * N) as usize) {
            let mut last = previous;
            for (i, &[x, y, f, _]) in band.iter().enumerate() {
                if f == 0. {
                    continue;
                }
                assert!(f > previous);
                last = last.max(f);
                let power = 2. * (x * x + y * y);
                variance += power;
                if i as u32 % N < N / 2 {
                    downwind += power;
                }
            }
            assert!(last > previous);
            previous = last;
        }
        assert!((4. * variance.sqrt() - 1.).abs() < 1e-4);
        assert!(downwind > 0.94 * variance);
        assert_eq!(waves, modes(9));
        assert_ne!(waves, modes(10));
    }
}
