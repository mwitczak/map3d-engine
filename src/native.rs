use crate::{gpu, Frame, Result, Scene};
use std::io::Write;
use wgpu::*;

/// Render without creating a window. A native GPU backend is required.
pub fn save_png(scene: Scene, frame: &Frame, width: u32, height: u32, file: impl Write) -> Result<()> {
    let size = gpu::extent(width, height)?;
    let instance = Instance::default();
    let adapter = pollster::block_on(gpu::adapter(&instance, None))?;
    let format = TextureFormat::Rgba8UnormSrgb;
    let mut engine = pollster::block_on(gpu::Engine::new(&adapter, format, size))?;
    engine.load(scene)?;
    let texture = engine.device.create_texture(&TextureDescriptor {
        label: Some("image"), size, mip_level_count: 1, sample_count: 1,
        dimension: TextureDimension::D2, format,
        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC, view_formats: &[],
    });
    engine.draw(frame, &texture.create_view(&Default::default()))?;
    let stride = (width * 4).div_ceil(COPY_BYTES_PER_ROW_ALIGNMENT) * COPY_BYTES_PER_ROW_ALIGNMENT;
    let buffer = engine.device.create_buffer(&BufferDescriptor {
        label: Some("readback"), size: u64::from(stride) * u64::from(height),
        usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ, mapped_at_creation: false,
    });
    let mut encoder = engine.device.create_command_encoder(&Default::default());
    encoder.copy_texture_to_buffer(texture.as_image_copy(), TexelCopyBufferInfo {
        buffer: &buffer, layout: TexelCopyBufferLayout {
            offset: 0, bytes_per_row: Some(stride), rows_per_image: Some(height),
        },
    }, size);
    engine.queue.submit(Some(encoder.finish()));
    let slice = buffer.slice(..);
    let (tx, rx) = std::sync::mpsc::channel();
    slice.map_async(MapMode::Read, move |r| { let _ = tx.send(r); });
    engine.device.poll(Maintain::Wait);
    rx.recv().map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    let data = slice.get_mapped_range();
    let mut png = png::Encoder::new(file, width, height);
    png.set_color(png::ColorType::Rgba);
    png.set_depth(png::BitDepth::Eight);
    let mut writer = png.write_header().map_err(|e| e.to_string())?;
    if stride == width * 4 {
        writer.write_image_data(&data).map_err(|e| e.to_string())?;
        return writer.finish().map_err(|e| e.to_string());
    }
    let pixels: Vec<u8> = data.chunks_exact(stride as usize)
        .flat_map(|row| row[..width as usize * 4].iter().copied()).collect();
    writer.write_image_data(&pixels).map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())
}
