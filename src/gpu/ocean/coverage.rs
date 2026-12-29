use super::*;
use bytemuck::Zeroable;

pub(super) const PROBE: &str = r#"
@group(0) @binding(96) var<storage,read_write> observations: array<vec4f>;
@compute @workgroup_size(64)
fn observe(@builtin(global_invocation_id) id: vec3u) {
    let p = (vec2f(jitter(2u*id.x),jitter(2u*id.x+1u))-0.5)*24000.0;
    let dx = vec4f(0.16,0.9,3.0,18.0)[id.y];
    let dy = vec4f(0.21,6.0,48.0,4096.0)[id.y];
    let area = wavePixel(vec2f(dx,0),vec2f(0,dy));
    let wave = waveMoments(p,200.0,area,id.z);
    let w = ocean.waves[id.z].wind;
    let q = vec2f(dot(p,w.xy)-0.41*w.z*ocean.surface.w,dot(p,across(w.xy)));
    let gust = windGust(q,w.xy,area);
    let caps = breakers(p,200.0,0.0,wave,w.w,w.xy,w.z,area,gust,id.z);
    let surf = breakers(p,0.0,0.045*dx,wave,w.w,w.xy,w.z,area,gust,id.z);
    let i = (4u*id.z+id.y)*(arrayLength(&observations)/8u)+id.x;
    var detail = vec2f(dot(wave.moments,wave.moments),dot(wave.crest,wave.crest)+dot(wave.fronts,wave.fronts));
    if (id.z == 1u && id.y < 2u) {
        let at = p*0.005;
        let pixel = select(0.25,0.008,id.y == 1u);
        let borePixel = wavePixel(vec2f(pixel,0),vec2f(0,pixel));
        let bore = Waves(vec4f(0),vec4f(0),vec4f(0,0,1,1),1.0);
        let sheet = breakers(at,0.5,0.0,bore,1.0,vec2f(1,0),0.0,borePixel,0.0,id.z);
        detail = vec2f(sheet,0);
        if (id.y == 0u) {
            let coarse = mottling(at*vec2f(0.31,0.58));
            let stretched = vec2f(0.82*at.x+0.57*at.y,0.82*at.y-0.57*at.x);
            let pocket = mottling(stretched*1.39 + 0.78*coarse);
            let fine = (1.0-smoothstep(0.055,0.40,pixel))*mottling(at*4.85 + 2.2*pocket);
            let expected = saturate(0.57 + coarse*0.77 + pocket*1.23 + fine*1.03 + 0.41);
            detail.y = abs(sheet-expected);
        }
    }
    observations[i] = vec4f(caps,surf,detail);
}
"#;

#[test]
#[ignore = "needs a GPU"]
fn whitecaps_survive_filtering_and_replay() {
    const POINTS: usize = 16384;
    let (device, queue) = pollster::block_on(async {
        let adapter = crate::gpu::adapter(&Instance::default(), None).await.unwrap();
        crate::gpu::request_device(&adapter, false).await.unwrap()
    });
    let scene = serde_json::from_str(r#"{
        "format":1,"generator":1,"seed":1410,"materials":{},"models":{},"tiles":[],"packs":[],
        "seaFloor":{"origin":[0,0],"columnStep":[1,0],"columns":2,"rows":2,
                    "depth":[200,200,200,200],"exposure":[0,1,0,1]}
    }"#).unwrap();
    let (library, _) = Library::build(scene).unwrap();
    let mut water = Water::new(&device, &queue, &library, 1, false, crate::gpu::Depth::Forward);
    let src = overlay::after_world(&[DATA, SURFACE, PROBE].concat());
    let shader = device.create_shader_module(ShaderModuleDescriptor {
        label: Some("ocean coverage"), source: ShaderSource::Wgsl(src.into()),
    });
    let pipeline = device.create_compute_pipeline(&ComputePipelineDescriptor {
        label: None, layout: None, module: &shader, entry_point: Some("observe"),
        compilation_options: Default::default(), cache: None,
    });
    let size = (8 * POINTS * size_of::<Row>()) as u64;
    let allocate = |usage| device.create_buffer(&BufferDescriptor { label: None, size, usage, mapped_at_creation: false });
    let output = allocate(BufferUsages::STORAGE | BufferUsages::COPY_SRC);
    let read = allocate(BufferUsages::MAP_READ | BufferUsages::COPY_DST);
    let group = |index, entries: &[BindGroupEntry<'_>]| device.create_bind_group(&BindGroupDescriptor {
        label: None, layout: &pipeline.get_bind_group_layout(index), entries,
    });
    let destination = group(0, &[buffer(96, &output)]);
    let waves = group(1, &[
        buffer(0, &water.parameters), image(2, &water.probe_maps.0), sampler(4, &water.probe_maps.1),
    ]);
    let mut sample = |ocean: &Ocean, seconds| {
        let mut view = View::zeroed();
        view.vp = glam::Mat4::perspective_rh(0.9, 1.5, 1., 68000.).to_cols_array();
        view.lens[1] = 68000.;
        view.eye[2] = 134.;
        view.extra[2] = seconds;
        let mut encoder = device.create_command_encoder(&Default::default());
        water.prepare(&queue, &mut encoder, &view, ocean);
        {
            let mut pass = encoder.begin_compute_pass(&Default::default());
            pass.set_pipeline(&pipeline);
            pass.set_bind_group(0, &destination, &[]);
            pass.set_bind_group(1, &waves, &[]);
            pass.dispatch_workgroups(POINTS as u32 / 64, 4, 2);
        }
        encoder.copy_buffer_to_buffer(&output, 0, &read, 0, size);
        queue.submit([encoder.finish()]);
        crate::native::map_read(&device, &read.slice(..), || Ok(())).unwrap();
        let values = bytemuck::cast_slice::<u8, Row>(&read.slice(..).get_mapped_range()).to_vec();
        read.unmap();
        assert!(values.iter().flatten().all(|v| v.is_finite()));
        assert!(values.iter().all(|v| v[..2].iter().all(|c| (0.0..=1.000001).contains(c))));
        values
    };
    let mut ocean: Ocean = serde_json::from_str(r#"{
        "open":{"windEN":[12.3,0],"significantHeight":2.55,"peakPeriod":6.15},
        "sheltered":{"windEN":[0,-3],"significantHeight":0.1632,"peakPeriod":1.91}
    }"#).unwrap();
    let mean = |rows: &[Row], channel: usize| rows.iter().map(|r| r[channel]).sum::<f32>() / POINTS as f32;
    let first = sample(&ocean, 11.2);
    ocean.fine = true;
    let fine = sample(&ocean, 11.2);
    for frame in [&first, &fine] {
        let law = whitecap_fraction(12.3);
        for (i, rows) in frame.chunks_exact(POINTS).enumerate() {
            let fraction = mean(rows, 0);
            if i < 4 {
                assert!((fraction - law).abs() < 0.003, "footprint {i}: {fraction} vs {law}");
                assert!(mean(rows, 1) > 0.18);
                if i < 3 { assert!(rows.iter().any(|r| r[0] > 2. * fraction)); }
                if i < 2 {
                    let bright = rows.iter().filter(|r| r[0] > 0.4).count();
                    assert!(bright > POINTS / 1000, "too few bright caps at footprint {i}: {bright}");
                }
            } else {
                assert!(fraction < 0.001);
                if i == 4 || i == 5 {
                    assert!(rows.iter().filter(|r| r[2] < 0.6).count() > POINTS / 100);
                    assert!(rows.iter().any(|r| r[2] > 0.9));
                }
                if i == 4 {
                    assert!(rows.iter().all(|r| r[3] < 0.0001), "resolved foam was filtered");
                }
            }
        }
    }
    ocean.fine = false;
    assert!(sample(&ocean, 12.) != first, "advancing time should move the waves");
    assert!(sample(&ocean, 11.2) == first, "seeking back should reproduce every sample");
    ocean.open.significant_height = 0.;
    ocean.open.wind_en = [0.; 2];
    assert!(sample(&ocean, 11.2)[..4 * POINTS].iter().all(|r| *r == [0.; 4]));
}
