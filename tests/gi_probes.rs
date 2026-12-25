#![cfg(not(target_arch = "wasm32"))]
//! Those that draw images need a GPU: cargo test --test gi_probes -- --include-ignored
use map3d_engine::{content_hash, save_image, Frame, FrameDynamics, GiProbes, ImageOptions, RenderEffects, Scene};
use serde_json::{json, Value};

const SIZE: u32 = 200;

fn quad(id: &str, material: &str, v: [[f32; 3]; 4]) -> Value {
    json!({ "id": id, "material": material, "vertices": v, "indices": [0, 1, 2, 0, 2, 3] })
}

/// A floor, and on request a red wall that faces the sun and stands behind the camera.
fn scene(wall: Option<&str>) -> Scene {
    let mut meshes = vec![quad("floor", "grey", [[-60., -60., 0.], [60., -60., 0.], [60., 60., 0.], [-60., 60., 0.]])];
    if let Some(material) = wall {
        meshes.push(quad("wall", material, [[20., -8., 0.], [-20., -8., 0.], [-20., -8., 16.], [20., -8., 16.]]));
    }
    let lamps = json!({
        "format": 1, "id": "lamps", "version": "1", "models": {},
        "materials": { "glowing": { "color": [0.1, 0.1, 0.1], "roughness": 1, "metallic": 0 }, "clay": { "color": [0.9, 0.1, 0.1], "roughness": 1, "metallic": 0 } },
        "finishes": { "clay": "soil" },
        "lighting": { "fixtures": {}, "emitters": { "glowing": { "trigger": "night", "radiance": [4, 2, 0.8], "reach": 0 } } },
    }).to_string();
    serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "models": {},
        "packs": [{ "sha256": content_hash(&lamps), "text": lamps, "priority": 0 }],
        "materials": {
            "grey": { "color": [0.6, 0.6, 0.6], "roughness": 1, "metallic": 0 },
            "red": { "color": [0.9, 0.1, 0.1], "roughness": 1, "metallic": 0 },
        },
        "tiles": [{ "id": "a", "meshes": meshes, "instances": [] }],
    })).unwrap()
}

/// Looks down at the floor in front of the wall, which is not in view.
fn frame() -> Frame {
    serde_json::from_value(json!({
        "tick": 0, "seconds": 0, "actors": [],
        "camera": { "eye": [0, -3, 9], "target": [0, 0, 0], "up": [0, 0, 1],
            "fovY": 0.6, "near": 0.1, "far": 200, "focus": 9, "blur": 0 },
    })).unwrap()
}

fn dynamics(night: bool, probes: Value, lights: Value) -> FrameDynamics {
    serde_json::from_value(json!({
        "version": 1, "signals": {}, "lights": lights,
        "environment": { "sunAzimuth": 1.5708, "sunElevation": 0.6, "daylight": if night { 0 } else { 1 },
            "night": if night { 1 } else { 0 }, "wetness": 0, "rain": 0, "snow": 0 },
        "effects": { "giProbes": probes },
    })).unwrap()
}

fn draw(scene: Scene, dynamics: &FrameDynamics, indirect_light: bool) -> Vec<u8> {
    let mut png = Vec::new();
    save_image(scene, &frame(), Some(dynamics), ImageOptions { width: SIZE, height: SIZE, indirect_light }, &mut png).unwrap();
    let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    data
}

/// Mean colour of the image.
fn mean(image: &[u8]) -> [f32; 3] {
    let mut sum = [0.; 3];
    for pixel in image.chunks_exact(image.len() / (SIZE * SIZE) as usize) {
        for i in 0..3 { sum[i] += f32::from(pixel[i]); }
    }
    sum.map(|s| s / (SIZE * SIZE) as f32)
}

#[test]
fn a_switch_stands_for_the_defaults() {
    let read = |effects: Value| serde_json::from_value::<RenderEffects>(effects).unwrap().gi_probes
        .map(|p| [p.intensity, p.night_boost, p.radius]);
    assert!(RenderEffects::default().gi_probes.is_none());
    for off in [json!({}), json!({ "giProbes": false })] { assert_eq!(read(off), None); }
    for on in [json!(true), json!({})] { assert_eq!(read(json!({ "giProbes": on })), Some([1., 1., 48.])); }
    assert_eq!(read(json!({ "giProbes": { "radius": 96 } })), Some([1., 1., 96.]));
    // Written settings read back the same, and none leave no trace.
    let written = serde_json::to_value(RenderEffects { gi_probes: Some(GiProbes::default()), ..Default::default() }).unwrap();
    assert_eq!(written["giProbes"], json!({ "intensity": 1.0, "nightBoost": 1.0, "radius": 48.0 }));
    assert!(serde_json::to_value(RenderEffects::default()).unwrap().get("giProbes").is_none());
}

#[test]
#[ignore = "needs a GPU"]
fn a_sunlit_wall_outside_the_image_colours_the_floor() {
    for indirect in [false, true] {
        let [plain, off, lit] = [json!(false), json!({ "intensity": 0 }), json!(true)]
            .map(|probes| draw(scene(Some("red")), &dynamics(false, probes, json!([])), indirect));
        assert!(plain == off, "no intensity must not change the image");
        let redness = |image: &[u8]| { let [r, g, _] = mean(image); r - g };
        assert!(redness(&lit) > redness(&plain) + 4., "{:?} {:?}", mean(&plain), mean(&lit));
    }
}

#[test]
#[ignore = "needs a GPU"]
fn earth_sends_light_on_like_other_surfaces() {
    let [red, clay] = ["red", "clay"].map(|wall| mean(&draw(scene(Some(wall)), &dynamics(false, json!(true), json!([])), false)));
    for i in 0..3 { assert!((red[i] - clay[i]).abs() < 3., "{red:?} {clay:?}"); }
}

#[test]
#[ignore = "needs a GPU"]
fn an_open_floor_keeps_its_light() {
    let [plain, lit] = [false, true].map(|on| mean(&draw(scene(None), &dynamics(false, json!(on), json!([])), false)));
    for i in 0..3 { assert!((plain[i] - lit[i]).abs() < 4., "{plain:?} {lit:?}"); }
}

#[test]
#[ignore = "needs a GPU"]
fn glowing_walls_and_distant_lamps_light_the_night() {
    let glow = |boost: Option<f32>| {
        let probes = boost.map_or(json!(false), |b| json!({ "nightBoost": b }));
        mean(&draw(scene(Some("glowing")), &dynamics(true, probes, json!([])), false))
    };
    let (plain, none, one, more) = (glow(None), glow(Some(0.)), glow(Some(1.)), glow(Some(3.)));
    assert!(one[0] > plain[0] + 4. && one[0] > one[2] + 4., "{plain:?} {one:?}");
    assert!(none[0] < one[0] && one[0] < more[0], "{none:?} {one:?} {more:?}");
    // The lamp reaches the wall, and only light from the wall reaches the floor in view.
    let lamp = json!([{ "at": [0, -6.5, 12], "radiance": [8, 6, 4], "reach": 9 }]);
    let [dark, lit] = [false, true].map(|on| mean(&draw(scene(Some("grey")), &dynamics(true, json!(on), lamp.clone()), false)));
    assert!(lit[0] > dark[0] + 1., "{dark:?} {lit:?}");
}
