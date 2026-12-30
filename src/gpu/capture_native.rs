use std::{env, fs, time::Instant};

fn setup(scene: Scene, size: Extent3d, shadows: u32, indirect: bool) -> Engine {
    setup_depth(scene, size, shadows, indirect, Depth::Forward)
}

fn setup_depth(scene: Scene, size: Extent3d, shadows: u32, indirect: bool, depth: Depth) -> Engine {
    let instance = Instance::default();
    let adapter = pollster::block_on(adapter(&instance, None)).unwrap();
    println!("Capture adapter {:?}", adapter.get_info());
    let (device, queue) = pollster::block_on(request_device(&adapter, true)).unwrap();
    let sizes = ShadowSizes { far: shadows, near: shadows, spot: shadows.min(1024) };
    let mut engine = Engine::new(device, queue, FORMAT, size, 4, indirect, sizes, depth).unwrap();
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
    live_view(engine, frame, None)
}

fn live_view(engine: &mut Engine, frame: &crate::FrameInput, close: Option<&CloseView>) -> Vec<u8> {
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
    engine.draw(&frame, dynamics.as_ref(), &output.create_view(&Default::default()), close).unwrap();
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

const DEPTH_PROBE: &str = concat!(include_str!("../view.wgsl"), include_str!("../camera_depth.wgsl"), r#"
@group(0) @binding(1) var depth: texture_depth_2d;
@group(0) @binding(2) var<storage, read_write> hits: array<vec2f>;
@compute @workgroup_size(1)
fn observe(@builtin(global_invocation_id) id: vec3u) {
    let size = vec2i(textureDimensions(depth));
    let p = size / vec2i(2) + vec2i(vec4i(-1, 0, 1, 4)[id.x] * (size.y / 8), 0);
    let d = cameraSample(depth, p, i32(id.y));
    hits[4u * id.y + id.x] = vec2f(d, select(cameraDistance(d), -1.0, cameraSky(d)));
}
"#);

fn check_hits(engine: &Engine) {
    let device = &engine.device;
    let shader = device.create_shader_module(ShaderModuleDescriptor {
        label: None, source: ShaderSource::Wgsl(engine.depth.shader(depth_shader(DEPTH_PROBE, engine.samples))),
    });
    let pipeline = device.create_compute_pipeline(&ComputePipelineDescriptor {
        label: None, layout: None, module: &shader, entry_point: Some("observe"),
        compilation_options: Default::default(), cache: None,
    });
    let size = u64::from(engine.samples) * 4 * 8;
    let buffer = |usage| device.create_buffer(&BufferDescriptor { label: None, usage, size, mapped_at_creation: false });
    let output = buffer(BufferUsages::STORAGE | BufferUsages::COPY_SRC);
    let cpu = buffer(BufferUsages::MAP_READ | BufferUsages::COPY_DST);
    let group = device.create_bind_group(&BindGroupDescriptor {
        label: None, layout: &pipeline.get_bind_group_layout(0), entries: &[
            BindGroupEntry { binding: 0, resource: engine.camera.as_entire_binding() },
            BindGroupEntry { binding: 1, resource: BindingResource::TextureView(&engine.targets.depth) },
            BindGroupEntry { binding: 2, resource: output.as_entire_binding() },
        ],
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    {
        let mut pass = encoder.begin_compute_pass(&Default::default());
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(4, engine.samples, 1);
    }
    encoder.copy_buffer_to_buffer(&output, 0, &cpu, 0, size);
    engine.queue.submit([encoder.finish()]);
    let data = read(device, &cpu, size);
    for (sample, row) in data.chunks_exact(32).enumerate() {
        let hits: [[f32; 2]; 4] = bytemuck::pod_read_unaligned(row);
        assert_eq!(hits[3], [0., -1.], "sky sample {sample}");
        for ([d, z], expected) in hits.into_iter().zip([0.35, 0.55, 2.]) {
            assert!((d - 0.03 * (6000. - expected) / (expected * (6000. - 0.03))).abs() < 1e-5);
            assert!((z - expected).abs() < 0.002, "sample {sample}: {hits:?}");
        }
    }
}

#[test]
fn close_view_depth_probe_accepts_both_sample_counts() {
    for n in [1, 4] {
        let source = Depth::Reversed.shader(depth_shader(DEPTH_PROBE, n));
        let module = naga::front::wgsl::parse_str(&source).unwrap();
        naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::empty())
            .validate(&module).unwrap();
    }
}

#[test]
#[ignore = "needs a GPU"]
fn close_view_depth_at_every_sample_and_across_capture() {
    let text = serde_json::json!({
        "format":1,"id":"glass","version":"1","glass":{"blue":0.65},
        "materials":{"blue":{"color":[0.05,0.2,1],"roughness":0,"metallic":0}},
        "models":{"sheet":{"parts":[{"shape":"facets","material":"blue","center":[0,0,0],
            "size":[1,1,1],"yaw":0,"tilt":0,"repeat":1,"taper":0,"triangles":[
                [[-1,0,-1],[1,0,-1],[1,0,1]],[[-1,0,-1],[1,0,1],[-1,0,1]]
            ]}]}}
    }).to_string();
    let glass = crate::Source { sha256: crate::content_hash(&text), text, priority: 0 };
    let scene = serde_json::from_value(serde_json::json!({
        "format":1, "generator":1, "seed":11, "packs":[glass],
        "materials":{"red":{"color":[1,0,0],"roughness":1,"metallic":0}},
        "models":{"rail":{"parts":[{"shape":"box","material":"red","center":[0,0.04,0],
            "size":[0.12,0.08,0.16],"yaw":0,"tilt":0,"repeat":1,"taper":1}]}},
        "tiles":[{"id":"base","instances":[],"meshes":[{"id":"post","material":"red",
            "vertices":[[8192.3,2,-0.4],[8192.7,2,-0.4],[8192.7,2,0.4],[8192.3,2,0.4]],"indices":[0,1,2,0,2,3]}]}]
    })).unwrap();
    let mut frame = serde_json::json!({
        "tick":1,"seconds":0,"camera":{"eye":[8192.0003,0,0],"target":[8192.0003,1,0],"up":[0,0,1],
            "near":0.03,"far":6000,"focus":1,"blur":0,"fovY":std::f32::consts::FRAC_PI_2},
        "actors":[{"id":"rail","model":"rail","at":[8191.9128,0.35,0],"scale":[1,1,1],"tint":[1,1,1],"yaw":0},
            {"id":"expanded","model":"rail","at":[8192.0003,0.55,0],"scale":[1,1,100],"tint":[1,1,1],"yaw":0}]
    });
    let size = extent(128, 64).unwrap();
    let mut engine = setup_depth(scene, size, 512, true, Depth::Reversed);
    let open = crate::packed::close_view(&frame.to_string()).unwrap();
    let bare = live_view(&mut engine, &serde_json::from_value(frame.clone()).unwrap(), Some(&open));
    check_hits(&engine);
    assert_eq!(engine.glass.as_ref().unwrap().bytes(), 0);
    frame["actors"].as_array_mut().unwrap().push(serde_json::json!({
        "id":"glass","model":"sheet","at":[8192.0003,0.2,0],"scale":[1,1,1],"tint":[1,1,1],"yaw":0
    }));
    let view = crate::packed::close_view(&frame.to_string()).unwrap();
    let frame = serde_json::from_value(frame).unwrap();
    let before = live_view(&mut engine, &frame, Some(&view));
    assert!(before != bare);
    let bytes = engine.glass.as_ref().unwrap().bytes();
    assert!(bytes >= 6 * 20);
    assert_eq!(engine.poses.poses.len(), 1);
    assert!(!engine.actors.is_empty());
    check_hits(&engine);
    let mut job = Job::begin(&mut engine, frame.clone(), Options::new(16, 5), Some(view.clone())).unwrap();
    assert!(engine.glass.is_none());
    let (fence, _) = job.sample(&mut engine).unwrap();
    read(&engine.device, &fence, 4);
    assert!(engine.glass.as_ref().unwrap().bytes() >= 6 * 20);
    check_hits(&engine);
    job.end(&mut engine);
    assert_eq!(engine.samples, 4);
    assert_eq!(engine.glass.as_ref().unwrap().bytes(), bytes);
    assert!(live_view(&mut engine, &frame, Some(&view)) == before);
    check_hits(&engine);
    engine.reconfigure(size, 1, FORMAT, false).unwrap();
    live_view(&mut engine, &frame, Some(&view));
    check_hits(&engine);
}

#[test]
#[ignore = "needs a GPU"]
fn atlas_survives_rejected_loads_and_capture() {
    use sha2::{Digest, Sha256};
    use serde_json::{json, Value};
    let text = include_str!("../../fixtures/hello.json");
    let mut input: Value = serde_json::from_str(text).unwrap();
    let frame: crate::FrameInput = serde_json::from_str(include_str!("../../fixtures/frame.json")).unwrap();
    let mut engine = setup(serde_json::from_str(text).unwrap(), extent(128, 72).unwrap(), 512, false);
    let plain = live(&mut engine, &frame);
    let cost = engine.tile_bytes.get();
    let bytes = [255u8, 0, 0, 255].repeat(256 * 256);
    let digest = format!("{:x}", Sha256::digest(&bytes));
    let pack = json!({"format":1, "id":"surface", "version":"1", "models":{},
        "materials":{"road":input["materials"]["felt"]}, "atlasV1":{"road":{"sha256":digest}}}).to_string();
    input["packs"] = json!([{"text":pack, "sha256":crate::content_hash(&pack), "priority":0}]);
    input["tiles"][0]["meshes"][0]["material"] = json!("road");
    input["tiles"][0]["meshes"][0]["uv"] = json!([[0,1],[1,1],[1,0],[0,0]]);
    let scene: crate::SceneInput = serde_json::from_value(input).unwrap();
    let exact = crate::ATLAS_PAGE_BYTES as u32;
    let page = |key: &str| { assert_eq!(key, digest); Ok(Some(bytes.as_slice())) };
    engine.load_with(scene.clone().split(), None, Some(exact), page).unwrap();
    let painted = live(&mut engine, &frame);
    assert!(painted != plain);
    let atlas = std::ptr::from_ref(engine.atlas.as_deref().unwrap());
    assert!(engine.load_with(scene.clone().split(), None, Some(exact - 1), page).is_err());
    assert!(engine.load_with(scene.clone().split(), None, Some(exact), |_| Ok(Some(&bytes[..1]))).is_err());
    let bad = vec![0u8; bytes.len()];
    assert!(engine.load_with(scene.clone().split(), None, Some(exact), |_| Ok(Some(bad.as_slice()))).is_err());
    let mut broken = scene.clone();
    broken.tiles[0].meshes[0].indices[1] = 999;
    assert!(engine.load_with(broken.split(), None, Some(exact), page).is_err());
    assert_eq!(engine.tile_bytes.get(), cost);
    assert_eq!(std::ptr::from_ref(engine.atlas.as_deref().unwrap()), atlas);
    assert!(live(&mut engine, &frame) == painted);
    let mut job = Job::begin(&mut engine, frame.clone(), Options::new(16, 5), None).unwrap();
    let (fence, _) = job.sample(&mut engine).unwrap();
    read(&engine.device, &fence, 4);
    assert_eq!(std::ptr::from_ref(engine.atlas.as_deref().unwrap()), atlas);
    job.end(&mut engine);
    assert!(live(&mut engine, &frame) == painted);
    let green = [0u8, 255, 0, 255].repeat(256 * 256);
    let new_digest = format!("{:x}", Sha256::digest(&green));
    let mut next = scene.clone();
    let source = &mut next.packs[0];
    source.text = source.text.replace(&digest, &new_digest);
    source.sha256 = crate::content_hash(&source.text);
    engine.load_with(next.split(), None, Some(exact), |key| {
        assert_eq!(key, new_digest);
        Ok(Some(green.as_slice()))
    }).unwrap();
    let replaced = live(&mut engine, &frame);
    assert!(replaced != painted && replaced != plain);
    assert_eq!(engine.tile_bytes.get(), cost);
    engine.load_with(scene.split(), None, None, page).unwrap();
    assert!(engine.atlas.is_none());
    assert!(live(&mut engine, &frame) == plain);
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
    let mut job = Job::begin(&mut engine, capture, Options::new(16, 5), None).unwrap();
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
fn night_capture_uses_its_own_depth_after_single_sample_live_view() {
    use serde_json::json;

    // The wall hides the center lamp. The right lamp is in front of it.
    // Both photo positions clamp to sky in the lower right of the small live depth texture.
    let scene = serde_json::from_value(json!({
        "format":1, "generator":1, "seed":11, "packs":[], "models":{},
        "materials":{"dark":{"color":[0.05,0.05,0.05],"roughness":1,"metallic":0}},
        "tiles":[{"id":"base","instances":[],"meshes":[{"id":"wall","material":"dark",
            "vertices":[[-10,15,-3],[10,15,-3],[10,15,3],[-10,15,3]],"indices":[0,1,2,0,2,3]}]}]
    })).unwrap();
    let frame: crate::FrameInput = serde_json::from_value(json!({
        "tick":1,"seconds":0,"actors":[],
        "camera":{"eye":[0,0,0],"target":[0,20,0],"up":[0,0,1],
            "near":0.1,"far":100,"focus":20,"blur":0,"fovY":std::f32::consts::FRAC_PI_2},
        "dynamics":{"version":1,"signals":{},"effects":{"cityLights":{}},
            "environment":{"sunAzimuth":1.5,"sunElevation":-0.4,"daylight":0,"night":1,
                "wetness":0,"rain":0,"snow":0},
            "lights":[{"at":[0,20,0],"kind":"downlight","radiance":[8,6,4],"reach":4},
                      {"at":[5,10,0],"kind":"downlight","radiance":[8,6,4],"reach":4}]}
    })).unwrap();
    let size = extent(128, 72).unwrap();
    let mut engine = setup(scene, size, 512, false);
    engine.reconfigure(size, 1, FORMAT, false).unwrap();
    let before = engine.frames;
    engine.prepare_pipelines(false, false).unwrap();
    assert!(!engine.pipeline.rare().weather);
    for _ in 0..2 { engine.prepare_pipelines(true, true).unwrap(); }
    assert!(engine.pipeline.rare().weather && engine.cutaway.rare().weather);
    assert_eq!(engine.frames, before);
    let lamp_red = |rgba: &[u8], size: Extent3d| {
        let center = size.height / 2 * size.width + size.width / 2;
        let right = center + size.height / 4;
        [rgba[(center * 4) as usize], rgba[(right * 4) as usize]]
    };
    let mut capture = |clear_groups: bool| {
        let [hidden, lit] = lamp_red(&live(&mut engine, &frame), size);
        assert!(lit.saturating_sub(hidden) > 100, "expected only the right lamp in live view, got {hidden}, {lit}");
        if clear_groups {
            engine.city.unbind();
        }
        let mut job = Job::begin(&mut engine, frame.clone(), Options::new(16, 5), None).unwrap();
        let rgba = loop {
            let (buffer, last) = job.sample(&mut engine).unwrap();
            if last {
                break read(&engine.device, &buffer, PIXELS * 4);
            }
            read(&engine.device, &buffer, 4);
        };
        job.end(&mut engine);
        rgba
    };
    let warm = capture(false);
    let control = capture(true);
    let [hidden, lit] = lamp_red(&control, SIZE);
    assert!(lit.saturating_sub(hidden) > 100, "expected only the right lamp in the control, got {hidden}, {lit}");
    assert_eq!(lamp_red(&warm, SIZE), [hidden, lit], "cached live depth changed lamp visibility");
    assert!(warm == control, "cached live city groups changed the night photo");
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
        let mut job = Job::begin(&mut engine, frame.clone(), Options::new(16, 5), None).unwrap();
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
    let mut job = Job::begin(&mut engine, frame.clone(), options, None).unwrap();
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
