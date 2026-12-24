use crate::Result;
use wgpu::*;

/// Widest colour table, in entries along one side.
const LARGEST: u32 = 64;

/// A colour table. Red runs fastest, then green, then blue, with four channels per entry.
#[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
pub(crate) enum Table<'a> {
    Bytes(&'a [u8]),
    /// Values from 0 to 1.
    Floats(&'a [f32]),
}

/// Nearest half precision number for a value from 0 to 1.
fn half(value: f32) -> u16 {
    // Scaling by 2^-112 moves the exponent into the range of the shorter format, also below its normal numbers.
    let bits = (value * f32::from_bits(0x0780_0000)).to_bits();
    ((bits + 0x0fff + ((bits >> 13) & 1)) >> 13) as u16
}

fn texels(size: u32, table: &Table) -> Result<(TextureFormat, Vec<u8>)> {
    if !(2..=LARGEST).contains(&size) { return Err(format!("expected a colour table size in 2..{LARGEST}")); }
    let length = match table { Table::Bytes(data) => data.len(), Table::Floats(data) => data.len() };
    if length != 4 * (size as usize).pow(3) { return Err("expected four values per colour table entry".into()); }
    match table {
        Table::Bytes(data) => Ok((TextureFormat::Rgba8Unorm, data.to_vec())),
        Table::Floats(data) if data.iter().all(|v| (0.0..=1.0).contains(v)) =>
            Ok((TextureFormat::Rgba16Float, data.iter().flat_map(|&v| half(v).to_le_bytes()).collect())),
        Table::Floats(_) => Err("expected colour table values from 0 to 1".into()),
    }
}

/// The table as a texture. The other passes that share its pipeline get one empty entry.
pub(super) struct Lut {
    pub view: TextureView,
    /// Entries along one side, or zero without a table.
    pub size: u32,
}

impl Lut {
    pub fn none(device: &Device) -> Self {
        Self { view: texture(device, 1, TextureFormat::Rgba8Unorm).create_view(&Default::default()), size: 0 }
    }

    pub fn new(device: &Device, queue: &Queue, size: u32, table: Table) -> Result<Self> {
        let (format, bytes) = texels(size, &table)?;
        let texture = texture(device, size, format);
        let row = bytes.len() as u32 / (size * size);
        queue.write_texture(texture.as_image_copy(), &bytes, TexelCopyBufferLayout {
            offset: 0, bytes_per_row: Some(row), rows_per_image: Some(size),
        }, texture.size());
        Ok(Self { view: texture.create_view(&Default::default()), size })
    }
}

fn texture(device: &Device, size: u32, format: TextureFormat) -> Texture {
    device.create_texture(&TextureDescriptor {
        label: Some("colour table"), size: Extent3d { width: size, height: size, depth_or_array_layers: size },
        mip_level_count: 1, sample_count: 1, dimension: TextureDimension::D3, format,
        usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST, view_formats: &[],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn halves_round_to_the_nearest_value() {
        for (value, expected) in [(0., 0), (1., 0x3c00), (0.5, 0x3800), (0.25, 0x3400), (1. / 3., 0x3555), (2f32.powi(-24), 1), (6e-5, 0x03ef)] {
            assert_eq!(half(value), expected, "{value}");
        }
        let back = |h: u16| if h < 0x400 { f32::from(h) * 2f32.powi(-24) }
            else { f32::from((h & 0x3ff) | 0x400) * 2f32.powi(i32::from(h >> 10) - 25) };
        for i in 0..=4096u16 {
            let value = f32::from(i) / 4096.;
            assert!((back(half(value)) - value).abs() <= value * 2f32.powi(-11), "{value}");
        }
    }

    #[test]
    fn tables_need_a_size_and_four_values_per_entry() {
        let bytes = vec![7; 4 * 16 * 16 * 16];
        let (format, data) = texels(16, &Table::Bytes(&bytes)).unwrap();
        assert!(format == TextureFormat::Rgba8Unorm && data == bytes);
        let (format, data) = texels(2, &Table::Floats(&[1.; 32])).unwrap();
        assert!(format == TextureFormat::Rgba16Float && data == [0, 0x3c].repeat(32));
        for (size, length) in [(0, 0), (1, 4), (65, 4 * 65 * 65 * 65), (16, 3 * 16 * 16 * 16), (16, 4 * 16 * 16)] {
            assert!(texels(size, &Table::Bytes(&vec![0; length])).is_err(), "{size}");
        }
        for bad in [-0.1, 1.1, f32::NAN, f32::INFINITY] {
            let mut data = [0.5; 32];
            data[9] = bad;
            assert!(texels(2, &Table::Floats(&data)).is_err(), "{bad}");
        }
    }
}
