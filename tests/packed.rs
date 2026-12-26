use map3d_engine::{bake, unpack_tile, Scene, Tile};

fn envelope(header: &str) -> Vec<u8> {
    let length = header.len().next_multiple_of(4);
    let mut bytes = b"M3T1".to_vec();
    bytes.extend((length as u32).to_le_bytes());
    bytes.extend(header.bytes());
    bytes.resize(8 + length, b' ');
    bytes
}

fn packed() -> Vec<u8> {
    let mut bytes = envelope(r#"{"id":"base","meshes":[
        {"id":"base/łąka","material":"felt","vertices":3,"indices":3},
        {"id":"base/b","material":"clay","vertices":4,"indices":6}
    ],"instances":[{"id":"post","model":"tower","at":[4,5,0.1],"yaw":0.25,"scale":[1,1,2],"variation":0}]}"#);
    let tile = plain();
    for m in &tile.meshes {
        bytes.extend(m.vertices.iter().flatten().flat_map(|x| x.to_le_bytes()));
    }
    for m in &tile.meshes {
        bytes.extend(m.indices.iter().flat_map(|i| i.to_le_bytes()));
    }
    bytes
}

fn plain() -> Tile {
    serde_json::from_str(r#"{"id":"base","meshes":[
        {"id":"base/łąka","material":"felt","vertices":[[0,0,0],[1.1,0,0],[0,2,0.3]],"indices":[0,1,2]},
        {"id":"base/b","material":"clay","vertices":[[-1,0,0],[1,0,0],[0,1,0],[0,0,1]],"indices":[0,1,2,0,1,3]}
    ],"instances":[{"id":"post","model":"tower","at":[4,5,0.1],"yaw":0.25,"scale":[1,1,2],"variation":0}]}"#).unwrap()
}

#[test]
fn packed_and_json_tiles_have_the_same_content_and_geometry() {
    let tile = unpack_tile(&packed()).unwrap();
    assert_eq!(serde_json::to_string(&tile).unwrap(), serde_json::to_string(&plain()).unwrap());
    let scene = |tile| {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        scene.tiles = vec![tile];
        bake(scene).unwrap().into_iter().map(f32::to_bits).collect::<Vec<_>>()
    };
    let packed = scene(tile);
    assert!(!packed.is_empty());
    assert_eq!(packed, scene(plain()));
}

#[test]
fn decoded_indices_still_pass_through_scene_validation() {
    let mut bytes = packed();
    let end = bytes.len();
    bytes[end - 4..].copy_from_slice(&99_u32.to_le_bytes());
    let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
    scene.tiles = vec![unpack_tile(&bytes).unwrap()];
    assert_eq!(bake(scene).unwrap_err(), "invalid triangle indices");
}

#[test]
fn every_truncation_and_any_trailing_data_are_rejected() {
    let mut long = packed();
    for end in 0..long.len() {
        assert!(unpack_tile(&long[..end]).is_err(), "{end}");
    }
    long.push(0);
    assert_eq!(unpack_tile(&long).unwrap_err(), "trailing packed data");
}

#[test]
fn a_wrong_tag_count_or_position_is_rejected() {
    let bytes = packed();
    let header = 8 + u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
    let mut tag = bytes.clone();
    tag[3] = b'2';
    assert_eq!(unpack_tile(&tag).unwrap_err(), "unsupported packed tile");
    let mut length = bytes.clone();
    length[4..8].fill(255);
    assert_eq!(unpack_tile(&length).unwrap_err(), "truncated packed tile");
    for value in [f32::NAN, f32::INFINITY] {
        let mut point = bytes.clone();
        point[header..header + 4].copy_from_slice(&value.to_le_bytes());
        assert_eq!(unpack_tile(&point).unwrap_err(), "invalid packed position");
    }
    let text = std::str::from_utf8(&bytes[8..header]).unwrap()
        .replacen(r#""vertices":3"#, &format!(r#""vertices":{}"#, usize::MAX), 1);
    let mut huge = envelope(&text);
    huge.extend(&bytes[header..]);
    assert_eq!(unpack_tile(&huge).unwrap_err(), "truncated packed tile");
}

#[test]
fn descriptors_are_aligned_named_objects() {
    for bad in [r#"["a",[],[]]"#, r#"{"id":"a","meshes":[["a","b",0,0]],"instances":[]}"#,
                r#"{"id":"a","id":"b","meshes":[],"instances":[]}"#] {
        assert!(unpack_tile(&envelope(bad)).is_err());
    }
    let mut bytes = envelope(r#"{"id":"a","meshes":[],"instances":[]}"#);
    bytes[4] -= 1;
    assert_eq!(unpack_tile(&bytes).unwrap_err(), "unaligned packed header");
}

#[test]
fn weights_of_a_blend_follow_the_indices() {
    let mut bytes = envelope(r#"{"id":"a","meshes":[
        {"id":"a/plain","material":"felt","vertices":3,"indices":3},
        {"id":"a/edge","material":"felt","vertices":3,"indices":3,"blend":"clay"}
    ],"instances":[]}"#);
    let corners = [[0f32, 0., 0.], [1., 0., 0.], [0., 1., 0.]];
    for _ in 0..2 { bytes.extend(corners.as_flattened().iter().flat_map(|x| x.to_le_bytes())); }
    for _ in 0..2 { bytes.extend([0u32, 1, 2].iter().flat_map(|i| i.to_le_bytes())); }
    bytes.extend([0f32, 0.5, 1.].iter().flat_map(|w| w.to_le_bytes()));
    let tile = unpack_tile(&bytes).unwrap();
    let json = serde_json::json!({ "id": "a", "instances": [], "meshes": [
        { "id": "a/plain", "material": "felt", "vertices": corners, "indices": [0, 1, 2] },
        { "id": "a/edge", "material": "felt", "vertices": corners, "indices": [0, 1, 2], "blend": { "material": "clay", "weights": [0., 0.5, 1.] } },
    ] });
    let plain: Tile = serde_json::from_value(json).unwrap();
    assert_eq!(serde_json::to_string(&tile).unwrap(), serde_json::to_string(&plain).unwrap());
    assert!(!serde_json::to_string(&plain.meshes[0]).unwrap().contains("blend"));
    assert_eq!(unpack_tile(&bytes[..bytes.len() - 4]).unwrap_err(), "truncated packed tile");
}

#[test]
fn creases_follow_the_weights() {
    let mut bytes = envelope(r#"{"id":"a","meshes":[
        {"id":"a/wall","material":"felt","vertices":3,"indices":3,"creases":true},
        {"id":"a/edge","material":"felt","vertices":3,"indices":3,"blend":"clay"}
    ],"instances":[]}"#);
    for _ in 0..2 { bytes.extend([0f32; 9].iter().flat_map(|x| x.to_le_bytes())); }
    for _ in 0..2 { bytes.extend([0u32, 1, 2].iter().flat_map(|i| i.to_le_bytes())); }
    bytes.extend([0f32, 0.5, 1.].iter().flat_map(|w| w.to_le_bytes()));
    let creases = [[-1f32, 5., 99., 2.], [0., 4., 99., 1.], [3., 1., 99., 0.]];
    bytes.extend(creases.as_flattened().iter().flat_map(|c| c.to_le_bytes()));
    let tile = serde_json::to_value(unpack_tile(&bytes).unwrap()).unwrap();
    assert_eq!(tile["meshes"][0]["creases"], serde_json::json!(creases));
    assert_eq!(tile["meshes"][1]["blend"]["weights"], serde_json::json!([0., 0.5, 1.]));
    assert!(tile["meshes"][1].get("creases").is_none());
    assert_eq!(unpack_tile(&bytes[..bytes.len() - 4]).unwrap_err(), "truncated packed tile");
}

#[test]
fn light_comes_last_and_its_cells_are_checked() {
    let mut bytes = envelope(r#"{"id":"a","meshes":[],"instances":[],"light":{"at":[-3,7],"columns":3,"rows":1}}"#);
    for z in [1.5f32, f32::NAN, -2.] { bytes.extend(z.to_le_bytes()); }
    let (walls, sky): (Vec<u8>, Vec<u8>) = ((0..9).collect(), (100..136).collect());
    bytes.extend(walls.iter().chain(&sky));
    // 45 bytes, up to a multiple of four.
    bytes.extend([0; 3]);
    let tile = unpack_tile(&bytes).unwrap();
    let light = serde_json::json!({ "at": [-3, 7], "columns": 3, "rows": 1, "ground": [1.5, null, -2.], "walls": walls, "sky": sky });
    assert_eq!(serde_json::to_value(&tile).unwrap()["light"], light);
    for end in 0..bytes.len() { assert!(unpack_tile(&bytes[..end]).is_err(), "{end}"); }
    let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
    let plain = bake(scene.clone()).unwrap();
    scene.tiles.push(tile);
    // Light is no geometry.
    assert_eq!(bake(scene.clone()).unwrap(), plain);
    for (field, bad) in [("columns", serde_json::json!(4)), ("rows", serde_json::json!(0)), ("ground", serde_json::json!([1e9, 0, 0])), ("sky", serde_json::json!([1]))] {
        let mut wrong = light.clone();
        wrong[field] = bad;
        scene.tiles.last_mut().unwrap().light = Some(serde_json::from_value(wrong).unwrap());
        assert_eq!(bake(scene.clone()).unwrap_err(), "invalid tile light", "{field}");
    }
}
