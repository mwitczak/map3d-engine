//! Compare the progressive solar projection with the same weather frozen
//! at the start of each generation. A torn strip can pass CPU schedule tests.
use super::*;
use bytemuck::Zeroable;
use glam::Mat4;

fn layer(device: &Device, queue: &Queue, t: &Texture, z: u32) -> Vec<u8> {
    let pitch = t.width() * t.format().block_copy_size(None).unwrap();
    let result = device.create_buffer(&BufferDescriptor {
        label: None,
        size: u64::from(t.height() * pitch),
        usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut enc = device.create_command_encoder(&Default::default());
    enc.copy_texture_to_buffer(
        TexelCopyTextureInfo { origin: Origin3d { z, ..Default::default() }, ..t.as_image_copy() },
        TexelCopyBufferInfo {
            buffer: &result,
            layout: TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(pitch), rows_per_image: None },
        },
        Extent3d { depth_or_array_layers: 1, ..t.size() },
    );
    queue.submit([enc.finish()]);
    crate::native::map_read(device, &result.slice(..), || Ok(())).unwrap();
    let data = result.slice(..).get_mapped_range();
    data.to_vec()
}

#[test]
#[ignore = "needs a GPU"]
fn moving_strips_publish_only_complete_shadows_and_a_lower_deck_preserves_the_zenith() {
    let instance = Instance::default();
    let adapter = pollster::block_on(super::super::adapter(&instance, None)).unwrap();
    let (device, queue) = pollster::block_on(super::super::request_device(&adapter, false)).unwrap();
    let draw = |o: &mut Optics, m: &Medium, v: &View| {
        let mut enc = device.create_command_encoder(&Default::default());
        o.draw(&queue, &mut enc, v, Some(m), &Default::default(), [4.7, 4.35, 3.8], None, &mut [false; PARTS]);
        queue.submit([enc.finish()]);
    };
    let mut view = View {
        vp: Mat4::perspective_rh(0.87, 1.7778, 0.22, 2300.).to_cols_array(),
        eye: [0., 0., 13.8, 1162.],
        sun: [0.6, 0., 0.8, 1.],
        direct: [1., 1., 1., 0.],
        ..View::zeroed()
    };
    let mut m: Medium = serde_json::from_str(
        r#"{
        "seed":45, "windEN":[3,0.8], "quality":"volume",
        "layers":[
            {"kind":"cumulus","baseZ":720,"topZ":1600,"cover":0.53,"tau":6},
            {"kind":"cirrus","baseZ":6400,"topZ":6650,"cover":0.18,"tau":0.32}
        ]
    }"#,
    )
    .unwrap();
    let mut o = Optics::new(&device, 2);
    let mut frame = |o: &mut Optics, tick: u32, reset| {
        view.eye[0] = tick as f32 * 2.;
        view.sun[0] = 0.6 + tick as f32 * 1e-6;
        let t = f64::from(tick);
        m.sample_index = tick;
        m.time_s = t / 60.;
        m.reset = reset;
        m.layers[0].offset_en = [-527. + 2. * t, 1254. - 0.5 * t];
        m.layers[1].offset_en = [-527. - t, 1254. + 2.5 * t];
        draw(o, &m, &view);
    };
    for tick in 0..=16 {
        frame(&mut o, tick, false);
    }
    // At 16 the active near generation started on tick 13 and the far
    // generation on tick 4. A reset always renders into the front slices.
    let near = layer(&device, &queue, &o.shadow.texture, 1);
    let far = layer(&device, &queue, &o.shadow.texture, 2);
    for (name, tick, front, partial) in [("near", 13, 0, near), ("far", 4, 2, far)] {
        frame(&mut o, tick, true);
        let full = layer(&device, &queue, &o.shadow.texture, front);
        let different = partial.iter().zip(&full).filter(|(x, y)| x != y).count();
        let covered = partial.chunks_exact(4).filter(|p| p[3] < 128).count();
        println!("{name} mismatched {different} / {} bytes, covered {covered} cells", partial.len());
        assert!(covered > 0 && covered < 512 * 512);
        assert_eq!(different, 0);
    }
    drop(o);
    let mut o = Optics::new(&device, 1);
    let mut deck: Medium = serde_json::from_str(
        r#"{
        "direct":0,"layers":[{"kind":"closed","baseZ":185,"topZ":515,"cover":1,"tau":8}]
    }"#,
    )
    .unwrap();
    view.eye[2] = 800.;
    draw(&mut o, &deck, &view);
    let cloudy = layer(&device, &queue, &o.environment.texture, 0);
    deck.layers.clear();
    draw(&mut o, &deck, &view);
    let open = layer(&device, &queue, &o.environment.texture, 0);
    let horizon = cloudy.len() / 2;
    assert!(cloudy[..horizon] == open[..horizon]);
    assert!(cloudy[horizon..] != open[horizon..]);
}
