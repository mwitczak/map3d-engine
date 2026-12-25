#![cfg(not(target_arch = "wasm32"))]
//! Bark on trunks. Those that draw images need a GPU: cargo test --test bark -- --include-ignored
use map3d_engine::{content_hash, save_image, Frame, FrameDynamics, ImageOptions, Scene};
use serde_json::{json, Value};

const SIZE: usize = 240;
const DARK: [f32; 3] = [0.31, 0.27, 0.23];
const WHITE: [f32; 3] = [0.82, 0.81, 0.77];
type Image = Vec<[f32; 3]>;

fn scene(color: [f32; 3], finish: Option<&str>, shape: &str, ground: f32, more: Value) -> Scene {
    let mut pack = json!({
        "format": 1, "id": "trees", "version": "1",
        "materials": { "wood": { "color": color, "roughness": 0.9, "metallic": 0 } },
        "finishes": finish.map_or(json!({}), |f| json!({ "wood": f })),
        "models": { "trunk": { "parts": [{ "shape": shape, "material": "wood", "center": [0, 0, 6], "size": [1, 1, 12],
            "yaw": 0, "tilt": 0, "repeat": 1, "taper": 1 }] } },
    });
    pack.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    let pack = pack.to_string();
    serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "models": {}, "materials": {},
        "packs": [{ "sha256": content_hash(&pack), "text": pack, "priority": 0 }],
        "tiles": [{ "id": "a", "meshes": [], "instances": [
            { "id": "tree", "model": "trunk", "at": [0, 0, ground], "yaw": 0, "scale": [1, 1, 1], "variation": 0 }] }],
    })).unwrap()
}

/// The trunk from a distance, looking north at a height above its foot. The sun stands in the south-west.
fn draw(scene: Scene, away: f32, high: f32, shift: f32, detail: bool) -> Result<Image, String> {
    let frame: Frame = serde_json::from_value(json!({
        "tick": 0, "seconds": 0, "actors": [],
        "camera": { "eye": [shift, -away, high], "target": [shift, 0, high], "up": [0, 0, 1], "fovY": 0.35, "near": 0.1, "far": 2000, "focus": away, "blur": 0 },
    })).unwrap();
    let dynamics: FrameDynamics = serde_json::from_value(json!({
        "version": 1, "signals": {}, "effects": { "relief": 0.5, "srgbInput": true, "surfaceDetail": detail },
        "environment": { "sunAzimuth": 3.9, "sunElevation": 0.5, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0 },
    })).unwrap();
    let mut png = Vec::new();
    save_image(scene, &frame, Some(&dynamics), ImageOptions { width: SIZE as u32, height: SIZE as u32, indirect_light: false }, &mut png)?;
    let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    Ok(data.chunks_exact(4).map(|p| [p[0], p[1], p[2]].map(f32::from)).collect())
}

/// Green in a column or a row through the middle of the trunk, a share of its width away from the axis.
fn column(image: &Image, away: f32, share: f32) -> Vec<f32> {
    let wide = SIZE as f32 / (2. * away * 0.175f32.tan());
    let x = (SIZE as f32 * 0.5 + wide * share) as usize;
    (0..SIZE).map(|y| image[y * SIZE + x][1]).collect()
}

fn mean(v: &[f32]) -> f32 { v.iter().sum::<f32>() / v.len() as f32 }
fn spread(v: &[f32]) -> f32 { let m = mean(v); mean(&v.iter().map(|x| (x - m).abs()).collect::<Vec<_>>()) }

#[test]
#[ignore = "needs a GPU"]
fn a_stem_has_no_edges_where_a_frustum_has_some() {
    let steps = |shape| {
        let image = draw(scene(DARK, None, shape, 0., json!({})), 6., 5., 0., false).unwrap();
        let row = &image[SIZE * SIZE / 2 + SIZE * 7 / 20..SIZE * SIZE / 2 + SIZE * 13 / 20];
        row.windows(2).map(|p| (p[0][1] - p[1][1]).abs()).fold(0., f32::max)
    };
    let (sharp, smooth) = (steps("frustum"), steps("stem"));
    assert!(sharp > 10. && smooth < 0.4 * sharp, "{sharp} {smooth}");
}

#[test]
#[ignore = "needs a GPU"]
fn bark_has_furrows_up_close_and_calms_down_in_the_distance() {
    for detail in [false, true] {
        let show = |finish, away, shift| draw(scene(DARK, finish, "stem", 0., json!({})), away, 5., shift, detail).unwrap();
        // Neighbours across the trunk differ, since furrows run along it.
        let across = |image: &Image| {
            let row = |y: usize| (SIZE * 9 / 20..SIZE * 11 / 20).map(|x| (image[y * SIZE + x][1] - image[y * SIZE + x + 1][1]).abs()).sum::<f32>();
            (SIZE * 9 / 20..SIZE * 11 / 20).map(row).sum::<f32>() / (SIZE as f32 / 10.).powi(2)
        };
        let (plain, bark) = (across(&show(None, 5., 0.)), across(&show(Some("bark"), 5., 0.)));
        assert!(bark > 3. && bark > 5. * plain, "{detail}: {plain} {bark}");
        // From 120 m the trunk is 6 pixels wide. A shift by half a pixel changes its light like that of plain wood.
        let middle = |finish, shift| mean(&column(&show(finish, 120., shift), 120., 0.)[SIZE * 9 / 20..SIZE * 11 / 20]);
        let [a, b] = [0., 0.09].map(|shift| middle(Some("bark"), shift) / middle(None, shift));
        assert!((a / b - 1.).abs() < 0.04, "{detail}: {a} {b}");
    }
}

#[test]
#[ignore = "needs a GPU"]
fn the_foot_is_dark_at_every_height_of_the_ground() {
    let foot = |ground: f32| {
        let image = draw(scene(DARK, Some("bark"), "stem", ground, json!({})), 12., ground + 1.9, 0., true).unwrap();
        let line = column(&image, 12., -0.2);
        // The picture shows 4.2 m, from just below the foot.
        (mean(&line[SIZE * 41 / 50..SIZE * 47 / 50]), mean(&line[SIZE / 10..SIZE * 6 / 10]))
    };
    let ((low, above), (raised, over)) = (foot(0.), foot(57.));
    assert!(low < 0.8 * above, "{low} {above}");
    assert!((low - raised).abs() < 2. && (above - over).abs() < 2., "{low} {raised}, {above} {over}");
}

#[test]
#[ignore = "needs a GPU"]
fn a_birch_is_white_with_dashes_above_a_dark_foot() {
    for detail in [false, true] {
        let [low, high] = [0.9, 7.].map(|h| draw(scene(WHITE, Some("bark"), "stem", 0., json!({})), 6., h, 0., detail).unwrap());
        let (foot, stem) = (column(&low, 6., -0.2), column(&high, 6., -0.2));
        assert!(mean(&stem) > 1.8 * mean(&foot[SIZE / 2..SIZE * 8 / 10]), "{} {}", mean(&stem), mean(&foot));
        assert!(spread(&stem) > 2., "{}", spread(&stem));
    }
}

#[test]
fn bark_takes_no_emitter() {
    let glow = json!({ "lighting": { "fixtures": {}, "emitters": { "wood": { "trigger": "night", "radiance": [1, 1, 1], "reach": 0 } } } });
    let error = draw(scene(DARK, Some("bark"), "stem", 0., glow), 6., 2., 0., false).unwrap_err();
    assert!(error.contains("bark material wood has an emitter"), "{error}");
}
