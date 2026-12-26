//! A small set of plants that belong to no real country: a lollipop, a spike and a tuft, with pictures made here.
#![allow(dead_code)]
use map3d_engine::{content_hash, foliage::*, Scene, Source};
use serde_json::{json, Value};

pub const SEED: u32 = 11;

pub fn source(pack: &Value) -> Source {
    let text = pack.to_string();
    Source { sha256: content_hash(&text), text, priority: 0 }
}

fn part(shape: &str, material: &str, center: [f32; 3], size: [f32; 3], yaw: f32, tilt: f32) -> Value {
    json!({ "shape": shape, "material": material, "center": center, "size": size, "yaw": yaw, "tilt": tilt, "repeat": 1, "taper": 1 })
}

/// A trunk with `count` cards around a middle at `z`.
fn tree(leaf: &str, count: usize, z: f32, radius: f32, card: f32) -> Value {
    let mut parts = vec![part("stem", "stick", [0., 0., 0.5 * z], [0.4, 0.4, z], 0., 0.)];
    for i in 0..count {
        let up = 1. - 2. * (i as f32 + 0.5) / count as f32;
        parts.push(part("card", leaf, [radius * 0.7 * (1. - up * up).sqrt(), 0., z + radius * 0.7 * up], [card, card, 1.], i as f32 * 2.4, 0.9 * up - 0.7));
    }
    json!({ "parts": parts })
}

pub fn pack() -> Value {
    let plain = |c: [f32; 3]| json!({ "color": c, "roughness": 0.9, "metallic": 0 });
    json!({
        "format": 1, "id": "grove", "version": "1.0.0", "minEngine": "0.4.0",
        "materials": { "stick": plain([0.5, 0.4, 0.3]), "puff": plain([0.7, 0.3, 0.5]), "spine": plain([0.2, 0.4, 0.5]), "earth": plain([0.5, 0.5, 0.45]), "wall": plain([0.8, 0.2, 0.1]) },
        "finishes": { "stick": "bark", "earth": "asphalt" },
        "weather": { "wet": ["earth"], "snow": ["earth"] },
        "cards": { "puff": { "shape": "spray", "bare": { "spring": 0, "summer": 0, "autumn": 0.5, "winter": 1 } }, "spine": { "shape": "branch" } },
        "models": {
            "lolly/0": tree("puff", 30, 7., 3., 2.4), "lolly/1": tree("puff", 16, 7., 3., 3.), "lolly/2": tree("puff", 8, 7., 3., 4.),
            "spike/0": tree("spine", 30, 9., 2., 2.), "spike/1": tree("spine", 16, 9., 2., 2.6), "spike/2": tree("spine", 8, 9., 2., 3.2),
            "tuft/0": tree("puff", 12, 0.8, 0.8, 1.), "tuft/1": tree("puff", 8, 0.8, 0.8, 1.2), "tuft/2": tree("puff", 5, 0.8, 0.8, 1.4), "tuft/3": tree("puff", 3, 0.8, 0.8, 1.6),
        }
    })
}

fn form(key: &str, leaves: &str, layer: Option<u32>, size: [f32; 3], crown: [f32; 3], shrub: bool) -> Value {
    let models = [0, 1, 2].map(|i| format!("{key}/{i}"));
    let first = if leaves == "puff" { 0 } else { 6 };
    let mut f = json!({
        "key": key, "models": models, "size": size, "crown": crown, "leaves": leaves,
        "wood": { "foot": [0.3, 0.25, 0.2], "trunk": [0.5, 0.4, 0.3], "twig": [0.3, 0.2, 0.15], "footHeight": 0.1 },
        "sprays": [first, 6], "bend": 0.4, "transmission": 0.8, "shrub": shrub,
    });
    if let Some(layer) = layer { f["layer"] = json!(layer) } else { f["far"] = json!(format!("{key}/3")) }
    f
}

pub fn registry() -> Value {
    json!([
        form("lolly", "puff", Some(0), [6., 6., 10.], [4., 10., 3.], false), form("spike", "spine", Some(1), [4., 4., 11.], [7., 11., 2.], false),
        form("tuft", "puff", None, [1.6, 1.6, 1.6], [0., 1.6, 0.8], true),
    ])
}

pub fn rules() -> Value {
    let share = |key: &str, weight: f32| json!({ "key": key, "weight": weight });
    json!({
        "version": 1,
        "habitats": [
            { "role": "wood", "stemsPerHa": [180, 260], "minSpacing": 4, "patch": [30, 60], "mixing": 0.2, "ages": [0, 1, 4, 1],
              "forms": [share("lolly", 3.), share("spike", 1.)], "fringe": { "role": "edge", "depth": [6, 16] } },
            { "role": "dense", "stemsPerHa": [420, 520], "minSpacing": 3, "patch": [30, 60], "mixing": 0.2, "ages": [0, 0, 1, 1],
              "forms": [share("lolly", 3.), share("spike", 1.)], "fringe": { "role": "edge", "depth": [6, 12] } },
            { "role": "edge", "stemsPerHa": [200, 400], "minSpacing": 3, "patch": [10, 24], "mixing": 0.5, "ages": [1, 2, 2, 0], "forms": [share("lolly", 1.), share("tuft", 2.)] },
            { "role": "hedge", "stemsPerHa": [100, 100], "minSpacing": 1, "patch": [4, 8], "mixing": 0.3, "ages": [0, 1, 2, 0], "forms": [share("tuft", 1.)],
              "row": { "spacing": 1.5, "jitter": 0.2, "aligned": true, "gaps": 0.03 } },
            { "role": "alley", "stemsPerHa": [100, 100], "minSpacing": 6, "patch": [80, 80], "mixing": 0, "ages": [0, 0, 1, 0], "forms": [share("lolly", 1.)], "row": { "spacing": 9 } },
        ],
        "aliases": { "Lollus major": "lolly" },
        "growth": { "lolly": { "height": [8, 14], "diameter": [4, 8] }, "spike": { "height": [9, 16], "diameter": [3, 5] }, "tuft": { "height": [0.8, 2.4], "diameter": [1, 2.4] } },
    })
}

/// Pictures of a ball of leaves over a post, the same from every side, and masks that are leaves in one half.
/// `fine` ones have 41 views instead of 25.
pub fn atlas_of(fine: bool) -> [Vec<u8>; 4] {
    let ([side, high], pitch, mask) = if fine { ([896usize, 768usize], 128usize, 256usize) } else { ([480, 480], 96, 128) };
    let (layers, half) = (2usize, 0.5 * pitch as f32);
    let mut out = [vec![0; side * high * layers * 4], vec![0; side * high * layers * 4], vec![0; side * high * layers * 2], vec![0; mask * mask * 12 * 4]];
    for layer in 0..layers {
        for y in 0..high {
            for x in 0..side {
                let i = (layer * high + y) * side + x;
                let local = |v: usize| ((v % pitch) as f32 + 0.5 - half) / (half - 8.);
                let (u, v) = (local(x), -local(y));
                let ball = 0.5 - u * u - (v - 0.25) * (v - 0.25);
                let leaf = ball > 0.;
                let post = u.abs() < 0.06 && v.abs() < 0.95;
                if u.abs() > 1. || v.abs() > 1. { continue; }
                out[0][4 * i..4 * i + 4].copy_from_slice(&[180, 90, 140, if leaf { 255 } else { 0 }]);
                out[1][4 * i..4 * i + 4].copy_from_slice(&[128, 128, (128. + 127. * ball.max(0.).sqrt()) as u8, 200]);
                out[2][2 * i..2 * i + 2].copy_from_slice(&[if post { 255 } else { 0 }, 128]);
            }
        }
    }
    for (i, p) in out[3].chunks_exact_mut(4).enumerate() {
        let (x, y) = (i % mask, i / mask % mask);
        let (u, v) = (2. * x as f32 / mask as f32 - 1., 2. * y as f32 / mask as f32 - 1.);
        p.copy_from_slice(&[if u * u + v * v < 0.8 { 255 } else { 0 }, if u.abs() < 0.06 { 255 } else { 0 }, 128, 128]);
    }
    out
}

pub fn atlas() -> [Vec<u8>; 4] { atlas_of(false) }

pub fn manifest_of(pack: &Value, registry: &Value, rules: &Value, atlas: &[Vec<u8>; 4]) -> Manifest {
    use sha2::{Digest, Sha256};
    let text = |v: &Value| v.to_string();
    let (n, pitch, width, height, mask) = if atlas[0].len() == 480 * 480 * 8 { (3, 96, 480, 480, 128) } else { (4, 128, 896, 768, 256) };
    let assets = atlas.iter().zip(["A", "B", "C", "D"]).map(|(bytes, role)| Asset {
        role: role.into(), hash: format!("{:x}", Sha256::digest(bytes)), bytes: bytes.len(),
        width: if role == "D" { mask } else { width }, height: if role == "D" { mask } else { height }, layers: if role == "D" { 12 } else { 2 },
    }).collect();
    let mut m = Manifest {
        schema: 1, requires: vec![FOLIAGE_V1.into()], min_engine: "0.4.0".into(), preset: "grove".into(),
        sources: vec![SourceRef { sha256: source(pack).sha256, priority: 0 }],
        rules_hash: content_hash(&text(rules)), rules: text(rules), registry_hash: content_hash(&text(registry)), registry: text(registry),
        atlas: Atlas { n, pitch, gutter: 8, assets }, bake_hash: String::new(),
    };
    m.bake_hash = bake_hash(&m);
    m
}

pub fn manifest() -> Manifest { manifest_of(&pack(), &registry(), &rules(), &atlas()) }

pub fn foliage() -> Foliage { Foliage::new(manifest()).unwrap() }

/// A scene with the pack of the plants and a flat piece of ground.
pub fn scene(half: f32) -> Scene {
    serde_json::from_value(json!({
        "format": 1, "generator": 1, "seed": 1, "packs": [source(&pack())], "materials": {}, "models": {},
        "tiles": [{ "id": "home", "instances": [], "meshes": [{ "id": "floor", "material": "earth", "indices": [0, 1, 2, 0, 2, 3],
            "vertices": [[-half, -half, 0], [half, -half, 0], [half, half, 0], [-half, half, 0]] }] }]
    })).unwrap()
}

pub fn site(id: &str, bounds: [f32; 4]) -> Site {
    serde_json::from_value(json!({ "id": id, "revision": "1", "terrainRevision": "1", "originId": "local", "bounds": bounds })).unwrap()
}
