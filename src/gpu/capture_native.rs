use std::{env, fs, time::Instant};

fn setup(scene: Scene, size: Extent3d, shadows: u32, indirect: bool) -> Engine {
    let instance = Instance::default();
    let adapter = pollster::block_on(adapter(&instance, None)).unwrap();
    println!("Capture adapter {:?}", adapter.get_info());
    let (device, queue) = pollster::block_on(request_device(&adapter, true)).unwrap();
    let sizes = ShadowSizes { far: shadows, near: shadows, spot: shadows.min(1024) };
    let mut engine = Engine::new(device, queue, FORMAT, size, 4, indirect, sizes).unwrap();
    engine.measure();
    engine.load(scene).unwrap();
    engine
}

fn read(device: &Device, buffer: &Buffer, size: u64) -> Vec<u8> {
    let slice = buffer.slice(..size);
    crate::native::map_read(device, &slice, || Ok(())).unwrap();
    let bytes = slice.get_mapped_range().to_vec();
    buffer.unmap();
    bytes
}

fn live(engine: &mut Engine, frame: &crate::FrameInput) -> Vec<u8> {
    let size = engine.size;
    let (frame, dynamics) = frame.clone().into_parts();
    let output = engine.device.create_texture(&TextureDescriptor {
        label: None,
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format: FORMAT,
        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    engine.draw(&frame, dynamics.as_ref(), &output.create_view(&Default::default())).unwrap();
    let bytes = u64::from(size.width * size.height * 4);
    let pixels = engine.device.create_buffer(&BufferDescriptor {
        label: None,
        size: bytes,
        mapped_at_creation: false,
        usage: BufferUsages::MAP_READ | BufferUsages::COPY_DST,
    });
    let mut encoder = engine.device.create_command_encoder(&Default::default());
    encoder.copy_texture_to_buffer(
        output.as_image_copy(),
        TexelCopyBufferInfo {
            buffer: &pixels,
            layout: TexelCopyBufferLayout { bytes_per_row: Some(size.width * 4), ..Default::default() },
        },
        size,
    );
    engine.queue.submit([encoder.finish()]);
    read(&engine.device, &pixels, bytes)
}

#[test]
#[ignore = "needs a GPU"]
fn cancel_and_resume_4x() {
    let scene = serde_json::from_str(include_str!("../../fixtures/hello.json")).unwrap();
    let frame: crate::FrameInput = serde_json::from_str(include_str!("../../fixtures/dynamic.json")).unwrap();
    let size = extent(128, 72).unwrap();
    let mut engine = setup(scene, size, 512, false);
    let before = live(&mut engine, &frame);
    let hdr = engine.targets.hdr.clone();
    let tiles = engine.tile_bytes.get();
    let actors = engine.moving.buffer.clone();
    let material = engine.detail.changing().map(Clone::clone);
    assert!(engine.shadows.near.is_none());
    let mut input = serde_json::to_value(&frame).unwrap();
    input["dynamics"]["effects"] = serde_json::json!({
        "nearShadowRange": 9, "surfaceDetail": true, "groundContact": 1.0,
    });
    let capture = serde_json::from_value(input).unwrap();
    let mut job = Job::begin(&mut engine, capture, Options::new(16, 5)).unwrap();
    assert_eq!((engine.size, engine.samples, engine.frames), (SIZE, 1, 0));
    let (fence, last) = job.sample(&mut engine).unwrap();
    assert!(!last);
    read(&engine.device, &fence, 4);
    assert_eq!(engine.frames, 1);
    assert!(job.bytes(&engine) > 36 * PIXELS + 22 * 1024 * 1024);
    assert!(engine.shadows.near.is_some());
    assert_ne!(engine.moving.buffer, actors);
    assert_ne!(engine.detail.changing()[0], &material[0]);
    assert_ne!(engine.detail.changing()[1], &material[1]);
    drop(fence);
    job.end(&mut engine);
    assert_eq!(engine.tile_bytes.get(), tiles);
    assert_eq!(engine.moving.buffer, actors);
    assert!(engine.shadows.near.is_none());
    assert_eq!(engine.detail.changing().map(Clone::clone), material);
    assert_eq!(engine.targets.hdr, hdr);
    assert_eq!((engine.size, engine.samples, engine.frames), (size, 4, 1));
    let resumed = live(&mut engine, &frame);
    assert!(before == resumed, "the first resumed frame must match the live 4× control");
}

#[test]
#[ignore = "needs a GPU"]
fn ocean_capture_keeps_the_live_4x_pipeline_separate() {
    let scene = serde_json::from_str(include_str!("../../fixtures/hello.json")).unwrap();
    let mut input: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/dynamic.json")).unwrap();
    input["dynamics"]["effects"] = serde_json::json!({
        "ocean": { "open": { "windEN": [9, 0], "significantHeight": 1, "peakPeriod": 4 } }
    });
    let frame: crate::FrameInput = serde_json::from_value(input).unwrap();
    let mut engine = setup(scene, extent(128, 72).unwrap(), 512, false);
    let mut expose = |had_ocean| {
        let mut job = Job::begin(&mut engine, frame.clone(), Options::new(16, 5)).unwrap();
        assert!(engine.ocean.is_none());
        let before = job.bytes(&engine);
        let (fence, _) = job.sample(&mut engine).unwrap();
        read(&engine.device, &fence, 4);
        let waves = engine.ocean.as_ref().unwrap().bytes;
        assert!(waves > 0 && job.bytes(&engine) >= before + waves);
        job.end(&mut engine);
        assert_eq!(engine.ocean.is_some(), had_ocean);
        live(&mut engine, &frame)
    };
    let first = expose(false);
    assert!(first == expose(true), "the first resumed ocean frame changed");
}

fn load_terrain(engine: &mut Engine, bytes: &[u8]) {
    const CELLS: usize = terrain::SIDE * terrain::SIDE;
    let remaining = bytes.len().checked_sub(16 + 4 * CELLS).expect("missing terrain transform or heights");
    let moisture = remaining >= 4 * CELLS;
    let valid = remaining - if moisture { 4 * CELLS } else { 0 };
    assert!(valid == 0 || valid == CELLS, "invalid terrain payload size");
    let (values, mask) = bytes.split_at(bytes.len() - valid);
    let data: Vec<f32> = values.chunks_exact(4).map(|v| f32::from_le_bytes(v.try_into().unwrap())).collect();
    let (transform, layers) = data.split_at(4);
    let (heights, wet) = layers.split_at(CELLS);
    engine.set_weather_terrain(transform, heights, wet, mask).unwrap();
}

fn number(key: &str, default: u32) -> u32 {
    env::var(key).map(|s| s.parse().expect("expected an unsigned integer")).unwrap_or(default)
}

fn checkpoint(engine: &Engine, job: &Job, staging: &Buffer, folder: &std::path::Path, n: u32) {
    let mut encoder = engine.device.create_command_encoder(&Default::default());
    let row = u64::from(SIZE.width) * 16;
    let mut cursor = 0;
    for y in (0..SIZE.height).step_by(16) {
        encoder.copy_buffer_to_buffer(job.moments(), u64::from(y) * row, staging, cursor, row);
        cursor += row;
    }
    engine.queue.submit([encoder.finish()]);
    let data = read(&engine.device, staging, cursor);
    for c in data.chunks_exact(4) {
        assert!(f32::from_le_bytes(c.try_into().unwrap()).is_finite(), "non-finite sample mean or M2");
    }
    fs::write(folder.join(format!("mean-{n}.f32")), data).unwrap();
}

#[test]
#[ignore = "needs a GPU and MAP3D_CAPTURE_OUTPUT"]
fn capture_png() {
    let Some(path) = env::var_os("MAP3D_CAPTURE_OUTPUT") else {
        println!("No MAP3D_CAPTURE_OUTPUT requested, skipping native export");
        return;
    };
    let input = |key| fs::read(env::var_os(key).expect("missing capture input path")).unwrap();
    let scene = serde_json::from_slice(&input("MAP3D_CAPTURE_SCENE")).unwrap();
    let frame = serde_json::from_slice(&input("MAP3D_CAPTURE_FRAME")).unwrap();
    let options = Options::new(number("MAP3D_CAPTURE_SAMPLES", 32), number("MAP3D_CAPTURE_SEED", 0));
    let mut engine =
        setup(scene, SIZE, number("MAP3D_CAPTURE_SHADOW_SIZE", 1536), number("MAP3D_CAPTURE_INDIRECT", 0) != 0);
    if let Some(terrain) = env::var_os("MAP3D_CAPTURE_TERRAIN") {
        load_terrain(&mut engine, &fs::read(terrain).unwrap());
    }
    let verify = env::var_os("MAP3D_CAPTURE_VERIFY_RESUME").is_some();
    let warm = verify || env::var_os("MAP3D_CAPTURE_PREWARM").is_some();
    let control = warm.then(|| live(&mut engine, &frame)).filter(|_| verify);
    if warm {
        println!("prewarmed weather={:?} timestamps={:?}", engine.weather_memory(), engine.measured());
    }
    let before = engine.targets.hdr.clone();
    let actors = engine.moving.buffer.clone();
    let lights = [engine.light_data.clone(), engine.light_cells.clone()];
    let material = engine.detail.changing().map(Clone::clone);
    let shadow = engine.shadows.maps().map(Clone::clone);
    let tiles = engine.tile_bytes.get();
    let before_weather = engine.weather_bytes();
    let checkpoints = env::var_os("MAP3D_CAPTURE_CHECKPOINTS").map(std::path::PathBuf::from);
    let mut diagnostics = 0.;
    let start = Instant::now();
    let ms = || start.elapsed().as_secs_f64() * 1000.;
    let mut job = Job::begin(&mut engine, frame.clone(), options).unwrap();
    let prepare = ms();
    let mut peak = job.bytes(&engine);
    let mut rgba = Vec::new();
    for n in 1..=options.samples {
        let began = ms();
        let (buffer, last) = job.sample(&mut engine).unwrap();
        assert_eq!(last, n == options.samples);
        let bytes = read(&engine.device, &buffer, if last { PIXELS * 4 } else { 4 });
        if last {
            rgba = bytes;
        }
        peak = peak.max(job.bytes(&engine));
        println!("capture sample {n}/{} wallMs={:.3} peakBytes={peak}", options.samples, ms() - began);
        if let Some(dir) = checkpoints.as_ref().filter(|_| matches!(n, 16 | 32 | 64)) {
            let from = ms();
            checkpoint(&engine, &job, &buffer, dir, n);
            diagnostics += ms() - from;
        }
    }
    let readable = ms();
    let results = engine.measured();
    let gpu = (results.len() == options.samples as usize).then(|| results.iter().map(|r| r.2).sum::<f64>());
    for (sample, parts, span) in results {
        println!("capture GPU {sample} spanMs={span:.3} partsMs={parts:?}");
    }
    job.end(&mut engine);
    assert_eq!(engine.targets.hdr, before);
    assert_eq!((engine.samples, engine.frames), (4, u64::from(warm)));
    assert_eq!(engine.moving.buffer, actors);
    assert_eq!(engine.light_data, lights[0]);
    assert_eq!(engine.light_cells, lights[1]);
    assert_eq!(engine.detail.changing().map(Clone::clone), material);
    assert_eq!(engine.shadows.maps().map(Clone::clone), shadow);
    assert_eq!(engine.tile_bytes.get(), tiles);
    let post = engine.weather_bytes().checked_sub(before_weather).unwrap();
    assert_eq!(post, 0, "capture weather resources survived teardown");
    assert_eq!(rgba.len(), PIXELS as usize * 4);
    assert!(rgba.chunks_exact(4).any(|p| p[0..3] != rgba[0..3]), "constant capture");
    let encode = ms();
    let mut encoder =
        png::Encoder::new(std::io::BufWriter::new(fs::File::create(path).unwrap()), SIZE.width, SIZE.height);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().unwrap();
    writer.write_image_data(&rgba).unwrap();
    writer.finish().unwrap();
    println!(
        "{}",
        serde_json::json!({
            "samples": options.samples, "seed": options.seed, "prepareMs": prepare, "readableMs": readable,
            "elapsedMs": ms(), "encodeMs": ms() - encode, "gpuMs": gpu, "peakBytes": peak,
            "postBytes": post, "diagnosticMs": diagnostics, "prewarmed": warm,
        })
    );
    if let Some(control) = control {
        let resumed = live(&mut engine, &frame);
        let changed = resumed.iter().zip(&control).filter(|(a, b)| a != b).count();
        println!("resumed live 4x: {changed} differing bytes of {}", control.len());
        assert_eq!(resumed.len(), control.len());
        assert_eq!(changed, 0, "capture changed the first resumed frame");
        assert_eq!(engine.weather_bytes(), before_weather);
    }
}
