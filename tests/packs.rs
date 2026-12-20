use microlands::*;

const DUNES: &str = include_str!("../examples/desert/dunes.json");

fn source(text: &str, priority: i32) -> Source {
    Source { text: text.into(), priority, sha256: content_hash(text) }
}

fn island() -> Scene {
    let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
    scene.packs.push(source(DUNES, 1));
    let west = &mut scene.tiles[0];
    west.meshes[0].material = "sand".into();
    west.instances[0].model = "palm".into();
    west.instances[0].variation = 0.6;
    let mut east = west.instances.pop().unwrap();
    east.model = "cactus".into();
    east.variation = 0.4;
    scene.tiles.push(Tile { id: "east".into(), meshes: vec![], instances: vec![east] });
    scene
}

fn bytes(scene: Scene) -> Vec<u8> {
    bake(scene).unwrap().into_iter().flat_map(f32::to_le_bytes).collect()
}

#[test]
fn same_geometry_after_rename_reorder_and_reload() {
    let mut scene = island();
    let expected = bytes(scene.clone());
    let east = scene.tiles.pop().unwrap();
    assert_ne!(bytes(scene.clone()), expected);
    scene.tiles.insert(0, east);
    scene.tiles[0].id = "alias".into();
    assert_eq!(bytes(scene.clone()), expected);
    let renamed = DUNES.replace("atelier.dunes", "other").replace("palm", "fan")
        .replace("leaf", "green").replace("sand", "dust");
    scene.packs[0] = source(&renamed, 1);
    scene.tiles[1].instances[0].model = "fan".into();
    scene.tiles[1].meshes[0].material = "dust".into();
    assert_eq!(bytes(scene.clone()), expected);
    scene.seed += 1;
    assert_ne!(bytes(scene), expected);
}

#[test]
fn conflicts_and_corruption_fail_for_the_right_reason() {
    let mut scene = island();
    scene.packs[0].text.push(' ');
    assert_eq!(bake(scene).unwrap_err(), "incorrect pack hash");
    let mut scene = island();
    let overlay = DUNES.replace("atelier.dunes", "other").replace("0.95", "0.12");
    scene.packs.push(source(&overlay, 1));
    assert_eq!(bake(scene.clone()).unwrap_err(), "material conflict");
    scene.packs[1].priority = 2;
    let expected = bytes(scene.clone());
    assert_ne!(expected, bytes(island()));
    scene.packs.reverse();
    assert_eq!(expected, bytes(scene));
    let duplicate = DUNES.replace("\"palm\":", "\"palm\":{\"parts\":[]},\"palm\":");
    assert!(serde_json::from_str::<Pack>(&duplicate).unwrap_err().to_string().contains("duplicate registry ID"));
}
