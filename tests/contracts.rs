use map3d_engine::*;

#[test]
fn shared_wire_format() {
    let scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
    let frame: Frame = serde_json::from_str(include_str!("../fixtures/frame.json")).unwrap();
    assert_eq!((scene.format, scene.generator), (FORMAT, GENERATOR));
    assert_eq!(frame.camera.target[2], 1.);
    assert!(serde_json::from_str::<Frame>(&include_str!("../fixtures/frame.json")
        .replace("fovY", "fov_y")).is_err());
}

#[test]
fn independent_decisions() {
    let tree = decision(42, "node:7", "height", 0);
    decision(42, "node:7", "roof", 0);
    assert_eq!(tree, decision(42, "node:7", "height", 0));
    assert_ne!(tree, decision(42, "node:7", "height", 1));
    assert_ne!(tree, decision(42, "node:7", "roof", 0));
    assert_ne!(tree, decision(43, "node:7", "height", 0));
    assert_ne!(decision(1, "ab", "c", 0), decision(1, "a", "bc", 0));
}

// Literal generator-1 input bytes freeze framing and domain encoding independently.
#[test]
fn generator_one_reference() {
    let bytes = b"\x01\0\0\0\x2a\0\0\0\0\0\0\0\x06\0\0\0node:7\x06\0\0\0height";
    let mut x = bytes.iter().fold(0x811c9dc5u32, |acc, &b| {
        ((u64::from(acc ^ u32::from(b)) * 0x01000193) & 0xffffffff) as u32
    });
    x = (x ^ (x >> 16)).wrapping_mul(0x7feb352d);
    x = (x ^ (x >> 15)).wrapping_mul(0x846ca68b);
    let expected = x ^ (x >> 16);
    let actual = decision(42, "node:7", "height", 0);
    assert_eq!(actual, expected, "generator decision changed");
    assert_ne!(actual ^ 1, expected);
}
