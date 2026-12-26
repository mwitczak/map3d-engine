// Native readback shares the exact engine and render graph of the canvas.
// Kept separate from release code and from wall-clock qualification on hardware.
use super::*;

fn state(medium: serde_json::Value) -> crate::FrameInput {
    serde_json::from_value(serde_json::json!({
        "tick":0,"seconds":0,"actors":[],
        "camera":{"eye":[7,-10,3],"target":[0,0,3],"up":[0,0,1],"fovY":0.93,
            "near":0.1,"far":1000,"focus":14,"blur":0},
        "dynamics":{"version":2,"signals":{},"environment":{
            "sunAzimuth":4.05,"sunElevation":0.7,"daylight":1,"night":0,"wetness":0,"medium":medium},
            "effects":{"sky":1,"agx":true}
        }
    }))
    .unwrap()
}

fn mae(a: &[u8], b: &[u8]) -> f64 {
    assert_eq!(a.len(), b.len());
    a.iter().zip(b).map(|(&x, &y)| f64::from(x.abs_diff(y))).sum::<f64>() / a.len() as f64
}

#[test]
#[ignore = "needs a GPU"]
fn weather_replay_and_transfer() {
    use serde_json::json;
    let size = extent(192, 108).unwrap();
    let mut e = setup(serde_json::from_str(include_str!("../../../fixtures/hello.json")).unwrap(), size, 512, true);
    let mut m = json!({"quality":"volume","seed":44,"layers":[
        {"kind":"cumulus","cover":0.53,"baseZ":200,"topZ":800,"tau":5.5},
        {"kind":"cirrus","cover":0.17,"baseZ":3000,"topZ":3260,"tau":0.4}]});
    let clear = live(&mut e, &state(json!({"quality":"volume"})));
    let first = live(&mut e, &state(m.clone()));
    assert!(mae(&clear, &first) > 1.0, "missing cloud");
    let held = live(&mut e, &state(m.clone()));
    assert_eq!(mae(&first, &held), 0.0);
    for index in 1..=2 {
        m["sampleIndex"] = json!(index);
        m["timeS"] = json!(f64::from(index) / 60.);
        let warm = live(&mut e, &state(m.clone()));
        assert!(mae(&warm, &first) < 10.0, "unstable reconstruction");
    }
    m["sampleIndex"] = json!(0);
    m["timeS"] = json!(0);
    m["reset"] = json!(true);
    let replay = live(&mut e, &state(m.clone()));
    assert_eq!(mae(&first, &replay), 0.0);
    let mut storm: serde_json::Value = serde_json::to_value(state(json!({
        "quality":"volume","rainRate":0.000002,"windEN":[2,-3]
    })))
    .unwrap();
    storm["dynamics"]["particles"] = json!([
        {"at":[3.5,-5,3],"size":2.1,"color":[0.7,0.2,0.05]},
        {"at":[3.4,-5.1,3.8],"size":0.5,"color":[2.0,0.3,0.1],"blend":"additive"}
    ]);
    let drops = live(&mut e, &serde_json::from_value(storm).unwrap());
    assert!(mae(&clear, &drops) > 0.1);
    let bank = json!({"quality":"volume","layers":[{"kind":"closed","baseZ":250,"topZ":470,"cover":1,"tau":10}],
        "mist":[{"scaleM":24,"baseZ":0,"sigmaPerM":0.006,"terrain":true}]});
    let wet = live(&mut e, &state(bank.clone()));
    assert!(mae(&wet, &clear) > 2.0);
    let cells = terrain::SIDE * terrain::SIDE;
    e.set_weather_terrain(&[0., 0., 0., 620.], &vec![0.; cells], &[], &vec![0; cells]).unwrap();
    let dry = live(&mut e, &state(bank));
    assert!(mae(&wet, &dry) > 0.1, "no-data terrain must suppress the bank");
    e.reconfigure(size, 1, FORMAT, false).unwrap();
    let one = live(&mut e, &state(m.clone()));
    assert!(mae(&first, &one) < 10.);
    m["quality"] = json!("fast");
    let fast = live(&mut e, &state(m));
    assert!(mae(&fast, &clear) > 1.);
    let allocation = e.weather_memory();
    assert_eq!(allocation[2..7], [0; 5]);
    assert!(allocation[8] < 1024 * 1024);
    // Absorption still attenuates the background, but cannot create
    // radiance in the near volume, the broad tail or the fast sky.
    for quality in ["fast", "volume"] {
        let bank = |albedo: f32| {
            state(json!({
                "quality":quality,"direct":0.0,
                "mist":[{"baseZ":100,"scaleM":100,"sigmaPerM":0.075,"albedo":albedo}]
            }))
        };
        let dark = live(&mut e, &bank(0.));
        let bright = live(&mut e, &bank(1.));
        let mean = |p: &[u8]| p.chunks_exact(4).take(192 * 18).map(|px| f64::from(px[1])).sum::<f64>() / (192. * 18.);
        let (off, on) = (mean(&dark), mean(&bright));
        println!("{quality} sky through absorbing vs scattering bank {off:.3} / {on:.3}");
        assert!(off < 20. && on > off + 60.);

        let mut mist = json!({
            "quality":quality, "mist":[{"baseZ":25,"scaleM":55,"sigmaPerM":0.0015,"haze":0.1}]
        });
        let open = live(&mut e, &state(mist.clone()));
        mist["layers"] = json!([{"kind":"closed","baseZ":120,"topZ":310,"cover":1,"tau":0}]);
        let transparent = live(&mut e, &state(mist));
        assert_eq!(mae(&open, &transparent), 0.0, "a transparent deck changed {quality} mist");
    }
    let frame = serde_json::from_str(include_str!("../../../fixtures/dynamic.json")).unwrap();
    let legacy = live(&mut e, &frame);
    assert_ne!(fast, legacy);
    assert!(e.weather_bytes() < 1024);
}

#[test]
#[ignore = "needs a GPU"]
fn cancel_reflected_capture_keeps_live_light_and_cloud_history() {
    use serde_json::json;
    let size = extent(192, 108).unwrap();
    let scene = serde_json::from_str(include_str!("../../../fixtures/hello.json")).unwrap();
    let mut e = setup(scene, size, 512, true);
    let mut input = serde_json::to_value(state(json!({
        "quality": "volume", "seed": 153,
        "layers": [{ "kind": "cumulus", "baseZ": 220, "topZ": 580, "cover": 0.32, "tau": 5 }],
        "mist": [{ "baseZ": 4, "sigmaPerM": 0.002, "scaleM": 45 }]
    })))
    .unwrap();
    input["dynamics"]["environment"]["wetness"] = json!(0.7);
    input["dynamics"]["effects"] = json!({
        "sky": 1, "agx": true, "mirror": -0.5, "wetMirror": 0, "reflections": 1, "giProbes": true
    });
    let frame = serde_json::from_value(input).unwrap();
    let before = live(&mut e, &frame);
    let bytes = e.weather_memory();
    assert_eq!(bytes[6], 0, "reuse the hardware resolve after indirect lighting");
    let hdr = e.targets.hdr.clone();
    assert!(e.gi.active() && e.mirror.is_some() && e.wet_mirror.is_some());
    let mut job = Job::begin(&mut e, frame.clone(), Options::new(16, 3)).unwrap();
    let (buffer, last) = job.sample(&mut e).unwrap();
    assert!(!last);
    read(&e.device, &buffer, 4);
    assert!(e.gi.active() && e.mirror.as_ref().unwrap().photo() && e.wet_mirror.as_ref().unwrap().photo());
    drop(buffer);
    job.end(&mut e);
    assert_eq!(e.weather_memory(), bytes);
    assert_eq!(e.targets.hdr, hdr);
    assert_eq!((e.size, e.samples, e.frames), (size, 4, 1));
    assert_eq!(mae(&before, &live(&mut e, &frame)), 0.0, "capture changed the held live sample");
}

/// Optional export of an ordered set of snapshots. The file names identify
/// poses and modes. Caller supplies a pre-existing, writable destination.
#[test]
#[ignore = "needs a GPU and MAP3D_LIVE_FRAMES"]
fn weather_pngs() {
    let Some(frames) = env::var_os("MAP3D_LIVE_FRAMES") else { return };
    let folder = std::path::PathBuf::from(env::var_os("MAP3D_LIVE_OUTPUT").unwrap());
    let scene = serde_json::from_slice(&fs::read(env::var_os("MAP3D_CAPTURE_SCENE").unwrap()).unwrap()).unwrap();
    let width = number("MAP3D_LIVE_WIDTH", 1920);
    assert_eq!(width % 64, 0, "rows must be 256 byte aligned");
    let size = extent(width, 9 * width / 16).unwrap();
    let mut e = setup(scene, size, number("MAP3D_CAPTURE_SHADOW_SIZE", 1536), number("MAP3D_CAPTURE_INDIRECT", 1) != 0);
    if let Some(path) = env::var_os("MAP3D_CAPTURE_TERRAIN") {
        load_terrain(&mut e, &fs::read(path).unwrap());
    }
    e.reconfigure(size, number("MAP3D_LIVE_SAMPLES", 4), FORMAT, false).unwrap();
    for frame in env::split_paths(&frames) {
        let f = serde_json::from_slice(&fs::read(&frame).unwrap()).unwrap();
        let start = Instant::now();
        let rgba = live(&mut e, &f);
        let ms = start.elapsed().as_secs_f64() * 1000.;
        let name = frame.file_stem().unwrap().to_string_lossy();
        println!(
            "{} {}x{} x{} wallMs={ms:.2} bytes={:?} timestamps={:?}",
            name,
            size.width,
            size.height,
            e.samples,
            e.weather_memory(),
            e.measured()
        );
        let file = std::io::BufWriter::new(fs::File::create(folder.join(format!("{name}.png"))).unwrap());
        let mut png = png::Encoder::new(file, size.width, size.height);
        png.set_color(png::ColorType::Rgba);
        png.set_depth(png::BitDepth::Eight);
        png.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
        png.set_compression(png::Compression::Fast);
        let mut writer = png.write_header().unwrap();
        writer.write_image_data(&rgba).unwrap();
        writer.finish().unwrap();
    }
}

/// A pair of panels whose linear radiances differ by one has contrast T
/// after passing through the same column. Exercise the exact WGSL used by
/// the material, grid and camera integrators without a tone curve or noise.
#[test]
#[ignore = "needs a GPU"]
fn contrast_follows_optical_depth_even_at_grazing_angles() {
    use wgpu::util::DeviceExt;
    let instance = Instance::default();
    let adapter = pollster::block_on(adapter(&instance, None)).unwrap();
    let (device, queue) = pollster::block_on(request_device(&adapter, false)).unwrap();
    let source = [
        WORLD,
        r#"
struct Column {
    segment: vec4f,
    layer: vec4f,
}
@group(0) @binding(70) var<storage, read_write> cases: array<Column>;
@compute @workgroup_size(1)
fn panels(@builtin(global_invocation_id) id: vec3u) {
    let v = cases[id.x].segment;
    let depth = v.z * airColumn(cases[id.x].layer, v.x, v.y);
    cases[id.x].segment.w = exp(-depth);
}
"#,
    ]
    .concat();
    let shader = device.create_shader_module(ShaderModuleDescriptor {
        label: Some("fog contrast"),
        source: ShaderSource::Wgsl(source.into()),
    });
    let pipeline = device.create_compute_pipeline(&ComputePipelineDescriptor {
        label: None,
        layout: None,
        module: &shader,
        entry_point: Some("panels"),
        compilation_options: Default::default(),
        cache: None,
    });
    let uniform = [0., 12., 0.003, 0.];
    let mut cases: Vec<[[f32; 4]; 2]> =
        [10., 50., 100., 250., 500., 1000.].into_iter().map(|d| [[0., 0., d, 0.], uniform]).collect();
    for (a, b) in [(-12., 48.), (1., 13.), (-100., -60.), (0., 0.00002), (22., 22.000002), (719., 719.00006)] {
        for (z0, z1) in [(a, b), (b, a)] {
            cases.push([[z0, z1, 500., 0.], [0., 7., 0.006, 0.08]]);
        }
    }
    let columns = device.create_buffer_init(&util::BufferInitDescriptor {
        label: None,
        contents: bytemuck::cast_slice(&cases),
        usage: BufferUsages::STORAGE | BufferUsages::COPY_SRC,
    });
    let out = device.create_buffer(&BufferDescriptor {
        label: None,
        size: columns.size(),
        usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let group = device.create_bind_group(&BindGroupDescriptor {
        layout: &pipeline.get_bind_group_layout(0),
        label: None,
        entries: &[BindGroupEntry { binding: 70, resource: columns.as_entire_binding() }],
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    {
        let mut pass = encoder.begin_compute_pass(&Default::default());
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &group, &[]);
        pass.dispatch_workgroups(cases.len() as u32, 1, 1);
    }
    encoder.copy_buffer_to_buffer(&columns, 0, &out, 0, out.size());
    queue.submit([encoder.finish()]);
    let data = read(&device, &out, out.size());
    for (bytes, [segment, layer]) in data.chunks_exact(32).zip(cases) {
        let observed = f32::from_le_bytes(bytes[12..16].try_into().unwrap()) as f64;
        let [a, b, d, _] = segment.map(f64::from);
        let [base, h, sigma, haze] = layer.map(f64::from);
        // Independent double precision quadrature, including the base crossing.
        const N: usize = 32768;
        let density = (0..N)
            .map(|i| {
                let z = a + (b - a) * (i as f64 + 0.5) / N as f64;
                haze + (1. - haze) * (-(z - base).max(0.) / h).exp()
            })
            .sum::<f64>()
            / N as f64;
        let reference = (-sigma * d * density).exp();
        println!("d={d} z={a}..{b} T={observed:.8} expected={reference:.8}");
        assert!((observed - reference).abs() < 0.00002);
    }
}
