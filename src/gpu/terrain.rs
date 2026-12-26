//! A bare-earth grid supplied independently of the visible meshes. No rooftop,
//! canopy or bridge can lift the ground component of the mist.
use super::wall_light::half;
use crate::Result;
use wgpu::*;

pub(super) const SIDE: usize = 512;
const CELLS: usize = SIDE * SIDE;

#[derive(Default)]
pub(super) struct Terrain {
    /// Centre EN, height datum, span in metres. Zero span selects flat ground.
    pub transform: [f32; 4],
    field: Vec<[u16; 4]>,
    coarse: Vec<[u8; 4]>,
}

impl Terrain {
    pub fn new(transform: [f32; 4], z: &[f32], moisture: &[f32], valid: &[u8]) -> Result<Self> {
        let [east, north, datum, span] = transform;
        if !east.is_finite()
            || !north.is_finite()
            || !datum.is_finite()
            || !(10.0..=1e6).contains(&span)
            || z.len() != CELLS
            || !matches!(moisture.len(), 0 | CELLS)
            || !matches!(valid.len(), 0 | CELLS)
            || moisture.iter().any(|m| !(0.0..=1.0).contains(m))
            || valid.iter().any(|&v| v > 1)
        {
            return Err("invalid bare-earth transform or raster".into());
        }
        let present = |i: usize| valid.is_empty() || valid[i] == 1;
        // An integral image of valid ground alone gives a broad mean even
        // beside missing data. Work on relative heights for precision.
        const STRIDE: usize = SIDE + 1;
        let mut sums = vec![(0_f64, 0_i32); STRIDE * STRIDE];
        for y in 0..SIDE {
            let (mut h, mut n) = (0., 0);
            for x in 0..SIDE {
                let i = y * SIDE + x;
                if present(i) {
                    let rel = z[i] - datum;
                    if !(-2048.0..2048.0).contains(&rel) {
                        return Err("bare-earth height out of range relative to datumZ".into());
                    }
                    h += f64::from(rel);
                    n += 1;
                }
                let j = y * STRIDE + x + 1;
                sums[j + STRIDE] = (sums[j].0 + h, sums[j].1 + n);
            }
        }
        let radius = (175. * SIDE as f32 / span).round().clamp(2., SIDE as f32) as usize;
        let mut field = vec![[0; 4]; CELLS];
        let mut coarse = vec![[0; 4]; CELLS / 4];
        for y in 0..SIDE / 2 {
            for x in 0..SIDE / 2 {
                let (mut height, mut weight, mut samples) = (0., 0., 0.);
                for (u, v) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                    let (x, y) = (2 * x + u, 2 * y + v);
                    let i = y * SIDE + x;
                    if !present(i) {
                        continue;
                    }
                    let (x0, x1) = (x.saturating_sub(radius), (x + radius + 1).min(SIDE));
                    let (y0, y1) = (y.saturating_sub(radius), (y + radius + 1).min(SIDE));
                    let [a, b, c, d] = [(x0, y0), (x1, y0), (x0, y1), (x1, y1)].map(|(x, y)| sums[y * STRIDE + x]);
                    let mean = ((a.0 - b.0 - c.0 + d.0) / f64::from(a.1 - b.1 - c.1 + d.1)) as f32;
                    let h = z[i] - datum;
                    // Flat ground has unit weight. Ridges shed mist, hollows collect it.
                    let valley = (1. + (mean - h) / 8.).clamp(0.05, 2.);
                    let wet = moisture.get(i).copied().unwrap_or(1.);
                    field[i] = [half(h), half(valley), half(wet), half(1.)];
                    height += h;
                    weight += valley * wet;
                    samples += 1.;
                }
                if samples > 0. {
                    // Store the two-byte level premultiplied by the exact
                    // quantized coverage, just like the volume field. A
                    // filtered hole must fade the bank without lowering it.
                    let coverage = (63.75_f32 * samples).round();
                    let level = ((height / samples + 2048.) * 16. * (coverage / 255.)).round() as u16;
                    let [hi, lo] = level.to_be_bytes();
                    coarse[y * (SIDE / 2) + x] = [hi, lo, (127.5 * weight / 4.).round() as u8, coverage as u8];
                }
            }
        }
        Ok(Self { transform, field, coarse })
    }

    /// Estimate a receiver elevation for centring both projected maps.
    /// The height datum describes packing and can be far below the ground.
    pub fn receiver_z(&self, eye: [f32; 4]) -> Option<f32> {
        let [east, north, datum, span] = self.transform;
        if span == 0. {
            return None;
        }
        let side = SIDE / 2;
        let cell = |offset: f32| ((offset / span + 0.5) * side as f32).floor() as i32;
        let (x, y) = (cell(eye[0] - east), cell(eye[1] - north));
        if !(0..side as i32).contains(&x) || !(0..side as i32).contains(&y) {
            return None;
        }
        let [hi, lo, _, coverage] = self.coarse[y as usize * side + x as usize];
        if coverage == 0 {
            return None;
        }
        let level = u16::from_be_bytes([hi, lo]) as f32 * (255. / (16. * coverage as f32));
        Some(datum + (level - 2048.))
    }

    /// The fast path shares a texture with the projected columns.
    pub fn upload(&self, queue: &Queue, texture: &Texture, layer: u32) {
        if self.field.is_empty() {
            return;
        }
        let bytes = if texture.width() == SIDE as u32 {
            bytemuck::cast_slice(&self.field)
        } else {
            bytemuck::cast_slice(&self.coarse)
        };
        let row = bytes.len() as u32 / texture.height();
        queue.write_texture(
            TexelCopyTextureInfo { origin: Origin3d { z: layer, ..Default::default() }, ..texture.as_image_copy() },
            bytes,
            TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(row), rows_per_image: None },
            Extent3d { depth_or_array_layers: 1, ..texture.size() },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_cells_do_not_drain_or_raise_neighbouring_depressions() {
        let mut z = vec![3.; CELLS];
        z[0] = f32::NAN;
        z[1] = -5.;
        let mut valid = vec![1; CELLS];
        valid[0] = 0;
        let t = Terrain::new([10., 20., 3., 4000.], &z, &[], &valid).unwrap();
        assert_eq!(t.field[0], [0; 4]);
        assert!(t.field[1][1] > half(1.9));
        assert_eq!(t.field[CELLS - 1], [0, half(1.), half(1.), half(1.)]);
        assert_eq!(t.coarse[0][3], 191);
        let [hi, lo, _, a] = t.coarse[0];
        let expected = 3. - 8. / 3.;
        let height = t.receiver_z([-1989., -1979., 810., 1.]).unwrap();
        assert!((height - expected).abs() < 0.05);
        assert!(t.receiver_z([5000., 0., 0., 1.]).is_none());
        for v in [0.125, 0.5, 1.] {
            // Bilinear interpolation toward a fully missing texel.
            let weighted = v * (hi as f32 * 16. + lo as f32 / 16.);
            let z = 3. + weighted / (v * a as f32 / 255.) - 2048.;
            assert!((z - expected).abs() < 0.05);
        }
        assert!(Terrain::new([0., 0., 0., 4000.], &z, &[], &[]).is_err());
        assert!(Terrain::new([0.; 4], &z, &[], &valid).is_err());
        assert!(Terrain::new([0., 0., 0., 4000.], &z[..5], &[], &valid).is_err());
    }
}
