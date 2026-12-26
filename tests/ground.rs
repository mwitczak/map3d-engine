#![cfg(not(target_arch = "wasm32"))]
//! Blended meshes and shade at the feet of models. Those that draw images need a GPU: cargo test --test ground -- --include-ignored
use map3d_engine::{bake, content_hash, save_image, Frame, FrameDynamics, ImageOptions, Scene};
use serde_json::{json, Value};

const SIZE: usize = 256;
const LEVEL: [[f32; 3]; 4] = [[-20., -20., 0.], [20., -20., 0.], [20., 20., 0.], [-20., 20., 0.]];
type Image = Vec<f32>;

fn scene(meshes: Value, instances: Value) -> Scene {
    let material = |color: [f32; 3]| json!({ "color": color, "roughness": 0.9, "metallic": 0 });
    let post = |bottom: f32| json!({ "parts": [{ "shape": "box", "material": "earth", "center": [0, 0, bottom + 1.5], "size": [0.6, 0.6, 3], "yaw": 0, "tilt": 0, "repeat": 1, "taper": 1 }] });
    let pack = json!({
        "format": 1, "id": "land", "version": "1",
        "materials": { "earth": material([0.2, 0.2, 0.2]), "turf": material([0.7, 0.7, 0.7]), "stone": material([0.2, 0.2, 0.2]), "tar": material([0.2, 0.2, 0.2]), "pale": material([0.7, 0.7, 0.7]), "lime": material([0.6, 0.6, 0.6]), "glass": material([0.2, 0.2, 0.2]), "sheet": material([0.2, 0.2, 0.2]), "metal": { "color": [0.7, 0.7, 0.7], "roughness": 0.4, "metallic": 1 } },
        "finishes": { "earth": "soil", "turf": "grass", "stone": "rock", "tar": "asphalt", "pale": "rock", "lime": "plaster", "glass": "window" },
        "models": { "post": post(0.), "beam": post(3.) },
        "weather": { "wet": ["earth"], "snow": ["turf"] },
    }).to_string();
    serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "models": {}, "materials": {},
        "packs": [{ "sha256": content_hash(&pack), "text": pack, "priority": 0 }],
        "tiles": [{ "id": "a", "meshes": meshes, "instances": instances }],
    })).unwrap()
}

/// A square of turf that turns into earth towards the east, or stays turf.
fn ground(weights: Option<[f32; 4]>, corners: [[f32; 3]; 4]) -> Value {
    let mut mesh = json!({ "id": "a/ground", "material": "turf", "vertices": corners, "indices": [0, 1, 2, 0, 2, 3] });
    if let Some(weights) = weights { mesh["blend"] = json!({ "material": "earth", "weights": weights }); }
    json!([mesh])
}

fn stand(model: &str, at: [f32; 3]) -> Value {
    json!([{ "id": "it", "model": model, "at": at, "yaw": 0, "scale": [1, 1, 1], "variation": 0 }])
}

/// Looks down on a place from a height, with north at the top. One pixel covers `2 * high * tan(0.2) / SIZE` metres.
fn above(scene: Scene, at: [f32; 2], high: f32, effects: Value) -> Image {
    weathered(scene, at, high, effects, json!({}))
}

fn weathered(scene: Scene, at: [f32; 2], high: f32, effects: Value, weather: Value) -> Image {
    picture(scene, at, high, effects, weather).chunks_exact(4).map(|p| f32::from(p[1])).collect()
}

/// The same in all channels.
fn picture(scene: Scene, [x, y]: [f32; 2], high: f32, effects: Value, weather: Value) -> Vec<u8> {
    let frame: Frame = serde_json::from_value(json!({
        "tick": 0, "seconds": 0, "actors": [],
        "camera": { "eye": [x, y, high], "target": [x, y, 0], "up": [0, 1, 0], "fovY": 0.4, "near": 0.1, "far": 2000, "focus": high, "blur": 0 },
    })).unwrap();
    let mut all = json!({ "srgbInput": true });
    all.as_object_mut().unwrap().extend(effects.as_object().unwrap().clone());
    let mut environment = json!({ "sunAzimuth": 3.9, "sunElevation": 0.9, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0 });
    environment.as_object_mut().unwrap().extend(weather.as_object().unwrap().clone());
    let dynamics: FrameDynamics = serde_json::from_value(json!({
        "version": 1, "signals": {}, "effects": all, "environment": environment,
    })).unwrap();
    let mut png = Vec::new();
    save_image(scene, &frame, Some(&dynamics), ImageOptions { width: SIZE as u32, height: SIZE as u32, indirect_light: false }, &mut png).unwrap();
    let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    data
}

fn mean(v: impl IntoIterator<Item = f32>) -> f32 {
    let (sum, count) = v.into_iter().fold((0., 0.), |(s, n), x| (s + x, n + 1.));
    sum / count
}

/// The light that a pixel stands for, up to a factor.
fn light(v: f32) -> f32 { (v / 255.).powf(2.2) }

/// A square of one material that turns into another towards the east.
fn meeting(first: &str, second: &str) -> Value {
    let mut meshes = ground(WEST_TO_EAST, LEVEL);
    meshes[0]["material"] = json!(first);
    meshes[0]["blend"]["material"] = json!(second);
    meshes
}

/// Eight strips from the west to the east edge of the square, or of the picture.
fn strips(image: &Image, high: f32) -> Vec<f32> {
    let half = (20. * SIZE as f32 / (2. * high * 0.2f32.tan())).min(SIZE as f32 / 2.) as usize;
    let x = |i: usize| SIZE / 2 - half + 2 * half * i / 8;
    (0..8).map(|i| part(image, [x(i) + 1, x(i + 1) - 1], [SIZE / 2 - half + 2, SIZE / 2 + half - 2])).collect()
}

/// The mean of a rectangle of pixels.
fn part(image: &Image, [left, right]: [usize; 2], [top, bottom]: [usize; 2]) -> f32 {
    mean((top..bottom).flat_map(|y| image[y * SIZE + left..y * SIZE + right].iter().copied()))
}

const WEST_TO_EAST: Option<[f32; 4]> = Some([0., 1., 1., 0.]);

#[test]
fn a_blend_leaves_the_triangles_alone_and_must_fit_its_mesh() {
    let baked = |weights| bake(scene(ground(weights, LEVEL), json!([])));
    assert_eq!(baked(None).unwrap(), baked(WEST_TO_EAST).unwrap());
    for change in [json!({ "material": "earth", "weights": [0, 1, 1] }), json!({ "material": "earth", "weights": [0, 1, 1.5, 0] }),
                   json!({ "material": "earth", "weights": [0, 1, -0.1, 0] }), json!({ "material": "metal", "weights": [0, 1, 1, 0] })] {
        let mut meshes = ground(None, LEVEL);
        meshes[0]["blend"] = change;
        assert_eq!(bake(scene(meshes, json!([]))).unwrap_err(), "invalid blend in a/ground");
    }
    let mut meshes = ground(WEST_TO_EAST, LEVEL);
    meshes[0]["blend"]["material"] = json!("nothing");
    assert!(bake(scene(meshes, json!([]))).is_err());
}

#[test]
#[ignore = "needs a GPU"]
fn two_materials_meet_in_a_gradient() {
    for detail in [false, true] {
        for high in [60., 300.] {
            let effects = || json!({ "surfaceDetail": detail, "groundVariation": 1 });
            let blended = above(scene(ground(WEST_TO_EAST, LEVEL), json!([])), [0., 0.], high, effects());
            let strips = strips(&blended, high);
            let whole = strips[0] - strips[7];
            let largest = strips.windows(2).map(|p| p[0] - p[1]).fold(0., f32::max);
            assert!(whole > 40., "{detail} {high}: {strips:?}");
            assert!(largest < 0.45 * whole, "{detail} {high}: {strips:?}");
            assert!(strips.windows(2).all(|p| p[1] < p[0] + 0.06 * whole), "{detail} {high}: {strips:?}");
        }
    }
}

#[test]
#[ignore = "needs a GPU"]
fn rock_blends_on_either_side() {
    let plain = |id: &str, high, detail| {
        let mut meshes = ground(None, LEVEL);
        meshes[0]["material"] = json!(id);
        strips(&above(scene(meshes, json!([])), [0., 0.], high, json!({ "surfaceDetail": detail })), high)
    };
    for (high, detail) in [(60., false), (60., true), (300., false)] {
        let [turf, earth, stone, pale] = ["turf", "earth", "stone", "pale"].map(|id| (id, plain(id, high, detail)));
        for [(first, from), (second, to)] in [[&turf, &stone], [&pale, &earth], [&stone, &turf], [&pale, &stone]] {
            let place = format!("{first} to {second}, {detail} {high}");
            let blended = strips(&above(scene(meeting(first, second), json!([])), [0., 0.], high, json!({ "surfaceDetail": detail })), high);
            // How far each strip has come from the first material alone to the second.
            let come: Vec<_> = (0..8).map(|i| (light(blended[i]) - light(from[i])) / (light(to[i]) - light(from[i]))).collect();
            assert!(come[0] < 0.15 && come[7] > 0.85, "{place}: {come:?}");
            assert!(come.windows(2).all(|p| p[1] - p[0] > -0.06 && p[1] - p[0] < 0.45), "{place}: {come:?}");
        }
    }
}

#[test]
#[ignore = "needs a GPU"]
fn weather_fades_across_a_blend() {
    // Only earth gets wet and only turf keeps snow.
    for (second, weather) in [("earth", json!({ "wetness": 1 })), ("pale", json!({ "atmosphere": { "fog": 0, "wind": 0, "sunScale": 1, "snowCover": 1 } }))] {
        let look = |weather| strips(&weathered(scene(meeting("turf", second), json!([])), [0., 0.], 300., json!({}), weather), 300.);
        let change: Vec<_> = look(json!({})).iter().zip(look(weather.clone())).map(|(dry, wet)| (wet / dry).ln()).collect();
        let whole = (change[0] - change[7]).abs();
        let largest = change.windows(2).map(|p| (p[0] - p[1]).abs()).fold(0., f32::max);
        assert!(whole > 0.06 && largest < 0.5 * whole, "{weather}: {change:?}");
    }
}

#[test]
#[ignore = "needs a GPU"]
fn a_blend_stays_steady_while_the_camera_moves() {
    for detail in [false, true] {
        for high in [30., 150., 400.] {
            // The camera moves by whole pixels, so that the same places fall on the same pixels.
            let step = 3. * 2. * high * 0.2f32.tan() / SIZE as f32;
            let look = |weights, x| above(scene(ground(weights, LEVEL), json!([])), [x, 0.], high, json!({ "surfaceDetail": detail, "groundVariation": 1 }));
            let change = |weights| {
                let (a, b) = (look(weights, 0.), look(weights, step));
                let half = ((18. * SIZE as f32 / (2. * high * 0.2f32.tan())) as usize).min(SIZE / 2 - 8);
                let rows = SIZE / 2 - half..SIZE / 2 + half;
                mean(rows.clone().flat_map(|y| rows.clone().map(move |x| y * SIZE + x)).map(|i| (a[i] - b[i - 3]).abs()))
            };
            let (plain, blended) = (change(None), change(WEST_TO_EAST));
            assert!(blended < plain + 2., "{detail} {high}: {plain} {blended}");
        }
    }
}

/// How much darker each pixel gets by the shade, as a share of its light.
fn shade(meshes: Value, instances: Value, at: [f32; 2], high: f32, detail: bool) -> Image {
    let look = |contact| above(scene(meshes.clone(), instances.clone()), at, high, json!({ "surfaceDetail": detail, "groundContact": contact }));
    look(0.).iter().zip(look(1.)).map(|(plain, shaded)| (plain - shaded) / plain.max(1.)).collect()
}

/// The mean shade of a ring around the middle of the picture, in metres.
fn ring(shade: &Image, high: f32, from: f32, to: f32) -> f32 {
    let pixel = 2. * high * 0.2f32.tan() / SIZE as f32;
    let middle = SIZE as f32 / 2. - 0.5;
    mean((0..SIZE * SIZE).filter(|i| {
        let away = ((i % SIZE) as f32 - middle).hypot((i / SIZE) as f32 - middle) * pixel;
        away >= from && away < to
    }).map(|i| shade[i]))
}

#[test]
#[ignore = "needs a GPU"]
fn ground_darkens_softly_around_what_stands_on_it() {
    for detail in [false, true] {
        let shade = shade(ground(None, LEVEL), stand("post", [0.; 3]), [0., 0.], 12., detail);
        let [near, further, far] = [[0.45, 0.6], [0.8, 1.], [1.8, 2.3]].map(|[a, b]| ring(&shade, 12., a, b));
        assert!(near > 0.06 && near < 0.6, "{detail}: {near} {further} {far}");
        assert!(further < 0.7 * near && far.abs() < 0.01, "{detail}: {near} {further} {far}");
    }
}

#[test]
#[ignore = "needs a GPU"]
fn shade_lies_on_slopes_and_not_under_what_hangs_or_far_away() {
    let slope = LEVEL.map(|[x, y, _]| [x, y, 0.4 * x]);
    // The post stands off the middle, so that the ground under it is not at height zero.
    let steep = shade(ground(None, slope), stand("post", [5., 0., 2.]), [5., 0.], 14., false);
    let near = ring(&steep, 12., 0.45, 0.6);
    assert!(near > 0.06, "{near}");
    // Another post uphill leaves the shade alone where its own does not reach.
    let slope = LEVEL.map(|[x, y, _]| [x, y, 0.4 * (x + y)]);
    let mut posts = stand("post", [0.; 3]);
    let corner = |posts: &Value| {
        let pixel = |metres: f32| SIZE as f32 / 2. + metres * SIZE as f32 / (2. * 12. * 0.2f32.tan());
        let [a, b] = [0.36, 0.5].map(|m| pixel(m) as usize);
        part(&shade(ground(None, slope), posts.clone(), [0., 0.], 12., false), [a, b], [SIZE - b, SIZE - a])
    };
    let alone = corner(&posts);
    posts.as_array_mut().unwrap().push(json!({ "id": "other", "model": "post", "at": [1.7, 1.7, 1.36], "yaw": 0, "scale": [1, 1, 1], "variation": 0 }));
    let both = corner(&posts);
    assert!(alone > 0.05 && both > 0.95 * alone, "{alone} {both}");
    let hanging = shade(ground(None, LEVEL), stand("beam", [0.; 3]), [0., 0.], 12., false);
    assert!(ring(&hanging, 12., 0.45, 1.).abs() < 0.005);
    // From the air the shade is gone, so it leaves no rings around trees.
    let aerial = shade(ground(None, LEVEL), stand("post", [0.; 3]), [0., 0.], 150., false);
    assert!(aerial.iter().all(|s| s.abs() < 0.01));
}

#[test]
#[ignore = "needs a GPU"]
fn up_close_the_higher_ground_wins_and_from_afar_the_blend_is_even() {
    let look = |meshes, high, detail| above(scene(meshes, json!([])), [0., 0.], high,
        // Dark enough to stay on the straight part of the tone curve.
        json!({ "surfaceDetail": detail, "relief": 0, "exposure": if high > 100. { -2.5 } else { 0. } }));
    let plain = |id: &str, high, detail| { let mut meshes = ground(None, LEVEL); meshes[0]["material"] = json!(id); look(meshes, high, detail) };
    for detail in [false, true] {
        // Two metres in the middle of the blend, where both weigh about the same.
        let between = |second: &str| {
            let [turf, other, both] = [plain("turf", 6., detail), plain(second, 6., detail), look(meeting("turf", second), 6., detail)];
            // How many pixels show neither of the two but a mixture.
            mean((0..SIZE * SIZE).filter(|i| (turf[*i] - other[*i]).abs() > 25.).map(|i| (both[i] - other[i]) / (turf[i] - other[i]))
                .map(|share| f32::from(u8::from(share > 0.2 && share < 0.8))))
        };
        let [earth, tar, stone] = ["earth", "tar", "stone"].map(between);
        assert!(earth < 0.5 && tar < 0.7 * earth && stone < 0.7 * earth, "{detail}: {earth} {tar} {stone}");
        let [turf, earth, both] = [plain("turf", 300., detail), plain("earth", 300., detail), look(meeting("turf", "earth"), 300., detail)].map(|i| strips(&i, 300.));
        for i in 0..8 {
            let come = (light(both[i]) - light(turf[i])) / (light(earth[i]) - light(turf[i]));
            assert!((come - (i as f32 + 0.5) / 8.).abs() < 0.12, "{detail}: {come} in strip {i}");
        }
    }
}

/// A house of 8 by 8 metres without a roof, with or without creases, and the ground around it.
fn house(creases: bool) -> Value {
    let mut meshes = ground(None, LEVEL);
    let ring = [[-4., -4.], [4., -4.], [4., 4.], [-4., 4.]];
    for i in 0..4 {
        let ([a, b], [c, d]) = (ring[i], ring[(i + 1) % 4]);
        let mut wall = json!({ "id": format!("a/wall{i}"), "material": "metal", "indices": [0, 1, 2, 0, 2, 3],
            "vertices": [[a, b, -1.], [c, d, -1.], [c, d, 6.], [a, b, 6.]] });
        if creases { wall["creases"] = json!([[-1, 7, 99, 99], [-1, 7, 99, 99], [6, 0, 99, 99], [6, 0, 99, 99]]); }
        meshes.as_array_mut().unwrap().push(wall);
    }
    meshes
}

#[test]
#[ignore = "needs a GPU"]
fn ground_darkens_along_walls_with_creases() {
    // North of the house, 24 metres up, where a pixel covers 4 cm. The sun stands in the south-west.
    let place = [0., 6.];
    let row = |shade: &Image, north: f32| {
        let y = (SIZE as f32 / 2. - (north - 6.) * SIZE as f32 / (2. * 24. * 0.2f32.tan())) as usize;
        part(shade, [SIZE / 4, SIZE * 3 / 4], [y - 2, y + 2])
    };
    let with = shade(house(true), json!([]), place, 24., false);
    let [near, further, far] = [4.25, 5., 7.].map(|north| row(&with, north));
    assert!(near > 0.1 && near < 0.7, "{near} {further} {far}");
    assert!(further < 0.7 * near && far.abs() < 0.01, "{near} {further} {far}");
    let without = shade(house(false), json!([]), place, 24., false);
    assert!(without.iter().all(|s| s.abs() < 0.01));
}

/// A wall in the shade from ten metres north of it, 12 metres wide and 6 metres high.
fn wall(creases: Option<[[f32; 4]; 4]>) -> Image {
    let mut mesh = json!({ "id": "a/wall", "material": "tar", "indices": [0, 1, 2, 0, 2, 3],
        "vertices": [[6, 0, 0], [-6, 0, 0], [-6, 0, 6], [6, 0, 6]] });
    if let Some(creases) = creases { mesh["creases"] = json!(creases); }
    let frame: Frame = serde_json::from_value(json!({
        "tick": 0, "seconds": 0, "actors": [],
        "camera": { "eye": [0, 14, 3], "target": [0, 0, 3], "up": [0, 0, 1], "fovY": 0.4, "near": 0.1, "far": 200, "focus": 14, "blur": 0 },
    })).unwrap();
    let dynamics: FrameDynamics = serde_json::from_value(json!({
        "version": 1, "signals": {}, "effects": { "srgbInput": true, "tilt": 0 },
        "environment": { "sunAzimuth": 3.1, "sunElevation": 0.9, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0 },
    })).unwrap();
    let mut png = Vec::new();
    save_image(scene(json!([mesh]), json!([])), &frame, Some(&dynamics), ImageOptions { width: SIZE as u32, height: SIZE as u32, indirect_light: false }, &mut png).unwrap();
    let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    data.chunks_exact(4).map(|p| f32::from(p[1])).collect()
}

#[test]
#[ignore = "needs a GPU"]
fn walls_darken_towards_their_creases_only() {
    let plain = wall(None);
    // Seen from the north, the left end of the wall is on the left of the picture.
    let dark = wall(Some([[0., 6., 0., 99.], [0., 6., 12., 99.], [6., 0., 12., 99.], [6., 0., 0., 99.]]));
    let share = |x: [f32; 2], z: [f32; 2]| {
        let pixel = SIZE as f32 / (2. * 14. * 0.2f32.tan());
        let columns = x.map(|x| (SIZE as f32 / 2. + x * pixel) as usize);
        let rows = [z[1], z[0]].map(|z| (SIZE as f32 / 2. - (z - 3.) * pixel) as usize);
        1. - part(&dark, columns, rows) / part(&plain, columns, rows)
    };
    let open = share([0., 2.], [2.5, 3.5]);
    assert!(open.abs() < 0.06, "{open}");
    // The picture shows 2.8 metres to each side of the middle.
    for (name, x, z) in [("ground", [0., 2.], [0.2, 0.4]), ("overhang", [0., 2.], [5.6, 5.8])] {
        let near = share(x, z);
        assert!(near > open + 0.05, "{name}: {near} {open}");
    }
    let none = wall(Some([[99.; 4]; 4]));
    assert!(plain.iter().zip(&none).all(|(a, b)| (a - b).abs() <= 2.));
}

/// A square of one material seen from above, with the same creases at each corner or without any.
fn slab(material: &str, corners: [[f32; 3]; 4], creases: Option<[f32; 4]>) -> Vec<u8> {
    let mut meshes = ground(None, corners);
    meshes[0]["material"] = json!(material);
    if let Some(creases) = creases { meshes[0]["creases"] = json!(vec![creases; 4]); }
    picture(scene(meshes, json!([])), [0., 0.], 24., json!({}), json!({}))
}

#[test]
#[ignore = "needs a GPU"]
fn level_plaster_does_not_weather() {
    let plain = slab("lime", LEVEL, None);
    let creased = slab("lime", LEVEL, Some([99.; 4]));
    let most = plain.iter().zip(&creased).map(|(a, b)| a.abs_diff(*b)).max();
    assert!(most <= Some(1), "{most:?}");
}

#[test]
#[ignore = "needs a GPU"]
fn glass_in_a_roof_looks_like_a_plain_sheet() {
    let sloped = LEVEL.map(|[x, y, _]| [x, y, 0.4 * y]);
    for corners in [LEVEL, sloped] {
        let [glass, sheet] = ["glass", "sheet"].map(|material| slab(material, corners, None));
        let most = glass.iter().zip(&sheet).map(|(a, b)| a.abs_diff(*b)).max();
        assert!(most <= Some(1), "{most:?}");
    }
}

/// A plaster wall in the shade, 40 metres wide and 12 metres high, and what weathering makes of it.
fn weather_on_a_wall(away: f32) -> f32 {
    let look = |creases: Value| {
        let mut mesh = json!({ "id": "a/wall", "material": "lime", "indices": [0, 1, 2, 0, 2, 3],
            "vertices": [[20, 0, 0], [-20, 0, 0], [-20, 0, 12], [20, 0, 12]] });
        if creases.is_array() { mesh["creases"] = creases; }
        let half = 4. / away;
        let frame: Frame = serde_json::from_value(json!({
            "tick": 0, "seconds": 0, "actors": [],
            "camera": { "eye": [0, away, 6], "target": [0, 0, 6], "up": [0, 0, 1], "fovY": 2. * half.atan(), "near": 1, "far": 4000, "focus": away, "blur": 0 },
        })).unwrap();
        let dynamics: FrameDynamics = serde_json::from_value(json!({
            "version": 1, "signals": {}, "effects": { "srgbInput": true, "tilt": 0 },
            "environment": { "sunAzimuth": 3.1, "sunElevation": 0.9, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0 },
        })).unwrap();
        pixels(scene(json!([mesh]), json!([])), &frame, &dynamics, if away > 100. { 20 } else { SIZE as u32 })
    };
    let (plain, worn) = (look(json!(null)), look(json!(vec![[99.; 4]; 4])));
    let most = plain.iter().zip(&worn).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
    f32::from(most)
}

fn pixels(scene: Scene, frame: &Frame, dynamics: &FrameDynamics, size: u32) -> Vec<u8> {
    let mut png = Vec::new();
    save_image(scene, frame, Some(dynamics), ImageOptions { width: size, height: size, indirect_light: false }, &mut png).unwrap();
    let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    data
}

#[test]
#[ignore = "needs a GPU"]
fn walls_weather_up_close_and_are_even_from_afar() {
    let (near, far) = (weather_on_a_wall(20.), weather_on_a_wall(600.));
    assert!(near > 4., "{near}");
    assert!(far <= 1., "{far}");
}

#[test]
#[ignore = "needs a GPU"]
fn both_halves_of_a_window_show_the_same_room() {
    let row = |indices: [usize; 6]| {
        let windows = (0..8).map(|i| {
            let x = 8. - 2. * i as f32;
            json!({ "id": format!("a/window{i}"), "material": "glass", "indices": indices,
                "vertices": [[x, 0, 1], [x - 1.4, 0, 1], [x - 1.4, 0, 2.6], [x, 0, 2.6]] })
        }).collect::<Vec<_>>();
        let frame: Frame = serde_json::from_value(json!({
            "tick": 0, "seconds": 0, "actors": [],
            "camera": { "eye": [3, 14, 2], "target": [0, 0, 2], "up": [0, 0, 1], "fovY": 1, "near": 0.1, "far": 200, "focus": 14, "blur": 0 },
        })).unwrap();
        let dynamics: FrameDynamics = serde_json::from_value(json!({
            "version": 1, "signals": {}, "effects": { "srgbInput": true, "tilt": 0 },
            "environment": { "sunAzimuth": 3.1, "sunElevation": 0.6, "daylight": 0.2, "night": 0.9, "wetness": 0, "rain": 0, "snow": 0 },
        })).unwrap();
        pixels(scene(json!(windows), json!([])), &frame, &dynamics, SIZE as u32)
    };
    let usual = row([0, 1, 2, 0, 2, 3]);
    for other in [[0, 1, 2, 2, 3, 0], [1, 2, 0, 3, 0, 2], [2, 0, 1, 2, 3, 0]] {
        let most = usual.iter().zip(&row(other)).map(|(a, b)| a.abs_diff(*b)).max();
        assert!(most <= Some(1), "{other:?}: {most:?}");
    }
}
