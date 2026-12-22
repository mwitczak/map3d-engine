#![cfg(not(target_arch = "wasm32"))]
//! These draw images. Run with a GPU: cargo test --test indirect -- --ignored
use map3d_engine::{save_image, save_png, Frame, FrameDynamics, ImageOptions, Scene};
use serde_json::json;

const SIZE: u32 = 240;

fn quad(id: &str, material: &str, v: [[f32; 3]; 4]) -> serde_json::Value {
    json!({ "id": id, "material": material, "vertices": v, "indices": [0, 1, 2, 0, 2, 3] })
}

fn scene(wall: bool) -> Scene {
    let mut meshes = vec![quad("floor", "grey", [[-40., -40., 0.], [40., -40., 0.], [40., 40., 0.], [-40., 40., 0.]])];
    if wall {
        meshes.push(quad("wall", "red", [[-6., 2., 0.], [6., 2., 0.], [6., 2., 6.], [-6., 2., 6.]]));
    }
    serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "packs": [], "models": {},
        "materials": {
            "grey": { "color": [0.6, 0.6, 0.6], "roughness": 1, "metallic": 0 },
            "red": { "color": [0.9, 0.1, 0.1], "roughness": 1, "metallic": 0 },
        },
        "tiles": [{ "id": "a", "meshes": meshes, "instances": [] }],
    })).unwrap()
}

fn frame() -> Frame {
    serde_json::from_value(json!({
        "tick": 0, "seconds": 0, "actors": [],
        "camera": { "eye": [0, -16, 12], "target": [0, 0, 0], "up": [0, 0, 1],
            "fovY": 0.8, "near": 0.1, "far": 200, "focus": 20, "blur": 0 },
    })).unwrap()
}

fn overcast() -> FrameDynamics {
    serde_json::from_value(json!({
        "version": 1, "signals": {},
        "environment": { "sunAzimuth": 2, "sunElevation": 0.8, "daylight": 1, "night": 0,
            "wetness": 0, "rain": 0, "snow": 0,
            "atmosphere": { "fog": 0, "wind": 0, "sunScale": 0, "snowCover": 0 } },
    })).unwrap()
}

fn draw(wall: bool, indirect_light: bool) -> Vec<u8> {
    draw_in(wall, indirect_light, None)
}

fn draw_in(wall: bool, indirect_light: bool, dynamics: Option<&FrameDynamics>) -> Vec<u8> {
    let mut png = Vec::new();
    let options = ImageOptions { width: SIZE, height: SIZE, indirect_light };
    save_image(scene(wall), &frame(), dynamics, options, &mut png).unwrap();
    pixels(&png)
}

fn pixels(png: &[u8]) -> Vec<u8> {
    let mut reader = png::Decoder::new(png).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    reader.next_frame(&mut data).unwrap();
    data
}

fn mean(image: &[u8], x: u32, y: u32) -> [f32; 3] {
    let mut sum = [0.; 3];
    for j in y - 4..y + 4 {
        for i in x - 4..x + 4 {
            for (c, s) in sum.iter_mut().enumerate() {
                *s += f32::from(image[((j * SIZE + i) * 4) as usize + c]) / 64.;
            }
        }
    }
    sum
}

#[test]
#[ignore = "needs a GPU"]
fn open_ground_keeps_the_full_sky() {
    let sky = overcast();
    let (off, on) = (draw_in(false, false, Some(&sky)), draw_in(false, true, Some(&sky)));
    let middle = &off[((SIZE / 2 * SIZE + SIZE / 2) * 4) as usize..][..4];
    let worst = on.chunks_exact(4).flat_map(|p| p.iter().zip(middle))
        .map(|(a, b)| a.abs_diff(*b)).max().unwrap();
    assert!(worst <= 2, "open ground changed by {worst}");
}

#[test]
#[ignore = "needs a GPU"]
fn a_lit_wall_colours_the_ground_beside_it_and_not_far_away() {
    let (off, on) = (draw(true, false), draw(true, true));
    let red = |image: &[u8], x, y| { let [r, g, _] = mean(image, x, y); r - g };
    let near = red(&on, 120, 112) - red(&off, 120, 112);
    let far = red(&on, 120, 230) - red(&off, 120, 230);
    assert!(near > 4., "no colour beside the wall: {near}");
    assert!(far.abs() < near / 3., "colour spreads too far: {far} of {near}");
}

#[test]
#[ignore = "needs a GPU"]
fn images_repeat_and_the_default_stays_unchanged() {
    assert_eq!(draw(true, true), draw(true, true));
    let mut plain = Vec::new();
    save_png(scene(true), &frame(), SIZE, SIZE, &mut plain).unwrap();
    assert_eq!(pixels(&plain), draw(true, false));
}
