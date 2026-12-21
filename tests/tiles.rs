use map3d_engine::{bake, Scene, Tile, TileSet};

fn island() -> Scene {
    serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap()
}

fn bytes(floats: Vec<f32>) -> Vec<u8> {
    floats.into_iter().flat_map(f32::to_le_bytes).collect()
}

#[test]
fn edits_keep_global_feature_order_across_buffers_and_aliases() {
    let mut scene = island();
    scene.tiles[0].instances[1].variation = 0.4;
    let original = bytes(bake(scene.clone()).unwrap());
    // Global order is beacon, floor, post. Split the middle feature into its own buffer.
    let mut middle = Tile {
        id: "middle".into(), meshes: std::mem::take(&mut scene.tiles[0].meshes), instances: vec![],
    };
    let mut set = TileSet::new(scene.clone()).unwrap();
    let partial = bytes(set.bake());
    assert_ne!(original, partial);
    set.add_tile(middle.clone()).unwrap();
    assert_eq!(original, bytes(set.bake()));
    assert_eq!(set.add_tile(middle.clone()).unwrap_err(), "duplicate tile ID");
    let mut changed = middle.clone();
    changed.meshes[0].vertices[0][2] = 1.;
    set.replace_tile(changed.clone()).unwrap();
    scene.tiles.insert(0, changed);
    assert_eq!(bytes(set.bake()), bytes(bake(scene).unwrap()));
    assert_ne!(original, bytes(set.bake()));
    assert!(set.remove_tile("middle").unwrap());
    assert!(!set.remove_tile("middle").unwrap());
    assert_eq!(partial, bytes(set.bake()));
    assert_eq!(set.replace_tile(middle.clone()).unwrap_err(), "unknown tile ID");
    middle.id = "alias".into();
    set.add_tile(middle).unwrap();
    assert_eq!(original, bytes(set.bake()));
    assert!(set.remove_tile("base").unwrap());
    assert!(set.remove_tile("alias").unwrap());
    assert!(set.bake().is_empty());
}

#[test]
fn invalid_edits_do_not_replace_resident_data() {
    let mut scene = island();
    let item = scene.tiles[0].instances.pop().unwrap();
    let mut other = Tile { id: "new".into(), meshes: vec![], instances: vec![item] };
    let mut set = TileSet::new(scene.clone()).unwrap();
    set.add_tile(other.clone()).unwrap();
    let before = bytes(set.bake());
    other.instances[0].id = scene.tiles[0].meshes[0].id.clone();
    assert_eq!(set.replace_tile(other).unwrap_err(), "invalid feature ID");
    let mut broken = scene.tiles.pop().unwrap();
    broken.meshes[0].indices[0] = 99;
    assert_eq!(set.replace_tile(broken).unwrap_err(), "invalid triangle indices");
    assert_eq!(set.remove_tile("").unwrap_err(), "invalid tile ID");
    assert_eq!(before, bytes(set.bake()));
}
