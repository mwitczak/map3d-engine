#![cfg(not(target_arch = "wasm32"))]
//! Leaves and twigs on cards. Needs a GPU: cargo test --test foliage -- --include-ignored
use map3d_engine::{content_hash, save_image, Frame, FrameDynamics, ImageOptions, Scene};
use serde_json::{json, Value};

const SIZE: u32 = 320;
type Image = Vec<[f32; 3]>;

fn card(center: [f32; 3], yaw: f32) -> Value {
    json!({ "shape": "card", "material": "leaf", "center": center, "size": [3, 3, 1], "yaw": yaw, "tilt": -1.5707964, "repeat": 1, "taper": 1 })
}

/// One plant at the origin, and on request a wall far behind it.
fn scene(parts: &[Value], wall: bool) -> Scene {
    let pack = json!({
        "format": 1, "id": "plants", "version": "1", "models": { "plant": { "parts": parts } },
        "materials": {
            "leaf": { "color": [0.2, 0.5, 0.1], "roughness": 0.9, "metallic": 0 },
            "wall": { "color": [0.5, 0.5, 0.5], "roughness": 0.9, "metallic": 0 } },
        "cards": { "leaf": { "shape": "spray", "accent": [0.02, 0.02, 0.02],
            "bare": { "spring": 0, "summer": 0, "autumn": 0.5, "winter": 1 } } },
    }).to_string();
    let walls = if wall { json!([{ "id": "wall", "material": "wall", "indices": [0, 1, 2, 0, 2, 3],
        "vertices": [[30, -40, -20], [30, 40, -20], [30, 40, 60], [30, -40, 60]] }]) } else { json!([]) };
    serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "models": {}, "materials": {},
        "packs": [{ "sha256": content_hash(&pack), "text": pack, "priority": 0 }],
        "tiles": [{ "id": "a", "meshes": walls, "instances": [
            { "id": "one", "model": "plant", "at": [0, 0, 0], "yaw": 0, "scale": [1, 1, 1], "variation": 0 }] }],
    })).unwrap()
}

/// The plant from 14 m or another distance, looking along X with one sample per pixel. The sun stands behind it.
fn draw(parts: &[Value], wall: bool, season: &str, effects: Value) -> Image { draw_from(14., parts, wall, season, effects) }

fn draw_from(away: f32, parts: &[Value], wall: bool, season: &str, effects: Value) -> Image { draw_under([1.5707964, 0.3], away, parts, wall, season, effects) }

fn draw_under(sun: [f32; 2], away: f32, parts: &[Value], wall: bool, season: &str, effects: Value) -> Image {
    draw_at([0., 0.], [[-away, 0., 2.], [0., 0., 2.]], sun, parts, wall, season, effects)
}

/// `[seconds, wind]` and `[eye, target]` of the camera.
fn draw_at([seconds, wind]: [f32; 2], [eye, target]: [[f32; 3]; 2], [azimuth, elevation]: [f32; 2], parts: &[Value], wall: bool, season: &str, effects: Value) -> Image {
    let frame: Frame = serde_json::from_value(json!({
        "tick": 0, "seconds": seconds, "actors": [],
        "camera": { "eye": eye, "target": target, "up": [0, 0, 1], "fovY": 0.5, "near": 0.1, "far": 2000, "focus": 14, "blur": 0 },
    })).unwrap();
    let mut seasons = json!({ "spring": 0, "summer": 0, "autumn": 0, "winter": 0 });
    seasons[season] = json!(1);
    let mut all = json!({ "srgbInput": true, "crownShading": 1, "shadowRange": 80 });
    all.as_object_mut().unwrap().extend(effects.as_object().unwrap().clone());
    let dynamics: FrameDynamics = serde_json::from_value(json!({
        "version": 1, "signals": {}, "effects": all,
        "environment": { "sunAzimuth": azimuth, "sunElevation": elevation, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0, "seasons": seasons,
            "atmosphere": { "fog": 0, "wind": wind, "sunScale": 1, "snowCover": 0 } },
    })).unwrap();
    let mut png = Vec::new();
    save_image(scene(parts, wall), &frame, Some(&dynamics), ImageOptions { width: SIZE, height: SIZE, indirect_light: false }, &mut png).unwrap();
    let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    data.chunks_exact(4).map(|p| [p[0], p[1], p[2]].map(f32::from)).collect()
}

fn is_leaf([r, g, b]: [f32; 3]) -> bool { g > 1.25 * r && g > 1.25 * b }

fn leaves(image: &Image) -> Vec<bool> { image.iter().map(|p| is_leaf(*p)).collect() }

fn share(mask: impl IntoIterator<Item = bool>) -> f32 { mask.into_iter().filter(|m| *m).count() as f32 / (SIZE * SIZE) as f32 }

#[test]
#[ignore = "needs a GPU"]
fn two_sprays_of_a_plant_have_different_leaves() {
    // The same card twice. The second picture shows the other one at the same place.
    let [a, b] = [1.7, -1.7].map(|y| leaves(&draw(&[card([0., y, 2.], 0.)], false, "summer", json!({}))));
    let mirrored: Vec<_> = b.chunks_exact(SIZE as usize).flat_map(|row| {
        let shift = (3.4 * SIZE as f32 / (2. * 14. * 0.25f32.tan())).round() as usize;
        (0..SIZE as usize).map(move |x| row[(x + SIZE as usize - shift) % SIZE as usize])
    }).collect();
    let [same, other] = [&mirrored, &b].map(|m| share(a.iter().zip(m).map(|(a, b)| a != b)) / share(a.iter().copied()));
    assert!(share(a.iter().copied()) > 0.03);
    assert!(same.min(other) > 0.3, "{same} {other}");
}

#[test]
#[ignore = "needs a GPU"]
fn a_bare_spray_shows_thin_wood_and_no_leaves() {
    let spray = [card([0., 0.01, 2.], 0.)];
    let show = |season| draw(&spray, false, season, json!({}));
    let empty = draw(&[card([0., 0., 500.], 0.)], false, "summer", json!({}));
    let wood = |image: &Image| share(image.iter().zip(&empty).map(|(a, b)| !is_leaf(*a) && a[1] < 0.75 * b[1]));
    let [summer, autumn, winter] = ["summer", "autumn", "winter"].map(show);
    let [full, half, none] = [&summer, &autumn, &winter].map(|i| share(leaves(i)));
    assert!(full > 1.3 * half && half > 0.01 && none < 0.001, "{full} {half} {none}");
    let bare = wood(&winter);
    assert!(bare > 0.005 && bare < 0.05, "{bare}");
    // Straight lines from a stem: every row through the middle of the spray crosses several twigs.
    let dark = |x: usize, y: usize| { let i = y * SIZE as usize + x; winter[i][1] < 0.75 * empty[i][1] };
    for y in [150, 160, 170] {
        let edges = (1..SIZE as usize).filter(|&x| dark(x, y) && !dark(x - 1, y)).count();
        assert!(edges >= 3, "row {y}: {edges}");
    }
}

#[test]
#[ignore = "needs a GPU"]
fn leaves_glow_before_the_sun_but_not_before_a_wall() {
    let crown: Vec<_> = (0..12).map(|i| card([1.2, 0., 1. + 0.2 * i as f32], 2.4 * i as f32)).collect();
    let light = |wall| {
        let image = draw(&crown, wall, "summer", json!({}));
        let green: Vec<_> = image.into_iter().filter(|p| is_leaf(*p)).collect();
        assert!(green.len() > 3000, "{}", green.len());
        green.iter().map(|p| p[1]).sum::<f32>() / green.len() as f32
    };
    let [open, shaded] = [false, true].map(light);
    assert!(open > 1.5 * shaded, "{open} {shaded}");
}

#[test]
#[ignore = "needs a GPU"]
fn surface_detail_makes_a_near_spray_denser() {
    let [off, on] = [false, true].map(|on| leaves(&draw(&[card([0., 0.01, 2.], 0.)], false, "summer", json!({ "surfaceDetail": on }))));
    let [before, after] = [&off, &on].map(|m| share(m.iter().copied()));
    assert!(after > 1.1 * before, "{before} {after}");
}

#[test]
#[ignore = "needs a GPU"]
fn far_sprays_keep_their_wood_and_lose_their_leaves_bit_by_bit() {
    // Many plants of one kind, since a single one covers only a few pixels.
    let sprays: Vec<_> = (0..40).map(|i| card([0., 4. * (i % 8) as f32 - 14., 4. * (i / 8) as f32 - 6.], 0.)).collect();
    // One card is 20 and 8 pixels wide.
    for away in [94., 235.] {
        let empty = draw_from(away, &[card([0., 0., 900.], 0.)], false, "summer", json!({}));
        let changed = |season| share(draw_from(away, &sprays, false, season, json!({})).iter().zip(&empty).map(|(a, b)| a[1] < 0.75 * b[1]));
        let green = |season| share(leaves(&draw_from(away, &sprays, false, season, json!({}))));
        let area = 40. * (SIZE as f32 * 3. / (2. * away * 0.25f32.tan())).powi(2) / (SIZE * SIZE) as f32;
        let wood = changed("winter") / area;
        assert!(wood > 0.05 && wood < 0.6, "wood at {away} m: {wood}");
        let [full, half] = ["summer", "autumn"].map(|s| green(s) / area);
        assert!(full > 0.2 && half > 0.1 * full && half < 0.9 * full, "leaves at {away} m: {full} {half}");
    }
}

#[test]
#[ignore = "needs a GPU"]
fn a_crown_has_bright_edges_and_a_dark_underside_but_bare_trees_keep_their_light() {
    let crown: Vec<Value> = (0..70).map(|i| {
        let (up, turn) = (1. - 2. * (i as f32 + 0.5) / 70., i as f32 * 2.4);
        let out = if i % 4 == 0 { 0.7 } else { 1.9 };
        json!({ "shape": "card", "material": "leaf", "center": [(1. - up * up).sqrt() * out, 0, 3. + up * out], "size": [1.6, 1.6, 1],
            "yaw": turn, "tilt": -1.2 * up, "repeat": 1, "taper": 1 })
    }).collect();
    // The sun stands high behind the camera.
    let show = |season, shading: f32| {
        let look = |parts: &[Value], effects| draw_under([4.712389, 0.9], 14., parts, false, season, effects);
        let image = look(&crown, json!({ "crownShading": shading, "shadowRange": 40 }));
        let empty = look(&[card([0., 0., 500.], 0.)], json!({}));
        let plant: Vec<(usize, f32)> = image.iter().zip(&empty).enumerate().filter(|(_, (a, b))| (a[1] - b[1]).abs() > 12.).map(|(i, (a, _))| (i / SIZE as usize, a[1])).collect();
        let (top, bottom) = (plant[0].0, plant[plant.len() - 1].0);
        let band = |from: f32, to: f32| {
            let rows = top as f32 + from * (bottom - top) as f32..top as f32 + to * (bottom - top) as f32;
            let all: Vec<f32> = plant.iter().filter(|(y, _)| rows.contains(&(*y as f32))).map(|(_, v)| *v).collect();
            all.iter().sum::<f32>() / all.len() as f32
        };
        [band(0., 0.25), band(0.7, 1.)]
    };
    let [[top, under], [plain_top, plain_under]] = [1., 0.].map(|shading| show("summer", shading));
    assert!(top > 1.25 * under && top / under > 1.1 * plain_top / plain_under, "{top} {under} {plain_top} {plain_under}");
    assert!(under > 8., "{under}");
    let [[bare, low], [plain, plain_low]] = [1., 0.].map(|shading| show("winter", shading));
    assert!(bare > 0.75 * plain && low > 0.65 * plain_low, "{bare} {low} {plain} {plain_low}");
}

#[test]
#[ignore = "needs a GPU"]
fn wind_swings_the_outer_end_of_a_spray_and_never_its_twig_or_the_trunk() {
    // An upright spray of 3 m on top of a trunk. Its twig starts at 7.5 m, and wind blows along the image.
    let spray = card([0., 0., 9.], 1.5707964);
    let trunk = json!({ "shape": "stem", "material": "wall", "center": [0, 0, 3.7], "size": [0.4, 0.4, 7.4], "yaw": 0, "tilt": 0, "repeat": 1, "taper": 1, "sides": 8 });
    let parts = [spray, trunk];
    let look = |season: &str, wind: f32, seconds: f32| draw_at([seconds, wind], [[0., -14., 8.], [0., 0., 8.]], [0.5, 0.6], &parts, false, season, json!({}));
    let moved = |a: &Image, b: &Image, from: f32, to: f32| {
        let row = |z: f32| ((0.5 - (z - 8.) / (28. * 0.25f32.tan())) * SIZE as f32) as usize * SIZE as usize;
        share(a[row(to)..row(from)].iter().zip(&b[row(to)..row(from)]).map(|(a, b)| a.iter().zip(b).any(|(a, b)| (a - b).abs() > 12.))) / (to - from)
    };
    assert_eq!(look("summer", 0., 2.), look("summer", 0., 9.));
    assert_eq!(look("summer", 0.9, 9.), look("summer", 0.9, 9.));
    let [a, b] = [2., 9.].map(|t| look("summer", 0.9, t));
    let [trunk, inner, outer] = [[4.8, 7.4], [7.5, 8.2], [9.4, 10.2]].map(|[from, to]| moved(&a, &b, from, to));
    assert!(trunk == 0. && outer > 0.01 && inner < 0.5 * outer, "{trunk} {inner} {outer}");
    let calm = look("summer", 0., 9.);
    let [breeze, storm] = [0.1, 1.].map(|wind| moved(&look("summer", wind, 9.), &calm, 7.5, 10.5));
    assert!(breeze < 0.8 * storm, "{breeze} {storm}");
}
