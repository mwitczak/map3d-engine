use super::{Feature, GpuVertex, Library, TileBuild, CUTOUT, ROCK, SEA, WATER};
use crate::{atlas, GeometryDiagnostic, GeometryProblem as Problem, GeometrySeverity, Mesh, Result, Shape, Tile};

impl Library {
    pub(crate) fn atlas(&self) -> &atlas::Layout { &self.effects.atlas }

    pub(crate) fn disable_atlas(&mut self) { self.effects.atlas = atlas::Layout::default(); }

    pub(super) fn atlas_problems(&self) -> Vec<GeometryDiagnostic> {
        let mut reports = Vec::new();
        let pages = &self.atlas().entries;
        if pages.is_empty() { return reports; }
        for (id, page) in pages {
            let flags = self.effects.surfaces.get(id).copied().unwrap_or_default();
            let mut reject = |reason: &'static str| {
                reports.push(page.report(id, Problem::UnsupportedAtlas { reason, part: None },
                    &format!("cannot use atlasV1 with {reason}")));
            };
            if self.effects.emitters.contains_key(id) { reject("emission"); }
            if self.effects.glass.contains_key(id) { reject("glass"); }
            if self.is_wire(id) { reject("wires"); }
            if self.is_bark(id) { reject("bark"); }
            match flags >> 3 {
                WATER | SEA => reject("water or sea"),
                ROCK => reject("rock"),
                16..=23 => reject("windows"),
                _ if flags & CUTOUT == CUTOUT => reject("leaf cards"),
                _ => {}
            }
        }
        for (model, parts) in &self.models {
            for (part, p) in parts.iter().enumerate() {
                let id = &p.spec.material;
                let Some(page) = pages.get(id) else { continue };
                if !matches!(p.spec.shape, Shape::Card | Shape::Blade | Shape::Stem | Shape::Crown) { continue; }
                let reason = "plant parts";
                let mut issue = page.report(id, Problem::UnsupportedAtlas { reason, part: Some(part) },
                    &format!("cannot use atlasV1 with {reason} in model {model}, part {part}"));
                issue.model_id = Some(model.clone());
                reports.push(issue);
            }
        }
        reports
    }

    pub(super) fn mapping(&self, tile: &str, mesh: &Mesh, uv: &[[f32; 2]],
                          mut report: impl FnMut(GeometryDiagnostic)) -> Option<u8> {
        if let Some((problem, why)) = atlas::invalid_uv(uv, mesh.vertices.len()) {
            report(GeometryDiagnostic {
                problem, severity: GeometrySeverity::Error, material: Some(mesh.material.clone()),
                pack_id: None, sha256: None, tile_id: Some(tile.into()), mesh_id: Some(mesh.id.clone()),
                model_id: None, instance_ids: Vec::new(), count: 1,
                message: format!("tile {tile}, mesh {}: {why}", mesh.id),
            });
        }
        let pages = &self.atlas().entries;
        if pages.is_empty() { return None; }
        let mut reject = |id: &str, reason: &'static str| {
            if let Some(page) = pages.get(id) {
                let mut issue = page.report(id, Problem::UnsupportedAtlas { reason, part: None },
                    &format!("cannot use atlasV1 with {reason}"));
                issue.message = format!("tile {tile}, mesh {}: {}", mesh.id, issue.message);
                issue.tile_id = Some(tile.into());
                issue.mesh_id = Some(mesh.id.clone());
                report(issue);
            }
        };
        let id = &mesh.material;
        if !self.materials.contains_key(id) && self.panel_wall(id).is_some() {
            if let Some((_, wall)) = id.split_once('/') { reject(wall, "window grids"); }
        }
        if let Some(blend) = &mesh.blend {
            reject(id, "blend");
            if blend.material != *id { reject(&blend.material, "blend"); }
        }
        if mesh.creases.is_some() { reject(id, "creases"); }
        if mesh.ageing != 0. { reject(id, "ageing"); }
        let slot = pages.get(id)?.slot;
        (slot < crate::MAX_ATLAS_PAGES).then_some(slot as u8)
    }
}

impl TileBuild<GpuVertex> {
    pub(crate) fn with_uv(mut self, lib: &Library, tile: &Tile, mut coordinates: atlas::Coordinates) -> Result<Self> {
        if coordinates.is_empty() { return Ok(self); }
        for &feature in &self.order {
            let Feature::Mesh(i) = feature else { continue };
            let Some(uv) = coordinates.remove(&i) else { continue };
            let mut error = None;
            let slot = lib.mapping(&tile.id, &tile.meshes[i], &uv, |issue| {
                if error.is_none() { error = Some(issue.message); }
            });
            if let Some(message) = error { return Err(message); }
            if let Some(slot) = slot { self.mapped.insert(i, (slot, uv)); }
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{content_hash, GeometryMeter, Scene, Source, TileInput};
    use serde_json::{json, Value};

    fn scene(mapped: bool, sky: bool) -> Scene {
        let surface = json!({"color":[1.0,0.5,0.0], "roughness":0.5, "metallic":0.0});
        let mut pack = json!({"format":1,"id":"road","version":"1","models":{},
            "materials":{"patch":surface,"other":surface},"weather":{"wet":["patch"],"snow":["patch"]}});
        if mapped {
            pack["atlasV1"] = json!({"patch":{"sha256":"e".repeat(64)},"other":{"sha256":"0".repeat(64)}});
        }
        if sky { pack["skyVisibility"] = json!({"patch":0.25}); }
        let text = pack.to_string();
        let source = Source { sha256: content_hash(&text), text, priority: 1 };
        serde_json::from_value(json!({"format":1,"generator":1,"seed":0,"materials":{},"models":{},
            "packs":[source],"tiles":[]})).unwrap()
    }

    fn tile() -> Value {
        json!({"id":"block","instances":[],"meshes":[{"id":"street","material":"patch",
            "vertices":[[0,0,0],[1,0,0],[1,1,0],[0,1,0]],"indices":[0,1,2,2,2,2,0,2,3],
            "uv":[[1,0],[0,0],[0,1],[0.5,0.25]]}]})
    }

    fn build(scene: Scene, input: Value, quota: usize) -> Vec<GpuVertex> {
        let (lib, _) = Library::build(scene).unwrap();
        let input: TileInput = serde_json::from_value(input).unwrap();
        let (tile, uv) = input.split();
        let mut build = TileBuild::<GpuVertex>::new(&lib, &tile).unwrap().with_uv(&lib, &tile, uv).unwrap();
        while !build.advance(&lib, &tile, quota).unwrap() {}
        build.finish().unwrap().vertices
    }

    #[test]
    fn indexed_uv_survives_slices_degeneracy_and_sky_visibility() {
        for sky in [true, false] {
            let vertices = build(scene(true, sky), tile(), 3);
            let whole = build(scene(true, sky), tile(), usize::MAX);
            assert_eq!(bytemuck::cast_slice::<_, u8>(&vertices), bytemuck::cast_slice::<_, u8>(&whole));
            assert_eq!(vertices.len(), 6);
            let pairs = [[4095, 0], [0, 0], [0, 4095], [4095, 0], [0, 4095], [2048, 1024]];
            for (v, [u, w]) in vertices.iter().zip(pairs) {
                let code = u32::from_le_bytes([v.effect[0], v.effect[1], v.effect[2], 0]);
                assert_eq!([code & 4095, code >> 12], [u, w]);
                assert_eq!(v.effect[3], 6 | u8::from(sky));
                assert_eq!(v.color, [255, 128, 0, 33]);
                assert_eq!(v.surface, [if sky { 0x8040 } else { 0x8000 }, 0]);
                assert!(!v.window_panel() && !v.lit_room());
            }
            let meter = GeometryMeter::new(scene(true, sky)).unwrap();
            let input: TileInput = serde_json::from_value(tile()).unwrap();
            assert!(meter.validate_input(input.clone()).is_empty());
            let (total, parts) = meter.measure_input_parts(input.clone(), &[[1, 0]]).unwrap();
            assert_eq!(total, meter.measure_input(input).unwrap());
            assert_eq!((total.gpu_bytes, parts[0].gpu_bytes, total.panels), (6 * 28, 6 * 28, 0));
        }
    }

    #[test]
    fn no_page_or_no_uv_preserves_the_original_vertex_bytes() {
        assert_eq!(size_of::<GpuVertex>(), 28);
        let mut plain = tile();
        plain["meshes"][0].as_object_mut().unwrap().remove("uv");
        let original = build(scene(false, false), plain.clone(), 3);
        assert_eq!(original.len(), 6);
        for (v, p) in original.iter().zip([[0.,0.,0.], [1.,0.,0.], [1.,1.,0.], [0.,0.,0.], [1.,1.,0.], [0.,1.,0.]]) {
            let expected = GpuVertex { position: p, normal: [0; 2], color: [255,128,0,255],
                surface: [32768, 0], effect: [0,0,0,6] };
            assert_eq!(bytemuck::bytes_of(v), bytemuck::bytes_of(&expected));
        }
        for vertices in [build(scene(true, false), plain, 3), build(scene(false, false), tile(), 3)] {
            assert_eq!(bytemuck::cast_slice::<_, u8>(&vertices), bytemuck::cast_slice::<_, u8>(&original));
        }
    }

    #[test]
    fn a_grid_names_the_mapped_wall_unless_a_literal_material_wins() {
        let scene = scene(true, false);
        let mut pack: Value = serde_json::from_str(&scene.packs[0].text).unwrap();
        let surface = pack["materials"]["patch"].clone();
        pack["materials"]["window"] = surface.clone();
        pack["finishes"] = json!({"window": "window"});
        pack["windowGrids"] = json!({"rows":{"glazing":"window"}});
        let mut input: TileInput = serde_json::from_value(tile()).unwrap();
        input.meshes[0].material = "rows/patch".into();
        let build = |mut scene: Scene, pack: &Value| {
            let text = pack.to_string();
            scene.packs[0] = Source { sha256: content_hash(&text), text, priority: 1 };
            GeometryMeter::new(scene).unwrap()
        };
        let meter = build(scene.clone(), &pack);
        let issues = meter.validate_input(input.clone());
        assert_eq!(issues[0].problem, Problem::UnsupportedAtlas { reason: "window grids", part: None });
        assert_eq!(issues[0].material.as_deref(), Some("patch"));
        assert_eq!(meter.measure_input(input.clone()).unwrap_err(), issues[0].message);
        pack["materials"]["rows/patch"] = surface;
        assert!(build(scene, &pack).validate_input(input).is_empty());
    }

    #[test]
    fn invalid_pairs_and_each_mesh_conflict_have_a_specific_reason() {
        let meter = GeometryMeter::new(scene(true, false)).unwrap();
        for (field, value) in [
            ("uv", json!([[0,0]])),
            ("blend", json!({"material":"other","weights":[0,0,1,1]})),
            ("creases", json!(vec![[1,2,3,4]; 4])), ("ageing", json!(0.1)),
        ] {
            let mut input = tile();
            input["meshes"][0][field] = value;
            let input: TileInput = serde_json::from_value(input).unwrap();
            let reports = meter.validate_input(input.clone());
            assert_eq!(reports.len(), if field == "blend" { 2 } else { 1 });
            let first = &reports[0];
            assert_eq!(first.tile_id.as_deref(), Some("block"));
            assert_eq!(first.mesh_id.as_deref(), Some("street"));
            assert_eq!(first.material.as_deref(), Some("patch"));
            if field == "uv" {
                assert!(matches!(first.problem, Problem::InvalidUv { vertices: 4, .. }));
            } else {
                assert_eq!(first.pack_id.as_deref(), Some("road"));
                assert_eq!(first.problem, Problem::UnsupportedAtlas { reason: field, part: None });
            }
            assert_eq!(meter.measure_input(input).unwrap_err(), first.message);
        }
        let mut input: TileInput = serde_json::from_value(tile()).unwrap();
        input.meshes[0].uv.as_mut().unwrap()[2][0] = 1.01;
        let issues = meter.validate_input(input.clone());
        assert_eq!(issues[0].problem, Problem::InvalidUv { vertices: 4, pairs: 4, vertex: Some(2) });
        assert_eq!(meter.measure_input(input).unwrap_err(), issues[0].message);
        for uv in [Value::Null, json!([[0]]), json!([[0,1,1]]), json!([[1.00000001,0]]), json!([[-1e-50,1]])] {
            let mut bad = tile();
            bad["meshes"][0]["uv"] = uv;
            assert!(serde_json::from_str::<TileInput>(&bad.to_string()).is_err());
        }
    }
}
