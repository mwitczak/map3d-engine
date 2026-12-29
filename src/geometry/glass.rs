use super::{part_transform, valid_facets, Bounds, GeometryProblem, Library, Part, Placement, Result, Shape};
use glam::{DVec3, Mat4, Vec3};
use std::collections::BTreeMap;

pub(crate) struct Pane {
    pub points: Vec<Vec3>,
    part: usize,
    face: usize,
    pub bounds: Bounds,
    pub color: Vec3,
    pub transmission: u8,
    pub fixed: bool,
}

#[derive(Default)]
pub(crate) struct Glazing {
    pub panes: Vec<Pane>,
    pub corners: usize,
    pub only: bool,
    pub(super) problems: Vec<GeometryProblem>,
}

pub(crate) struct Fixed {
    pub id: String,
    pub model: String,
    pub world: Mat4,
}

#[derive(Default)]
pub(crate) struct Windows {
    pub fixed: Vec<Fixed>,
    pub corners: usize,
    pub bounds: Bounds,
}

fn plane(p: &Part, part: usize) -> std::result::Result<usize, GeometryProblem> {
    let unsupported = |reason| GeometryProblem::UnsupportedGlass { part, reason };
    if !matches!(p.shape, Shape::Facets) { return Err(unsupported("use a planar facets part")); }
    if !valid_facets(p) {
        return Err(unsupported("use 1 to 2048 nondegenerate triangles in [-1, 1], including repeats"));
    }
    let triangles = p.triangles.as_ref().unwrap();
    let scale = Vec3::from(p.size).as_dvec3();
    let point = |v| Vec3::from(v).as_dvec3() * scale;
    let mut largest = 0;
    let mut origin = DVec3::ZERO;
    let mut normal = DVec3::ZERO;
    let mut min = DVec3::INFINITY;
    let mut max = DVec3::NEG_INFINITY;
    for (i, face) in triangles.iter().enumerate() {
        let [a, b, c] = face.map(point);
        let n = (b - a).cross(c - a);
        if n.length_squared() > normal.length_squared() { (largest, origin, normal) = (i, a, n); }
        min = min.min(a).min(b).min(c);
        max = max.max(a).max(b).max(c);
    }
    let normal = normal.try_normalize().ok_or_else(|| unsupported("degenerate glass plane"))?;
    let tolerance = 8. * f64::from(f32::EPSILON) * (max - min).max_element();
    for (i, face) in triangles.iter().enumerate() {
        let deviation = face.map(|v| (point(v) - origin).dot(normal).abs()).into_iter().fold(0., f64::max);
        if deviation > tolerance {
            return Err(GeometryProblem::NonPlanarGlass { part, triangle: i + 1, deviation, tolerance });
        }
    }
    Ok(largest)
}

impl Glazing {
    fn add(&mut self, lib: &Library, p: &Part, part: usize, transmission: u8)
        -> std::result::Result<(), GeometryProblem> {
        let unsupported = |reason| GeometryProblem::UnsupportedGlass { part, reason };
        if lib.effects.emitters.contains_key(&p.material) { return Err(unsupported("glass cannot emit light")); }
        if lib.is_wire(&p.material) || lib.effects.surfaces.get(&p.material).is_some_and(|f| f >> 3 != 0)
            || lib.effects.variants.contains_key(&p.material) {
            return Err(unsupported("glass cannot carry a finish or a card style"));
        }
        let largest = plane(p, part)?;
        let faces = p.triangles.as_ref().unwrap();
        let count = 3 * faces.len() * p.repeat as usize;
        if count > super::MAX_VERTICES - self.corners { return Err(unsupported("glass exceeds the vertex budget")); }
        let start = self.panes.len();
        for j in 0..p.repeat {
            let (transform, _) = part_transform(Mat4::IDENTITY, p, j);
            let mut bounds = Bounds::EMPTY;
            let mut points = Vec::with_capacity(faces.len() * 3);
            for face in faces {
                let [a, b, c] = face.map(|v| transform.transform_point3(v.into()));
                if (b - a).cross(c - a).try_normalize().is_none() {
                    self.panes.truncate(start);
                    return Err(unsupported("glass collapses at model precision"));
                }
                for v in [a, b, c] {
                    bounds.include(Bounds { min: v, max: v });
                    points.push(v);
                }
            }
            self.panes.push(Pane {
                points, part, face: largest, bounds, color: lib.materials[&p.material].color.into(),
                transmission, fixed: p.fixed_color,
            });
        }
        self.corners += count;
        Ok(())
    }

    pub(super) fn build(lib: &Library) -> BTreeMap<String, Self> {
        let mut models = BTreeMap::new();
        if lib.effects.glass.is_empty() { return models; }
        for (model, parts) in &lib.models {
            let mut glass = Self { only: true, ..Default::default() };
            for (i, part) in parts.iter().enumerate() {
                let p = &part.spec;
                if let Some(&t) = lib.effects.glass.get(&p.material) {
                    if let Err(problem) = glass.add(lib, p, i, t) { glass.problems.push(problem); }
                } else {
                    glass.only = false;
                }
            }
            if !glass.panes.is_empty() || !glass.problems.is_empty() { models.insert(model.clone(), glass); }
        }
        models
    }
}

impl Pane {
    pub(crate) fn normal(&self, world: Mat4) -> Option<Vec3> {
        let face = &self.points[3 * self.face..];
        let edge = |i: usize| world.transform_vector3(face[i] - face[0]);
        edge(1).cross(edge(2)).try_normalize()
    }

    pub fn transformed(&self, world: Mat4) -> Bounds {
        let b = self.bounds;
        let center = world.transform_point3(b.min * 0.5 + b.max * 0.5);
        let size = b.max * 0.5 - b.min * 0.5;
        let half = world.x_axis.truncate().abs() * size.x + world.y_axis.truncate().abs() * size.y
            + world.z_axis.truncate().abs() * size.z;
        Bounds { min: center - half, max: center + half }
    }
}

impl Glazing {
    pub(super) fn bounds(&self, world: Mat4) -> std::result::Result<Bounds, GeometryProblem> {
        let mut all = Bounds::EMPTY;
        for pane in &self.panes {
            let bounds = pane.transformed(world);
            if !bounds.min.is_finite() || !bounds.max.is_finite() || pane.normal(world).is_none() {
                return Err(GeometryProblem::UnsupportedGlass { part: pane.part, reason: "invalid glass transform" });
            }
            all.include(bounds);
        }
        Ok(all)
    }
}

impl Windows {
    pub(super) fn push(&mut self, id: &str, model: &str, world: Mat4, glass: &Glazing)
        -> std::result::Result<(), GeometryProblem> {
        self.bounds.include(glass.bounds(world)?);
        self.corners += glass.corners;
        self.fixed.push(Fixed { id: id.into(), model: model.into(), world });
        Ok(())
    }
}

impl Library {
    pub(crate) fn has_glass(&self) -> bool { !self.glazing.is_empty() }

    pub(crate) fn glazing(&self, model: &str) -> Option<&Glazing> { self.glazing.get(model) }

    pub(super) fn check_glass(&self, model: &str, at: Placement) -> Result<Option<&Glazing>> {
        let glass = self.glazing(model);
        if let Some(why) = glass.and_then(|g| g.problems.first()) {
            return Err(why.describe(self, model, at).message);
        }
        Ok(glass)
    }

    pub(super) fn glass_mesh<'a>(&self, mesh: &'a crate::Mesh) -> Option<(&'a str, String)> {
        if self.effects.glass.is_empty() { return None; }
        let (grid, wall) = mesh.material.split_once('/').unwrap_or_default();
        std::iter::once(mesh.material.as_str()).chain(mesh.blend.as_ref().map(|b| b.material.as_str()))
            .chain((!self.materials.contains_key(&mesh.material) && self.effects.grids.iter().any(|g| g.0 == grid)).then_some(wall))
            .find(|id| self.effects.glass.contains_key(*id))
            .map(|id| (id, format!("glass material {id} requires a model with planar facets")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geometry::{GpuVertex, Models, TileBuild};
    use crate::{content_hash, read_pack, GeometryMeter, GeometrySeverity, Scene, Source, Tile};
    use serde_json::{json, Value};

    fn pack() -> Value {
        let part = |material| json!({
            "shape":"facets", "material":material, "center":[0,0,0], "size":[2,1,1],
            "yaw":0, "tilt":0, "repeat":1, "taper":0,
            "triangles":[[[-1,0,-1],[1,0,-1],[1,0,1]],[[-1,0,-1],[1,0,1],[-1,0,1]]]
        });
        let mut fixed = part("trim");
        fixed["fixedColor"] = json!(true);
        fixed["center"] = json!([0,2,0]);
        let mut pane = part("pane");
        pane["center"] = json!([0,1,0]);
        pane["repeat"] = json!(2);
        json!({
            "format":1, "id":"coach", "version":"1",
            "materials":{
                "pane":{"color":[0.25,0.5,1],"roughness":0,"metallic":0},
                "trim":{"color":[0.7,0.5,0.3],"roughness":0.5,"metallic":0.25}
            },
            "models":{"cab":{"parts":[part("trim"),pane,fixed]}, "sheet":{"parts":[part("pane")]}},
            "glass":{"pane":0.94}, "skyVisibility":{"trim":0.35}
        })
    }

    fn source(value: &Value, priority: i32) -> Source {
        let text = value.to_string();
        Source { sha256: content_hash(&text), text, priority }
    }

    fn scene(pack: &Value) -> Scene {
        serde_json::from_value(json!({
            "format":1,"generator":1,"seed":0,"materials":{},"models":{},"packs":[source(pack,0)],"tiles":[]
        })).unwrap()
    }

    fn tile(model: &str) -> Tile {
        serde_json::from_value(json!({"id":"stop","meshes":[],"instances":[{
            "id":"first","model":model,"at":[1,4,0],"yaw":0,"scale":[1,1,1],"variation":0
        }]})).unwrap()
    }

    #[test]
    fn optical_maps_follow_the_winning_material_and_validate_each_entry() {
        let input = pack();
        let parsed = read_pack(&source(&input, 0)).unwrap();
        assert_eq!(parsed.glass["pane"], 0.94);
        assert_eq!(parsed.sky_visibility["trim"], 0.35);
        for field in ["glass", "skyVisibility"] {
            for value in [json!({"missing":0.5}), json!({"pane":-0.01}), json!({"pane":1.00000001})] {
                let mut bad = input.clone();
                bad[field] = value;
                let error = read_pack(&source(&bad, 0)).unwrap_err();
                assert!(error.contains(field) && (error.contains("missing") || error.contains("pane")), "{error}");
            }
            let mut bad = input.clone();
            bad[field] = Value::Null;
            assert!(read_pack(&source(&bad, 0)).is_err());
        }
        let mut clash = input.clone();
        clash["skyVisibility"]["pane"] = json!(0);
        assert!(read_pack(&source(&clash, 0)).unwrap_err().contains("plain solid"));
        let mut scene = scene(&input);
        let mut other = json!({"format":1,"id":"other","version":"1","materials":input["materials"],"models":{}});
        scene.packs.insert(0, source(&other, 2));
        let (lib, _) = Library::build(scene.clone()).unwrap();
        assert!(!lib.has_glass() && !lib.has_sky_visibility());
        other["glass"] = json!({"pane":0});
        other["skyVisibility"] = json!({"trim":1});
        scene.packs[0] = source(&other, 2);
        let (lib, _) = Library::build(scene).unwrap();
        assert_eq!(lib.glazing("sheet").unwrap().panes[0].transmission, 0);
        assert!(!lib.has_sky_visibility());
    }

    #[test]
    fn absent_empty_and_full_sky_produce_identical_opaque_bytes() {
        let mut input = pack();
        input.as_object_mut().unwrap().remove("glass");
        input.as_object_mut().unwrap().remove("skyVisibility");
        let bytes = |input: &Value| {
            let (lib, _) = Library::build(scene(input)).unwrap();
            let (_, shared) = Models::build(&lib);
            let expanded = TileBuild::<GpuVertex>::whole(&lib, &tile("cab")).unwrap();
            assert!(expanded.instances.glass.is_none() && !lib.has_sky_visibility());
            assert_eq!(shared[0].surface, [32768, 64 << 8]);
            assert_eq!((shared[0].color[3], shared[18].color[3]), (0, 1));
            assert!(expanded.vertices.iter().all(|v| v.color[3] == 255));
            let raw = |v: &[GpuVertex]| bytemuck::cast_slice::<_, u8>(v).to_vec();
            (raw(&shared), raw(&expanded.vertices))
        };
        let original = bytes(&input);
        let wire = |v: &Value| serde_json::to_vec(&read_pack(&source(v, 0)).unwrap()).unwrap();
        let standard = wire(&input);
        input["glass"] = json!({});
        input["skyVisibility"] = json!({});
        assert_eq!(wire(&input), standard);
        assert_eq!(bytes(&input), original);
        input["skyVisibility"] = json!({"trim":1});
        assert_eq!(bytes(&input), original);
    }

    #[test]
    fn shared_expanded_and_pane_only_models_have_separate_corners() {
        let input = pack();
        let meter = GeometryMeter::new(scene(&input)).unwrap();
        let mut cab = tile("cab");
        assert!(meter.validate_models().is_empty() && meter.validate_tile(&cab).is_empty());
        let cost = meter.measure(&cab).unwrap();
        assert_eq!((cost.model_corners, cost.mesh_corners, cost.poses), (24, 0, 1));
        let (lib, _) = Library::build(scene(&input)).unwrap();
        let (_, shared) = Models::build(&lib);
        assert_eq!(shared.len(), 12);
        assert_eq!(size_of::<GpuVertex>(), 28);
        for (i, v) in shared.iter().enumerate() {
            assert_eq!(v.color[3], if i < 6 { 194 } else { 195 });
            assert_eq!(v.surface, [u16::from_be_bytes([128, 89]), 64 << 8]);
        }
        assert_eq!(lib.tile(&cab).unwrap().vertices.len(), 24);
        cab.instances[0].scale[0] = 100.;
        let cost = meter.measure(&cab).unwrap();
        assert_eq!((cost.model_corners, cost.mesh_corners, cost.poses), (12, 12, 0));
        let g = TileBuild::<GpuVertex>::whole(&lib, &cab).unwrap();
        assert_eq!(g.count(), 24);
        assert!(g.vertices.iter().all(|v| v.color[3] == 248 && v.surface == shared[0].surface));
        let windows = g.instances.glass.as_ref().unwrap();
        assert_eq!((windows.fixed.len(), windows.corners), (1, 12));
        assert!(windows.bounds.min.y <= 3. && windows.bounds.max.y >= 5.);
        let sheet = tile("sheet");
        assert!(meter.validate_tile(&sheet).is_empty());
        let (cost, split) = meter.measure_parts(&sheet, &[[0, 1]]).unwrap();
        assert_eq!((cost.model_corners, cost.poses, cost.contacts, split[0].logical_corners), (6, 0, 0, 6));
        assert_eq!(cost.ranges, Default::default());
        assert_eq!(meter.shared_model_bytes, 12 * 28);
    }

    #[test]
    fn actor_pose_offsets_and_expanded_vertices_exclude_panes() {
        let (lib, _) = Library::build(scene(&pack())).unwrap();
        let (models, _) = Models::build(&lib);
        let mut frame: crate::Frame = serde_json::from_str(include_str!("../../fixtures/frame.json")).unwrap();
        let actor = |id: &str, model: &str, x| crate::Actor {
            id: id.into(), model: model.into(), at: [x, 0., 0.], yaw: 0., scale: [1.; 3], tint: [1.; 3],
        };
        frame.actors = vec![actor("z", "cab", 3.), actor("a", "sheet", 2.), actor("b", "cab", 1.)];
        frame.actors[0].scale[0] = 100.;
        let close = crate::CloseView {
            direction: [0., 1., 0.], actor_offsets: frame.actors.iter().map(|a|
                (Vec3::from(a.at) - Vec3::from(frame.camera.eye)).to_array()).collect(),
        };
        let mut poses = crate::geometry::Instances::default();
        let (mut vertices, mut offsets) = (Vec::new(), Vec::new());
        lib.moving_actors(&frame, None, &mut vertices, None, (&models, &mut poses),
            Some((&close, Vec3::ZERO, &mut offsets))).unwrap();
        assert_eq!((poses.corners, poses.poses.len(), vertices.len()), (12, 1, 12));
        assert!(vertices.iter().all(|v| v.color[3] == 248));
        assert_eq!(offsets.len(), 13);
        assert_eq!(offsets[0], close.actor_offsets[2]);
    }

    #[test]
    fn invalid_panes_report_the_part_and_cause_before_loading() {
        for (cause, reason) in [
            ("bent", "not planar"), ("solid", "planar facets"), ("empty", "nondegenerate"),
            ("collapsed", "model precision"), ("light", "emit light"), ("finish", "finish"),
        ] {
            let mut input = pack();
            let p = &mut input["models"]["cab"]["parts"][1];
            match cause {
                "bent" => p["triangles"][1][2][1] = json!(0.1),
                "solid" => { p["shape"] = json!("box"); p.as_object_mut().unwrap().remove("triangles"); }
                "empty" => p["triangles"] = json!([]),
                "collapsed" => p["center"] = json!([1e10,0,0]),
                "light" => input["lighting"] = json!({"fixtures":{}, "emitters":{
                    "pane":{"trigger":"night","radiance":[1,1,1],"reach":0}
                }}),
                _ => input["finishes"] = json!({"pane":"window"}),
            }
            let meter = GeometryMeter::new(scene(&input)).unwrap();
            let issues = meter.validate_models();
            let first = &issues[0];
            assert_eq!(first.severity, GeometrySeverity::Error);
            assert_eq!(first.material.as_deref(), Some("pane"));
            assert_eq!(first.model_id.as_deref(), Some("cab"));
            assert!(first.message.contains(reason), "{}", first.message);
            assert_eq!(Library::build(scene(&input)).err().unwrap(), first.message);
            let data = serde_json::to_value(first).unwrap();
            assert_eq!(data["part"], 1);
            if cause == "bent" {
                assert_eq!(data["code"], "nonPlanarGlass");
                assert!(data["deviation"].as_f64().unwrap() > data["tolerance"].as_f64().unwrap());
                assert!(matches!(data["triangle"].as_u64(), Some(1 | 2)));
            } else {
                assert_eq!(data["code"], "unsupportedGlass");
                assert!(data["reason"].as_str().unwrap().contains(reason));
            }
            let cab = tile("cab");
            let issues = meter.validate_tile(&cab);
            assert_eq!(issues.len(), 1);
            assert_eq!(issues[0].problem, first.problem);
            assert_eq!(issues[0].message, meter.measure(&cab).unwrap_err());
        }
    }

    #[test]
    fn collapsed_placement_reports_the_same_part_as_the_tile_loader() {
        let meter = GeometryMeter::new(scene(&pack())).unwrap();
        let mut sheet = tile("sheet");
        sheet.instances[0].scale[0] = 1e-30;
        let reports = meter.validate_tile(&sheet);
        assert_eq!(reports.len(), 1);
        assert!(matches!(reports[0].problem, GeometryProblem::UnsupportedGlass { part: 0, .. }));
        assert_eq!(reports[0].message, meter.measure(&sheet).unwrap_err());
    }

    #[test]
    fn tile_mesh_cannot_bypass_the_pane_pass() {
        let meter = GeometryMeter::new(scene(&pack())).unwrap();
        let tile = serde_json::from_value(json!({
            "id":"front","instances":[],"meshes":[{"id":"flat","material":"pane",
                "vertices":[[0,0,0],[1,0,0],[1,0,1]],"indices":[0,1,2]}]
        })).unwrap();
        let issues = meter.validate_tile(&tile);
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].problem, GeometryProblem::GlassMesh);
        assert_eq!(issues[0].material.as_deref(), Some("pane"));
        assert_eq!(issues[0].mesh_id.as_deref(), Some("flat"));
        assert_eq!(issues[0].message, meter.measure(&tile).unwrap_err());
    }
}
