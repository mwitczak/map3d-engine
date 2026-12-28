#![cfg(not(target_arch = "wasm32"))]
mod support;
use map3d_engine::{content_hash, save_image, Frame, FrameDynamics, ImageOptions, RenderEffects, Scene};
use serde_json::{json, Value};

const SIZE: u32 = 240;
const DETAILED: [&str; 27] = ["plaster", "brick", "tiles", "standingSeam", "paving", "grain", "soil", "grass", "asphalt", "concrete",
    "meadow", "lawn", "crops", "wetland", "stubble", "forestFloor", "gravel", "dirt", "wornAsphalt", "cobblestone", "pavingBlocks",
    "weatheredConcrete", "weatheredPlaster", "weatheredBrick", "corrugated", "roofingFelt", "planks"];
const OTHERS: [Option<&str>; 4] = [None, Some("timber"), Some("rock"), Some("foliage")];
const CLOSE: ([f32; 3], [f32; 3]) = ([1., -2., 7.], [0., 0., 0.]);
const STREET: ([f32; 3], [f32; 3]) = ([0., -45., 4.], [0., 0., 0.]);
const HIGH: ([f32; 3], [f32; 3]) = ([0., -4., 1300.], [0., 0., 0.]);
const YARD: ([f32; 3], [f32; 3]) = ([0., -20., 12.], [0., 0., 0.]);

fn scene(finish: Option<&str>, rise: f32) -> Scene {
    let finishes = finish.map_or(json!({}), |f| json!({ "floor": f }));
    let pack = json!({
        "format": 1, "id": "floors", "version": "1", "models": {}, "finishes": finishes,
        "materials": { "floor": { "color": [0.5, 0.45, 0.4], "roughness": 0.9, "metallic": 0 } },
        "weather": { "wet": ["floor"], "snow": ["floor"] },
    }).to_string();
    let z = 600. * rise;
    serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "models": {}, "materials": {},
        "packs": [{ "sha256": content_hash(&pack), "text": pack, "priority": 0 }],
        "tiles": [{ "id": "a", "instances": [], "meshes": [{ "id": "floor", "material": "floor", "indices": [0, 1, 2, 0, 2, 3],
            "vertices": [[-600, -600, -z], [600, -600, -z], [600, 600, z], [-600, 600, z]] }] }],
    })).unwrap()
}

fn frame((eye, target): ([f32; 3], [f32; 3]), shift: f32) -> Frame {
    let [[ex, ey, ez], [tx, ty, tz]] = [eye, target];
    serde_json::from_value(json!({
        "tick": 0, "seconds": 0, "actors": [],
        "camera": { "eye": [ex + shift, ey, ez], "target": [tx + shift, ty, tz], "up": [0, 0, 1],
            "fovY": 0.5, "near": 0.1, "far": 2000, "focus": 9, "blur": 0 },
    })).unwrap()
}

fn dynamics(detail: Option<bool>, [wetness, puddles, ice]: [f32; 3], more: Value) -> FrameDynamics {
    let mut effects = json!({ "relief": 0.5, "srgbInput": true });
    let fields = effects.as_object_mut().unwrap();
    if let Some(on) = detail { fields.insert("surfaceDetail".into(), json!(on)); }
    fields.extend(more["effects"].as_object().cloned().unwrap_or_default());
    let decals = more.get("decals").cloned().unwrap_or(json!([]));
    serde_json::from_value(json!({
        "version": 1, "signals": {}, "effects": effects, "decals": decals,
        "environment": { "sunAzimuth": 1.2, "sunElevation": 0.9, "daylight": 1, "night": 0,
            "wetness": wetness, "puddles": puddles, "iceCover": ice, "rain": 0, "snow": 0 },
    })).unwrap()
}

fn draw(scene: Scene, frame: &Frame, dynamics: &FrameDynamics, indirect_light: bool) -> Vec<[f32; 3]> {
    let mut png = Vec::new();
    save_image(scene, frame, Some(dynamics), ImageOptions { width: SIZE, height: SIZE, indirect_light }, &mut png).unwrap();
    support::rgba8(&png).chunks_exact(4).map(|p| [p[0], p[1], p[2]].map(f32::from)).collect()
}

const DRY: [f32; 3] = [0.; 3];

fn pair(finish: Option<&str>, view: ([f32; 3], [f32; 3]), weather: [f32; 3], rise: f32, more: Value) -> [Vec<[f32; 3]>; 2] {
    [false, true].map(|on| draw(scene(finish, rise), &frame(view, 0.), &dynamics(Some(on), weather, more.clone()), false))
}

fn mean(image: &[[f32; 3]]) -> [f32; 3] {
    std::array::from_fn(|i| image.iter().map(|p| p[i]).sum::<f32>() / image.len() as f32)
}

fn change(a: &[[f32; 3]], b: &[[f32; 3]]) -> f32 {
    a.iter().zip(b).map(|(a, b)| (a[1] - b[1]).abs()).sum::<f32>() / a.len() as f32
}

fn grain(image: &[[f32; 3]], rows: std::ops::Range<usize>) -> f32 {
    let size = SIZE as usize;
    let steps = rows.clone().flat_map(|y| (1..size).map(move |x| (image[y * size + x][1] - image[y * size + x - 1][1]).abs()));
    steps.sum::<f32>() / (rows.len() * (size - 1)) as f32
}

#[test]
fn the_switch_is_off_by_default_and_takes_only_a_boolean() {
    let read = |v: Value| serde_json::from_value::<RenderEffects>(v).map(|e| e.surface_detail);
    assert!(!RenderEffects::default().surface_detail);
    assert!(!read(json!({})).unwrap());
    assert_eq!([true, false].map(|on| read(json!({ "surfaceDetail": on })).unwrap()), [true, false]);
    for bad in [json!(1), json!(0.5), json!("true"), json!({}), Value::Null] { assert!(read(json!({ "surfaceDetail": bad })).is_err(), "{bad}"); }
    assert_eq!(serde_json::to_value(RenderEffects::default()).unwrap()["surfaceDetail"], json!(false));
}

fn north_wall() -> Scene {
    let mut wall = scene(Some("weatheredBrick"), 0.);
    let mesh = &mut wall.tiles[0].meshes[0];
    mesh.vertices = vec![[6., 0., 0.], [-6., 0., 0.], [-6., 0., 4.], [6., 0., 4.]];
    mesh.creases = Some(mesh.vertices.iter().map(|p| [p[2], 4. - p[2], 99., 99.]).collect());
    wall
}

#[test]
#[ignore = "needs a GPU"]
fn ageing_needs_surface_detail_and_fades_away_on_old_masonry_and_tiles() {
    let north = ([0., 7., 2.], [0., 0., 2.]);
    let distant = ([0., 800., 2.], [0., 0., 2.]);
    for (surface, near, far) in [(north_wall(), north, distant), (scene(Some("tiles"), -0.38), CLOSE, HIGH)] {
        let compare = |view, detail, rain| {
            let mut weather = dynamics(Some(detail), [rain, 0., 0.], json!({}));
            weather.environment.as_mut().unwrap().rain = rain;
            [0., 1.].map(|age| {
                let mut aged = surface.clone();
                aged.tiles[0].meshes[0].ageing = age;
                draw(aged, &frame(view, 0.), &weather, false)
            })
        };
        for pair in [compare(near, false, 0.), compare(far, true, 0.)] { assert!(pair[0] == pair[1]); }
        for rain in [0., 0.6] {
            let [clean, aged] = compare(near, true, rain);
            assert!(change(&clean, &aged) > 0.);
        }
    }
}

#[test]
#[ignore = "needs a GPU"]
fn ageing_reaches_the_water_mirror() {
    let mut wall = north_wall();
    let source = &mut wall.packs[0];
    let mut pack: Value = serde_json::from_str(&source.text).unwrap();
    pack["materials"]["lake"] = json!({"color": [0.05, 0.08, 0.1], "roughness": 0.15, "metallic": 0});
    pack["finishes"]["lake"] = json!("water");
    source.text = pack.to_string();
    source.sha256 = content_hash(&source.text);
    let mut lake = scene(None, 0.).tiles.remove(0).meshes.remove(0);
    lake.id = "lake".into();
    lake.material = "lake".into();
    wall.tiles[0].meshes.push(lake);
    let view = frame(([0., 8., 1.35], [0., 0., -2.35]), 0.);
    let weather = dynamics(Some(true), DRY, json!({"effects": {"reflections": 1, "mirror": 0, "relief": 0}}));
    let clean = draw(wall.clone(), &view, &weather, false);
    wall.tiles[0].meshes[0].ageing = 1.;
    assert!(change(&clean, &draw(wall, &view, &weather, false)) > 0.);
}

#[test]
#[ignore = "needs a GPU"]
fn frames_without_the_switch_and_surfaces_without_detail_keep_their_pixels() {
    for finish in [Some("asphalt"), Some("brick")] {
        let [plain, off] = [None, Some(false)]
            .map(|on| draw(scene(finish, 0.), &frame(CLOSE, 0.), &dynamics(on, [0.8, 0.6, 0.2], json!({})), false));
        assert!(plain == off, "{finish:?}");
    }
    for finish in OTHERS {
        for weather in [DRY, [0.8, 0.6, 0.2]] {
            let [off, on] = pair(finish, CLOSE, weather, 0., json!({}));
            assert!(off == on, "{finish:?} {weather:?}");
        }
    }
}

#[test]
#[ignore = "needs a GPU"]
fn every_detailed_finish_changes_up_close_and_keeps_its_tone_from_afar() {
    for some in DETAILED.chunks(6) { std::thread::scope(|s| for finish in some { s.spawn(move || {
        let [off, on] = pair(Some(finish), CLOSE, DRY, 0., json!({}));
        assert!(change(&off, &on) > 1., "{finish}: {}", change(&off, &on));
        let [off, on] = pair(Some(finish), HIGH, DRY, 0., json!({})).map(|i| mean(&i));
        for i in 0..3 { assert!((off[i] - on[i]).abs() < 3., "{finish}: {off:?} {on:?}"); }
    }); }); }
}

#[test]
#[ignore = "needs a GPU"]
fn streets_show_more_grain_at_a_low_angle_and_hold_it_steady() {
    let shift = 0.25 * 2. * 45. * (0.25f32).tan() / SIZE as f32;
    for finish in ["asphalt", "paving", "soil", "grass"] {
        let show = |on, shift| draw(scene(Some(finish), 0.), &frame(STREET, shift), &dynamics(Some(on), DRY, json!({})), false);
        let [off, on] = [false, true].map(|on| (show(on, 0.), show(on, shift)));
        let rows = SIZE as usize * 9 / 20..SIZE as usize * 11 / 20;
        let (before, after) = (grain(&off.0, rows.clone()), grain(&on.0, rows));
        assert!(after > before, "{finish}: grain {before} {after}");
        let (before, after) = (change(&off.0, &off.1) / grain(&off.0, 0..SIZE as usize), change(&on.0, &on.1) / grain(&on.0, 0..SIZE as usize));
        assert!(after < 1.01 * before, "{finish}: flicker {before} {after}");
    }
}

fn squares(image: &[[f32; 3]], side: usize) -> Vec<f32> {
    let (size, count) = (SIZE as usize, SIZE as usize / side);
    (0..count * count).map(|i| {
        let (x, y) = (i % count * side, i / count * side);
        (0..side * side).map(|k| image[(y + k / side) * size + x + k % side][1]).sum::<f32>() / (side * side) as f32
    }).collect()
}

fn spread(values: &[f32]) -> f32 {
    let mean = values.iter().sum::<f32>() / values.len() as f32;
    (values.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / values.len() as f32).sqrt()
}

#[test]
#[ignore = "needs a GPU"]
fn large_patches_break_up_the_ground_and_do_not_depend_on_the_detail() {
    let above = ([0., -4., 400.], [0., 0., 0.]);
    for finish in ["grain", "soil", "grass", "asphalt", "brick"] {
        let show = |variation: f32| pair(Some(finish), above, DRY, 0., json!({ "effects": { "groundVariation": variation } })).map(|i| squares(&i, 20));
        let ([_, even], [off, on]) = (show(0.), show(1.));
        if finish == "brick" { assert_eq!(on, even); continue; }
        assert!(spread(&on) > 4. && spread(&on) > 4. * spread(&even), "{finish}: {} {}", spread(&even), spread(&on));
        let apart = off.iter().zip(&on).map(|(a, b)| (a - b).abs()).fold(0., f32::max);
        assert!(apart < 5., "{finish}: {apart}");
    }
}

#[test]
#[ignore = "needs a GPU"]
fn patches_and_seams_hold_still_while_the_camera_moves() {
    let shift = 0.25 * 2. * 45. * (0.25f32).tan() / SIZE as f32;
    for finish in ["grain", "soil", "grass", "asphalt"] {
        for on in [false, true] {
            let show = |variation: f32, shift| draw(scene(Some(finish), 0.), &frame(STREET, shift),
                &dynamics(Some(on), DRY, json!({ "effects": { "groundVariation": variation } })), false);
            let [plain, varied] = [0., 1.].map(|v| (show(v, 0.), show(v, shift)));
            assert!(change(&plain.0, &varied.0) > 1., "{finish}");
            let (before, after) = (change(&plain.0, &plain.1), change(&varied.0, &varied.1));
            assert!(after < 1.35 * before + 0.1, "{finish} {on}: {before} {after}");
        }
    }
}

#[test]
#[ignore = "needs a GPU"]
fn soil_has_larger_lumps_than_grain() {
    let lumps = |finish| {
        let image = pair(Some(finish), CLOSE, DRY, 0., json!({}))[1].clone();
        spread(&squares(&image, 24)) + spread(&squares(&image, 6))
    };
    assert!(lumps("soil") > 1.5 * lumps("grain"), "{} {}", lumps("soil"), lumps("grain"));
}

#[test]
#[ignore = "needs a GPU"]
fn water_follows_the_surface_and_stands_only_on_level_ground() {
    let sky = json!({ "effects": { "reflections": 1, "sky": 1, "groundVariation": 1 } });
    for finish in ["asphalt", "paving"] {
        let [dry, wet, puddles] = [DRY, [0.9, 0., 0.], [0.9, 0.7, 0.]]
            .map(|weather| pair(Some(finish), YARD, weather, 0., sky.clone())[1].clone());
        assert!(mean(&wet)[1] < mean(&dry)[1], "{finish}");
        assert!(change(&wet, &puddles) > 2., "{finish}: {}", change(&wet, &puddles));
        let [wet, puddles] = [[0.9, 0., 0.], [0.9, 0.7, 0.]]
            .map(|weather| pair(Some(finish), YARD, weather, 0.4, sky.clone())[1].clone());
        assert!(change(&wet, &puddles) < 0.01, "{finish}: {}", change(&wet, &puddles));
        let all = json!({ "effects": { "reflections": 1, "sky": 1, "wetMirror": 0, "giProbes": true, "weatherShelter": 40, "nearShadowRange": 20 } });
        for indirect in [false, true] {
            let show = |on| draw(scene(Some(finish), 0.), &frame(CLOSE, 0.), &dynamics(Some(on), [0.9, 0.5, 0.4], all.clone()), indirect);
            assert!(change(&show(false), &show(true)) > 0.5, "{finish} {indirect}");
        }
    }
}

#[test]
#[ignore = "needs a GPU"]
fn decals_lie_on_a_detailed_floor() {
    let mark = json!({ "decals": [{ "at": [0, 0, 0], "width": 1, "length": 1, "color": [0.9, 0.05, 0.05] }] });
    let [_, plain] = pair(Some("asphalt"), CLOSE, DRY, 0., json!({}));
    let [off, on] = pair(Some("asphalt"), CLOSE, DRY, 0., mark);
    let middle = (SIZE * SIZE / 2 + SIZE / 2) as usize;
    for image in [&off, &on] { assert!(image[middle][0] > 2. * image[middle][1], "{:?}", image[middle]); }
    assert_eq!(on[0], plain[0]);
    assert!(change(&plain, &on) > 0.1);
}

fn echo(image: &[[f32; 3]], shift: usize) -> f32 {
    let size = SIZE as usize;
    let at = |x: usize, y: usize| image[y * size + x][1];
    let fine = |x: usize, y: usize| at(x, y) - (0..49).map(|k| at(x + k % 7 * 2 - 6, y + k / 7 * 2 - 6)).sum::<f32>() / 49.;
    let (mut both, mut alone) = (0., 0.);
    for y in 6..size - 6 { for x in 6..size - 6 - shift {
        let (a, b) = (fine(x, y), fine(x + shift, y));
        both += a * b;
        alone += 0.5 * (a * a + b * b);
    } }
    both / alone
}

#[test]
#[ignore = "needs a GPU"]
fn ground_never_repeats_and_units_keep_their_rows() {
    let show = |finish: &str, tile: f32| {
        let high = tile * SIZE as f32 / 60. / (2. * 0.25f32.tan());
        draw(scene(Some(finish), 0.), &frame(([0., -0.001 * high, high], [0., 0., 0.]), 0.), &dynamics(Some(true), DRY, json!({})), false)
    };
    for (finish, tile) in [("grain", 3.), ("soil", 3.6), ("grass", 3.), ("asphalt", 2.5), ("plaster", 2.5)] {
        let image = show(finish, tile);
        for shift in [60, 120] { assert!(echo(&image, shift).abs() < 0.15, "{finish} {shift}: {}", echo(&image, shift)); }
        let size = SIZE as usize;
        let steps: Vec<f32> = (0..size * (size - 1)).map(|i| (image[i][1] - image[i + size][1]).abs()).collect();
        let rows: Vec<f32> = steps.chunks_exact(size).map(|r| r.iter().sum::<f32>() / size as f32).collect();
        let usual = rows.iter().sum::<f32>() / rows.len() as f32;
        assert!(rows.iter().all(|r| *r < 1.6 * usual + 0.5), "{finish}");
    }
    for (finish, tile) in [("soil", 3.6), ("grass", 3.), ("asphalt", 2.5)] {
        let image = show(finish, 5. * tile / 0.137);
        assert!(echo(&image, 60).abs() < 0.35, "{finish} from the air: {}", echo(&image, 60));
    }
    let slabs = show("paving", 1.5);
    assert!(echo(&slabs, 60) > 0.3 && echo(&slabs, 60) > echo(&slabs, 50) + 0.1, "{} {}", echo(&slabs, 60), echo(&slabs, 50));
}
