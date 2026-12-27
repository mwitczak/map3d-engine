use map3d_engine::{buildings::ErrorKind, compile_buildings, content_hash, read_building_program, BuildingManifest, BuildingSite, Source};
use serde_json::{json, Value};

fn inputs() -> (BuildingManifest, Source) {
    let sample: Value = serde_json::from_str(include_str!("../fixtures/harbour.json")).unwrap();
    let text = sample["pack"].to_string();
    let rules = sample["program"].to_string();
    let source = Source { priority: 2, sha256: content_hash(&text), text };
    let manifest = BuildingManifest {
        format: 1, generator: 1, pack_id: "quay".into(), pack_hash: source.sha256.clone(),
        min_engine: "0.4.0".into(), preset: "default".into(), profile: "medium".into(),
        rules_hash: content_hash(&rules), rules,
    };
    (manifest, source)
}

#[test]
fn the_independent_author_uses_the_same_domain_keys_as_the_web_client() {
    let (manifest, pack) = inputs();
    let program = read_building_program(&manifest, &[pack]).unwrap();
    let site: BuildingSite = serde_json::from_value(json!({
        "format": 1, "evidenceVersion": 1, "frame": "site", "release": "v1", "pairs": [],
        "buildings": [{
            "key": "port/1", "anchorCm": [1700,1200], "shortCm": 2400, "longCm": 3400,
            "areaDm2": 81600, "perimeterCm": 11600, "axisDeg10": 0, "compactness1000": 762,
            "rectangularity1000": 1000, "outline": { "outer": [[0,0],[3400,0],[3400,2400],[0,2400]], "holes": [] },
            "attributes": {}, "wall": {}, "roof": {}, "levels10": { "value": 30, "origin": "mapped" },
            "faces": [], "context": { "complete": true, "landFractions1000": {}, "groups": {}, "groupFacts": {} }
        }]
    })).unwrap();
    let output = compile_buildings(&site, &program, 7).unwrap();
    let plan = &output.plans[0];
    assert_eq!(plan.panel_seed, 1805387044);
    assert_eq!(plan.groups["pier"], "4:0,0");
    assert_eq!(plan.wall_material, "render");
    assert_eq!(plan.roof.height, 2.86);
    assert_eq!(plan.archetype, "loft");
    assert_eq!(plan.roof.slope_break.as_ref().unwrap().run, 0.2);
}

#[test]
fn explicit_null_duplicate_names_and_positional_records_are_not_extensions() {
    let (mut manifest, pack) = inputs();
    let original = manifest.rules.clone();
    for invalid in [
        original.replace("\"maxRows\":12", "\"maxRows\":12,\"groundHeightCm\":null"),
        original.replace("\"templates\":{", "\"templates\":{\"shed\":{},"),
        original.replace("\"floors\":{\"first\":0}", "\"floors\":[0]"),
    ] {
        assert_ne!(original, invalid);
        manifest.rules_hash = content_hash(&invalid);
        manifest.rules = invalid;
        let err = read_building_program(&manifest, std::slice::from_ref(&pack)).err().unwrap();
        assert_eq!(err.kind, ErrorKind::Rules);
    }
    manifest.rules_hash.clear();
    assert_eq!(read_building_program(&manifest, &[pack]).err().unwrap().kind, ErrorKind::Integrity);
}
