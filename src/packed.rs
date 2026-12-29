use crate::{Instance, MeshInput, MeshBlend, Tile, TileInput, TileLight};
use crate::contract::LIGHT_LAYERS;
use crate::contract::named_record;
use serde::{Deserialize, Serialize};

const TAG: &[u8] = b"M3T1";

named_record!(Header {
    id: String, meshes: Vec<Entry>, instances: Vec<Instance>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    lamps: Vec<crate::TileLamp>,
    #[serde(default, deserialize_with = "crate::contract::present", skip_serializing_if = "Option::is_none")]
    light: Option<Cells>,
});
named_record!(Cells { at: [i32; 2], columns: u32, rows: u32 });
named_record!(Entry {
    id: String, material: String, vertices: usize, indices: usize,
    #[serde(default, deserialize_with = "crate::contract::present", skip_serializing_if = "Option::is_none")]
    blend: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    creases: bool,
    #[serde(default, skip_serializing_if = "crate::contract::zero_strength")]
    ageing: f32,
    #[serde(default, deserialize_with = "has_uv", skip_serializing_if = "std::ops::Not::not")]
    uv: bool,
});

fn has_uv<'de, D: serde::Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    if bool::deserialize(d)? { Ok(true) } else { Err(serde::de::Error::custom("expected uv: true")) }
}

fn take<'a>(rest: &mut &'a [u8], count: usize, size: usize) -> crate::Result<&'a [u8]> {
    let (head, tail) = count.checked_mul(size).and_then(|n| rest.split_at_checked(n))
        .ok_or("truncated packed tile")?;
    *rest = tail;
    Ok(head)
}

fn word(bytes: &[u8]) -> [u8; 4] { [bytes[0], bytes[1], bytes[2], bytes[3]] }

/// Decode base geometry for a tile set. Use `unpack_tile_input` to retain texture coordinates.
pub fn unpack_tile(bytes: &[u8]) -> crate::Result<Tile> {
    Ok(unpack_tile_input(bytes)?.split().0)
}

/// Decode a packed tile including optional texture coordinates.
pub fn unpack_tile_input(bytes: &[u8]) -> crate::Result<TileInput> {
    let tile = decode_tile(bytes)?;
    for mesh in &tile.meshes {
        if let Some((_, why)) = mesh.uv.as_deref().and_then(|uv| crate::atlas::invalid_uv(uv, mesh.vertices.len())) {
            return Err(format!("tile {}, mesh {}: {why}", tile.id, mesh.id));
        }
    }
    Ok(tile)
}

pub(crate) fn decode_tile(bytes: &[u8]) -> crate::Result<TileInput> {
    let mut rest = bytes;
    if take(&mut rest, 1, 4)? != TAG { return Err("unsupported packed tile".into()); }
    let length = u32::from_le_bytes(word(take(&mut rest, 1, 4)?)) as usize;
    let data = take(&mut rest, length, 1)?;
    if length % 4 != 0 { return Err("unaligned packed header".into()); }
    let header: Header = serde_json::from_slice(data)
        .map_err(|e| e.to_string())?;
    let mut meshes = Vec::with_capacity(header.meshes.len());
    let mut counts = Vec::with_capacity(header.meshes.len());
    for entry in header.meshes {
        let vertices: Vec<_> = take(&mut rest, entry.vertices, 12)?.chunks_exact(12)
            .map(|p| [0, 4, 8].map(|i| f32::from_le_bytes(word(&p[i..])))).collect();
        if vertices.as_flattened().iter().any(|v| !v.is_finite()) {
            return Err("invalid packed position".into());
        }
        meshes.push(MeshInput { id: entry.id, material: entry.material, vertices, indices: Vec::new(), ageing: entry.ageing,
            uv: entry.uv.then(Vec::new),
            blend: entry.blend.map(|material| MeshBlend { material, weights: Vec::new() }), creases: entry.creases.then(Vec::new) });
        counts.push(entry.indices);
    }
    for (mesh, count) in meshes.iter_mut().zip(counts) {
        mesh.indices = take(&mut rest, count, 4)?.chunks_exact(4)
            .map(|i| u32::from_le_bytes(word(i))).collect();
    }
    for mesh in &mut meshes {
        let Some(blend) = &mut mesh.blend else { continue };
        blend.weights = take(&mut rest, mesh.vertices.len(), 4)?.chunks_exact(4)
            .map(|w| f32::from_le_bytes(word(w))).collect();
    }
    for mesh in &mut meshes {
        let Some(creases) = &mut mesh.creases else { continue };
        *creases = take(&mut rest, mesh.vertices.len(), 16)?.chunks_exact(16)
            .map(|c| [0, 4, 8, 12].map(|i| f32::from_le_bytes(word(&c[i..])))).collect();
    }
    for mesh in &mut meshes {
        let Some(uv) = &mut mesh.uv else { continue };
        *uv = take(&mut rest, mesh.vertices.len(), 8)?.chunks_exact(8)
            .map(|pair| [0, 4].map(|i| f32::from_le_bytes(word(&pair[i..])))).collect();
    }
    let light = header.light.map(|Cells { at, columns, rows }| {
        let count = (columns as usize).checked_mul(rows as usize).ok_or("truncated packed tile")?;
        let ground = take(&mut rest, count, 4)?.chunks_exact(4).map(|z| f32::from_le_bytes(word(z)))
            .map(|z| (!z.is_nan()).then_some(z)).collect();
        let walls = take(&mut rest, count, 3)?.to_vec();
        let sky = take(&mut rest, count, 3 * LIGHT_LAYERS)?.to_vec();
        take(&mut rest, count % 4, 1)?;
        crate::Result::Ok(TileLight { at, columns, rows, ground, walls, sky })
    }).transpose()?;
    if !rest.is_empty() { return Err("trailing packed data".into()); }
    Ok(TileInput { id: header.id, meshes, instances: header.instances, lamps: header.lamps, light })
}

#[cfg(any(test, target_arch = "wasm32"))]
pub(crate) fn unpack_frame(json: &str, values: &[f32]) -> crate::Result<crate::FrameInput> {
    frame_values(json, values, |v| v)
}

#[cfg(any(test, target_arch = "wasm32"))]
fn frame_values<T: Copy>(json: &str, values: &[T], narrow: impl Fn(T) -> f32) -> crate::Result<crate::FrameInput> {
    use crate::{Actor, Camera, Cutaway, FrameDynamics, FrameInput};
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Poses {
        tick: u32,
        seconds: f32,
        actors: Vec<[String; 2]>,
        cutaway: Option<Cutaway>,
        #[serde(default, deserialize_with = "crate::contract::present")]
        dynamics: Option<FrameDynamics>,
    }

    let header: Poses = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let (c, data) = values.split_at_checked(14).ok_or("incomplete camera")?;
    if data.len() % 10 != 0 || data.len() / 10 != header.actors.len() {
        return Err("invalid actor buffer".into());
    }
    let point = |p: &[T]| [narrow(p[0]), narrow(p[1]), narrow(p[2])];
    let camera = Camera {
        eye: point(c), target: point(&c[3..]), up: point(&c[6..]),
        fov_y: narrow(c[9]), near: narrow(c[10]), far: narrow(c[11]), focus: narrow(c[12]),
        blur: narrow(c[13]), cutaway: header.cutaway,
    };
    let actors = header.actors.into_iter().zip(data.chunks_exact(10)).map(|([id, model], a)| Actor {
        id, model, at: point(a), yaw: narrow(a[3]), scale: point(&a[4..]), tint: point(&a[7..]),
    }).collect();
    Ok(FrameInput { tick: header.tick, seconds: header.seconds, camera, actors, dynamics: header.dynamics })
}

#[cfg(any(test, target_arch = "wasm32"))]
pub(crate) fn unpack_precise(json: &str, values: &[f64]) -> crate::Result<(crate::FrameInput, crate::CloseView)> {
    let (c, data) = values.split_at_checked(14).ok_or("incomplete camera")?;
    let at = |v: &[f64]| [v[0], v[1], v[2]];
    let close = crate::CloseView::new(at(c), at(&c[3..]), data.chunks_exact(10).map(at));
    let frame = frame_values(json, values, |v| v as f32)?;
    Ok((frame, close))
}

#[cfg(any(test, target_arch = "wasm32"))]
pub(crate) fn close_view(json: &str) -> crate::Result<crate::CloseView> {
    #[derive(Deserialize)]
    struct Camera { eye: [f64; 3], target: [f64; 3] }
    #[derive(Deserialize)]
    struct Actor { at: [f64; 3] }
    #[derive(Deserialize)]
    struct Positions { camera: Camera, actors: Vec<Actor> }

    let Positions { camera, actors } = serde_json::from_str(json).map_err(|e| e.to_string())?;
    Ok(crate::CloseView::new(camera.eye, camera.target, actors.into_iter().map(|a| a.at)))
}

#[cfg(test)]
#[test]
fn close_view_packed_and_json_poses_subtract_before_narrowing() {
    let eye = 8192.0001220703125;
    let target = 8192.000244140625;
    let actor = 8192.0003662109375;
    let data = [eye, 0., 0., target, 0., 0., 0., 0., 1., 1., 0.03, 6000., 1., 0.,
                actor, 1., 0., 0., 1., 1., 1., 1., 1., 1.];
    let header = r#"{"tick":0,"seconds":0,"actors":[["a","tower"]]}"#;
    let json = serde_json::json!({
        "tick": 0, "seconds": 0,
        "camera": {"eye": [eye,0,0], "target": [target,0,0], "up": [0,0,1],
            "fovY": 1, "near": 0.03, "far": 6000, "focus": 1, "blur": 0},
        "actors": [{"id":"a","model":"tower","at":[actor,1,0],"yaw":0,"scale":[1,1,1],"tint":[1,1,1]}]
    }).to_string();
    let (frame, view) = unpack_precise(header, &data).unwrap();
    assert_eq!(frame.camera.eye, frame.camera.target);
    assert_eq!(frame.camera.eye[0], frame.actors[0].at[0]);
    assert_eq!(view.direction, [1. / 8192., 0., 0.]);
    assert_eq!(view.actor_offsets, [[1. / 4096., 1., 0.]]);
    assert_eq!(close_view(&json).unwrap(), view);
    for len in [0, 13, 14, 23] { assert!(unpack_precise(header, &data[..len]).is_err()); }
}

#[cfg(test)]
#[test]
fn packed_poses_keep_ids_and_validate_the_same_dynamics_as_json() {
    let input = include_str!("../fixtures/dynamic.json");
    let original: crate::FrameInput = serde_json::from_str(input).unwrap();
    let c = &original.camera;
    let a = &original.actors[0];
    let data = [&c.eye[..], &c.target, &c.up, &[c.fov_y, c.near, c.far, c.focus, c.blur],
                &a.at, &[a.yaw], &a.scale, &a.tint].concat();
    let mut meta = serde_json::json!({
        "actors": [[a.id, a.model]], "tick": original.tick, "seconds": original.seconds,
        "dynamics": original.dynamics, "cutaway": c.cutaway
    });
    let json = meta.to_string();
    let decoded = unpack_frame(&json, &data).unwrap();
    assert_eq!(serde_json::to_value(decoded).unwrap(), serde_json::to_value(original).unwrap());
    for len in [0, 13, 14, 23] { assert!(unpack_frame(&json, &data[..len]).is_err()); }
    meta["cutaway"] = serde_json::json!({ "center": [1., 2., 3.], "radius": 2., "pathRadius": 3., "path": [[1., 8., 4.], [6., 8., 4.]] });
    let cut = unpack_frame(&meta.to_string(), &data).unwrap().camera.cutaway.unwrap();
    assert_eq!(cut.path_radius, Some(3.));
    assert_eq!(cut.path.unwrap(), [[1., 8., 4.], [6., 8., 4.]]);
    meta["dynamics"] = serde_json::Value::Null;
    assert!(unpack_frame(&meta.to_string(), &data).is_err());
}
