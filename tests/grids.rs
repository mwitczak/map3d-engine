mod support;
use map3d_engine::*;
use serde_json::{json, Value};

const PANEL: [Point; 6] = [[1., -0.045, 1.], [11., -0.045, 1.], [11., -0.045, 5.5], [1., -0.045, 5.5],
                           [3., -0.045, 2.5], [5., -0.045, 4.]];

fn pack(id: &str) -> Value {
    let material = |r: f32| json!({"color": [r, 0.3, 0.4], "roughness": 0.25, "metallic": 0.5});
    json!({"format": 1, "id": id, "version": "1", "models": {},
        "materials": {"glass": material(0.1), "warm": material(0.9), "arch": material(0.2), "plaster": material(0.6)},
        "finishes": {"glass": "window", "warm": "window", "arch": "archedWindow", "plaster": "plaster"},
        "windowGrids": {"windows": {"glazing": "glass", "occupied": {"glazing": "warm", "fraction": 0.4}}}})
}

fn source(pack: &Value, priority: i32) -> Source {
    let text = pack.to_string();
    Source { sha256: content_hash(&text), text, priority }
}

fn panel(material: &str) -> Mesh {
    Mesh { id: "panel".into(), material: material.into(), vertices: PANEL.to_vec(), indices: vec![0, 1, 2, 0, 2, 3], ageing: 0., blend: None, creases: None }
}

fn scene(packs: Vec<Source>, mesh: Mesh) -> Scene {
    let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
    scene.packs = packs;
    scene.tiles[0].meshes = vec![mesh];
    scene.tiles[0].instances.clear();
    scene
}

fn error(packs: Vec<Source>, mesh: Mesh) -> String { bake(scene(packs, mesh)).unwrap_err() }

#[test]
fn a_panel_bakes_as_its_four_corners_in_the_colour_of_the_wall() {
    let out = bake(scene(vec![source(&pack("city"), 0)], panel("windows/plaster"))).unwrap();
    let corners: Vec<_> = out.chunks(11).map(|v| [v[0], v[1], v[2]]).collect();
    assert_eq!(corners, [0, 1, 2, 0, 2, 3].map(|i| PANEL[i]));
    assert!(out.chunks(11).all(|v| v[6..] == [0.6, 0.3, 0.4, 0.25, 0.5]));
    let mut exact = pack("city");
    exact["materials"]["windows/plaster"] = exact["materials"]["glass"].clone();
    let out = bake(scene(vec![source(&exact, 0)], panel("windows/plaster"))).unwrap();
    assert!(out.chunks(11).all(|v| v[6] == 0.1));
}

#[test]
fn pack_grids_are_checked_and_stay_out_of_packs_without_them() {
    let read = |p: &Value| read_pack(&source(p, 0));
    assert!(read(&pack("city")).is_ok());
    let check = |change: &dyn Fn(&mut Value)| {
        let mut p = pack("city");
        change(&mut p);
        read(&p).map(|_| ()).unwrap_err()
    };
    let grid = |value: Value| check(&|p| p["windowGrids"] = json!({"windows": value}));
    for value in [
        json!({"glazing": "missing"}), json!({"glazing": "plaster"}),
        json!({"glazing": "glass", "occupied": {"glazing": "arch", "fraction": 0.5}}),
        json!({"glazing": "glass", "occupied": {"glazing": "warm", "fraction": 1.5}}),
    ] {
        assert_eq!(grid(value), "invalid window grid");
    }
    for name in ["", "a/b"] {
        assert_eq!(check(&|p| p["windowGrids"] = json!({name: {"glazing": "glass"}})), "invalid window grid");
    }
    for value in [Value::Null, json!({}), json!({"glazing": "glass", "occupied": null}),
                  json!({"glazing": "glass", "frame": 1}), json!(["glass"])] {
        grid(value);
    }
    let mut plain = pack("city");
    plain.as_object_mut().unwrap().remove("windowGrids");
    assert!(!serde_json::to_string(&read(&plain).unwrap()).unwrap().contains("windowGrids"));
}

#[test]
fn architecture_settings_are_optional_and_checked() {
    let mut base = pack("city");
    base["architecture"] = json!({"wallPalette": ["plaster"], "facades": {}, "roofMaterials": {},
        "flatRoof": "plaster", "pitchedRoof": "plaster", "glazing": "glass", "trim": "plaster",
        "balconyKinds": [], "balconyEvery": 2, "balconyDepth": 0.5, "bayWidth": 3, "storeyHeight": 3,
        "windowWidth": 1, "windowHeight": 1, "sillHeight": 1, "roofSlope": 0.5});
    let read = |fields: Value| {
        let mut p = base.clone();
        p["architecture"].as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        read_pack(&source(&p, 0)).map(|p| serde_json::to_value(p).unwrap()["architecture"].clone())
    };
    let plain = read(json!({})).unwrap();
    for key in ["windowGrid", "archedWindowGrid", "townHouseLevels", "wideWindowsAbove", "maxWindowRows"] {
        assert!(plain.get(key).is_none(), "{key}");
        assert!(read(json!({key: null})).is_err(), "{key}");
    }
    let all = json!({"windowGrid": "windows", "archedWindowGrid": "windows", "townHouseLevels": [0, 0],
        "wideWindowsAbove": 0, "maxWindowRows": 1});
    let written = read(all.clone()).unwrap();
    for (key, value) in all.as_object().unwrap() {
        assert_eq!(&written[key], value);
    }
    assert_eq!(read(json!({"windowGrid": "none"})).unwrap_err(), "unknown window grid");
    assert_eq!(read(json!({"windowGrid": "windows", "archedWindowGrid": "none"})).unwrap_err(), "unknown window grid");
    for bad in [json!({"archedWindowGrid": "windows"}), json!({"townHouseLevels": [5, 3]}), json!({"maxWindowRows": 0})] {
        assert_eq!(read(bad).unwrap_err(), "invalid architecture profile");
    }
    for bad in [json!({"townHouseLevels": [3]}), json!({"townHouseLevels": [3, 4, 5]}),
                json!({"wideWindowsAbove": -1}), json!({"maxWindowRows": 1.5}), json!({"rows": 3})] {
        assert!(read(bad).is_err());
    }
}

#[test]
fn grids_merge_by_priority_after_materials() {
    let base = || source(&pack("city"), 0);
    let other = |priority, grids: Value| source(&json!({"format": 1, "id": format!("p{priority}"), "version": "1",
        "models": {}, "materials": {"pane": {"color": [0.5, 0.5, 0.5], "roughness": 0.5, "metallic": 0}},
        "finishes": {"pane": "window"}, "windowGrids": grids}), priority);
    let same = json!({"windows": {"glazing": "pane"}});
    let mesh = || panel("windows/plaster");
    assert!(bake(scene(vec![base(), other(1, same.clone())], mesh())).is_ok());
    let mut tied = other(1, same);
    tied.priority = 0;
    assert_eq!(error(vec![base(), tied], mesh()), "window grid conflict");

    let many = |count: usize| (0..count).map(|i| (format!("g{i}"), json!({"glazing": "pane"})))
        .collect::<serde_json::Map<_, _>>().into();
    assert!(bake(scene(vec![base(), other(1, many(7))], mesh())).is_ok());
    assert_eq!(error(vec![base(), other(1, many(8))], mesh()), "more than eight window grids");

    let coat = json!({"format": 1, "id": "coat", "version": "1", "models": {},
        "materials": {"plaster": {"color": [0.7, 0.7, 0.7], "roughness": 1, "metallic": 0}}});
    let out = bake(scene(vec![base(), source(&coat, 1)], mesh())).unwrap();
    assert!(out.chunks(11).all(|v| v[6..9] == [0.7, 0.7, 0.7]));
}

#[test]
fn broken_panels_and_unknown_names_are_rejected() {
    let run = |change: &dyn Fn(&mut Mesh)| {
        let mut mesh = panel("windows/plaster");
        change(&mut mesh);
        error(vec![source(&pack("city"), 0)], mesh)
    };
    for material in ["windows/missing", "missing/plaster", "windows", "windows/", "/plaster"] {
        assert_eq!(run(&|m| m.material = material.into()), "unknown material", "{material}");
    }
    assert_eq!(run(&|m| m.indices[2] = 4), "invalid window grid");
    assert_eq!(run(&|m| m.vertices.truncate(5)), "invalid window grid");
    assert_eq!(run(&|m| m.vertices[5] = m.vertices[0]), "invalid window grid");
    assert_eq!(run(&|m| {
        m.vertices.extend(PANEL);
        m.indices = vec![0, 1, 8];
    }), "invalid window grid");
    assert_eq!(run(&|m| m.indices[2] = 6), "invalid triangle indices");

    let mut part = scene(vec![source(&pack("city"), 0)], panel("windows/plaster"));
    part.models.get_mut("tower").unwrap().parts[0].material = "windows/plaster".into();
    assert_eq!(bake(part).unwrap_err(), "invalid part in tower");
}

#[test]
fn packed_and_json_panels_give_the_same_geometry() {
    let header = r#"{"id":"base","meshes":[{"id":"panel","material":"windows/plaster","vertices":6,"indices":6}],"instances":[]}"#;
    let length = header.len().next_multiple_of(4);
    let mut bytes = b"M3T1".to_vec();
    bytes.extend((length as u32).to_le_bytes());
    bytes.extend(header.bytes());
    bytes.resize(8 + length, b' ');
    bytes.extend(PANEL.iter().flatten().flat_map(|v| v.to_le_bytes()));
    bytes.extend(panel("").indices.iter().flat_map(|i| i.to_le_bytes()));
    let mut packed = scene(vec![source(&pack("city"), 0)], panel("windows/plaster"));
    let json = bake(packed.clone()).unwrap();
    packed.tiles = vec![unpack_tile(&bytes).unwrap()];
    assert_eq!(bake(packed).unwrap(), json);
}

#[cfg(not(target_arch = "wasm32"))]
fn ageing_pair(mesh: Mesh, backing: Option<Mesh>, distance: f32, detail: bool) -> [Vec<u8>; 2] {
    let frame = serde_json::from_value(json!({"tick": 0, "seconds": 0, "actors": [],
        "camera": {"eye": [6, -distance - 0.045, 3.25], "target": [6, -0.045, 3.25], "up": [0, 0, 1],
            "fovY": 2. * 0.3f32.atan(), "near": 0.1, "far": 200, "focus": distance, "blur": 0}})).unwrap();
    let dynamics = serde_json::from_value(json!({"version": 1, "signals": {},
        "environment": {"sunAzimuth": 3.1, "sunElevation": 0.6, "daylight": 1, "night": 0,
            "wetness": 0, "rain": 0, "snow": 0},
        "effects": {"tilt": 0, "srgbInput": true, "surfaceDetail": detail}})).unwrap();
    [0., 1.].map(|ageing| {
        let mut world = scene(vec![source(&pack("city"), 0)], mesh.clone());
        world.tiles[0].meshes[0].ageing = ageing;
        world.tiles[0].meshes.extend(backing.clone());
        let mut bytes = Vec::new();
        save_png_with_dynamics(world, &frame, Some(&dynamics), 480, 240, &mut bytes).unwrap();
        support::rgba8(&bytes)
    })
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
#[ignore = "needs a GPU"]
fn ageing_only_streaks_the_infill_below_sills_on_a_grid_without_creases() {
    let [clean, aged] = ageing_pair(panel("windows/plaster"), None, 10., true);
    let mut changed = 0;
    for (i, (a, b)) in clean.chunks_exact(4).zip(aged.chunks_exact(4)).enumerate() {
        if a == b { continue; }
        let x = (0.5 + (i % 480) as f32) / 40.;
        let z = 6.25 - (0.5 + (i / 480) as f32) / 40.;
        let corner = [1., 3., 5., 7., 9., 11.].iter().any(|&u| (x - u).abs() < 0.25);
        assert!(corner && (3.0..4.08).contains(&z), "changed at {x}, {z}");
        changed += 1;
    }
    assert!(changed > 0);
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
#[ignore = "needs a GPU"]
fn ageing_reaches_below_single_row_sills_at_twenty_metres() {
    let mut row = panel("windows/plaster");
    row.id = "house/panes/~grid1-12345678/window-grid".into();
    for (p, z) in row.vertices.iter_mut().zip([3., 3., 4.5, 4.5, 4.5, 4.5]) { p[2] = z; }
    let mut wall = panel("plaster");
    wall.id = "house/walls".into();
    wall.vertices = vec![[0., 0., 0.], [12., 0., 0.], [12., 0., 6.], [0., 0., 6.]];
    for m in [&mut row, &mut wall] {
        m.creases = Some(m.vertices.iter().map(|p| [p[2], 99., 99., 99.]).collect());
    }
    let off = ageing_pair(row.clone(), Some(wall.clone()), 20., false);
    assert!(off[0] == off[1]);
    let [clean, aged] = ageing_pair(row, Some(wall), 20., true);
    let mut darker = 0;
    for (i, (a, b)) in clean.chunks_exact(4).zip(aged.chunks_exact(4)).enumerate() {
        let x = (0.5 + (i % 480) as f32) / 20. - 6.;
        let z = 9.25 - (0.5 + (i / 480) as f32) / 20.;
        if (1.3..2.7).contains(&x) && (3.3..4.2).contains(&z) {
            assert!(a.iter().zip(b).all(|(&c, &d)| c.abs_diff(d) <= 3), "glass at {x}, {z}");
        }
        if (2.55..2.85).contains(&z) && (1.0..1.15).contains(&x) && a[0].saturating_sub(b[0]) > 8 { darker += 1; }
    }
    assert!(darker >= 3, "missing sill runoff");
}

#[cfg(not(target_arch = "wasm32"))]
fn facade(windows: Option<bool>, lit: bool, rain: bool) -> Vec<u8> {
    let quad = |id: String, material: &str, [x, z]: [f32; 2], [w, h]: [f32; 2], y: f32| {
        json!({"id": id, "material": material, "indices": [0, 1, 2, 0, 2, 3],
            "vertices": [[x, y, z], [x + w, y, z], [x + w, y, z + h], [x, y, z + h]]})
    };
    let material = |r: f32, roughness: f32| json!({"color": [r, 0.5, 0.45], "roughness": roughness, "metallic": 0});
    let mut city = json!({"format": 1, "id": "city", "version": "1", "models": {},
        "materials": {"glass": material(0.1, 0.18), "warm": material(0.9, 0.18), "stone": material(0.8, 0.95)},
        "finishes": {"glass": "window", "warm": "window"},
        "weather": {"wet": ["stone"], "snow": ["stone"]},
        "lighting": {"fixtures": {}, "emitters": {"warm": {"trigger": "night", "radiance": [3, 1.5, 0.5], "reach": 0}}},
        "windowGrids": {"windows": {"glazing": "glass"}}});
    if lit { city["windowGrids"]["windows"]["occupied"] = json!({"glazing": "warm", "fraction": 1}); }
    let mut meshes = vec![quad("wall".into(), "stone", [0., 0.], [12., 6.5], 0.)];
    if windows == Some(true) {
        meshes.push(serde_json::to_value(panel("windows/stone")).unwrap());
    } else if windows == Some(false) {
        let glass = if lit { "warm" } else { "glass" };
        meshes.extend((0..6).map(|i| quad(format!("w{i}"), glass,
            [1. + 4. * (i % 3) as f32, 1. + 3. * (i / 3) as f32], [2., 1.5], -0.045)));
    }
    let scene = serde_json::from_value(json!({"format": 1, "generator": 1, "seed": 1, "models": {}, "materials": {},
        "packs": [source(&city, 0)], "tiles": [{"id": "a", "meshes": meshes, "instances": []}]})).unwrap();
    let frame = serde_json::from_value(json!({"tick": 0, "seconds": 0, "actors": [],
        "camera": {"eye": [3, -11, 3], "target": [6, 0, 3.25], "up": [0, 0, 1],
            "fovY": 0.75, "near": 0.1, "far": 200, "focus": 12, "blur": 0}})).unwrap();
    let (daylight, night) = if lit { (0, 1) } else { (1, 0) };
    let dynamics = serde_json::from_value(json!({"version": 1, "signals": {},
        "environment": {"sunAzimuth": 3.6, "sunElevation": 0.6, "daylight": daylight, "night": night,
            "wetness": if rain { 1 } else { 0 }, "rain": if rain { 0.5 } else { 0. }, "snow": 0},
        "effects": {"tilt": 0, "srgbInput": true, "sky": 1, "relief": 1, "reflections": 1}})).unwrap();
    let mut bytes = Vec::new();
    save_png_with_dynamics(scene, &frame, Some(&dynamics), 480, 270, &mut bytes).unwrap();
    support::rgba8(&bytes)
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
#[ignore = "needs a GPU"]
fn a_panel_looks_like_single_windows() {
    for (lit, rain) in [(false, false), (true, false), (false, true)] {
        let (single, grid) = (facade(Some(false), lit, rain), facade(Some(true), lit, rain));
        let (other, bare) = (facade(Some(true), !lit, rain), facade(None, lit, rain));
        let near = |a: &[u8], b: &[u8]| a.iter().zip(b).all(|(x, y)| x.abs_diff(*y) <= 6);
        let at = |image: &[u8], i: usize| -> [u8; 4] { image[4 * i..][..4].try_into().unwrap() };
        let glass: Vec<_> = (0..480 * 270).filter(|&i| !near(&at(&single, i), &at(&bare, i))).collect();
        let light = |image: &[u8]| glass.iter().map(|&i| at(image, i)[..3].iter().map(|c| f32::from(*c)).sum::<f32>()).sum::<f32>() / (3 * glass.len()) as f32;
        let (one, all, others) = (light(&single), light(&grid), light(&other));
        println!("mean light {one} {all} against {others}");
        assert!((one - all).abs() < 25., "lit {lit}, rain {rain}: {one} {all}");
        if lit { assert!((one - all).abs() < 0.3 * (one - others).abs(), "lit {lit}, rain {rain}: {one} {all} {others}"); }
        let outline = |image: &[u8]| -> Vec<u8> { (0..480 * 270).flat_map(|i| if near(&at(image, i), &at(&bare, i)) { [0; 4] } else { [255; 4] }).collect() };
        let (single, grid, other) = (outline(&single), outline(&grid), bare.iter().map(|_| 0).collect::<Vec<u8>>());
        let apart = |a: &[u8], b: &[u8]| {
            let flat = (481..480 * 269 - 1).filter(|&i| [i - 1, i + 1, i - 480, i + 480].iter().all(|&j| near(&at(a, i), &at(a, j))));
            let (mut all, mut differ) = (0, 0);
            for i in flat {
                all += 1;
                differ += usize::from(!near(&at(a, i), &at(b, i)));
            }
            differ as f32 / all as f32
        };
        let (same, control) = (apart(&single, &grid), apart(&single, &other));
        println!("lit {lit}, rain {rain}: {same} against {control}");
        assert!(same < 0.005, "lit {lit}, rain {rain}: {same} of the pixels differ");
        assert!(control > 0.1, "lit {lit}, rain {rain}: the control differs only at {control}");
    }
}
