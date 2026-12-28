use map3d_engine::*;

const DUNES: &str = include_str!("desert/dunes.json");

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
    scene.tiles.push(Tile { id: "east".into(), meshes: vec![], instances: vec![east], lamps: vec![], light: None });
    scene
}

fn bytes(scene: Scene) -> Vec<u8> {
    bake(scene).unwrap().into_iter().flat_map(f32::to_le_bytes).collect()
}

#[test]
fn sdk_and_crate_share_a_release_version() {
    let sdk: serde_json::Value = serde_json::from_str(include_str!("../sdk/package.json")).unwrap();
    assert_eq!(sdk["version"], env!("CARGO_PKG_VERSION"));
}

#[test]
fn minimum_engine_version_is_optional_and_compared_numerically() {
    let mut pack: serde_json::Value = serde_json::from_str(DUNES).unwrap();
    pack.as_object_mut().unwrap().remove("minEngine");
    assert!(read_pack(&source(&pack.to_string(), 0)).unwrap().min_engine.is_none());
    for min in ["0.0.0", "0.1.123", env!("CARGO_PKG_VERSION")] {
        pack["minEngine"] = min.into();
        assert_eq!(read_pack(&source(&pack.to_string(), 0)).unwrap().min_engine.as_deref(), Some(min));
    }
    for min in ["", "0.1", "01.2.0", "+0.1.0", "0.1.0-rc", "0.1.0.0", "4294967296.0.0"] {
        pack["minEngine"] = min.into();
        assert_eq!(read_pack(&source(&pack.to_string(), 0)).unwrap_err(), "invalid minEngine");
    }
    pack["minEngine"] = serde_json::Value::Null;
    assert!(read_pack(&source(&pack.to_string(), 0)).is_err());
    pack["minEngine"] = "999.0.0".into();
    let future = source(&pack.to_string(), 1);
    let error = read_pack(&future).unwrap_err();
    assert!(error.contains("requires engine 999.0.0"));
    let mut scene = island();
    scene.packs = vec![future];
    assert_eq!(bake(scene).unwrap_err(), error);
}

#[test]
fn only_finishes_with_rows_can_turn_them() {
    use serde_json::{json, Value};
    let mut scene = island();
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    let mut read = |finish: &str, rows: Value| {
        pack["finishes"]["sand"] = json!(finish);
        pack["rows"] = rows;
        scene.packs[0] = source(&pack.to_string(), 1);
        read_pack(&scene.packs[0])
    };
    for finish in ["crops", "stubble", "cobblestone", "pavingBlocks", "planks"] {
        assert_eq!(read(finish, json!({ "sand": -30 })).unwrap().rows["sand"], -30.);
    }
    for (finish, rows) in [("meadow", json!({ "sand": 10 })), ("crops", json!({ "missing": 10 })), ("crops", json!({ "sand": "10" })), ("crops", Value::Null)] {
        assert!(read(finish, rows.clone()).is_err(), "{finish} {rows}");
    }
}

#[test]
fn finishes_are_optional_local_and_do_not_change_baked_geometry() {
    use serde_json::{json, Value};
    let mut scene = island();
    let expected = bytes(scene.clone());
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    let styles = read_pack(&scene.packs[0]).unwrap().finishes;
    assert_eq!(styles["sand"], Finish::Grain);
    assert_eq!(styles["leaf"], Finish::Foliage);
    for finish in ["concrete", "asphalt", "timber", "bark", "soil", "water", "evergreen", "rock", "sea", "meadow", "lawn", "crops", "wetland",
        "stubble", "forestFloor", "gravel", "dirt", "wornAsphalt", "cobblestone", "pavingBlocks", "weatheredConcrete", "weatheredPlaster",
        "weatheredBrick", "corrugated", "roofingFelt", "planks"] {
        pack["finishes"]["sand"] = json!(finish);
        scene.packs[0] = source(&pack.to_string(), 1);
        assert!(read_pack(&scene.packs[0]).is_ok());
        assert_eq!(bytes(scene.clone()), expected);
    }
    pack.as_object_mut().unwrap().remove("finishes");
    scene.packs[0] = source(&pack.to_string(), 1);
    assert!(read_pack(&scene.packs[0]).unwrap().finishes.is_empty());
    assert_eq!(bytes(scene.clone()), expected);
    for bad in [Value::Null, json!([]), json!({"sand": 2}), json!({"sand": "unknown"}),
                json!({"missing": "brick"}), json!({"": "grain"})] {
        pack["finishes"] = bad;
        scene.packs[0] = source(&pack.to_string(), 1);
        assert!(read_pack(&scene.packs[0]).is_err());
        assert!(bake(scene.clone()).is_err());
    }
    let duplicate = DUNES.replace(r#""sand":"grain""#, r#""sand":"grain","sand":"grass""#);
    assert!(read_pack(&source(&duplicate, 1)).is_err());
}

#[test]
fn card_styles_are_checked_pack_data_and_do_not_change_baked_geometry() {
    use serde_json::{json, Value};
    let mut scene = island();
    let pack: Value = serde_json::from_str(DUNES).unwrap();
    let full = json!({
        "shape": "spray", "staggered": 1, "accent": [0.1, 0.1, 0.1], "turned": [[0.8, 0.5, 0.1], [0.6, 0.3, 0.1]],
        "turning": {"spring": 0, "summer": 0, "autumn": 1, "winter": 0},
        "bare": {"spring": 0, "summer": 0, "autumn": 0.7, "winter": 1},
        "tint": {"spring": [1.5, 1.4, 0.8], "summer": [1, 1, 1], "autumn": [1, 1, 1], "winter": [1, 1, 1]}
    });
    let mut with = |cards: Value| {
        let mut pack = pack.clone();
        pack["finishes"].as_object_mut().unwrap().remove("leaf");
        pack["cards"] = cards;
        pack["models"]["palm"]["parts"][1]["shape"] = "card".into();
        scene.packs[0] = source(&pack.to_string(), 1);
        bake(scene.clone()).map(|_| bytes(scene.clone()))
    };
    let expected = with(json!({})).unwrap();
    for good in [json!({"leaf": full}), json!({"leaf": {"shape": "blades"}}), json!({"leaf": {"shape": "branch"}})] {
        assert_eq!(with(good).unwrap(), expected);
    }
    for (key, value) in [("shape", json!("fern")), ("staggered", json!(2)), ("accent", json!([5, 0, 0])), ("turned", json!([])),
        ("turned", json!([[1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1]])), ("turning", Value::Null),
        ("bare", json!({"spring": 0, "summer": 0, "autumn": 0, "winter": 2})), ("variation", json!(-1)), ("extra", json!(1))] {
        let mut bad = full.clone();
        bad[key] = value;
        assert!(with(json!({"leaf": bad})).is_err(), "{key}");
    }
    assert!(with(json!({"missing": full})).is_err());
    assert_eq!(with(json!({"sand": full})).unwrap_err(), "card material sand has a finish or an emitter");
    let error = with(json!({"leaf": {"shape": "blades", "bare": full["bare"]}})).unwrap_err();
    assert_eq!(error, "card material leaf: blades do not fall");
    assert!(with(json!({"leaf": {"shape": "blades", "even": 1}})).is_ok());
    assert_eq!(with(json!({"leaf": {"shape": "spray", "even": 1}})).unwrap_err(), "card material leaf: even needs blades");
}

#[test]
fn a_scene_holds_eight_different_card_styles() {
    use serde_json::json;
    let kinds = |count: usize, different: bool| {
        let material = json!({"color": [0.3, 0.4, 0.2], "roughness": 0.9, "metallic": 0});
        let names: Vec<_> = (0..count).map(|i| format!("leaf{i}")).collect();
        let style = |i: usize| json!({"shape": "spray", "staggered": if different { i as f32 / 16. } else { 0. }});
        let mut scene = island();
        scene.packs.push(source(&json!({"format": 1, "id": "woods", "version": "1", "models": {},
            "materials": names.iter().map(|n| (n.clone(), material.clone())).collect::<serde_json::Map<_, _>>(),
            "cards": names.iter().enumerate().map(|(i, n)| (n.clone(), style(i))).collect::<serde_json::Map<_, _>>(),
        }).to_string(), 2));
        bake(scene).map(|_| ())
    };
    assert!(kinds(8, true).is_ok() && kinds(20, false).is_ok());
    assert_eq!(kinds(9, true).unwrap_err(), "more than eight card styles");
}

#[test]
fn optional_model_numbers_must_be_finite_even_in_overridden_models() {
    use serde_json::{json, Value};
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    pack["id"] = json!("base");
    for (path, field, value) in [
        ("/models", "palm", json!({"parts": [], "reach": 1e39})),
        ("/models/palm", "distant", json!({"model": "cactus", "from": -1e39})),
        ("/models/palm/parts/0", "flare", json!(1e39)),
        ("/models/palm/parts/1", "triangles", json!([[[0, 0, 0], [1, 0, 0], [0, 1, -1e39]]])),
    ] {
        let mut bad = pack.clone();
        bad.pointer_mut(path).unwrap()[field] = value;
        let lower = source(&bad.to_string(), 0);
        assert_eq!(read_pack(&lower).unwrap_err(), "nonfinite pack number", "{field}");
        let mut scene = island();
        scene.packs.push(lower);
        assert_eq!(bake(scene).unwrap_err(), "nonfinite pack number", "{field}");
    }
}

#[test]
fn street_profiles_are_optional_checked_data() {
    use serde_json::{json, Value};
    let mut scene = island();
    assert!(read_pack(&scene.packs[0]).unwrap().streets.is_none());
    let positional = source(r#"[1,"old","1",{},{}]"#, 1);
    assert!(read_pack(&positional).unwrap().streets.is_none());
    for bad in [DUNES.replace("0.95", "1e39"), DUNES.replace("2.4", "-1e39")] {
        assert_eq!(read_pack(&source(&bad, 1)).unwrap_err(), "nonfinite pack number");
    }
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    pack["streets"] = json!({
        "road": "sand", "kerb": "wood", "sidewalk": "sand",
        "lane": "flower", "crossing": "wood",
        "sidewalkWidth": 1.5, "kerbWidth": 0.1, "kerbHeight": 0.08,
        "lineWidth": 0.2, "dashLength": 2, "dashGap": 2,
        "crossingWidth": 3, "stripeWidth": 0.4, "stripeGap": 0.6,
        "junctionClearance": 0
    });
    scene.packs[0] = source(&pack.to_string(), 1);
    let style = read_pack(&scene.packs[0]).unwrap().streets.unwrap();
    assert_eq!(style.kerb, "wood");
    assert!(style.cycleway.is_none());
    pack["streets"]["cycleway"] = json!("jade");
    assert_eq!(read_pack(&source(&pack.to_string(), 1)).unwrap().streets.unwrap()
        .cycleway.as_deref(), Some("jade"));
    assert_eq!(style.sidewalk_width, 1.5);
    assert_eq!(bytes(scene.clone()), bytes(island()));

    for (field, value, reason) in [
        ("kerb", json!("absent"), "unknown street material"),
        ("cycleway", json!("absent"), "unknown street material"),
        ("dashGap", json!(0), "invalid street dimension"),
        ("junctionClearance", json!(-1), "invalid street dimension"),
        ("extra", json!(1), "unknown field"),
    ] {
        let mut bad = pack.clone();
        bad["streets"][field] = value;
        scene.packs[0] = source(&bad.to_string(), 1);
        assert!(read_pack(&scene.packs[0]).unwrap_err().contains(reason));
        assert!(bake(scene.clone()).unwrap_err().contains(reason));
    }
    for bad in [Value::Null, json!([])] {
        pack["streets"] = bad;
        assert!(read_pack(&source(&pack.to_string(), 1)).unwrap_err().contains("StreetStyle object"));
    }
    let corrupt = Source { text: DUNES.into(), priority: 1, sha256: "wrong".into() };
    assert_eq!(read_pack(&corrupt).unwrap_err(), "incorrect pack hash");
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
    let duplicate = r#"{"id":"p","version":"1","format":1,"materials":{},
        "models":{"palm":{"parts":[]},"palm":{"parts":[]}}}"#;
    for error in [
        serde_json::from_str::<Pack>(duplicate).unwrap_err(),
        serde_json::from_str::<PackInput>(duplicate).unwrap_err(),
    ] {
        assert!(error.to_string().contains("duplicate registry ID"));
    }
}

#[test]
fn architecture_is_optional_and_resolves_local_materials() {
    use serde_json::{json, Value};
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    assert!(read_pack(&source(DUNES, 1)).unwrap().architecture.is_none());
    pack["architecture"] = json!({
        "wallPalette": ["sand", "wood"], "facades": {"frame":"wood"},
        "roofMaterials": {"thatch":"leaf"}, "flatRoof":"sand", "pitchedRoof":"leaf",
        "glazing":"flower", "trim":"wood", "balconyKinds":["tower"],
        "balconyEvery":2, "balconyDepth":0.8, "bayWidth":4, "storeyHeight":3,
        "windowWidth":1.5, "windowHeight":1.6, "sillHeight":0.9, "roofSlope":0.6
    });
    let checked = read_pack(&source(&pack.to_string(), 1)).unwrap().architecture.unwrap();
    assert_eq!(checked.facades["frame"], "wood");
    assert!(checked.inferred_roof.is_none());
    pack["architecture"]["inferredRoof"] =
        json!({"maxRise":2.5,"flatFromLevel":4,"palette":["leaf","wood"]});
    let style = read_pack(&source(&pack.to_string(), 1)).unwrap().architecture.unwrap();
    assert_eq!(style.inferred_roof.unwrap().palette, ["leaf", "wood"]);
    for (field, value) in [("maxRise", json!(0)), ("flatFromLevel", json!(0)), ("palette", json!([]))] {
        let mut bad = pack.clone();
        bad["architecture"]["inferredRoof"][field] = value;
        assert!(read_pack(&source(&bad.to_string(), 1)).unwrap_err().contains("invalid inferred roof"));
    }
    let invalid = "invalid architecture profile";
    let missing = "unknown architecture material";
    for (field, value, reason) in [
        ("windowWidth", json!(4), invalid), ("storeyHeight", json!(2), invalid),
        ("balconyEvery", json!(0), invalid), ("wallPalette", json!([]), invalid),
        ("roofSlope", json!(-1), invalid), ("trim", json!("missing"), missing),
        ("inferredRoof", json!({"maxRise":1,"flatFromLevel":2,"palette":["missing"]}), missing),
        ("facades", json!({"frame":"missing"}), missing), ("extra", json!(true), "unknown field"),
    ] {
        let mut bad = pack.clone();
        bad["architecture"][field] = value;
        assert!(read_pack(&source(&bad.to_string(), 1)).unwrap_err().contains(reason), "{field}");
    }
    pack["architecture"] = Value::Null;
    assert!(read_pack(&source(&pack.to_string(), 1)).unwrap_err().contains("ArchitectureStyle object"));
}

#[test]
fn vegetation_maps_local_species_to_existing_models() {
    use serde_json::{json, Value};
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    pack["vegetation"] = json!({
        "terrain":"sand", "park":"leaf", "garden":"jade", "variation":0.1,
        "broadleaf":"palm", "conifer":"cactus", "shrub":"cactus",
        "species":{"date":{"model":"palm","spread":0.95}}, "cover":{"oasis":"leaf"}
    });
    let checked = read_pack(&source(&pack.to_string(), 1)).unwrap().vegetation.unwrap();
    assert_eq!(checked.species["date"].model, "palm");
    assert_eq!(checked.cover["oasis"], "leaf");
    let mut scene = island();
    scene.packs[0] = source(&pack.to_string(), 1);
    assert_eq!(bytes(scene), bytes(island()));
    for (field, value, reason) in [
        ("variation", json!(1.01), "invalid vegetation profile"),
        ("species", json!({"a":{"model":"palm","spread":0}}), "invalid vegetation profile"),
        ("species", json!({"a":{"model":"missing","spread":1}}), "unknown vegetation model"),
        ("shrub", json!("missing"), "unknown vegetation model"),
        ("park", json!("missing"), "unknown vegetation material"),
        ("cover", json!({"": "sand"}), "invalid vegetation profile"),
        ("cover", json!({"oasis": "missing"}), "unknown vegetation material"),
    ] {
        let mut bad = pack.clone();
        bad["vegetation"][field] = value;
        assert!(read_pack(&source(&bad.to_string(), 1)).unwrap_err().contains(reason));
    }
}

#[test]
fn bridge_profiles_require_complete_dimensions_and_local_materials() {
    use serde_json::{json, Value};
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    pack["bridges"] = json!({
        "slab":"wood", "parapet":"sand", "thickness":0.5, "parapetHeight":1.1
    });
    let b = read_pack(&source(&pack.to_string(), 1)).unwrap().bridges.unwrap();
    assert_eq!((b.slab.as_str(), b.thickness), ("wood", 0.5));
    assert_eq!(b.pier_spacing, None);
    pack["bridges"]["pierSpacing"] = json!(26);
    let b = read_pack(&source(&pack.to_string(), 1)).unwrap().bridges.unwrap();
    assert_eq!(b.pier_spacing, Some(26.));
    for (field, value, reason) in [
        ("parapet", json!("missing"), "unknown bridge material"),
        ("thickness", json!(0), "invalid bridge dimension"),
        ("parapetHeight", json!(-1), "invalid bridge dimension"),
        ("pierSpacing", json!(0), "invalid bridge dimension"),
    ] {
        let mut bad = pack.clone();
        bad["bridges"][field] = value;
        assert!(read_pack(&source(&bad.to_string(), 1)).unwrap_err().contains(reason));
    }
}

#[test]
fn rail_profiles_resolve_assets_and_require_clearance() {
    use serde_json::{json, Value};
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    pack["rail"] = json!({
        "ballast":"sand", "steel":"wood", "wire":"leaf",
        "mast":"palm", "tram":"cactus", "train":"cactus", "tramWire":false,
        "gauge":1, "railWidth":0.1, "railHeight":0.06, "bedMargin":0.5,
        "wireWidth":0.04, "wireHeight":4, "mastOffset":2, "mastSpacing":30
    });
    let r = read_pack(&source(&pack.to_string(), 1)).unwrap().rail.unwrap();
    assert_eq!(r.gauge, 1.);
    assert!(!r.tram_wire);
    for (field, value, reason) in [
        ("wire", json!("missing"), "unknown rail material"),
        ("train", json!("missing"), "unknown rail model"),
        ("mastSpacing", json!(0), "invalid rail dimensions"),
        ("mastOffset", json!(0.9), "invalid rail dimensions"),
        ("railWidth", json!(1), "invalid rail dimensions"),
        ("wireHeight", json!(0), "invalid rail dimensions"),
    ] {
        let mut bad = pack.clone();
        bad["rail"][field] = value;
        assert!(read_pack(&source(&bad.to_string(), 1)).unwrap_err().contains(reason));
    }
}

#[test]
fn night_materials_preserve_canonical_geometry_and_validate_references() {
    use serde_json::{json, Value};
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    pack["lighting"] = json!({
        "fixtures": {"tower":"palm"},
        "emitters": {"flower":{"trigger":"night", "radiance":[4, 2, 0.5], "reach":10}}
    });
    let mut lit = island();
    lit.packs[0] = source(&pack.to_string(), 1);
    let lamp = read_pack(&lit.packs[0]).unwrap().lighting.unwrap();
    assert_eq!(lamp.emitters["flower"].trigger, Trigger::Night);
    assert_eq!(bytes(lit), bytes(island()));
    pack["lighting"]["emitters"]["flower"]["trigger"] = json!("downlight");
    let directed = read_pack(&source(&pack.to_string(), 1)).unwrap().lighting.unwrap();
    assert_eq!(directed.emitters["flower"].trigger, Trigger::Downlight);
    for (field, value) in [
        ("fixtures", json!({"road":"missing"})),
        ("emitters", json!({"missing":{"trigger":"night","radiance":[1,1,1],"reach":0}})),
        ("emitters", json!({"flower":{"trigger":"brake","radiance":[1,1,1],"reach":1}})),
        ("emitters", json!({"flower":{"trigger":"night","radiance":[9,1,1],"reach":0}})),
        ("emitters", json!({"flower":{"trigger":"night","radiance":[1,1,1],"reach":-1}})),
    ] {
        let mut bad = pack.clone();
        bad["lighting"][field] = value;
        assert!(read_pack(&source(&bad.to_string(), 1)).is_err(), "{bad}");
    }
}

#[test]
fn weather_responses_are_optional_independent_and_local_to_the_source() {
    use serde_json::{json, Value};
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    pack["weather"] = json!({"wet": ["sand"], "snow": ["sand", "wood"]});
    let mut scene = island();
    scene.packs[0] = source(&pack.to_string(), 1);
    let response = read_pack(&scene.packs[0]).unwrap().weather.unwrap();
    assert_eq!(response.wet, ["sand"]);
    assert_eq!(bytes(scene), bytes(island()));
    for invalid in [json!(["missing"]), json!([""]), json!(["sand","sand"])] {
        pack["weather"]["wet"] = invalid;
        assert_eq!(read_pack(&source(&pack.to_string(), 1)).unwrap_err(), "invalid weather material");
    }
}

#[test]
fn regional_presets_share_one_checked_biome_and_preserve_the_source() {
    use serde_json::{json, Value};
    let original = source(DUNES, 1);
    let oasis = read_region(&original, "oasis").unwrap();
    let dry = read_region(&original, "plain").unwrap();
    assert_eq!(dry.biome, oasis.biome);
    assert_eq!(dry.terrain, "sand");
    assert_eq!(dry.placements["open"], oasis.placements["open"]);
    assert_eq!(dry.placements["bank"], "cactus");
    assert_eq!(oasis.placements["bank"], "palm");
    assert_eq!(oasis.placements["pool"], "spring");
    assert!(!dry.placements.contains_key("pool"));
    assert!(oasis.climate.unwrap().wind < dry.climate.unwrap().wind);
    assert_eq!(read_region(&original, "none").unwrap_err(), "unknown regional preset");
    let wrong = Source { text: DUNES.into(), sha256: "wrong".into(), priority: 1 };
    assert_eq!(read_region(&wrong, "plain").unwrap_err(), "incorrect pack hash");
    let mut pack: Value = serde_json::from_str(DUNES).unwrap();
    pack["vegetation"] = json!({
        "terrain": "wood", "park": "leaf", "garden": "leaf",
        "broadleaf": "palm", "shrub": "cactus", "conifer": "cactus", "variation": 0.1,
        "species": {}, "cover": {"trail": "wood"}
    });
    pack["biomes"]["arid"]["cover"] = json!({"park":"sand","trail":"sand"});
    pack["regions"]["oasis"]["cover"] = json!({"park":"leaf"});
    pack["regions"]["oasis"]["placements"]["shrub"] = json!("palm");
    let input = source(&pack.to_string(), 1);
    let selected = read_region(&input, "oasis").unwrap().pack.vegetation.unwrap();
    assert_eq!(selected.terrain, "sand");
    assert_eq!(selected.park, "leaf");
    assert_eq!(selected.cover["trail"], "sand");
    assert_eq!(selected.shrub, "palm");
    assert_eq!(read_pack(&input).unwrap().vegetation.unwrap().terrain, "wood");
    assert_eq!(original.text, DUNES);
}

#[test]
fn invalid_unselected_presets_are_rejected_before_rendering() {
    use serde_json::{json, Value};
    let pack: Value = serde_json::from_str(DUNES).unwrap();
    for (field, bad) in [
        ("biome", json!("missing")), ("placements", json!({"edge": "unknown"})),
        ("cover", json!({"soil": "missing"})), ("cover", json!({"": "leaf"})),
        ("climate", json!({"fog": 1.1, "wind": 0, "sunScale": 1, "snowCover": 0})),
        ("wallPalette", json!(["sand"])), ("road", json!("wood")),
        ("biome", Value::Null), ("climate", json!([])),
    ] {
        let mut candidate = pack.clone();
        candidate["regions"]["oasis"][field] = bad;
        let input = source(&candidate.to_string(), 1);
        assert!(read_region(&input, "plain").is_err());
        let mut scene = island();
        scene.packs[0] = input;
        assert!(bake(scene).is_err());
    }
    let duplicate = DUNES.replace(r#""open":"cactus""#, r#""open":"cactus","open":"palm""#);
    assert!(read_region(&source(&duplicate, 1), "plain").unwrap_err().contains("duplicate registry ID"));
}
