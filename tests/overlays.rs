//! Decals and particles: the frame contract and, with a GPU, the images.
//! cargo test --test overlays -- --include-ignored
use map3d_engine::{validate_frame, Blend, DecalShape, FrameInput, MAX_DECALS, MAX_PARTICLES};
use serde_json::{json, Value};

const DYNAMIC: &str = include_str!("../fixtures/dynamic.json");

fn with(key: &str, value: Value) -> Value {
    let mut frame: Value = serde_json::from_str(DYNAMIC).unwrap();
    frame["dynamics"][key] = value;
    frame
}

fn checked(frame: &Value) -> Result<(), String> {
    let (frame, dynamics) = serde_json::from_str::<FrameInput>(&frame.to_string())
        .map_err(|e| e.to_string())?.into_parts();
    validate_frame(&frame, dynamics.as_ref())
}

fn edited(base: &Value, field: &str, value: Value) -> Value {
    let mut item = base.clone();
    item[field] = value;
    item
}

#[test]
fn omitted_and_empty_overlays_read_and_write_the_same_frame() {
    let plain: FrameInput = serde_json::from_str(DYNAMIC).unwrap();
    let mut empty = with("decals", json!([]));
    empty["dynamics"]["particles"] = json!([]);
    let empty: FrameInput = serde_json::from_value(empty).unwrap();
    let text = serde_json::to_string(&plain).unwrap();
    assert_eq!(serde_json::to_string(&empty).unwrap(), text);
    assert!(!text.contains("decals") && !text.contains("particles"));
}

#[test]
fn decals_have_defaults_and_survive_a_round_trip() {
    let input: FrameInput = serde_json::from_value(with("decals", json!([
        { "at": [1, 2, 0], "width": 2, "length": 4 },
        { "at": [0, 0, 1], "width": 0.2, "length": 3, "yaw": -1.5, "normal": [0, 1, 2], "color": [0.25, 0.5, 1],
          "alpha": 0.5, "shape": "track", "softness": 0.25, "bias": 0.125 },
    ]))).unwrap();
    let text = serde_json::to_string(&input).unwrap();
    let decals = &input.dynamics.as_ref().unwrap().decals;
    let d = &decals[0];
    assert_eq!((d.yaw, d.normal, d.color, d.alpha), (0., None, [0.; 3], 1.));
    assert_eq!((d.shape, d.softness, d.bias), (DecalShape::Rectangle, 0., 0.02));
    assert_eq!((decals[1].shape, decals[1].normal), (DecalShape::Track, Some([0., 1., 2.])));
    let again: FrameInput = serde_json::from_str(&text).unwrap();
    assert_eq!(serde_json::to_string(&again).unwrap(), text);
    checked(&serde_json::from_str(&text).unwrap()).unwrap();
}

#[test]
fn particles_have_defaults_and_survive_a_round_trip() {
    let input: FrameInput = serde_json::from_value(with("particles", json!([
        { "at": [1, 2, 3], "size": 2, "color": [0.5, 0.5, 0.5] },
        { "at": [0, 0, 1], "size": 0.125, "color": [8, 4, 1], "alpha": 0.5, "softness": 0, "blend": "additive" },
    ]))).unwrap();
    let text = serde_json::to_string(&input).unwrap();
    let particles = &input.dynamics.as_ref().unwrap().particles;
    assert_eq!((particles[0].alpha, particles[0].softness, particles[0].blend), (1., None, Blend::Alpha));
    assert_eq!((particles[1].softness, particles[1].blend), (Some(0.), Blend::Additive));
    let again: FrameInput = serde_json::from_str(&text).unwrap();
    assert_eq!(serde_json::to_string(&again).unwrap(), text);
    checked(&serde_json::from_str(&text).unwrap()).unwrap();
}

#[test]
fn malformed_overlays_are_rejected_with_a_reason() {
    let decal = json!({ "at": [0, 0, 0], "width": 1, "length": 1 });
    let particle = json!({ "at": [0, 0, 0], "size": 1, "color": [1, 1, 1] });
    for (key, base, reason, cases) in [
        ("decals", &decal, "invalid decal", vec![
            ("width", json!(0)), ("width", json!(-1)), ("length", json!(20_000)), ("color", json!([0, 1.1, 0])),
            ("alpha", json!(1.5)), ("softness", json!(-0.1)), ("bias", json!(2)), ("normal", json!([0, 0, 0])),
            ("at", json!([1e39, 0, 0])), ("yaw", json!(1e39)), ("normal", json!([1e30, 0, 0])),
        ]),
        ("particles", &particle, "invalid particle", vec![
            ("size", json!(0)), ("size", json!(20_000)), ("color", json!([1.1, 0, 0])), ("color", json!([-1, 0, 0])),
            ("alpha", json!(-0.1)), ("softness", json!(-1)), ("at", json!([0, 1e39, 0])),
        ]),
    ] {
        checked(&with(key, json!([base]))).unwrap();
        for (field, value) in cases {
            let error = checked(&with(key, json!([base, edited(base, field, value.clone())]))).unwrap_err();
            assert!(error.contains(reason), "{key} {field} {value}: {error}");
        }
        for (field, value) in [("at", json!([0, 0])), ("alpha", Value::Null), ("typo", json!(1)),
            ("normal", Value::Null), ("softness", Value::Null), ("shape", json!("star")), ("blend", json!("multiply"))] {
            assert!(checked(&with(key, json!([edited(base, field, value)]))).is_err(), "{key} {field}");
        }
        for list in [Value::Null, json!({}), json!([[0, 0, 0]])] { assert!(checked(&with(key, list)).is_err()); }
    }
    // Light can be brighter than any colour.
    let mut spark = edited(&particle, "color", json!([8, 8, 8]));
    assert!(checked(&with("particles", json!([spark]))).is_err());
    spark["blend"] = json!("additive");
    checked(&with("particles", json!([spark]))).unwrap();
}

#[test]
fn a_frame_holds_a_limited_number_of_overlays() {
    let (mut frame, mut dynamics) = serde_json::from_value::<FrameInput>(with("decals", json!([
        { "at": [0, 0, 0], "width": 1, "length": 1 }
    ]))).unwrap().into_parts();
    frame.seconds = 0.;
    let data = dynamics.as_mut().unwrap();
    data.decals = vec![data.decals[0].clone(); MAX_DECALS];
    validate_frame(&frame, Some(data)).unwrap();
    data.decals.push(data.decals[0].clone());
    assert_eq!(validate_frame(&frame, Some(data)).unwrap_err(), "too many decals");
    data.decals.clear();
    let particle = serde_json::from_value(json!({ "at": [0, 0, 0], "size": 1, "color": [1, 1, 1] })).unwrap();
    data.particles = vec![particle; MAX_PARTICLES + 1];
    assert_eq!(validate_frame(&frame, Some(data)).unwrap_err(), "too many particles");
    data.particles.pop();
    validate_frame(&frame, Some(data)).unwrap();
}

#[cfg(not(target_arch = "wasm32"))]
mod images {
    use super::*;
    use map3d_engine::{save_image, ImageOptions};

    const SIZE: u32 = 200;

    /// A grey floor with a wall across the back, seen from above under an even sky.
    fn draw(indirect_light: bool, overlays: Value) -> Vec<u8> {
        let quad = |id: &str, v: Value| json!({ "id": id, "material": "grey", "vertices": v, "indices": [0, 1, 2, 0, 2, 3] });
        let scene = json!({
            "format": 1, "generator": 1, "seed": 1, "packs": [], "models": {},
            "materials": { "grey": { "color": [0.6, 0.6, 0.6], "roughness": 1, "metallic": 0 } },
            "tiles": [{ "id": "a", "instances": [], "meshes": [
                quad("floor", json!([[-40, -40, 0], [40, -40, 0], [40, 40, 0], [-40, 40, 0]])),
                quad("wall", json!([[-40, 6, 0], [40, 6, 0], [40, 6, 6], [-40, 6, 6]])),
            ] }],
        });
        let mut dynamics = json!({
            "version": 1, "signals": {},
            "environment": { "sunAzimuth": 3, "sunElevation": 1, "daylight": 1, "night": 0, "wetness": 0, "rain": 0, "snow": 0 },
        });
        dynamics.as_object_mut().unwrap().extend(overlays.as_object().unwrap().clone());
        let frame = json!({
            "tick": 0, "seconds": 0, "actors": [], "dynamics": dynamics,
            "camera": { "eye": [0, -16, 12], "target": [0, 0, 0], "up": [0, 0, 1],
                "fovY": 0.8, "near": 0.1, "far": 200, "focus": 20, "blur": 0 },
        });
        let (frame, dynamics) = serde_json::from_value::<FrameInput>(frame).unwrap().into_parts();
        let mut png = Vec::new();
        save_image(serde_json::from_value(scene).unwrap(), &frame, dynamics.as_ref(),
            ImageOptions { width: SIZE, height: SIZE, indirect_light }, &mut png).unwrap();
        let mut reader = png::Decoder::new(&png[..]).read_info().unwrap();
        let mut data = vec![0; reader.output_buffer_size()];
        reader.next_frame(&mut data).unwrap();
        data
    }

    fn middle(image: &[u8]) -> [i32; 3] {
        let at = ((SIZE / 2 * SIZE + SIZE / 2) * 4) as usize;
        [0, 1, 2].map(|i| i32::from(image[at + i]))
    }

    #[test]
    #[ignore = "needs a GPU"]
    fn empty_lists_and_clear_overlays_leave_the_image_alone() {
        for indirect in [false, true] {
            let plain = draw(indirect, json!({}));
            assert_eq!(draw(indirect, json!({ "decals": [], "particles": [] })), plain);
            assert_eq!(draw(indirect, json!({ "decals": [{ "at": [0, 0, 0], "width": 9, "length": 9, "alpha": 0 }] })), plain);
        }
    }

    #[test]
    #[ignore = "needs a GPU"]
    fn a_decal_in_the_colour_of_the_floor_disappears_in_it() {
        for indirect in [false, true] {
            let plain = draw(indirect, json!({}));
            let same = draw(indirect, json!({ "decals": [{ "at": [0, 0, 0], "width": 8, "length": 8, "color": [0.6, 0.6, 0.6] }] }));
            let worst = plain.iter().zip(&same).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
            assert!(worst <= 3, "lit differently from the floor by {worst}, indirect {indirect}");
        }
    }

    #[test]
    #[ignore = "needs a GPU"]
    fn decals_darken_the_floor_and_stay_behind_the_wall() {
        for indirect in [false, true] {
            let plain = draw(indirect, json!({}));
            let shadow = |y: f32| draw(indirect, json!({ "decals": [{ "at": [0, y, 0], "width": 3, "length": 3, "shape": "ellipse", "softness": 1 }] }));
            assert!(middle(&shadow(0.))[1] < middle(&plain)[1] / 2);
            // Ten metres behind a wall of six metres.
            assert_eq!(shadow(10.), plain);
        }
    }

    #[test]
    #[ignore = "needs a GPU"]
    fn sparks_do_not_colour_the_surfaces_around_them() {
        let plain = draw(true, json!({}));
        let sparks: Vec<_> = (-3..=3).map(|x| json!({ "at": [x, 5.5, 0.5], "size": 0.4, "color": [8, 0, 0], "blend": "additive" })).collect();
        let lit = draw(true, json!({ "particles": sparks }));
        // The sparks cover only a few rows near the foot of the wall.
        let changed = |rows: std::ops::Range<u32>| {
            let part = (rows.start * SIZE * 4) as usize..(rows.end * SIZE * 4) as usize;
            plain[part.clone()].iter().zip(&lit[part]).any(|(a, b)| a != b)
        };
        assert!(changed(0..SIZE / 2), "the sparks are visible");
        assert!(!changed(SIZE / 2..SIZE), "the floor in front stays as it was");
        let rows = (0..SIZE).filter(|&y| changed(y..y + 1)).count();
        assert!(rows <= 8, "light spread over {rows} rows");
    }

    #[test]
    #[ignore = "needs a GPU"]
    fn smoke_covers_and_sparks_add_and_both_fade_towards_surfaces() {
        for indirect in [false, true] {
            let plain = draw(indirect, json!({}));
            let one = |blend: &str, color: Value, softness: f32| draw(indirect, json!({ "particles": [
                { "at": [0, 0, 0.5], "size": 3, "color": color, "softness": softness, "blend": blend }] }));
            let base = middle(&plain);
            let smoke = middle(&one("alpha", json!([0, 0, 0]), 0.));
            assert!(smoke[1] < base[1] / 2, "smoke {smoke:?} over {base:?}");
            let spark = middle(&one("additive", json!([0.5, 0, 0]), 0.));
            assert!(spark[0] > base[0] && (spark[1] - base[1]).abs() <= 6, "spark {spark:?} over {base:?}");
            // The floor is less than a metre behind, so a long fade nearly hides the smoke.
            let faded = middle(&one("alpha", json!([0, 0, 0]), 20.));
            assert!(faded[1] > smoke[1] && faded[1] > base[1] * 9 / 10, "faded {faded:?}");
        }
    }
}
