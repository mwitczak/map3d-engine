#![cfg(not(target_arch = "wasm32"))]
//! Shade and light between buildings. These draw images and need a GPU: cargo test --test wall_light -- --include-ignored
use map3d_engine::{content_hash, save_image, Frame, FrameDynamics, ImageOptions, Scene};
use serde_json::{json, Value};

const SIZE: usize = 256;
/// Every colour channel of an image as light, up to a factor.
type Image = Vec<[f32; 3]>;

/// A closed box on the ground, without its floor.
fn block(id: &str, material: &str, [x0, y0, x1, y1]: [f32; 4], h: f32) -> Value {
    let v = [[x0, y0, 0.], [x1, y0, 0.], [x1, y1, 0.], [x0, y1, 0.], [x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h]];
    let sides = [[4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
    let indices: Vec<u32> = sides.iter().flat_map(|&[a, b, c, d]| [a, b, c, a, c, d]).collect();
    json!({ "id": id, "material": material, "vertices": v, "indices": indices })
}

fn floor(half: f32) -> Value {
    json!({ "id": "floor", "material": "grey", "vertices": [[-half, -half, 0.], [half, -half, 0.], [half, half, 0.], [-half, half, 0.]], "indices": [0, 1, 2, 0, 2, 3] })
}

/// A tile with the light that the city package made for it. The buildings are those of tests/light.mjs.
fn tile(name: &str, meshes: Value) -> Value {
    let lights: Value = serde_json::from_str(include_str!("../fixtures/light.json")).unwrap();
    json!({ "id": name, "meshes": meshes, "instances": [], "light": lights[name] })
}

/// A courtyard of 10 metres between walls of 12, on open ground.
fn courtyard() -> Value {
    tile("yard", json!([floor(80.), block("w", "white", [-12.5, -12.5, -5., 12.5], 12.), block("e", "white", [5., -12.5, 12.5, 12.5], 12.),
        block("s", "white", [-5., -12.5, 5., -5.], 12.), block("n", "white", [-5., 5., 5., 12.5], 12.)]))
}

fn scene(tile: Value) -> Scene {
    let material = |color: [f32; 3]| json!({ "color": color, "roughness": 1, "metallic": 0 });
    let pack = json!({
        "format": 1, "id": "town", "version": "1", "models": {}, "finishes": {},
        "materials": { "grey": material([0.5, 0.5, 0.5]), "white": material([0.8, 0.8, 0.8]), "red": material([0.9, 0.15, 0.1]) },
    }).to_string();
    serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "models": {}, "materials": {},
        "packs": [{ "sha256": content_hash(&pack), "text": pack, "priority": 0 }],
        "tiles": [tile],
    })).unwrap()
}

/// Looks down on the ground from 200 metres, with north at the top.
fn above(tile: Value, [x, y]: [f32; 2], effects: Value, more: Value) -> Image {
    let frame: Frame = serde_json::from_value(json!({
        "tick": 0, "seconds": 0, "actors": [],
        "camera": { "eye": [x, y, 200], "target": [x, y, 0], "up": [0, 1, 0], "fovY": 0.2, "near": 1, "far": 2000, "focus": 200, "blur": 0 },
    })).unwrap();
    let mut all = json!({ "srgbInput": true, "tilt": 0 });
    all.as_object_mut().unwrap().extend(effects.as_object().unwrap().clone());
    let mut dynamics = json!({ "version": 1, "signals": {}, "effects": all,
        "environment": { "sunAzimuth": 3.9, "sunElevation": 0.9, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0 } });
    dynamics.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    let dynamics: FrameDynamics = serde_json::from_value(dynamics).unwrap();
    let mut png = Vec::new();
    save_image(scene(tile), &frame, Some(&dynamics), ImageOptions { width: SIZE as u32, height: SIZE as u32, indirect_light: false }, &mut png).unwrap();
    let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    data.chunks_exact(4).map(|p| std::array::from_fn(|i| (f32::from(p[i]) / 255.).powf(2.2))).collect()
}

/// The mean of a square of three metres on the ground, seen from above `middle`.
fn at(image: &Image, middle: [f32; 2], place: [f32; 2]) -> [f32; 3] {
    let scale = SIZE as f32 / (400. * 0.1f32.tan());
    let [x, y] = [place[0] - middle[0], middle[1] - place[1]].map(|v| (SIZE as f32 / 2. + v * scale) as usize);
    let half = (1.5 * scale) as usize;
    let mut sum = [0.; 3];
    for row in y - half..y + half { for p in &image[row * SIZE + x - half..row * SIZE + x + half] { for i in 0..3 { sum[i] += p[i]; } } }
    sum.map(|v| v / (4 * half * half) as f32)
}

/// Views beside the buildings show whether the light lies the right way round.
const OFF: [f32; 2] = [5., -8.];

const NIGHT: fn() -> Value = || json!({
    "environment": { "sunAzimuth": 3.9, "sunElevation": -0.5, "daylight": 0, "night": 1, "wetness": 0, "rain": 0, "snow": 0 },
    "lights": [{ "at": [0, 0, 5], "radiance": [3, 2, 1], "reach": 14 }],
});

#[test]
#[ignore = "needs a GPU"]
fn a_courtyard_gets_dark_and_open_ground_does_not() {
    let look = |shelter| above(courtyard(), OFF, json!({ "wallShelter": shelter }), json!({}));
    let (plain, sheltered) = (look(0.), look(1.));
    // The north-eastern part of the yard lies in the sun, so this looks at the shade in the south-west.
    let ratio = |place| at(&sheltered, OFF, place)[1] / at(&plain, OFF, place)[1];
    let yard = ratio([-2.5, -2.5]);
    assert!((0.15..0.75).contains(&yard), "yard {yard}");
    // Less sky than on an open field, more than between the walls.
    assert!(ratio([-9., 0.]) > 0.97, "roof {}", ratio([-9., 0.]));
    assert!(ratio([-19., -19.]) > 0.9, "field {}", ratio([-19., -19.]));
    // The tile says nothing about places further away, so nothing changes there.
    assert_eq!(at(&sheltered, OFF, [-24., -24.]), at(&plain, OFF, [-24., -24.]));
    let half = look(0.5);
    let middle = at(&half, OFF, [-2.5, -2.5])[1] / at(&plain, OFF, [-2.5, -2.5])[1];
    assert!(yard + 0.05 < middle && middle < 0.98, "half {middle}, all {yard}");
}

#[test]
#[ignore = "needs a GPU"]
fn a_lane_far_from_the_camera_gets_dark_too() {
    let lane = || tile("lane", json!([floor(600.), block("a", "white", [270., -20., 295., 20.], 15.), block("b", "white", [305., -20., 330., 20.], 15.)]));
    let look = |shelter| {
        let frame: Frame = serde_json::from_value(json!({
            "tick": 0, "seconds": 0, "actors": [],
            "camera": { "eye": [300, -400, 200], "target": [300, 0, 0], "up": [0, 0, 1], "fovY": 0.06, "near": 1, "far": 2000, "focus": 440, "blur": 0 },
        })).unwrap();
        let dynamics: FrameDynamics = serde_json::from_value(json!({ "version": 1, "signals": {}, "effects": { "srgbInput": true, "tilt": 0, "wallShelter": shelter },
            "environment": { "sunAzimuth": 3.9, "sunElevation": 0.6, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0, "atmosphere": { "fog": 0, "wind": 0, "sunScale": 0, "snowCover": 0 } } })).unwrap();
        let mut png = Vec::new();
        save_image(scene(lane()), &frame, Some(&dynamics), ImageOptions { width: 64, height: 64, indirect_light: false }, &mut png).unwrap();
        let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
        let mut data = vec![0; reader.output_buffer_size()];
        reader.next_frame(&mut data).unwrap();
        (f32::from(data[4 * (32 * 64 + 32) + 1]) / 255.).powf(2.2)
    };
    let (plain, sheltered) = (look(0.), look(1.));
    let ratio = sheltered / plain;
    assert!((0.2..0.85).contains(&ratio), "{plain} {sheltered}");
}

#[test]
#[ignore = "needs a GPU"]
fn a_sunlit_wall_colours_the_ground_in_front_of_it() {
    // The sun stands in the south-west, or wherever the shadow is not. Both sides of the wall tell which.
    let wall = || tile("wall", json!([floor(200.), block("wall", "red", [-110., -1.25, -90., 1.25], 12.)]));
    let look = |bounce| above(wall(), [-100., 0.], json!({ "wallBounce": bounce }), json!({}));
    let (plain, lit) = (look(0.), look(1.));
    let sides = [[-100., 4.], [-100., -4.]];
    let shine = sides.map(|p| at(&plain, [-100., 0.], p)[1]);
    let (sunny, shady) = if shine[0] > shine[1] { (sides[0], sides[1]) } else { (sides[1], sides[0]) };
    let gain = |place: [f32; 2]| { let (a, b) = (at(&plain, [-100., 0.], place), at(&lit, [-100., 0.], place)); [b[0] - a[0], b[2] - a[2]] };
    let [red, blue] = gain(sunny);
    assert!(red > 0.004 && red > 1.5 * blue, "{red} {blue}");
    assert!(gain(shady)[0] < 0.4 * red, "{:?}", gain(shady));
    assert!(gain([-100., 18.]).into_iter().chain(gain([-100., -18.])).all(|v| v < 0.6 * red), "{red}");
    // Nothing gets much brighter than before, so highlights stay.
    assert!(at(&lit, [-100., 0.], sunny)[0] < 1.25 * at(&plain, [-100., 0.], sunny)[0]);
}

#[test]
#[ignore = "needs a GPU"]
fn nights_stay_dark_and_lamps_keep_their_light() {
    let look = |effects| above(courtyard(), [0., 0.], effects, NIGHT());
    let (plain, all) = (look(json!({})), look(json!({ "wallShelter": 1, "wallBounce": 1 })));
    assert!(plain.iter().zip(&all).all(|(a, b)| (0..3).all(|i| b[i] <= a[i] + 0.006)), "something got brighter");
    let (before, after) = (at(&plain, [0., 0.], [0., 0.]), at(&all, [0., 0.], [0., 0.]));
    assert!(after[0] > 0.8 * before[0], "{before:?} {after:?}");
    // The even light is blue, so the lamp looks warmer.
    assert!(after[0] / after[2] >= before[0] / before[2], "{before:?} {after:?}");
}

#[test]
#[ignore = "needs a GPU"]
fn zero_leaves_no_trace() {
    let look = |effects| above(courtyard(), [0., 0.], effects, json!({}));
    let plain = look(json!({}));
    assert!(plain == look(json!({ "wallShelter": 0, "wallBounce": 0 })));
    // With light probes, which know the same walls, the yard must not get dark twice.
    let probes = look(json!({ "giProbes": true }));
    let both = look(json!({ "giProbes": true, "wallShelter": 1, "wallBounce": 1 }));
    let [a, b] = [&probes, &both].map(|i| at(i, [0., 0.], [-2.5, -2.5])[1]);
    assert!((a / b - 1.).abs() < 0.03, "{a} {b}");
}
