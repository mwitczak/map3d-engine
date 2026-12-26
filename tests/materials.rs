#![cfg(not(target_arch = "wasm32"))]
//! Contrast of all detailed finishes at three distances. Needs a GPU: cargo test --test materials -- --include-ignored
//! With MATERIAL_SHEETS set to a folder, the pictures and a table are saved there.
use map3d_engine::{content_hash, save_image, Frame, FrameDynamics, ImageOptions, Scene};
use serde_json::{json, Value};

/// Pixels along a patch, and the border of it that is not measured.
const PATCH: usize = 120;
const BORDER: usize = 8;
const COLUMNS: usize = 7;
/// Metres per pixel right in front of the camera, from a car at about 70 m and at about 500 m.
const SCALES: [(&str, f32); 3] = [("close", 0.012), ("driving", 0.047), ("far", 0.34)];

type Limits = [std::ops::RangeInclusive<f32>; 3];

/// Finishes with a usual colour and the contrast that they may have at each scale: the standard deviation of the grey
/// values of a picture over their mean, in percent, as it can be measured in a photo.
/// Real meadows have 7 to 10 % from a car on and never look like static.
fn materials() -> Vec<(&'static str, [f32; 3], Limits)> {
    let (green, earth, stone) = ([0.36, 0.42, 0.2], [0.42, 0.34, 0.26], [0.56, 0.55, 0.52]);
    vec![
        ("grass", [0.34, 0.43, 0.2], [5.0..=14., 4.0..=10., 3.0..=10.]),
        ("meadow", [0.42, 0.43, 0.24], [6.0..=15., 7.0..=10., 6.0..=10.]),
        ("lawn", [0.31, 0.44, 0.19], [3.0..=9., 2.0..=6., 1.5..=6.]),
        ("crops", green, [5.0..=13., 3.0..=9., 2.0..=8.]),
        ("wetland", [0.38, 0.38, 0.22], [6.0..=16., 6.0..=12., 4.0..=11.]),
        ("stubble", [0.68, 0.57, 0.36], [5.0..=13., 3.0..=9., 2.0..=8.]),
        ("forestFloor", [0.34, 0.26, 0.17], [6.0..=16., 4.0..=11., 3.0..=10.]),
        ("soil", earth, [6.0..=18., 5.0..=13., 3.0..=11.]),
        ("grain", [0.6, 0.55, 0.45], [3.0..=12., 3.0..=8., 2.0..=8.]),
        ("gravel", stone, [4.0..=14., 2.0..=7., 1.5..=7.]),
        ("dirt", [0.52, 0.44, 0.34], [4.0..=11., 3.0..=8., 2.0..=8.]),
        ("asphalt", [0.27, 0.28, 0.29], [4.0..=12., 2.0..=8., 1.5..=8.]),
        ("wornAsphalt", [0.36, 0.36, 0.36], [5.0..=13., 3.0..=9., 1.5..=8.]),
        ("cobblestone", stone, [6.0..=15., 4.0..=11., 1.0..=5.]),
        ("pavingBlocks", [0.58, 0.56, 0.54], [4.0..=11., 2.0..=7., 0.8..=5.]),
        ("paving", [0.62, 0.61, 0.58], [2.5..=11., 1.5..=9., 0.5..=5.]),
        ("concrete", [0.6, 0.6, 0.58], [2.0..=8., 1.5..=6., 0.5..=5.]),
        ("weatheredConcrete", [0.55, 0.55, 0.52], [3.0..=10., 3.0..=9., 1.5..=7.]),
        ("plaster", [0.82, 0.76, 0.62], [1.2..=8., 1.5..=7., 0.8..=6.]),
        ("weatheredPlaster", [0.68, 0.69, 0.7], [2.5..=10., 3.0..=9., 1.5..=7.]),
        ("brick", [0.56, 0.28, 0.2], [5.0..=16., 3.0..=12., 1.0..=6.]),
        ("weatheredBrick", [0.44, 0.25, 0.19], [6.0..=18., 4.0..=13., 1.5..=8.]),
        ("tiles", [0.68, 0.3, 0.22], [6.0..=20., 5.0..=15., 1.0..=8.]),
        ("standingSeam", [0.5, 0.54, 0.56], [2.0..=12., 2.0..=9., 0.3..=5.]),
        ("corrugated", [0.56, 0.58, 0.58], [2.5..=12., 1.0..=8., 0.5..=5.]),
        ("roofingFelt", [0.25, 0.25, 0.26], [3.0..=11., 2.5..=9., 1.5..=8.]),
        ("planks", [0.5, 0.36, 0.23], [5.0..=15., 3.0..=10., 0.5..=6.]),
    ]
}

/// Square patches side by side on level ground, each `side` metres wide.
fn scene(materials: &[(&str, [f32; 3], Limits)], side: f32) -> Scene {
    let name = |i: usize| format!("m{i}");
    let all = |f: &dyn Fn(usize) -> Value| (0..materials.len()).map(|i| (name(i), f(i))).collect::<serde_json::Map<_, _>>();
    let pack = json!({
        "format": 1, "id": "materials", "version": "1", "models": {},
        "finishes": all(&|i| json!(materials[i].0)),
        "materials": all(&|i| json!({ "color": materials[i].1, "roughness": 0.9, "metallic": 0 })),
    }).to_string();
    let meshes: Vec<_> = (0..materials.len()).map(|i| {
        let (x, y) = ((i % COLUMNS) as f32 * side, -((i / COLUMNS) as f32) * side);
        json!({ "id": name(i), "material": name(i), "indices": [0, 1, 2, 0, 2, 3],
            "vertices": [[x, y - side, 0], [x + side, y - side, 0], [x + side, y, 0], [x, y, 0]] })
    }).collect();
    serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "models": {}, "materials": {},
        "packs": [{ "sha256": content_hash(&pack), "text": pack, "priority": 0 }],
        "tiles": [{ "id": "a", "instances": [], "meshes": meshes }],
    })).unwrap()
}

/// The patches from straight above, so that a pixel covers `pixel` metres everywhere.
fn draw(name: &str, materials: &[(&str, [f32; 3], Limits)], pixel: f32) -> Vec<Vec<[f32; 3]>> {
    let (width, height) = (COLUMNS * PATCH, materials.len().div_ceil(COLUMNS) * PATCH);
    let (x, y) = (0.5 * width as f32 * pixel, -0.5 * height as f32 * pixel);
    let fov = 0.3f32;
    let high = 0.5 * height as f32 * pixel / (0.5 * fov).tan();
    let frame: Frame = serde_json::from_value(json!({
        "tick": 0, "seconds": 0, "actors": [],
        "camera": { "eye": [x, y, high], "target": [x, y, 0], "up": [0, 1, 0], "fovY": fov, "near": 0.1, "far": 3000, "focus": 9, "blur": 0 },
    })).unwrap();
    let dynamics: FrameDynamics = serde_json::from_value(json!({
        "version": 1, "signals": {}, "effects": { "relief": 0.5, "srgbInput": true, "surfaceDetail": true, "groundVariation": 0.5 },
        "environment": { "sunAzimuth": 1.2, "sunElevation": 0.7, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0 },
    })).unwrap();
    let mut png = Vec::new();
    let options = ImageOptions { width: width as u32, height: height as u32, indirect_light: false };
    save_image(scene(materials, PATCH as f32 * pixel), &frame, Some(&dynamics), options, &mut png).unwrap();
    if let Some(folder) = std::env::var_os("MATERIAL_SHEETS") { std::fs::write(std::path::Path::new(&folder).join(format!("{name}.png")), &png).unwrap(); }
    let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    (0..materials.len()).map(|i| {
        let (left, top) = (i % COLUMNS * PATCH, i / COLUMNS * PATCH);
        let inside = PATCH - 2 * BORDER;
        (0..inside * inside).map(|k| {
            let at = 4 * ((top + BORDER + k / inside) * width + left + BORDER + k % inside);
            [data[at], data[at + 1], data[at + 2]].map(f32::from)
        }).collect()
    }).collect()
}

fn grey([r, g, b]: [f32; 3]) -> f32 { 0.2126 * r + 0.7152 * g + 0.0722 * b }

/// Mean and standard deviation.
fn spread(values: &[f32]) -> (f32, f32) {
    let mean = values.iter().sum::<f32>() / values.len() as f32;
    (mean, (values.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / values.len() as f32).sqrt())
}

/// How much of the contrast lies between neighbours. Static has 1 or more, and smooth patches have next to none.
fn restless(values: &[f32]) -> f32 {
    let side = PATCH - 2 * BORDER;
    let steps: Vec<f32> = (0..side * (side - 1)).flat_map(|i| {
        let (x, y) = (i % (side - 1), i / (side - 1));
        [values[i + side] - values[i], values[y * side + x + 1] - values[y * side + x]]
    }).collect();
    spread(&steps).1 / (std::f32::consts::SQRT_2 * spread(values).1)
}

#[test]
#[ignore = "needs a GPU"]
fn every_finish_keeps_a_natural_contrast_at_each_distance() {
    let materials = materials();
    let mut table = String::from("| Finish | Close, 1.2 cm | Driving, 4.7 cm | 500 m, 34 cm |\n|---|---:|---:|---:|\n");
    let drawn = std::thread::scope(|s| SCALES.map(|(name, pixel)| { let m = &materials; s.spawn(move || draw(name, m, pixel)) }).map(|t| t.join().unwrap()));
    let mut wrong = Vec::new();
    for (i, (finish, _, limits)) in materials.iter().enumerate() {
        let shares: [f32; 3] = std::array::from_fn(|k| {
            let values: Vec<f32> = drawn[k][i].iter().map(|p| grey(*p)).collect();
            let (mean, deviation) = spread(&values);
            // From a car on, plants show patches and tufts and not single bright pixels.
            let plants = matches!(*finish, "grass" | "meadow" | "lawn" | "crops" | "wetland");
            if plants && k > 0 && restless(&values) > 0.75 { wrong.push(format!("{finish} {}: static {}", SCALES[k].0, restless(&values))); }
            100. * deviation / mean
        });
        for (k, share) in shares.iter().enumerate() {
            if !limits[k].contains(share) { wrong.push(format!("{finish} {}: {share:.1} % outside {:?}", SCALES[k].0, limits[k])); }
        }
        table += &format!("| `{finish}` | {:.1} % | {:.1} % | {:.1} % |\n", shares[0], shares[1], shares[2]);
    }
    if let Some(folder) = std::env::var_os("MATERIAL_SHEETS") { std::fs::write(std::path::Path::new(&folder).join("contrast.md"), &table).unwrap(); }
    assert!(wrong.is_empty(), "{}\n{table}", wrong.join("\n"));
}

#[test]
#[ignore = "needs a GPU"]
fn no_two_finishes_look_the_same() {
    // All in one colour, so that only their patterns differ.
    let grey_ones: Vec<_> = materials().into_iter().map(|(finish, _, limits)| (finish, [0.5; 3], limits)).collect();
    let drawn = draw("grey", &grey_ones, SCALES[0].1);
    // Mean colour, contrast and how contrast spreads over sizes.
    let looks: Vec<Vec<f32>> = drawn.iter().map(|p| {
        let values: Vec<f32> = p.iter().map(|p| grey(*p)).collect();
        let tint = |a: usize, b: usize| spread(&p.iter().map(|p| p[a] - p[b]).collect::<Vec<_>>()).1;
        vec![0.3 * spread(&values).1, 12. * restless(&values), tint(0, 1), tint(1, 2), 0.2 * spread(&values).0]
    }).collect();
    for i in 0..looks.len() { for j in 0..i {
        let apart = looks[i].iter().zip(&looks[j]).map(|(a, b)| (a - b).powi(2)).sum::<f32>().sqrt();
        assert!(apart > 0.25, "{} and {}: {apart}", grey_ones[i].0, grey_ones[j].0);
    } }
}

/// Level ground of 6 m from straight above, given as the meshes, models and instances of a tile.
fn ground(finishes: Value, more: Value, tile: Value) -> Vec<f32> {
    let color = |c: [f32; 3]| json!({ "color": c, "roughness": 0.9, "metallic": 0 });
    let mut pack = json!({ "format": 1, "id": "ground", "version": "1", "models": {}, "finishes": finishes,
        "materials": { "a": color([0.5, 0.5, 0.4]), "b": color([0.4, 0.5, 0.5]), "pane": color([0.2, 0.2, 0.3]) } });
    pack.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    let pack = pack.to_string();
    let mut tile = tile;
    tile["id"] = json!("t");
    let scene: Scene = serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "models": {}, "materials": {},
        "packs": [{ "sha256": content_hash(&pack), "text": pack, "priority": 0 }], "tiles": [tile],
    })).unwrap();
    let frame: Frame = serde_json::from_value(json!({
        "tick": 0, "seconds": 0, "actors": [],
        "camera": { "eye": [0, 0, 20], "target": [0, 0, 0], "up": [0, 1, 0], "fovY": 0.2, "near": 0.1, "far": 100, "focus": 9, "blur": 0 },
    })).unwrap();
    let dynamics: FrameDynamics = serde_json::from_value(json!({
        "version": 1, "signals": {}, "effects": { "relief": 0.5, "srgbInput": true, "surfaceDetail": true, "groundVariation": 0.5 },
        "environment": { "sunAzimuth": 1.2, "sunElevation": 0.7, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0 },
    })).unwrap();
    let mut png = Vec::new();
    save_image(scene, &frame, Some(&dynamics), ImageOptions { width: 160, height: 160, indirect_light: false }, &mut png).unwrap();
    let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    data.chunks_exact(4).map(|p| grey([p[0], p[1], p[2]].map(f32::from))).collect()
}

fn floor(material: &str, more: Value) -> Value {
    let mut mesh = json!({ "id": "floor", "material": material, "indices": [0, 1, 2, 0, 2, 3], "vertices": [[-3, -3, 0], [3, -3, 0], [3, 3, 0], [-3, 3, 0]] });
    mesh.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
    json!({ "instances": [], "meshes": [mesh] })
}

fn apart(a: &[f32], b: &[f32]) -> f32 { a.iter().zip(b).map(|(a, b)| (a - b).abs()).sum::<f32>() / a.len() as f32 }

#[test]
#[ignore = "needs a GPU"]
fn a_finish_looks_the_same_on_meshes_blends_walls_and_models() {
    for (finish, other) in [("gravel", "grass"), ("soil", "lawn"), ("planks", "wornAsphalt"), ("weatheredPlaster", "soil")] {
        let kinds = json!({ "a": finish, "b": other });
        let plain = ground(kinds.clone(), json!({}), floor("a", json!({})));
        assert!(apart(&plain, &ground(json!({ "a": other }), json!({}), floor("a", json!({})))) > 2., "{finish} {other}");
        // Fully covered by it, and nearly free of the other one.
        let blend = |from: &str, to: &str, weight: f32| ground(kinds.clone(), json!({}), floor(from, json!({ "blend": { "material": to, "weights": vec![weight; 4] } })));
        assert!(apart(&plain, &blend("b", "a", 1.)) < 0.6, "{finish}: {}", apart(&plain, &blend("b", "a", 1.)));
        assert!(apart(&plain, &blend("a", "b", 0.004)) < 0.9, "{finish}: {}", apart(&plain, &blend("a", "b", 0.004)));
        let creased = ground(kinds.clone(), json!({}), floor("a", json!({ "creases": vec![[99; 4]; 4] })));
        assert!(apart(&plain, &creased) < 0.6, "{finish}: {}", apart(&plain, &creased));
        let slab = json!({ "models": { "slab": { "parts": [{ "shape": "box", "material": "a", "center": [0, 0, -0.5], "size": [8, 8, 1], "yaw": 0, "tilt": 0, "repeat": 1, "taper": 1 }] } } });
        let model = ground(kinds.clone(), slab, json!({ "meshes": [], "instances": [{ "id": "s", "model": "slab", "at": [0, 0, 0], "yaw": 0, "scale": [1, 1, 1], "variation": 0 }] }));
        assert!(apart(&plain, &model) < 0.6, "{finish}: {}", apart(&plain, &model));
    }
}

#[test]
#[ignore = "needs a GPU"]
fn rows_turn_on_plain_ground_and_on_both_sides_of_a_blend() {
    // How much rougher the picture is upwards than sideways.
    let lie = |image: &[f32]| {
        let steps = |next: usize| (0..image.len() - next).filter(|i| next > 1 || i % 160 < 159).map(|i| (image[i] - image[i + next]).powi(2)).sum::<f32>();
        steps(160) / steps(1)
    };
    let kinds = json!({ "a": "crops", "b": "crops" });
    let turned = |a: f32, b: f32, tile: Value| ground(kinds.clone(), json!({ "rows": { "a": a, "b": b } }), tile);
    let level = turned(0., 0., floor("a", json!({})));
    let upright = turned(90., 0., floor("a", json!({})));
    // The sun shades rows more from one side, so only the two pictures together tell.
    assert!(lie(&level) > 2. * lie(&upright), "{} {}", lie(&level), lie(&upright));
    // The other way round, and to the nearest step.
    assert_eq!(upright, turned(-90., 0., floor("a", json!({}))));
    assert_eq!(upright, turned(95., 0., floor("a", json!({}))));
    let other = turned(0., 90., floor("b", json!({})));
    let under = turned(0., 90., floor("a", json!({ "blend": { "material": "b", "weights": [1, 1, 1, 1] } })));
    let over = turned(90., 0., floor("a", json!({ "blend": { "material": "b", "weights": [0.004, 0.004, 0.004, 0.004] } })));
    assert!(apart(&other, &under) < 0.6 && apart(&upright, &over) < 0.9, "{} {}", apart(&other, &under), apart(&upright, &over));
}
