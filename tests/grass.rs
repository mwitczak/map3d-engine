#![cfg(not(target_arch = "wasm32"))]
//! Blades of grass near the camera. Needs a GPU: cargo test --test grass -- --include-ignored
use map3d_engine::{content_hash, save_image, Frame, FrameDynamics, ImageOptions, Scene};
use serde_json::{json, Value};

const SIZE: u32 = 256;
type Image = Vec<[f32; 3]>;

/// Ground that rises by `slope` metres per metre along Y, with `patches` times `patches` of grass on it around the origin.
struct Meadow { patches: i32, slope: f32, tilted: bool, wall: bool, ground: &'static str }
const FLAT: Meadow = Meadow { patches: 8, slope: 0., tilted: false, wall: false, ground: "verge" };
const EMPTY: Meadow = Meadow { patches: 0, ..FLAT };

fn scene(meadow: &Meadow) -> Scene {
    let blades: Vec<Value> = (0..150).map(|i| {
        let (out, turn) = (0.6 * ((i as f32 + 0.5) / 150.).sqrt(), i as f32 * 2.4);
        let (c, s) = (turn.cos(), turn.sin());
        json!({ "shape": "blade", "material": "verge", "center": [out * c * c + out * s * s, 0, -0.02], "size": [0.08, 0.02, 0.3],
            "yaw": turn, "tilt": 0, "repeat": 1, "taper": if i % 2 == 0 { 0. } else { 0.8 } })
    }).collect();
    let pack = json!({
        "format": 1, "id": "meadow", "version": "1", "finishes": { "verge": "grass" }, "weather": { "wet": [], "snow": ["verge", "bare"] },
        "materials": {
            "verge": { "color": [0.35, 0.46, 0.22], "roughness": 0.9, "metallic": 0 },
            "bare": { "color": [0.35, 0.46, 0.22], "roughness": 0.9, "metallic": 0 },
            "wall": { "color": [0.5, 0.5, 0.5], "roughness": 0.9, "metallic": 0 } },
        "models": { "turf": { "reach": 30, "parts": blades } },
    }).to_string();
    let rise = |x: f32, y: f32| [x, y, y * meadow.slope];
    let mut meshes = vec![json!({ "id": "ground", "material": meadow.ground, "indices": [0, 1, 2, 0, 2, 3],
        "vertices": [rise(-90., -90.), rise(90., -90.), rise(90., 90.), rise(-90., 90.)] })];
    if meadow.wall {
        meshes.push(json!({ "id": "wall", "material": "wall", "indices": [0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2],
            "vertices": [[12, -30, 0], [12, 30, 0], [12, 30, 20], [12, -30, 20]] }));
    }
    let (n, half) = (meadow.patches, meadow.patches as f32 / 2. - 0.5);
    let instances: Vec<Value> = (0..n * n).map(|i| {
        let mut item = json!({ "id": format!("{i:03}"), "model": "turf", "at": rise(((i % n) as f32 - half) * 0.9, ((i / n) as f32 - half) * 0.9),
            "yaw": 0, "scale": [1, 1, 1], "variation": 0 });
        if meadow.tilted { item["tilt"] = json!([meadow.slope.atan(), 0]); }
        item
    }).collect();
    serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "models": {}, "materials": {},
        "packs": [{ "sha256": content_hash(&pack), "text": pack, "priority": 0 }],
        "tiles": [{ "id": "a", "meshes": meshes, "instances": instances }],
    })).unwrap()
}

/// The middle of the meadow from `away` metres, with the same size in the image at every distance.
fn draw(meadow: &Meadow, away: f32, effects: Value, environment: Value) -> Image { draw_with(meadow, away, effects, environment, false, json!({})) }

fn draw_with(meadow: &Meadow, away: f32, effects: Value, environment: Value, indirect_light: bool, camera: Value) -> Image {
    draw_at(0., meadow, away, effects, environment, indirect_light, camera)
}

fn draw_at(seconds: f32, meadow: &Meadow, away: f32, effects: Value, environment: Value, indirect_light: bool, camera: Value) -> Image {
    let merged = |mut base: Value, more: Value| { base.as_object_mut().unwrap().extend(more.as_object().unwrap().clone()); base };
    let frame: Frame = serde_json::from_value(json!({ "tick": 0, "seconds": seconds, "actors": [], "camera": merged(json!({
        "eye": [0, -away * 0.94, away * 0.34], "target": [0, 0, 0.1], "up": [0, 0, 1], "fovY": 2. * (2.2 / away).atan(),
        "near": 0.1, "far": 2000, "focus": away, "blur": 0 }), camera) })).unwrap();
    let dynamics: FrameDynamics = serde_json::from_value(json!({
        "version": 1, "signals": {}, "effects": merged(json!({ "srgbInput": true, "shadowRange": 60 }), effects),
        "environment": merged(json!({ "sunAzimuth": 0, "sunElevation": 0.6, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0,
            "seasons": { "spring": 0, "summer": 1, "autumn": 0, "winter": 0 } }), environment),
    })).unwrap();
    let mut png = Vec::new();
    save_image(scene(meadow), &frame, Some(&dynamics), ImageOptions { width: SIZE, height: SIZE, indirect_light }, &mut png).unwrap();
    let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    data.chunks_exact(4).map(|p| [p[0], p[1], p[2]].map(f32::from)).collect()
}

/// Share of the pixels that differ clearly.
fn changed(a: &Image, b: &Image) -> f32 {
    a.iter().zip(b).filter(|(a, b)| a.iter().zip(*b).any(|(a, b)| (a - b).abs() > 6.)).count() as f32 / a.len() as f32
}

fn mean(image: &Image) -> [f32; 3] { [0, 1, 2].map(|k| image.iter().map(|p| p[k]).sum::<f32>() / image.len() as f32) }

#[test]
#[ignore = "needs a GPU"]
fn grass_sinks_away_towards_its_reach_without_a_jump() {
    let share = |away: f32| changed(&draw(&FLAT, away, json!({}), json!({})), &draw(&EMPTY, away, json!({}), json!({})));
    let shares: Vec<f32> = [6., 12., 17., 20., 23., 26., 29., 34.].map(share).to_vec();
    assert!(shares[0] > 0.4 && shares[7] == 0., "{shares:?}");
    for pair in shares[1..].windows(2) { assert!(pair[1] <= pair[0] + 0.02 && pair[0] - pair[1] < 0.35, "{shares:?}"); }
}

#[test]
#[ignore = "needs a GPU"]
fn ground_cover_shortens_the_reach_and_zero_draws_nothing() {
    let at = |cover: f32| draw(&FLAT, 12., json!({ "groundCover": cover }), json!({}));
    let empty = draw(&EMPTY, 12., json!({}), json!({}));
    assert_eq!(at(0.), empty);
    assert_eq!(at(1.), draw(&FLAT, 12., json!({}), json!({})));
    let [half, full] = [0.5, 1.].map(|c| changed(&at(c), &empty));
    assert!(half > 0.02 && half < 0.8 * full, "{half} {full}");
}

#[test]
#[ignore = "needs a GPU"]
fn grass_keeps_the_colour_of_its_ground_in_every_weather() {
    let look = |environment: Value| [&FLAT, &EMPTY].map(|m| mean(&draw(m, 8., json!({ "groundVariation": 1 }), environment.clone())));
    let season = |name: &str| { let mut s = json!({ "spring": 0, "summer": 0, "autumn": 0, "winter": 0 }); s[name] = json!(1); json!({ "seasons": s }) };
    for environment in [season("spring"), season("summer"), season("autumn"), season("winter")] {
        let [grass, ground] = look(environment.clone());
        for k in 0..3 { assert!((grass[k] / ground[k]) > 0.6 && (grass[k] / ground[k]) < 1.35, "{environment} {grass:?} {ground:?}"); }
    }
    let [[summer, _], [autumn, _]] = ["summer", "autumn"].map(|s| look(season(s)));
    assert!(autumn[0] / autumn[1] > summer[0] / summer[1] + 0.05, "{autumn:?} {summer:?}");
    let air = |snow: f32| json!({ "atmosphere": { "fog": 0, "wind": 0, "sunScale": 1, "snowCover": snow } });
    let [[plain, _], [white, _]] = [0., 1.].map(|s| look(air(s)));
    assert!(white[2] > plain[2] + 40., "{white:?} {plain:?}");
    let [wet, _] = look(json!({ "wetness": 1 }));
    assert!(wet[1] < plain[1], "{wet:?} {plain:?}");
}

#[test]
#[ignore = "needs a GPU"]
fn tilted_grass_covers_a_slope() {
    // One patch in the middle of the image. Uphill is up, where a level patch lies buried.
    let slope = |tilted, patches| draw(&Meadow { patches, slope: 0.8, tilted, ..FLAT }, 8., json!({}), json!({}));
    let (empty, middle) = (slope(false, 0), (SIZE * SIZE / 2) as usize);
    let [level, leaning] = [false, true].map(|t| {
        let image = slope(t, 1);
        changed(&image[..middle].to_vec(), &empty[..middle].to_vec()) / changed(&image[middle..].to_vec(), &empty[middle..].to_vec())
    });
    assert!(leaning > 0.6 && leaning > 1.5 * level, "{leaning} {level}");
}

#[test]
#[ignore = "needs a GPU"]
fn grass_stands_in_shadows_and_casts_none() {
    let shade = |wall, patches| mean(&draw(&Meadow { wall, patches, ..FLAT }, 8., json!({}), json!({ "sunAzimuth": 1.5707964 })));
    let [[lit, open], [dark, covered]] = [false, true].map(|wall| [8, 0].map(|n| shade(wall, n)[1]));
    assert!(dark < 0.8 * lit && covered < 0.8 * open, "{dark} {lit} {covered} {open}");
    // Past the reach no shadow may stay either. The picture is that of the bare ground.
    let far = |m: &Meadow| draw(m, 40., json!({}), json!({ "sunElevation": 0.15 }));
    assert_eq!(far(&FLAT), far(&EMPTY));
}

#[test]
#[ignore = "needs a GPU"]
fn grass_is_drawn_with_indirect_light_probes_and_a_cutaway() {
    let ring = json!({ "cutaway": { "center": [0, 0, 1], "radius": 0.5 } });
    for (effects, indirect, camera) in [(json!({}), true, json!({})), (json!({ "giProbes": {} }), false, json!({})), (json!({ "giProbes": {} }), true, json!({})), (json!({}), false, ring.clone()), (json!({}), true, ring)] {
        let [grass, ground] = [&FLAT, &EMPTY].map(|m| draw_with(m, 8., effects.clone(), json!({}), indirect, camera.clone()));
        assert!(changed(&grass, &ground) > 0.3, "{effects} {indirect} {camera}");
        for (a, b) in mean(&grass).iter().zip(mean(&ground)) { assert!(a / b > 0.6 && a / b < 1.35, "{effects} {indirect} {camera}"); }
    }
}

#[test]
#[ignore = "needs a GPU"]
fn wind_bends_blades_over_time_and_leaves_their_feet_in_place() {
    // One patch from the side, 3.2 m high in the image, so that a pixel is about a centimetre.
    let look = |wind: f32, seconds: f32| {
        let camera = json!({ "eye": [0, -12, 0], "target": [0, 0, 0], "fovY": 2. * (1.6f32 / 12.).atan() });
        let air = json!({ "atmosphere": { "fog": 0, "wind": wind, "sunScale": 1, "snowCover": 0 } });
        draw_at(seconds, &Meadow { patches: 1, ..FLAT }, 12., json!({}), air, false, camera)
    };
    let rows = |image: &Image, from: f32, to: f32| {
        let row = |z: f32| ((0.5 - z / 3.2) * SIZE as f32) as usize * SIZE as usize;
        image[row(to)..row(from)].to_vec()
    };
    assert_eq!(look(0., 1.), look(0., 7.));
    assert_eq!(look(0.8, 7.), look(0.8, 7.));
    let moved = |wind: f32, from: f32, to: f32| changed(&rows(&look(wind, 1.), from, to), &rows(&look(wind, 7.), from, to));
    // Blades start 2 cm below the ground.
    let [foot, tip] = [moved(0.8, -0.025, -0.0125), moved(0.8, 0.15, 0.25)];
    assert!(tip > 0.05 && foot < 0.2 * tip, "{foot} {tip}");
    // A breeze moves them less than a storm.
    let [breeze, storm] = [0.1, 1.].map(|wind| changed(&look(wind, 1.), &look(0., 1.)));
    assert!(breeze < storm, "{breeze} {storm}");
}

#[test]
#[ignore = "needs a GPU"]
fn far_meadows_glow_against_a_low_sun_in_dry_weather() {
    // The ground from 27 m on, seen at a low angle. `scale` moves the camera closer without another angle.
    let glow = |scale: f32, environment: Value| {
        let camera = json!({ "eye": [0, -85. * scale, 6. * scale], "target": [0, 0, 0], "fovY": 0.3 });
        let [grass, bare] = ["verge", "bare"].map(|ground| {
            let image = draw_with(&Meadow { ground, ..EMPTY }, 85., json!({}), environment.clone(), false, camera.clone());
            image[(SIZE * SIZE) as usize * 6 / 10..].to_vec()
        });
        let most = grass.iter().map(|p| p[1]).fold(0., f32::max);
        assert!(most < 1.6 * mean(&grass)[1], "no sparks: {most} {:?}", mean(&grass));
        mean(&grass)[1] / mean(&bare)[1]
    };
    // An azimuth of zero lies along Y, where the camera looks.
    let [ahead, behind] = [0., std::f32::consts::PI];
    let sun = |azimuth: f32, elevation: f32, more: Value| {
        let mut all = json!({ "sunAzimuth": azimuth, "sunElevation": elevation });
        all.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        all
    };
    let air = |sun: f32, snow: f32| json!({ "atmosphere": { "fog": 0, "wind": 0, "sunScale": sun, "snowCover": snow } });
    let against = glow(1., sun(ahead, 0.25, json!({})));
    for (name, scale, environment) in [
        ("behind", 1., sun(behind, 0.25, json!({}))), ("high", 1., sun(ahead, 1.2, json!({}))), ("near", 0.1, sun(ahead, 0.25, json!({}))),
        ("wet", 1., sun(ahead, 0.25, json!({ "wetness": 1 }))), ("snow", 1., sun(ahead, 0.25, air(1., 1.))), ("overcast", 1., sun(ahead, 0.25, air(0., 0.))),
        ("winter", 1., sun(ahead, 0.25, json!({ "seasons": { "spring": 0, "summer": 0, "autumn": 0, "winter": 1 } }))),
    ] {
        let other = glow(scale, environment);
        assert!(against > 1.04 * other, "{name}: {other} instead of {against}");
    }
}
