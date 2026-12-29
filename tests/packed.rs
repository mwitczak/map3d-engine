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

fn lamp_pack(trigger: &str, reach: f32) -> map3d_engine::Source {
    let text = serde_json::json!({
        "format":1, "id":"lamps", "version":"1", "models":{},
        "materials":{"head":{"color":[1,1,1],"roughness":0.5,"metallic":0}},
        "lighting":{"fixtures":{},"emitters":{"head":{"trigger":trigger,"radiance":[4,2,1],"reach":reach}}}
    }).to_string();
    map3d_engine::Source { sha256: map3d_engine::content_hash(&text), text, priority: 1 }
}

#[test]
fn city_lamps_use_the_tile_header_and_a_resident_downlight_material() {
    let bytes = envelope(r#"{"id":"base","meshes":[],"instances":[],
        "lamps":[{"at":[17,25,6],"material":"head"}]}"#);
    let tile = unpack_tile(&bytes).unwrap();
    assert_eq!(tile.lamps[0].at, [17., 25., 6.]);
    let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
    scene.tiles[0].lamps = tile.lamps;
    assert!(bake(scene.clone()).is_err());
    for bad in [lamp_pack("night", 18.), lamp_pack("downlight", 0.), lamp_pack("downlight", 65.)] {
        scene.packs = vec![bad];
        assert!(bake(scene.clone()).is_err());
    }
    scene.packs = vec![lamp_pack("downlight", 30.)];
    let geometry = bake(scene.clone()).unwrap();
    scene.tiles[0].lamps[0].at[2] = f32::NAN;
    assert!(bake(scene.clone()).is_err());
    scene.tiles[0].lamps.clear();
    assert_eq!(bake(scene).unwrap(), geometry);
}

#[test]
fn city_window_points_require_zero_reach_glazing_and_a_finite_facing() {
    let bytes = envelope(r#"{"id":"base","meshes":[],"instances":[],
        "lamps":[{"at":[17,25,6],"material":"head","facing":1.5}]}"#);
    let tile = unpack_tile(&bytes).unwrap();
    assert_eq!(tile.lamps[0].facing, Some(1.5));
    let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
    scene.tiles[0].lamps = tile.lamps;
    for bad in [lamp_pack("night", 0.), lamp_pack("downlight", 24.)] {
        scene.packs = vec![bad];
        assert!(bake(scene.clone()).is_err());
    }
    let mut pack: serde_json::Value = serde_json::from_str(&lamp_pack("night", 0.).text).unwrap();
    pack["finishes"] = serde_json::json!({"head":"window"});
    let text = pack.to_string();
    scene.packs = vec![map3d_engine::Source { sha256: map3d_engine::content_hash(&text), text, priority: 1 }];
    let geometry = bake(scene.clone()).unwrap();
    scene.tiles[0].lamps[0].facing = Some(f32::NAN);
    assert!(bake(scene.clone()).is_err());
    scene.tiles[0].lamps[0].facing = None;
    assert!(bake(scene.clone()).is_err());
    scene.tiles[0].lamps.clear();
    assert_eq!(bake(scene).unwrap(), geometry);
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
#[ignore = "needs a GPU"]
fn city_lights_change_only_an_enabled_night_with_a_source() {
    use map3d_engine::{save_image, Frame, FrameDynamics, ImageOptions, TileLamp};
    use serde_json::json;
    let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
    scene.packs.push(lamp_pack("downlight", 24.));
    let mut frame: Frame = serde_json::from_str(include_str!("../fixtures/frame.json")).unwrap();
    frame.camera.blur = 0.;
    let draw = |night: u8, enabled: bool, lamps: bool| {
        let mut scene = scene.clone();
        if lamps {
            scene.tiles[0].lamps.push(TileLamp { material: "head".into(), at: [-2., -2., 4.], facing: None });
        }
        let effects = if enabled { json!({"cityLights":{}}) } else { json!({}) };
        let dynamics: FrameDynamics = serde_json::from_value(json!({
            "version":1, "signals":{}, "effects":effects, "environment":{
                "sunAzimuth":1.5, "sunElevation":0.6 - night as f32, "daylight":1-night, "night":night,
                "wetness":0, "rain":0, "snow":0
            }
        })).unwrap();
        let mut image = Vec::new();
        let options = ImageOptions { width: 96, height: 96, indirect_light: false };
        save_image(scene, &frame, Some(&dynamics), options, &mut image).unwrap();
        image
    };
    assert!(draw(0, false, false) == draw(0, true, true));
    let dark = draw(1, false, false);
    assert!(dark == draw(1, false, true));
    assert!(dark == draw(1, true, false));
    assert!(dark != draw(1, true, true));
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
fn ageing_only_needs_a_header_field_and_is_neutral_when_absent() {
    let header = r#"{"id":"a","instances":[],"meshes":[
        {"id":"a/wall","material":"felt","vertices":3,"indices":3,"ageing":0.625}
    ]}"#;
    let mut bytes = envelope(header);
    let corners = [[0f32, 0., 0.], [1., 0., 0.], [0., 1., 0.]];
    bytes.extend(corners.as_flattened().iter().flat_map(|x| x.to_le_bytes()));
    bytes.extend([0u32, 1, 2].iter().flat_map(|i| i.to_le_bytes()));
    let tile = unpack_tile(&bytes).unwrap();
    assert_eq!(tile.meshes[0].ageing, 0.625);
    let mut json = serde_json::to_value(&tile).unwrap();
    assert_eq!(json["meshes"][0]["ageing"], 0.625);
    assert_eq!(plain().meshes[0].ageing, 0.);
    assert!(serde_json::to_value(plain()).unwrap()["meshes"][0].get("ageing").is_none());
    for bad in [serde_json::json!(null), serde_json::json!("1"), serde_json::json!(false)] {
        json["meshes"][0]["ageing"] = bad;
        assert!(serde_json::from_value::<Tile>(json.clone()).is_err());
    }
    let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
    scene.tiles = vec![tile];
    for bad in [-0.01, 1.01, f32::NAN, f32::INFINITY] {
        scene.tiles[0].meshes[0].ageing = bad;
        assert_eq!(bake(scene.clone()).unwrap_err(), "invalid ageing in a/wall");
    }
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
    bytes.extend([0; 3]);
    let tile = unpack_tile(&bytes).unwrap();
    let light = serde_json::json!({ "at": [-3, 7], "columns": 3, "rows": 1, "ground": [1.5, null, -2.], "walls": walls, "sky": sky });
    assert_eq!(serde_json::to_value(&tile).unwrap()["light"], light);
    for end in 0..bytes.len() { assert!(unpack_tile(&bytes[..end]).is_err(), "{end}"); }
    let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
    let plain = bake(scene.clone()).unwrap();
    scene.tiles.push(tile);
    assert_eq!(bake(scene.clone()).unwrap(), plain);
    for (field, bad) in [("columns", serde_json::json!(4)), ("rows", serde_json::json!(0)), ("ground", serde_json::json!([1e9, 0, 0])), ("sky", serde_json::json!([1]))] {
        let mut wrong = light.clone();
        wrong[field] = bad;
        scene.tiles.last_mut().unwrap().light = Some(serde_json::from_value(wrong).unwrap());
        assert_eq!(bake(scene.clone()).unwrap_err(), "invalid tile light", "{field}");
    }
}

#[test]
fn uv_follows_all_creases_and_precedes_the_light() {
    use map3d_engine::{unpack_tile_input, TileInput};
    let mut bytes = envelope(r#"{"id":"block","meshes":[
        {"id":"road","material":"felt","vertices":3,"indices":3,"uv":true},
        {"id":"edge","material":"felt","vertices":3,"indices":3,"creases":true},
        {"id":"wall","material":"clay","vertices":3,"indices":3,"uv":true}
    ],"instances":[],"light":{"at":[0,0],"columns":1,"rows":1}}"#);
    let points = [[0f32, 0., 0.], [1., 0., 0.], [0., 1., 0.]];
    let creases = [[1f32, 2., 3., 40.]; 3];
    let road = [[0f32, 1.], [0.25, 0.], [1., 0.]];
    let wall = [[1f32, 0.], [0.75, 0.], [0., 1.]];
    for _ in 0..3 { bytes.extend(points.as_flattened().iter().flat_map(|v| v.to_le_bytes())); }
    for _ in 0..3 { bytes.extend([0u32, 1, 2].into_iter().flat_map(u32::to_le_bytes)); }
    bytes.extend(creases.as_flattened().iter().flat_map(|v| v.to_le_bytes()));
    let start = bytes.len();
    for uv in [road, wall] { bytes.extend(uv.as_flattened().iter().flat_map(|v| v.to_le_bytes())); }
    bytes.extend(1.5f32.to_le_bytes());
    bytes.extend([9, 8, 7]);
    bytes.extend([128; 12]);
    bytes.push(0);
    let expected: TileInput = serde_json::from_value(serde_json::json!({
        "id":"block", "meshes":[
            {"id":"road","material":"felt","vertices":points,"indices":[0,1,2],"uv":road},
            {"id":"edge","material":"felt","vertices":points,"indices":[0,1,2],"creases":creases},
            {"id":"wall","material":"clay","vertices":points,"indices":[0,1,2],"uv":wall}
        ],"instances":[],"light":{"at":[0,0],"columns":1,"rows":1,"ground":[1.5],"walls":[9,8,7],"sky":vec![128; 12]}
    })).unwrap();
    let decoded = unpack_tile_input(&bytes).unwrap();
    assert_eq!(serde_json::to_value(decoded).unwrap(), serde_json::to_value(expected).unwrap());
    assert_eq!(unpack_tile(&bytes).unwrap().meshes[1].creases.as_deref(), Some(creases.as_slice()));
    for end in start..bytes.len() {
        assert_eq!(unpack_tile_input(&bytes[..end]).unwrap_err(), "truncated packed tile", "{end}");
    }
    for value in [f32::NAN, f32::INFINITY, -0.01, 1.1] {
        let mut bad = bytes.clone();
        bad[start..start + 4].copy_from_slice(&value.to_le_bytes());
        assert!(unpack_tile_input(&bad).unwrap_err().contains("vertex 0"));
    }
    let missing = envelope(r#"{"id":"a","meshes":[{"id":"x","material":"felt","vertices":0,"indices":0,"uv":false}],"instances":[]}"#);
    assert!(unpack_tile_input(&missing).unwrap_err().contains("uv: true"));
}
