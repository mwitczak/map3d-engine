mod grove;
use grove::{foliage, manifest, site, SEED};
use map3d_engine::{content_hash, foliage::*};
use serde_json::{json, Value};

fn tile() -> FoliageTile {
    let mut s = site("t", [-64., -64., 64., 64.]);
    s.stands = serde_json::from_value(json!([{ "key": "w", "role": "wood", "rings": [[[-60, -60], [60, -60], [60, 60], [-60, 60]]] }])).unwrap();
    compile_foliage(&s, &foliage(), SEED).unwrap().tile
}

fn edited(bytes: &[u8], edit: impl Fn(&mut Value)) -> Vec<u8> {
    let length = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
    let mut header: Value = serde_json::from_slice(&bytes[8..8 + length]).unwrap();
    edit(&mut header);
    let mut text = header.to_string();
    while text.len() % 4 != 0 { text.push(' '); }
    [b"FOL1", &(text.len() as u32).to_le_bytes()[..], text.as_bytes(), &bytes[8 + length..]].concat()
}

#[test]
fn plants_survive_their_bytes() {
    let tile = tile();
    assert!(tile.plants.len() > 80);
    let bytes = pack_foliage(&tile).unwrap();
    assert_eq!(&bytes[..4], b"FOL1");
    let read = unpack_foliage(&bytes, 3).unwrap();
    assert_eq!(read, tile);
    assert_eq!(pack_foliage(&read).unwrap(), bytes);
    let last = tile.plants.last().unwrap();
    let record = &bytes[bytes.len() - 32..];
    assert_eq!(record[..4], last.id_index.to_le_bytes());
    assert_eq!(record[4..6], last.form.to_le_bytes());
    assert_eq!(record[8..12], last.at[0].to_le_bytes());
    assert_eq!(record[20..22], last.height_cm.to_le_bytes());
    assert_eq!(record[28..], last.seed.to_le_bytes());
    let empty = FoliageTile { ids: vec![], plants: vec![], ..tile.clone() };
    assert_eq!(unpack_foliage(&pack_foliage(&empty).unwrap(), 1).unwrap(), empty);
    assert!(tile.canopy.is_empty() && tile.overhang.is_empty(), "only tiles of 256 m have a canopy");
    let mut wide = site("t", [0., 0., 256., 256.]);
    wide.stands = serde_json::from_value(json!([{ "key": "w", "role": "dense", "rings": [[[-90, -90], [300, -90], [300, 300], [-90, 300]]] }])).unwrap();
    let covered = compile_foliage(&wide, &foliage(), SEED).unwrap().tile;
    assert!(covered.canopy.len() == CANOPY_NODES * CANOPY_NODES * 4 && covered.overhang.len() > 100);
    let bytes = pack_foliage(&covered).unwrap();
    assert_eq!(unpack_foliage(&bytes, 3).unwrap(), covered);
    assert!(pack_foliage(&FoliageTile { canopy: vec![7; 12], ..covered.clone() }).is_err());
    assert!(pack_foliage(&FoliageTile { canopy: vec![], ..covered.clone() }).is_err(), "crowns of neighbours without a canopy");
    let bent = |edit: &dyn Fn(&mut Plant32)| { let mut t = covered.clone(); edit(&mut t.overhang[0]); pack_foliage(&t).err().unwrap_or_default() };
    for error in [bent(&|p| p.at[0] = -40.), bent(&|p| p.flags = 0), bent(&|p| p.height_cm = 0)] { assert_eq!(error, "invalid overhang of a canopy"); }
    assert!(unpack_foliage(&edited(&bytes, |h| h["overhangCount"] = json!(20_000)), 3).unwrap_err().contains("invalid canopy"));
}

#[test]
fn damaged_bytes_are_refused_with_a_reason() {
    let tile = tile();
    let bytes = pack_foliage(&tile).unwrap();
    let fails = |bytes: &[u8], reason: &str| {
        let error = unpack_foliage(bytes, 3).err().unwrap_or_default();
        assert!(error.contains(reason), "{error:?} instead of {reason:?}");
    };
    for cut in [0, 3, 6, 40, bytes.len() - 1] { fails(&bytes[..cut], "truncated"); }
    fails(&[&bytes[..], &[0]].concat(), "trailing");
    fails(&[b"FOL2", &bytes[4..]].concat(), "unsupported foliage");
    fails(&[b"FOL1", &u32::MAX.to_le_bytes()[..], &bytes[8..]].concat(), "invalid foliage header");
    fails(&edited(&bytes, |h| h["plantCount"] = json!(u64::MAX)), "too many plants");
    fails(&edited(&bytes, |h| h["plantCount"] = json!(20_000)), "too many plants");
    fails(&edited(&bytes, |h| h["gridSize"] = json!(66)), "invalid canopy");
    fails(&edited(&bytes, |h| h["surprise"] = json!(1)), "unknown field");
    fails(&edited(&bytes, |h| h["revision"] = json!("")), "lacks an ID or a revision");
    fails(&edited(&bytes, |h| { let ids = h["ids"].as_array_mut().unwrap(); ids.swap(0, 1); }), "unique and sorted");
    fails(&edited(&bytes, |h| { let ids = h["ids"].as_array_mut().unwrap(); ids[1] = ids[0].clone(); }), "unique and sorted");
    fails(&edited(&bytes, |h| { h["ids"].as_array_mut().unwrap().pop(); }), "one ID per plant");
    fails(&edited(&bytes, |h| h["bounds"] = json!([0, 0, 1, 1])), "outside its tile");
    let with = |edit: &dyn Fn(&mut [u8])| { let mut b = bytes.clone(); let at = b.len() - 32; edit(&mut b[at..]); b };
    fails(&with(&|r| r[0] ^= 1), "invalid plant ID index");
    fails(&with(&|r| r[4] = 3), "unknown form");
    fails(&with(&|r| r[6] = 32), "reserved flags");
    fails(&with(&|r| r[16..20].copy_from_slice(&f32::NAN.to_le_bytes())), "invalid place");
    fails(&with(&|r| r[22..24].copy_from_slice(&[0, 0])), "invalid size");
}

#[test]
fn a_manifest_pins_its_content() {
    let good = manifest();
    let f = Foliage::read(&serde_json::to_string(&good).unwrap()).unwrap();
    assert_eq!((f.forms.len(), f.rules.habitats.len()), (3, 5));
    f.check_sources(&[grove::source(&grove::pack())]).unwrap();
    let fails = |edit: &dyn Fn(&mut Manifest), reason: &str| {
        let mut m = good.clone();
        edit(&mut m);
        let error = Foliage::new(m).err().unwrap_or_default();
        assert!(error.contains(reason), "{error:?} instead of {reason:?}");
    };
    fails(&|m| m.schema = 2, "unsupported foliage schema 2");
    fails(&|m| m.requires.push("foliageV9".into()), "unsupported capability foliageV9");
    fails(&|m| m.requires.clear(), "expected the capability foliageV1");
    fails(&|m| m.min_engine = "99.0.0".into(), "requires engine 99.0.0");
    fails(&|m| m.rules.push(' '), "incorrect rules hash");
    fails(&|m| m.registry.push(' '), "incorrect registry hash");
    fails(&|m| m.atlas.assets[0].hash = "0".repeat(64), "incorrect bake hash");
    let rebuilt = |registry: &dyn Fn(&mut Value), rules: &dyn Fn(&mut Value), reason: &str| {
        let (mut a, mut b) = (grove::registry(), grove::rules());
        registry(&mut a);
        rules(&mut b);
        fails(&|m| *m = grove::manifest_of(&grove::pack(), &a, &b, &grove::atlas()), reason);
    };
    let same = |_: &mut Value| {};
    rebuilt(&|r| r[1]["key"] = json!("lolly"), &same, "form lolly: expected a key of its own");
    rebuilt(&|r| r[0]["size"][2] = json!(0), &same, "form lolly: invalid size");
    rebuilt(&|r| r[2]["layer"] = json!(1), &same, "form tuft: expected either a layer or a model");
    rebuilt(&|r| r[0]["layer"] = json!(8), &same, "form lolly: invalid layer");
    rebuilt(&|r| r[0]["sprays"] = json!([u32::MAX, 2]), &same, "form lolly: invalid sprays");
    rebuilt(&|r| r[0]["shaders"] = json!("no"), &same, "unknown field");
    rebuilt(&same, &|r| r["habitats"][0]["forms"][0]["key"] = json!("oak"), "habitat wood: unknown form oak");
    rebuilt(&same, &|r| r["habitats"][0]["minSpacing"] = json!(13), "habitat wood: invalid spacing");
    rebuilt(&same, &|r| r["habitats"][0]["fringe"]["role"] = json!("nowhere"), "habitat wood: invalid fringe");
    rebuilt(&same, &|r| r["aliases"]["x"] = json!("oak"), "alias x names an unknown form");
    rebuilt(&same, &|r| r["growth"]["lolly"]["height"] = json!([9, 2]), "invalid growth of lolly");
    rebuilt(&|r| r[1]["layer"] = json!(2), &same, "asset A: expected [480, 480, 3]");
    let error = f.check_sources(&[]).unwrap_err();
    assert!(error.contains("the scene lacks the pack"), "{error}");
}

#[test]
fn a_higher_priority_pack_cannot_replace_the_models_or_materials_of_a_form() {
    let mut f = foliage();
    let pack = grove::pack();
    let pinned = grove::source(&pack);
    let extra = |id: &str, models: Value, materials: Value, priority| {
        let mut source = grove::source(&json!({ "format": 1, "id": id, "version": "1", "materials": materials, "models": models }));
        source.priority = priority;
        source
    };
    let block = json!({ "parts": [{ "shape": "box", "material": "wall", "center": [0,0,1], "size": [2,2,2], "yaw": 0, "tilt": 0, "repeat": 1, "taper": 1 }] });
    for name in ["lolly/0", "spike/1", "lolly/2", "tuft/3"] {
        let other = extra("extra", json!({ (name): block }), json!({}), 1);
        assert_eq!(f.check_sources(&[other, pinned.clone()]).unwrap_err(), "model conflict");
    }
    for name in ["puff", "stick"] {
        let other = extra("extra", json!({}), json!({ (name): pack["materials"]["wall"] }), 1);
        assert_eq!(f.check_sources(&[pinned.clone(), other]).unwrap_err(), "material conflict");
    }
    let unrelated = extra("extra", json!({ "other": block }), json!({ "earth": pack["materials"]["wall"] }), 1);
    f.check_sources(&[pinned.clone(), unrelated]).unwrap();
    let mut replacement = extra("extra", json!({ "lolly/0": block }), json!({}), -1);
    f.check_sources(&[replacement.clone(), pinned.clone()]).unwrap();
    replacement.priority = 2;
    f.manifest.sources.push(SourceRef::from(&replacement));
    let middle = extra("middle", json!({ "lolly/0": block }), json!({}), 1);
    f.check_sources(&[replacement, middle, pinned]).unwrap();
}

#[test]
fn assets_must_match_their_hashes() {
    let (f, atlas) = (foliage(), grove::atlas());
    for (role, bytes) in ["A", "B", "C", "D"].iter().zip(&atlas) {
        f.manifest.atlas.verify(role, bytes).unwrap();
        let mut wrong = bytes.clone();
        wrong[17] ^= 1;
        assert_eq!(f.manifest.atlas.verify(role, &wrong).unwrap_err(), format!("asset {role}: incorrect hash"));
        assert!(f.manifest.atlas.verify(role, &bytes[1..]).unwrap_err().contains("expected"));
    }
    assert!(f.manifest.atlas.verify("E", &atlas[0]).unwrap_err().contains("unknown asset"));
    let m = &f.manifest;
    let lines: String = m.atlas.assets.iter().map(|a| format!("{} {}x{}x{} {}\n", a.role, a.width, a.height, a.layers, a.hash)).collect();
    assert_eq!(m.bake_hash, content_hash(&format!("registry {}\n{lines}", m.registry_hash)));
}
