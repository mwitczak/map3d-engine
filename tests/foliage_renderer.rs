#![cfg(not(target_arch = "wasm32"))]
//! Plants in pictures. These draw images and need a GPU: cargo test --test foliage_renderer -- --include-ignored
mod grove;

use grove::*;
use map3d_engine::{foliage::*, save_image, save_planted_image, Frame, FrameDynamics, ImageOptions, Planting, Scene};
use serde_json::{json, Value};

const SIZE: usize = 240;
type Image = Vec<[u8; 3]>;

/// A camera and whatever a test changes about the frame.
struct Shot { eye: [f32; 3], target: [f32; 3], fov: f32, effects: Value, environment: Value, camera: Value, samples: u32, split: bool, fine: bool }

fn shot(eye: [f32; 3], target: [f32; 3], fov: f32) -> Shot {
    Shot { eye, target, fov, effects: json!({}), environment: json!({}), camera: json!({}), samples: 1, split: false, fine: false }
}

fn merged(mut a: Value, b: &Value) -> Value {
    a.as_object_mut().unwrap().extend(b.as_object().unwrap().clone());
    a
}

impl Shot {
    fn frame(&self) -> (Frame, FrameDynamics) {
        let down = (self.eye[0] - self.target[0]).hypot(self.eye[1] - self.target[1]) < 0.1;
        let camera = json!({ "eye": self.eye, "target": self.target, "up": if down { [0, 1, 0] } else { [0, 0, 1] }, "fovY": self.fov, "near": 0.3, "far": 2000, "focus": 20, "blur": 0 });
        let effects = json!({ "srgbInput": true, "tilt": 0, "shadowRange": 120, "crownShading": 0.9, "relief": 0 });
        let environment = json!({ "sunAzimuth": 1.2, "sunElevation": 0.7, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0, "seasons": { "spring": 0, "summer": 1, "autumn": 0, "winter": 0 } });
        (serde_json::from_value(json!({ "tick": 0, "seconds": 0, "actors": [], "camera": merged(camera, &self.camera) })).unwrap(),
            serde_json::from_value(json!({ "version": 1, "signals": {}, "effects": merged(effects, &self.effects), "environment": merged(environment, &self.environment) })).unwrap())
    }

    fn png(&self, scene: Scene, plants: Option<Value>) -> Vec<u8> {
        let (frame, dynamics) = self.frame();
        let atlas = atlas_of(self.fine);
        let foliage = Foliage::new(manifest_of(&pack(), &registry(), &rules(), &atlas)).unwrap();
        let assets = atlas.each_ref().map(|a| &a[..]);
        let tiles: Vec<_> = plants.into_iter().map(|plants| {
            let mut site = site("home", [-512., -512., 512., 512.]);
            site.plants = serde_json::from_value(plants).unwrap();
            ("home".to_owned(), pack_foliage(&compile_foliage(&site, &foliage, SEED).unwrap().tile).unwrap())
        }).collect();
        let options = ImageOptions { width: SIZE as u32, height: SIZE as u32, indirect_light: self.split };
        let mut png = Vec::new();
        save_planted_image(scene, Some(Planting { foliage: &foliage, assets, tiles: &tiles }), &frame, Some(&dynamics), options, self.samples, &mut png).unwrap();
        png
    }

    fn draw(&self, meshes: &[Value], plants: Value) -> Image { decode(&self.png(ground(meshes), Some(plants))) }
}

fn decode(png: &[u8]) -> Image {
    let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut data).unwrap();
    data[..info.buffer_size()].chunks_exact(4).map(|p| [p[0], p[1], p[2]]).collect()
}

/// The ground of the grove with more meshes on it.
fn ground(meshes: &[Value]) -> Scene {
    let mut scene = serde_json::to_value(scene(400.)).unwrap();
    scene["tiles"][0]["meshes"].as_array_mut().unwrap().extend_from_slice(meshes);
    serde_json::from_value(scene).unwrap()
}

/// A wall across the view at `y`, seen from both sides.
fn wall(id: &str, y: f32, [x0, x1]: [f32; 2], [z0, z1]: [f32; 2]) -> Value {
    json!({ "id": id, "material": "wall", "vertices": [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], "indices": [0, 1, 2, 0, 2, 3, 0, 2, 1, 0, 3, 2] })
}

fn one(kind: &str, x: f32, y: f32, height: f32, wide: f32) -> Value { json!([{ "key": "a", "at": [x, y], "kind": kind, "height": height, "diameter": [wide, wide], "yaw": 0 }]) }

fn differ(a: &Image, b: &Image) -> usize { a.iter().zip(b).filter(|(a, b)| a.iter().zip(*b).any(|(a, b)| a.abs_diff(*b) > 6)).count() }

fn mean(image: &Image, part: impl Fn(usize, usize) -> bool) -> f32 {
    let some: Vec<f32> = image.iter().enumerate().filter(|(i, _)| part(i % SIZE, i / SIZE)).map(|(_, p)| p.iter().map(|v| f32::from(*v)).sum::<f32>() / 3.).collect();
    some.iter().sum::<f32>() / some.len() as f32
}

#[test]
#[ignore = "needs a GPU"]
fn a_scene_without_plants_keeps_every_pixel() {
    let s = shot([10., -40., 12.], [0., 0., 4.], 0.8);
    let (frame, dynamics) = s.frame();
    let mut plain = Vec::new();
    save_image(ground(&[wall("w", 0., [-4., 4.], [0., 6.])]), &frame, Some(&dynamics), ImageOptions { width: SIZE as u32, height: SIZE as u32, indirect_light: false }, &mut plain).unwrap();
    assert_eq!(plain, s.png(ground(&[wall("w", 0., [-4., 4.], [0., 6.])]), None), "with a manifest");
    assert_eq!(plain, s.png(ground(&[wall("w", 0., [-4., 4.], [0., 6.])]), Some(json!([]))), "with an empty tile of plants");
}

/// The view narrows with the distance, so a plant keeps its size in the picture.
fn keeps_its_size(samples: u32, split: bool, sides: &[bool], distances: &[f32]) {
    for &above in sides {
        let covers: Vec<usize> = distances.iter().map(|&away| {
            let fov = 2. * (9. / away).atan();
            let mut s = if above { shot([0., 0., away + 8.], [0., 0., 0.], fov) } else { shot([0., -away, 6.], [0., 0., 6.], fov) };
            // Fog would hide the far ones.
            (s.samples, s.split, s.environment) = (samples, split, json!({ "sunElevation": 1.5, "atmosphere": { "fog": 0, "wind": 0, "snowCover": 0, "sunScale": 1 } }));
            differ(&s.draw(&[], one("lolly", 0., 0., 12., 7.)), &s.draw(&[], json!([])))
        }).collect();
        let [least, most] = [covers.iter().min().unwrap(), covers.iter().max().unwrap()];
        assert!(*least > 2500 && *most < least * 5 / 2, "{samples}x, split {split}, above {above}: {covers:?}");
    }
}

#[test]
#[ignore = "needs a GPU"]
fn every_distance_shows_a_plant_of_the_same_size() { keeps_its_size(1, false, &[false], &[22., 60., 88., 130., 300.]); }

#[test]
#[ignore = "needs a GPU"]
fn every_height_shows_a_plant_of_the_same_size_from_above() { keeps_its_size(1, false, &[true], &[22., 60., 88., 130., 300.]); }

#[test]
#[ignore = "needs a GPU"]
fn several_samples_show_the_same_plants() { keeps_its_size(4, false, &[false, true], &[60., 300.]); }

#[test]
#[ignore = "needs a GPU"]
fn indirect_light_shows_the_same_plants() { keeps_its_size(1, true, &[false, true], &[60., 300.]); }

#[test]
#[ignore = "needs a GPU"]
fn indirect_light_with_several_samples_shows_the_same_plants() { keeps_its_size(4, true, &[false, true], &[60., 300.]); }

/// Turns twelve plants a little further each and looks at them from several heights, so that every picture gets its turn.
fn shows_from_everywhere(fine: bool) {
    for elevation in [2f32, 14., 24., 36., 50., 70., 88.] {
        for first in [0., 15.] {
            let (up, out) = elevation.to_radians().sin_cos();
            let mut s = shot([0., -300. * out, 300. * up + 6.], [0., 0., 6.], 2. * (90f32 / 300.).atan());
            (s.fine, s.samples) = (fine, 4);
            s.environment = json!({ "sunElevation": 1.5, "atmosphere": { "fog": 0, "wind": 0, "snowCover": 0, "sunScale": 1 } });
            let row: Vec<_> = (0..12).map(|i| json!({ "key": i.to_string(), "at": [15. * i as f32 - 82.5, 0], "kind": "lolly", "height": 12, "diameter": [7, 7],
                "yaw": (first + 30. * i as f32).to_radians() })).collect();
            let (full, bare) = (s.draw(&[], json!(row)), s.draw(&[], json!([])));
            let mut seen = [0; 12];
            for (i, (a, b)) in full.iter().zip(&bare).enumerate() { if a.iter().zip(b).any(|(a, b)| a.abs_diff(*b) > 6) { seen[i % SIZE * 12 / SIZE] += 1; } }
            let [least, most] = [seen.iter().min().unwrap(), seen.iter().max().unwrap()];
            assert!(*least > 20 && 2 * least > *most, "fine {fine}, {elevation} degrees up, turned by {first}: {seen:?}");
        }
    }
}

#[test]
#[ignore = "needs a GPU"]
fn every_one_of_25_views_shows_the_plant() { shows_from_everywhere(false); }

#[test]
#[ignore = "needs a GPU"]
fn every_one_of_41_views_shows_the_plant() { shows_from_everywhere(true); }

/// Pictures know where their leaves are, so that walls can stand in a crown.
#[test]
#[ignore = "needs a GPU"]
fn walls_and_wires_cover_exactly_what_lies_behind_them() {
    for away in [60., 300f32] {
        let mut s = shot([0., -away, 7.], [0., 0., 7.], 2. * (8. / away).atan());
        // No shadow may fall on the wall.
        s.environment = json!({ "atmosphere": { "fog": 0, "wind": 0, "snowCover": 0, "sunScale": 0 } });
        let seen = |y: f32| {
            let wall = [wall("w", y, [-20., 20.], [0., 14.])];
            // Leaves are purple and the wall is red.
            s.draw(&wall, one("lolly", 0., 0., 12., 8.)).iter().filter(|[r, g, b]| *b > 24 && 3 * u32::from(*b) > u32::from(*r) && u32::from(*b) > 5 * u32::from(*g) / 4).count()
        };
        let [front, before, middle, behind] = [-6., -2.5, 0., 6.].map(seen);
        assert!(front < 60 && behind > 2500, "{away} m: {front} {behind}");
        assert!(before < middle && middle <= behind + 60 && middle > behind / 4, "{away} m: {front} {before} {middle} {behind}");
        // Thin bars in front of the crown stay whole, those behind it do not.
        let bar = |y: f32| [wall("w", y, [-20., 20.], [7.9, 8.1])];
        let shown = |bars: &[Value], plants: &Value| differ(&s.draw(bars, plants.clone()), &s.draw(&[], plants.clone()));
        let plant = one("lolly", 0., 0., 12., 8.);
        let [front, behind] = [-6., 6.].map(|y| shown(&bar(y), &plant));
        let open = shown(&bar(-6.), &json!([]));
        assert!(front * 100 > open * 97 && behind < open * 4 / 5 && behind > 0, "{away} m: {front} {behind} of {open}");
    }
}

#[test]
#[ignore = "needs a GPU"]
fn light_follows_the_sun_around_a_plant_at_any_distance() {
    for away in [60., 300f32] {
        let fov = 2. * (8. / away).atan();
        let crown = |azimuth: f32| {
            let mut s = shot([0., -away, 7.], [0., 0., 7.], fov);
            s.environment = json!({ "sunAzimuth": azimuth, "sunElevation": 0.4, "atmosphere": { "fog": 0, "wind": 0, "snowCover": 0, "sunScale": 1 } });
            let image = s.draw(&[], one("lolly", 0., 0., 12., 8.));
            let side = |from: usize, to: usize| mean(&image, |x, y| (from..to).contains(&x) && (90..130).contains(&y));
            [side(80, 112), side(128, 160)]
        };
        // West and east. Nothing of the light may be baked into the plant.
        let sides = [crown(1.5 * std::f32::consts::PI), crown(0.5 * std::f32::consts::PI)];
        let [west, east] = sides;
        assert!((west[0] - west[1]) * (east[0] - east[1]) < 0., "{away} m: the bright side changes: {sides:?}");
        assert!((west[0] - west[1]).abs() > 4. && (east[0] - east[1]).abs() > 4., "{away} m: {sides:?}");
    }
}

#[test]
#[ignore = "needs a GPU"]
fn wood_remains_when_the_leaves_have_fallen() {
    for away in [60., 300f32] {
        let mut s = shot([0., -away, 7.], [0., 0., 7.], 2. * (8. / away).atan());
        let count = |s: &Shot, kind: &str| differ(&s.draw(&[], one(kind, 0., 0., 12., 8.)), &s.draw(&[], json!([])));
        let summer = ["lolly", "spike"].map(|k| count(&s, k));
        s.environment = json!({ "seasons": { "spring": 0, "summer": 0, "autumn": 0, "winter": 1 } });
        let winter = ["lolly", "spike"].map(|k| count(&s, k));
        assert!(winter[0] * 3 < summer[0] * 2 && winter[0] > 60, "{away} m: {summer:?} {winter:?}");
        assert!(winter[1] * 10 > summer[1] * 8, "{away} m, evergreen: {summer:?} {winter:?}");
    }
}

#[test]
#[ignore = "needs a GPU"]
fn plants_cast_shadows_show_in_wet_ground_and_give_way_to_a_cutaway() {
    // Only the ground north of the plant is in view.
    let mut s = shot([0., 14., 30.], [0., 14.1, 0.], 0.5);
    s.environment = json!({ "sunAzimuth": std::f32::consts::PI, "sunElevation": 0.6 });
    for (near, away) in [(json!({}), "near"), (json!({ "nearShadowRange": 40 }), "in the near map")] {
        s.effects = near;
        let shadow = differ(&s.draw(&[], one("lolly", 0., 0., 12., 7.)), &s.draw(&[], json!([])));
        assert!(shadow > 1500, "{away}: {shadow}");
    }
    let mut s = shot([0., -30., 4.], [0., -8., 0.], 0.7);
    s.effects = json!({ "reflections": 1, "wetMirror": 0 });
    s.environment = json!({ "wetness": 1, "puddles": 1 });
    let below = |s: &Shot| { let (a, b) = (s.draw(&[], one("lolly", 0., 0., 12., 7.)), s.draw(&[], json!([]))); (150..SIZE).map(|y| (0..SIZE).filter(|x| a[y * SIZE + x] != b[y * SIZE + x]).count()).sum::<usize>() };
    let wet = below(&s);
    s.effects = json!({});
    assert!(wet > below(&s) + 200, "a reflection in wet ground: {wet} {}", below(&s));
    let mut s = shot([0., -30., 8.], [0., 10., 4.], 0.7);
    let count = |s: &Shot| differ(&s.draw(&[], one("lolly", 0., 0., 12., 7.)), &s.draw(&[], json!([])));
    let whole = count(&s);
    s.camera = json!({ "cutaway": { "center": [0, 10, 4], "radius": 3 } });
    let cut = count(&s);
    assert!(cut * 5 < whole * 4, "the way to the middle is free: {cut} of {whole}");
}

const LEAVES: [f32; 4] = [0., 0., 256., 256.];

/// A closed wood with a glade, or with single trees alone.
fn wood(canopy: bool) -> FoliageTile {
    let mut s = site("home", LEAVES);
    s.stands = serde_json::from_value(json!([{ "key": "w", "role": "dense", "rings": [[[10, 10], [246, 10], [246, 246], [10, 246]]] }])).unwrap();
    s.openings = vec![vec![[100., 100.], [156., 100.], [156., 156.], [100., 156.]]];
    let mut tile = compile_foliage(&s, &foliage(), SEED).unwrap().tile;
    if !canopy { (tile.canopy, tile.overhang) = Default::default(); }
    tile
}

fn seen(s: &Shot, tile: Option<&FoliageTile>) -> Image {
    let (frame, dynamics) = s.frame();
    let atlas = atlas_of(s.fine);
    let foliage = Foliage::new(manifest_of(&pack(), &registry(), &rules(), &atlas)).unwrap();
    let tiles: Vec<_> = tile.map(|t| ("home".to_owned(), pack_foliage(t).unwrap())).into_iter().collect();
    let mut png = Vec::new();
    save_planted_image(scene(400.), Some(Planting { foliage: &foliage, assets: atlas.each_ref().map(|a| &a[..]), tiles: &tiles }), &frame, Some(&dynamics),
        ImageOptions { width: SIZE as u32, height: SIZE as u32, indirect_light: s.split }, s.samples, &mut png).unwrap();
    decode(&png)
}

#[test]
#[ignore = "needs a GPU"]
fn a_canopy_takes_over_without_a_gap_and_keeps_glades_open() {
    for (samples, split, heights) in [(1, false, &[240f32, 310., 700.][..]), (4, false, &[310.]), (1, true, &[600.])] {
        for &height in heights {
            let mut s = shot([128., 128., height], [128., 128., 0.], 2. * (140. / height).atan());
            (s.samples, s.split) = (samples, split);
            s.environment = json!({ "sunElevation": 1.4, "atmosphere": { "fog": 0, "wind": 0, "snowCover": 0, "sunScale": 1 } });
            let (full, trees, bare) = (seen(&s, Some(&wood(true))), seen(&s, Some(&wood(false))), seen(&s, None));
            // Pixels to metres: the picture is 280 m wide.
            let part = |image: &Image, low: f32, high: f32| {
                let inside = |v: usize| { let m = (v as f32 + 0.5) / SIZE as f32 * 280. - 12.; m > low && m < high };
                let all: Vec<_> = (0..SIZE * SIZE).filter(|i| inside(i % SIZE) && inside(i / SIZE)).collect();
                all.iter().filter(|i| image[**i].iter().zip(bare[**i]).any(|(a, b)| a.abs_diff(b) > 6)).count() * 100 / all.len()
            };
            let west = |image: &Image| { let all: Vec<_> = (0..SIZE * SIZE).filter(|i| (45..75).contains(&(i % SIZE)) && (60..180).contains(&(i / SIZE))).collect();
                all.iter().filter(|i| image[**i].iter().zip(bare[**i]).any(|(a, b)| a.abs_diff(b) > 6)).count() * 100 / all.len() };
            // Between single trees the ground shows, but not through a canopy.
            let least = if height > 360. { 95 } else { west(&trees) - 1 };
            assert!(west(&full) >= least, "{samples}x {split} from {height} m: {} and {}", west(&full), west(&trees));
            assert!(part(&full, 116., 140.) < 10, "{samples}x {split} from {height} m: the glade is {} % full", part(&full, 116., 140.));
        }
    }
}

#[test]
#[ignore = "needs a GPU"]
fn a_canopy_follows_the_seasons_and_gives_way_to_a_cutaway() {
    let mut s = shot([128., -400., 260.], [128., 128., 0.], 0.5);
    s.environment = json!({ "atmosphere": { "fog": 0, "wind": 0, "snowCover": 0, "sunScale": 1 } });
    let summer = seen(&s, Some(&wood(true)));
    s.environment["seasons"] = json!({ "spring": 0, "summer": 0, "autumn": 0, "winter": 1 });
    assert!(differ(&summer, &seen(&s, Some(&wood(true)))) > 4000, "leaves have fallen");
    s.environment.as_object_mut().unwrap().remove("seasons");
    s.environment["atmosphere"]["snowCover"] = json!(1);
    assert!(differ(&summer, &seen(&s, Some(&wood(true)))) > 4000, "snow lies on the crowns");
    s.environment["atmosphere"]["snowCover"] = json!(0);
    s.camera = json!({ "cutaway": { "center": [128, 60, 2], "radius": 30 } });
    assert!(differ(&summer, &seen(&s, Some(&wood(true)))) > 1500, "the way to the middle is free");
}

#[test]
#[ignore = "needs a GPU"]
fn a_canopy_casts_a_shadow_beside_the_wood() {
    // Only the ground north of the wood is in view, from far enough away that the wood is one surface.
    let mut s = shot([128., 262., 420.], [128., 262.1, 0.], 0.03);
    s.effects = json!({ "shadowRange": 700 });
    s.environment = json!({ "sunAzimuth": std::f32::consts::PI, "sunElevation": 0.35, "atmosphere": { "fog": 0, "wind": 0, "snowCover": 0, "sunScale": 1 } });
    let dark = |tile: &FoliageTile| mean(&seen(&s, Some(tile)), |_, _| true);
    let (canopy, trees, bare) = (dark(&wood(true)), dark(&wood(false)), mean(&seen(&s, None), |_, _| true));
    assert!(canopy < bare - 8. && trees < bare - 8., "{canopy} {trees} {bare}");
}
