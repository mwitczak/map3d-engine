use crate::{foliage::Foliage, gpu, Atlas, Frame, FrameDynamics, Result, Scene, SceneInput, TileInput};
use std::{io::Write, sync::{Arc, OnceLock}};
use wgpu::*;

// wgpu 24 can panic on a failed map or poll.
fn gpu_step<T>(step: impl FnOnce() -> Result<T>) -> Result<T> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(step)).map_err(|error| {
        let detail = error.downcast_ref::<String>().map(String::as_str)
            .or_else(|| error.downcast_ref::<&str>().copied()).unwrap_or("backend panic");
        format!("GPU operation failed: {detail}")
    })?
}

#[allow(clippy::too_many_arguments)]
fn readback((scene, tiles): (Scene, Vec<TileInput>), atlas: Option<Atlas>, planting: Option<&Planting>,
            frame: &Frame, dynamics: Option<&FrameDynamics>, size: Extent3d, stride: u32,
            samples: u32, indirect_light: bool, close: Option<&crate::CloseView>) -> Result<Buffer> {
    let height = size.height;
    let instance = Instance::default();
    let adapter = pollster::block_on(gpu::adapter(&instance, None))?;
    let format = TextureFormat::Rgba8UnormSrgb;
    let (device, queue) = pollster::block_on(gpu::request_device(&adapter, false))?;
    let failure = Arc::new(OnceLock::new());
    let report = failure.clone();
    device.set_device_lost_callback(move |reason, message| {
        let _ = report.set(format!("GPU device lost ({reason:?}): {message}"));
    });
    let report = failure.clone();
    device.on_uncaptured_error(Box::new(move |error| {
        let _ = report.set(format!("GPU error: {error}"));
    }));
    let check = || failure.get().map_or(Ok(()), |error| Err(error.clone()));
    let mut engine = gpu::Engine::new(device, queue, format, size, samples, indirect_light,
        gpu::ShadowSizes::default(), gpu::Depth::camera(close.is_some()))?;
    check()?;
    let foliage = planting.map(|p| (p.foliage.clone(), p.assets));
    engine.load_with((scene, tiles), foliage, atlas.map(|a| a.budget_bytes), |key| Ok(atlas.and_then(|a| a.get(key))))?;
    if let Some(p) = planting {
        for (tile, plants) in p.tiles { engine.plant(tile, plants)?; }
    }
    check()?;
    let texture = engine.device.create_texture(&TextureDescriptor {
        label: Some("image"), size, mip_level_count: 1, sample_count: 1,
        dimension: TextureDimension::D2, format,
        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC, view_formats: &[],
    });
    engine.draw(frame, dynamics, &texture.create_view(&Default::default()), close)?;
    check()?;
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
    check()?;
    map_read(&engine.device, &buffer.slice(..), check)?;
    Ok(buffer)
}

// A submission can exceed the 60 s wait in wgpu 24.
pub(crate) fn map_read(device: &Device, slice: &BufferSlice<'_>, check: impl Fn() -> Result<()>) -> Result<()> {
    use std::{sync::mpsc, time::Duration};
    let (tx, rx) = mpsc::channel();
    slice.map_async(MapMode::Read, move |r| { let _ = tx.send(r); });
    loop {
        device.poll(Maintain::Poll);
        check()?;
        match rx.recv_timeout(Duration::from_millis(2)) {
            Ok(mapped) => return mapped.map_err(|e| e.to_string()),
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Headless rendering requires a native GPU backend.
pub fn save_png(scene: Scene, frame: &Frame, width: u32, height: u32, file: impl Write) -> Result<()> {
    save_png_with_dynamics(scene, frame, None, width, height, file)
}

pub fn save_png_with_dynamics(
    scene: Scene, frame: &Frame, dynamics: Option<&FrameDynamics>,
    width: u32, height: u32, file: impl Write,
) -> Result<()> {
    save_image(scene, frame, dynamics, ImageOptions { width, height, indirect_light: false }, file)
}

#[derive(Clone, Copy, Debug)]
pub struct ImageOptions {
    pub width: u32,
    pub height: u32,
    /// Ambient visibility and one bounce from surfaces in view.
    pub indirect_light: bool,
}

pub fn save_image(
    scene: Scene, frame: &Frame, dynamics: Option<&FrameDynamics>,
    options: ImageOptions, file: impl Write,
) -> Result<()> { save_planted_image(scene, None, frame, dynamics, options, 1, file) }

#[derive(Clone, Copy)]
pub struct Planting<'a> {
    pub foliage: &'a Foliage,
    /// The bytes of the assets `A` to `D`.
    pub assets: [&'a [u8]; 4],
    /// Tile IDs paired with bytes from `pack_foliage`.
    pub tiles: &'a [(String, Vec<u8>)],
}

/// Rendering with plants supports one or four samples.
pub fn save_planted_image(
    scene: Scene, planting: Option<Planting>, frame: &Frame, dynamics: Option<&FrameDynamics>,
    options: ImageOptions, samples: u32, file: impl Write,
) -> Result<()> {
    save_image_with_view(scene, planting, frame, dynamics, options, samples, None, file)
}

/// Render a PNG with one or four samples. Providing a close view enables reversed
/// camera depth and eye-relative actor positions. Static geometry retains f32 world coordinates.
#[allow(clippy::too_many_arguments)]
pub fn save_image_with_view(
    scene: Scene, planting: Option<Planting>, frame: &Frame, dynamics: Option<&FrameDynamics>,
    options: ImageOptions, samples: u32, close: Option<&crate::CloseView>, file: impl Write,
) -> Result<()> {
    write_image((scene, Vec::new()), Some(Atlas::new(&[])), planting, frame, dynamics, options, samples, close, file)
}

/// Render indexed meshes with immutable masked colours. Pass None for base finishes.
#[allow(clippy::too_many_arguments)]
pub fn save_image_with_atlas(
    scene: SceneInput, atlas: Option<Atlas>, planting: Option<Planting>, frame: &Frame, dynamics: Option<&FrameDynamics>,
    options: ImageOptions, samples: u32, close: Option<&crate::CloseView>, file: impl Write,
) -> Result<()> {
    write_image(scene.split(), atlas, planting, frame, dynamics, options, samples, close, file)
}

#[allow(clippy::too_many_arguments)]
fn write_image(
    scene: (Scene, Vec<TileInput>), atlas: Option<Atlas>, planting: Option<Planting>, frame: &Frame, dynamics: Option<&FrameDynamics>,
    ImageOptions { width, height, indirect_light }: ImageOptions, samples: u32,
    close: Option<&crate::CloseView>, file: impl Write,
) -> Result<()> {
    let size = gpu::extent(width, height)?;
    let stride = (width * 4).div_ceil(COPY_BYTES_PER_ROW_ALIGNMENT) * COPY_BYTES_PER_ROW_ALIGNMENT;
    let buffer = gpu_step(|| readback(scene, atlas, planting.as_ref(), frame, dynamics, size, stride, samples, indirect_light, close))?;
    let data = gpu_step(|| Ok(buffer.slice(..).get_mapped_range()))?;
    let mut png = png::Encoder::new(file, width, height);
    png.set_color(png::ColorType::Rgba);
    png.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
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

#[cfg(all(test, panic = "unwind"))]
#[test]
fn native_gpu_errors_keep_their_reason() {
    assert_eq!(gpu_step::<()>(|| Err("device lost".into())).unwrap_err(), "device lost");
    let failed = gpu_step::<()>(|| panic!("mapping failed")).unwrap_err();
    assert_eq!(failed, "GPU operation failed: mapping failed");
}
