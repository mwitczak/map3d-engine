use super::*;
use crate::{content_hash, read_pack, GeometryMeter, Scene, Source};
use serde_json::{json, Value};

fn pack(id: &str, pages: &[(&str, &str)]) -> Value {
    let mut pack = json!({"format":1, "id":id, "version":"1", "materials":{}, "models":{}, "atlasV1":{}});
    for &(name, digest) in pages {
        pack["materials"][name] = json!({"color":[0.8,0.6,0.4], "roughness":0.5, "metallic":0});
        pack["atlasV1"][name] = json!({"sha256":digest});
    }
    pack
}

fn source(pack: &Value, priority: i32) -> Source {
    let text = pack.to_string();
    Source { sha256: content_hash(&text), text, priority }
}

fn scene(packs: Vec<Source>) -> Scene {
    Scene { format: 1, generator: 1, seed: 1, packs, materials: BTreeMap::new(), models: BTreeMap::new(),
        tiles: Vec::new(), sea_floor: None }
}

#[test]
fn masked_mips_are_premultiplied_in_linear_light_through_one_pixel() {
    assert_eq!((LEVELS, RAW_BYTES, ATLAS_PAGE_BYTES), (9, 262144, 349524));
    for (input, expected) in [
        ([7, 180, 90, 0], [0, 0, 0, 0]),
        ([255, 0, 255, 128], [188, 0, 188, 128]),
        ([16, 177, 91, 255], [16, 177, 91, 255]),
    ] {
        let data = mips(&input.repeat(SIDE * SIDE));
        assert_eq!(data.len(), ATLAS_PAGE_BYTES as usize);
        assert!(data.chunks_exact(4).all(|p| p == expected));
    }
    let raw = [255, 0, 0, 255, 0, 255, 255, 0].repeat(SIDE * SIDE / 2);
    let data = mips(&raw);
    assert_eq!(data[..8], [255, 0, 0, 255, 0, 0, 0, 0]);
    assert!(data[RAW_BYTES..].chunks_exact(4).all(|p| p == [188, 0, 0, 128]));
    let raw = [0, 1, 2, 255, 1, 2, 3, 255].repeat(SIDE * SIDE / 2);
    assert_eq!(mips(&raw)[RAW_BYTES..RAW_BYTES + 4], [0, 2, 2, 255]);
    let raw = [0, 0, 0, 254, 0, 0, 0, 255].repeat(SIDE * SIDE / 2);
    assert_eq!(mips(&raw).last(), Some(&254));
}

#[test]
fn the_pack_hash_covers_only_the_manifest_and_the_page_key_is_strict() {
    let original = pack("road", &[("patch", &"1".repeat(64))]);
    let mut signed = source(&original, 0);
    assert_eq!(read_pack(&signed).unwrap().atlas_v1["patch"].sha256, "1".repeat(64));
    signed.text.push(' ');
    assert_eq!(read_pack(&signed).unwrap_err(), "incorrect pack hash");
    let mut bad = original.clone();
    bad["materials"] = json!({});
    assert!(read_pack(&source(&bad, 0)).unwrap_err().contains("unknown material patch"));
    for key in ["a".repeat(63), "A".repeat(64), "z".repeat(64)] {
        let mut bad = original.clone();
        bad["atlasV1"]["patch"]["sha256"] = key.into();
        assert!(read_pack(&source(&bad, 0)).unwrap_err().contains("lowercase"));
    }
    for value in [json!(false), json!(true), Value::Null] {
        let mut bad = original.clone();
        bad["atlasV1"]["patch"]["shape"] = value;
        let error = read_pack(&source(&bad, 0)).unwrap_err();
        assert!(error.contains("shape") && error.contains("masked colour"), "{error}");
    }
}

#[test]
fn byte_limit_is_inclusive_and_checked_before_requesting_winning_bytes() {
    let data = vec![63u8; RAW_BYTES];
    let hash = format!("{:x}", Sha256::digest(&data));
    let road = source(&pack("road", &[("patch", &hash)]), 0);
    let make = || scene(vec![road.clone()]);
    let exact = ATLAS_PAGE_BYTES as u32;
    let borrowed = [(hash.as_str(), data.as_slice())];
    let atlas = Atlas::new(&borrowed);
    let loaded = prepare(make(), Some(exact), |key| Ok(atlas.get(key))).unwrap();
    assert_eq!(loaded.pages.len(), 1);
    assert_eq!(loaded.pages[0].as_ptr(), data.as_ptr());
    let refused = prepare::<Vec<u8>>(make(), Some(exact - 1), |_| panic!("unexpected fetch"));
    let Err(LoadError::Limit(issue)) = refused else { panic!("expected an atlas budget error") };
    let meter = GeometryMeter::with_atlas_budget(make(), Some(exact - 1)).unwrap();
    let reports = meter.validate_models();
    assert_eq!(reports.len(), 1);
    assert_eq!(serde_json::to_value(&issue).unwrap(), serde_json::to_value(&reports[0]).unwrap());
    assert_eq!(issue.problem, Problem::AtlasBudget { used_bytes: 0, needed_bytes: 349524, total_bytes: 349523 });
    assert_eq!(issue.message, "road/patch needs 349,524 B more with 0 of 349,523 B used.");
    assert_eq!(issue.pack_id.as_deref(), Some("road"));
    assert_eq!(issue.material.as_deref(), Some("patch"));
    assert_eq!(issue.sha256.as_deref(), Some(hash.as_str()));
    assert_eq!(issue.severity, GeometrySeverity::Error);
    let mut wrong = data.clone();
    wrong[RAW_BYTES - 1] ^= 1;
    let extra = vec![63u8; RAW_BYTES + 1];
    for (bytes, why) in [(None, "missing bytes"), (Some(&data[..RAW_BYTES-1]), "262144 bytes"),
                         (Some(&extra[..]), "262144 bytes"), (Some(&wrong[..]), "incorrect hash")] {
        let failed = prepare(make(), Some(exact), |_| Ok(bytes));
        let Err(LoadError::Invalid(reason)) = failed else { panic!("expected {why}") };
        assert!(reason.contains(why) && reason.contains("road/patch") && reason.contains(&hash));
    }
    let base = prepare::<Vec<u8>>(make(), None, |_| panic!("unexpected fetch")).unwrap();
    assert_eq!(base.library.atlas().bytes(), 0);
    assert!(base.pages.is_empty());
}

#[test]
fn winning_materials_replace_pages_and_share_slots_in_digest_order() {
    let (a, b, c) = ("1".repeat(64), "b".repeat(64), "f".repeat(64));
    let old = pack("old", &[("patch", &c), ("untouched", &a), ("alias", &a), ("plain", &b)]);
    let mut new = pack("new", &[("patch", &b), ("plain", &c)]);
    new["atlasV1"].as_object_mut().unwrap().remove("plain");
    let high = source(&new, 2);
    let low = source(&old, -1);
    for sources in [vec![high.clone(), low.clone()], vec![low, high]] {
        let meter = GeometryMeter::new(scene(sources.clone())).unwrap();
        assert_eq!((meter.atlas_pages(), meter.atlas_bytes()), (2, 2 * ATLAS_PAGE_BYTES));
        let (lib, _) = crate::geometry::Library::build(scene(sources)).unwrap();
        let layout = lib.atlas();
        assert_eq!(layout.entries["patch"].pack_id, "new");
        assert_eq!(layout.entries["patch"].slot, 1);
        assert_eq!(layout.entries["alias"].slot, 0);
        assert_eq!(layout.entries["untouched"].slot, 0);
        assert!(!layout.entries.contains_key("plain"));
        let issue = layout.check(ATLAS_PAGE_BYTES as u32).unwrap();
        assert_eq!(issue.sha256.as_deref(), Some(b.as_str()));
        assert_eq!(issue.problem, Problem::AtlasBudget { used_bytes: 349524, needed_bytes: 349524, total_bytes: 349524 });
    }
}

#[test]
fn the_layer_limit_applies_even_with_unused_byte_budget() {
    let mut layout = Layout::default();
    for i in 0..MAX_ATLAS_PAGES {
        layout.resolve(&format!("tile{i}"), Some(Page::new("road", format!("{i:064x}"))));
    }
    layout.assign_slots();
    assert_eq!(layout.entries["tile31"].slot, 31);
    assert!(layout.check(32 * ATLAS_PAGE_BYTES as u32).is_none());
    layout.resolve("extra", Some(Page::new("road", "f".repeat(64))));
    layout.assign_slots();
    assert_eq!(layout.check(16 << 20).unwrap().problem, Problem::AtlasPageLimit { pages: 33, limit: 32 });
    assert_eq!(layout.check(4 << 20).unwrap().problem,
        Problem::AtlasBudget { used_bytes: 4194288, needed_bytes: 349524, total_bytes: 4194304 });
}

#[test]
fn the_meter_reports_all_incompatible_winners_before_tiles() {
    let digest = "f".repeat(64);
    let keys = ["water", "sea", "rock", "window", "archedWindow", "wire", "bark", "pane", "lamp", "leaf", "grass"];
    let mut input = pack("surfaces", &keys.map(|key| (key, digest.as_str())));
    for &name in &keys[..7] { input["finishes"][name] = name.into(); }
    input["glass"] = json!({"pane":0.8});
    input["lighting"] = json!({"fixtures":{}, "emitters":{"lamp":{"trigger":"night","radiance":[1,1,1],"reach":0}}});
    input["cards"] = json!({"leaf":{"shape":"spray"}});
    input["models"] = json!({"tuft":{"reach":12, "parts":[{"shape":"blade","material":"grass","center":[0,0,0],
        "size":[1,1,1],"repeat":1,"taper":0,"yaw":0,"tilt":0}]}});
    let make = || scene(vec![source(&input, 0)]);
    let meter = GeometryMeter::new(make()).unwrap();
    let reports = meter.validate_models();
    for key in keys {
        assert!(reports.iter().any(|issue| issue.material.as_deref() == Some(key)
            && matches!(issue.problem, Problem::UnsupportedAtlas { .. }) && issue.severity == GeometrySeverity::Error
            && issue.sha256.as_deref() == Some(digest.as_str())), "{key}: {reports:?}");
    }
    assert!(reports.iter().any(|issue| issue.model_id.as_deref() == Some("tuft")
        && issue.problem == Problem::UnsupportedAtlas { reason: "plant parts", part: Some(0) }));
    let refused = prepare::<Vec<u8>>(make(), Some(4 << 20), |_| panic!("unexpected fetch"));
    let Err(LoadError::Invalid(message)) = refused else { panic!("expected material rejection") };
    assert!(reports.iter().any(|issue| issue.message == message));
}
