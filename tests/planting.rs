mod grove;
use grove::{foliage, site, SEED};
use map3d_engine::foliage::*;
use serde_json::{from_value, json};
use std::collections::BTreeMap;

const GLADE: [[f64; 2]; 4] = [[40., 60.], [90., 60.], [90., 110.], [40., 110.]];
const HOUSE: [[f64; 2]; 4] = [[-60., 40.], [-40., 40.], [-40., 60.], [-60., 60.]];

fn country(id: &str, bounds: [f32; 4]) -> Site {
    let mut s = site(id, bounds);
    s.stands = from_value(json!([{ "key": "w", "role": "wood", "rings": [[[-150, 10], [150, 10], [170, 160], [-140, 150]], [[-20, 90], [0, 90], [0, 120], [-20, 120]]] }])).unwrap();
    s.rows = from_value(json!([
        { "key": "h", "role": "hedge", "line": [[-120, -30], [0, -26], [130, -34]] }, { "key": "a", "role": "alley", "line": [[-130, -60], [130, -60]] },
    ])).unwrap();
    s.plants = from_value(json!([{ "key": "lone", "at": [60.5, -100], "kind": "Lollus major", "height": 12.5, "diameter": [7, 6], "yaw": 1 }, { "key": "seen", "at": [65, 85], "role": "wood" }, { "key": "lost", "at": [-50, 50], "role": "wood" }])).unwrap();
    s.openings = vec![GLADE.to_vec()];
    s.solids = vec![HOUSE.to_vec()];
    s.routes = from_value(json!([{ "line": [[20, -128], [24, 200]], "width": 5, "clearance": 1.5 }])).unwrap();
    s.ground = from_value(json!({ "at": [-256, -256], "step": 256, "columns": 3, "rows": 3, "values": [0, 0, 0, 0, 8, 0, 0, 0, 0] })).unwrap();
    s
}

type Plants = BTreeMap<String, Plant32>;

fn named(tile: &FoliageTile) -> Plants { tile.plants.iter().map(|p| (tile.ids[p.id_index as usize].clone(), Plant32 { id_index: 0, ..*p })).collect() }

fn plants(bounds: [f32; 4]) -> Plants { named(&compile_foliage(&country("t", bounds), &foliage(), SEED).unwrap().tile) }

fn from(p: &Plant32, [x, y]: [f64; 2]) -> f64 { (f64::from(p.at[0]) - x).hypot(f64::from(p.at[1]) - y) }

#[test]
fn tiles_share_their_borders_in_any_order() {
    let whole = plants([-192., -192., 192., 192.]);
    assert!(whole.len() > 900, "{}", whole.len());
    let mut parts = Plants::new();
    let (mut count, mut cells) = (0, Vec::new());
    for i in 0..6 { for j in 0..6 { cells.push((i, j)); } }
    for (i, j) in cells.into_iter().rev() {
        let (x, y) = (-192. + 64. * i as f32, -192. + 64. * j as f32);
        let part = plants([x, y, x + 64., y + 64.]);
        count += part.len();
        parts.extend(part);
    }
    assert_eq!(count, parts.len(), "nobody owns a plant twice");
    assert_eq!(parts, whole);
}

#[test]
fn the_order_of_a_site_and_names_of_models_do_not_matter() {
    let bounds = [-128., -128., 128., 128.];
    let expected = plants(bounds);
    let mut other = country("other", bounds);
    other.rows.reverse();
    other.plants.reverse();
    assert_eq!(named(&compile_foliage(&other, &foliage(), SEED).unwrap().tile), expected);
    let renamed = |v: serde_json::Value| from_value::<serde_json::Value>(serde_json::from_str(&v.to_string().replace("lolly/", "x/")).unwrap()).unwrap();
    let f = Foliage::new(grove::manifest_of(&renamed(grove::pack()), &renamed(grove::registry()), &grove::rules(), &grove::atlas())).unwrap();
    assert_eq!(named(&compile_foliage(&country("t", bounds), &f, SEED).unwrap().tile), expected);
    assert_ne!(named(&compile_foliage(&country("t", bounds), &foliage(), SEED + 1).unwrap().tile), expected);
}

#[test]
fn an_edit_moves_only_plants_around_it() {
    let bounds = [-192., -192., 192., 192.];
    let before = plants(bounds);
    let mut edited = country("t", bounds);
    edited.solids.push(vec![[-110., 60.], [-90., 60.], [-90., 80.], [-110., 80.]]);
    let after = named(&compile_foliage(&edited, &foliage(), SEED).unwrap().tile);
    let changed: Vec<_> = before.iter().filter(|(id, p)| after.get(*id) != Some(p)).chain(after.iter().filter(|(id, p)| before.get(*id) != Some(p))).collect();
    assert!(!changed.is_empty() && changed.len() < 40, "{}", changed.len());
    assert!(changed.iter().all(|(_, p)| from(p, [-100., 70.]) < 32.));
}

#[test]
fn roads_houses_glades_and_holes_stay_free() {
    let all = plants([-192., -192., 192., 192.]);
    let within = |p: &Plant32, r: &[[f64; 2]; 4]| f64::from(p.at[0]) > r[0][0] && f64::from(p.at[0]) < r[2][0] && f64::from(p.at[1]) > r[0][1] && f64::from(p.at[1]) < r[2][1];
    for (id, p) in &all {
        let road = 20. + 4. * (f64::from(p.at[1]) + 128.) / 328.;
        assert!((f64::from(p.at[0]) - road).abs() >= 3.99 || p.at[1] < -128., "{id} stands on the road at {:?}", p.at);
        assert!(!within(p, &HOUSE), "{id} stands in the house");
        assert!(id == "plant/seen" || !within(p, &GLADE), "{id} stands in the glade");
        assert!(!within(p, &[[-20., 90.], [0., 90.], [0., 120.], [-20., 120.]]), "{id} stands in the hole");
        let slope = |v: f32| 1. - v.abs() / 256.;
        assert!((p.at[2] - 8. * slope(p.at[0]) * slope(p.at[1])).abs() < 1e-3);
    }
    let compiled = compile_foliage(&country("t", [-192., -192., 192., 192.]), &foliage(), SEED).unwrap();
    assert_eq!(compiled.dropped, ["lost"], "somebody saw a tree where the house stands");
}

#[test]
fn trunks_keep_their_distance_and_woods_their_density() {
    let all = plants([-192., -192., 192., 192.]);
    let wood: Vec<_> = all.iter().filter(|(id, _)| id.starts_with("stand/")).collect();
    for (i, (id, a)) in wood.iter().enumerate() {
        for (other, b) in &wood[i + 1..] {
            let least = if (a.flags | b.flags) & PlantFlags::FRINGE == 0 { 4. } else { 3. };
            assert!(from(a, [f64::from(b.at[0]), f64::from(b.at[1])]) >= least - 1e-3, "{id} and {other}");
        }
        assert!(from(a, [65., 85.]) >= 3.);
    }
    let inner = wood.iter().filter(|(_, p)| p.flags & PlantFlags::FRINGE == 0).count();
    assert!(inner > 200 && wood.len() - inner > 100, "{inner} of {}", wood.len());
    assert!(wood.iter().filter(|(_, p)| p.flags & PlantFlags::FRINGE == 0).all(|(_, p)| p.form < 2), "tufts grow along the edge");
}

#[test]
fn rows_follow_their_line_and_single_plants_keep_what_is_known() {
    let all = plants([-192., -192., 192., 192.]);
    let lone = all["plant/lone"];
    assert!((lone.at, lone.height_cm, lone.major_cm, lone.minor_cm, lone.form) == ([60.5, -100., lone.at[2]], 1250, 700, 600, 0));
    assert_eq!(lone.flags, PlantFlags::ISOLATED);
    assert_eq!(lone.yaw_turn, (65_536. / std::f64::consts::TAU).round() as u16);
    let hedge: Vec<_> = all.iter().filter(|(id, _)| id.starts_with("row/h/")).map(|(_, p)| p).collect();
    assert!((140..170).contains(&hedge.len()), "{}", hedge.len());
    assert!(hedge.iter().any(|p| p.at[0] < -1.) && hedge.iter().any(|p| p.at[0] > 1.) && hedge.iter().all(|p| p.flags == PlantFlags::SHRUB));
    let along = (4f64).atan2(120.) / std::f64::consts::TAU;
    for p in hedge.iter().filter(|p| p.at[0] < -2.) {
        let turn = (f64::from(p.yaw_turn) / 65_536. - along).rem_euclid(0.5);
        assert!(turn.min(0.5 - turn) < 1e-4, "{turn}");
    }
    let alley: Vec<_> = all.iter().filter(|(id, _)| id.starts_with("row/a/")).map(|(_, p)| p.at[0]).collect();
    assert_eq!(alley.len(), 28, "29 places, one of them on the road");
    assert!(alley.windows(2).all(|p| ((p[1] - p[0]) / 9.).fract().abs() < 1e-3));
}

#[test]
fn an_empty_site_still_needs_ordered_bounds() {
    let f = foliage();
    for bounds in [[2., 0., 1., 1.], [0., 2., 1., 1.], [1., 0., 1., 1.], [0., 1., 1., 1.]] {
        assert_eq!(compile_foliage(&site("t", bounds), &f, SEED).err().unwrap(), "invalid bounds of a site");
    }
}

#[test]
fn patch_indices_leave_room_for_neighbours() {
    let mut f = foliage();
    let mut s = site("t", [-2e30, -2e30, 2e30, 2e30]);
    s.plants.push(Single { key: "a".into(), role: Some("wood".into()), ..Default::default() });
    for at in [[1e30, 0.], [0., -1e30]] {
        s.plants[0].at = at;
        assert_eq!(compile_foliage(&s, &f, SEED).err().unwrap(), "invalid coordinates in a site");
    }
    f.rules.habitats[0].patch = [1e-30; 2];
    s.plants[0].at = [1., 0.];
    assert_eq!(compile_foliage(&s, &f, SEED).err().unwrap(), "invalid coordinates in a site");
}

#[test]
fn rows_can_check_neighbours_at_the_ends_of_the_proximity_grid() {
    let f = foliage();
    let mut s = site("t", [-3e20, 0., 3e20, 10.]);
    for (key, x) in [("west", -2e20), ("east", 2e20)] {
        s.rows.push(Line { key: key.into(), role: "alley".into(), line: vec![[x, 0.], [x, 9.]] });
    }
    assert_eq!(compile_foliage(&s, &f, SEED).unwrap().tile.plants.len(), 4);
}

#[test]
fn stands_bound_the_grid_after_clipping_it_to_the_site() {
    let f = foliage();
    let mut s = site("t", [0., 0., 2e30, 2e30]);
    s.stands.push(Stand { key: "w".into(), role: "wood".into(), rings: vec![vec![[0., 0.], [1e30, 0.], [0., 1e30]]] });
    assert_eq!(compile_foliage(&s, &f, SEED).err().unwrap(), "invalid coordinates in a site");
    s.bounds = [0., 0., 5000., 5000.];
    assert_eq!(compile_foliage(&s, &f, SEED).err().unwrap(), "invalid bounds of a site");
    s.bounds = [0., 0., 64., 64.];
    assert!(!compile_foliage(&s, &f, SEED).unwrap().tile.plants.is_empty());
    s.bounds = [-2e30, -2e30, -1e30, -1e30];
    assert!(compile_foliage(&s, &f, SEED).unwrap().tile.plants.is_empty());
}

#[test]
fn a_row_count_cannot_wrap_when_adding_its_last_plant() {
    let f = foliage();
    let mut s = site("t", [0., 0., 64., 64.]);
    s.rows.push(Line { key: "a".into(), role: "hedge".into(), line: vec![[0., 0.], [1e30, 0.]] });
    assert_eq!(compile_foliage(&s, &f, SEED).err().unwrap(), "row a is too long");
}

#[test]
fn growth_references_are_checked_even_after_editing_the_rules() {
    let mut f = foliage();
    f.rules.growth.remove("lolly");
    let mut s = site("t", [0., 0., 64., 64.]);
    s.plants.push(Single { key: "a".into(), role: Some("alley".into()), ..Default::default() });
    assert_eq!(compile_foliage(&s, &f, SEED).err().unwrap(), "habitat wood: unknown form lolly");
}

#[test]
fn a_site_says_what_is_wrong_with_it() {
    let bounds = [-64., -64., 64., 64.];
    let fails = |edit: &dyn Fn(&mut Site), reason: &str| {
        let mut s = country("t", bounds);
        edit(&mut s);
        let error = compile_foliage(&s, &foliage(), SEED).err().unwrap_or_default();
        assert!(error.contains(reason), "{error:?} instead of {reason:?}");
    };
    fails(&|s| s.stands[0].role = "swamp".into(), "unknown habitat swamp");
    fails(&|s| s.rows[0].role = "wood".into(), "has no rows");
    fails(&|s| s.rows[1].key = "h".into(), "duplicate or empty row key");
    fails(&|s| s.plants[0].kind = Some("oak".into()), "plant lone: unknown kind");
    fails(&|s| s.plants[0].height = Some(f32::NAN), "plant lone: invalid size");
    fails(&|s| s.stands[0].rings[0][0][0] = f64::NAN, "invalid coordinates");
    fails(&|s| s.openings[0].truncate(2), "too few points");
    fails(&|s| s.routes[0].width = 0., "invalid width");
    fails(&|s| s.ground.as_mut().unwrap().values.truncate(5), "invalid ground");
    fails(&|s| s.ground.as_mut().unwrap().step = 10., "smaller than its tile");
}

fn closed(id: &str, bounds: [f32; 4]) -> FoliageTile {
    let mut s = country(id, bounds);
    s.stands[0].role = "dense".into();
    s.stands[0].rings[0] = vec![[-250., 10.], [250., 10.], [270., 250.], [-240., 240.]];
    compile_foliage(&s, &foliage(), SEED).unwrap().tile
}

fn node(tile: &FoliageTile, x: f32, y: f32) -> [f32; 3] {
    let at = |v: f32, from: f32| ((v - from) / 4.) as usize + 1;
    let b = &tile.canopy[(at(y, tile.bounds[1]) * CANOPY_NODES + at(x, tile.bounds[0])) * 4..][..4];
    [f32::from(i16::from_le_bytes([b[0], b[1]])) * 0.05, f32::from(b[2]) * 0.25, f32::from(b[3]) / 255.]
}

#[test]
fn a_canopy_covers_the_inside_of_a_closed_wood_and_nothing_else() {
    let tile = closed("t", [0., 0., 256., 256.]);
    let under: Vec<_> = tile.plants.iter().filter(|p| p.flags & PlantFlags::CANOPY != 0).collect();
    assert!(under.len() > 500, "{}", under.len());
    let (mut covered, mut standing) = (0., 0);
    for p in &under {
        assert_eq!(p.flags, PlantFlags::CANOPY, "neither at the edge nor a shrub");
        let road = 20. + 4. * (f64::from(p.at[1]) + 128.) / 328.;
        assert!(((f64::from(p.at[0]) - road).abs() > 13. || p.at[1] > 199.) && p.at[1] > 10. + 11.);
        assert!(from(p, [65., 85.]) > 25., "not in the glade or beside it");
        let [ground, high, cover] = node(&tile, (p.at[0] / 4.).round() * 4., (p.at[1] / 4.).round() * 4.);
        assert!((ground - p.at[2]).abs() < 0.3 && high < 16., "{ground} {high}");
        covered += cover / under.len() as f32;
        standing += usize::from(high > 4.);
    }
    assert!(covered > 0.6 && standing * 100 > under.len() * 97, "{covered} {standing} of {}", under.len());
    for (x, y) in [(64., 84.), (24., 60.), (24., 120.), (100., 0.), (128., 8.), (40., 100.)] { assert_eq!(node(&tile, x, y)[1..], [0., 0.], "{x} {y}"); }
    assert_eq!(node(&tile, 0., 0.)[0], 8.);
    let open = compile_foliage(&country("t", [0., 0., 256., 256.]), &foliage(), SEED).unwrap().tile;
    assert!(open.canopy.is_empty() && open.overhang.is_empty() && open.plants.iter().all(|p| p.flags & PlantFlags::CANOPY == 0));
}

#[test]
fn canopies_of_neighbours_meet() {
    let [west, east] = [closed("w", [-256., 0., 0., 256.]), closed("e", [0., 0., 256., 256.])];
    let rows = (0..=64).map(|i| 4. * i as f32);
    let shared: Vec<_> = rows.map(|y| (node(&west, 0., y), node(&east, 0., y))).collect();
    assert!(shared.iter().all(|(a, b)| a == b), "{shared:?}");
    assert!(shared.iter().filter(|(a, _)| a[1] > 0.).count() > 30);
    let known = |t: &FoliageTile| t.plants.iter().map(|p| p.seed).collect::<std::collections::BTreeSet<_>>();
    let over: Vec<_> = east.overhang.iter().filter(|p| p.at[0] < 0. && (0. ..256.).contains(&p.at[1])).collect();
    assert!(over.len() > 40 && over.iter().all(|p| known(&west).contains(&p.seed) && p.at[0] >= -18.));
}

#[test]
fn pieces_of_a_hedge_meet_whatever_their_thickness() {
    let mut s = country("t", [0., -256., 256., 0.]);
    (s.stands, s.plants) = Default::default();
    let tile = compile_foliage(&s, &foliage(), SEED).unwrap().tile;
    let rules = &foliage().rules;
    let row = rules.habitats.iter().filter_map(|h| h.row.as_ref()).find(|r| r.aligned).unwrap();
    let pieces: Vec<_> = tile.plants.iter().filter(|p| f32::from(p.major_cm) == (row.spacing * 130.).round()).collect();
    assert!(pieces.len() > 20 && pieces.iter().all(|p| p.flags & PlantFlags::SHRUB != 0), "{}", pieces.len());
    let mut along: Vec<_> = pieces.iter().map(|p| p.at[0]).collect();
    along.sort_by(f32::total_cmp);
    assert!(along.windows(2).filter(|w| w[1] - w[0] > row.spacing * 1.3).count() < 4);
}
