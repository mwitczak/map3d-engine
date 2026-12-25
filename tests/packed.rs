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
