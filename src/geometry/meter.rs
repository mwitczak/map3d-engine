use super::{Feature, GpuVertex, InstanceState, Library, Models, Result, Scene, Tile, TileBuild, TileGeometry, GEOMETRY_LIMIT};
use super::diagnostics::{GeometryDiagnostic, GeometryProblem as Problem, GeometrySeverity, Placement};
use super::instances::Draw;
use crate::{atlas::Coordinates, TileInput, DEFAULT_ATLAS_BUDGET_BYTES};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DrawRanges {
    pub building: u32,
    pub ground: u32,
    pub model: u32,
    pub foliage: u32,
    /// Ranges drawn with a cutaway pipeline, included in the totals above.
    pub cutaway: u32,
}

impl DrawRanges {
    pub(crate) fn add(&mut self, draw: &Draw, ground: bool, cut: bool) {
        match draw {
            Draw::Ground(_) if ground => self.ground += 1,
            Draw::Ground(_) | Draw::Mesh(_) => self.building += 1,
            Draw::Model(..) => self.model += 1,
            _ => self.foliage += 1,
        }
        self.cutaway += u32::from(cut);
    }
}

#[derive(Default, Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRanges {
    pub frame: u64,
    pub main: DrawRanges,
    pub near_shadow: DrawRanges,
    pub far_shadow: DrawRanges,
    pub spot_shadow: DrawRanges,
    pub weather_shelter: DrawRanges,
    pub water_reflection: DrawRanges,
    pub ground_reflection: DrawRanges,
    pub probes: [DrawRanges; 3],
    pub contacts: u32,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TileCost {
    pub logical_corners: usize,
    pub triangles: usize,
    pub mesh_corners: usize,
    pub wire_corners: usize,
    pub model_corners: usize,
    pub poses: usize,
    pub contacts: usize,
    pub panels: usize,
    pub gpu_bytes: u64,
    pub ranges: DrawRanges,
}

/// Cost in a separate buffer. Draw ranges apply to the sorted tile and cannot be summed by part.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartCost {
    pub logical_corners: usize,
    pub poses: usize,
    pub contacts: usize,
    pub gpu_bytes: u64,
}

pub struct GeometryMeter {
    lib: Library,
    models: Models,
    atlas_errors: Vec<GeometryDiagnostic>,
    pub shared_model_bytes: usize,
    pub atlas_budget_bytes: u32,
}

impl GeometryMeter {
    /// Final colours after resolving priorities and decoding scene floats.
    pub fn materials(&self) -> &std::collections::BTreeMap<String, crate::Material> { &self.lib.materials }

    pub fn new(scene: Scene) -> Result<Self> {
        Self::with_atlas_budget(scene, Some(DEFAULT_ATLAS_BUDGET_BYTES))
    }

    /// Pass None to measure the base finishes without any atlas.
    pub fn with_atlas_budget(scene: Scene, budget: Option<u32>) -> Result<Self> {
        let (mut lib, _) = Library::registry(scene)?;
        if budget.is_none() { lib.disable_atlas(); }
        let (models, vertices) = Models::build(&lib);
        let atlas_errors = lib.atlas_problems();
        Ok(Self { lib, models, atlas_errors, shared_model_bytes: size_of_val(&vertices[..]),
            atlas_budget_bytes: budget.unwrap_or(0) })
    }

    /// Distinct winning colour layers, including those reserved for future tiles.
    pub fn atlas_pages(&self) -> usize { self.lib.atlas().count() }

    /// Resident texture bytes including all mip levels, separate from tile geometry.
    pub fn atlas_bytes(&self) -> u64 { self.lib.atlas().bytes() }

    /// Atlas limits, invalid materials and panes, and models omitted from shared storage.
    pub fn validate_models(&self) -> Vec<GeometryDiagnostic> {
        let mut reports: Vec<_> = self.models.skipped.iter()
            .map(|(name, why)| why.describe(&self.lib, name, Placement::Model)).collect();
        let skipped = reports.len();
        for (name, glass) in &self.lib.glazing {
            reports.extend(glass.problems.iter().map(|why| why.describe(&self.lib, name, Placement::Model)));
        }
        if skipped > 0 && reports.len() > skipped {
            reports.sort_by(|a, b| a.model_id.cmp(&b.model_id));
        }
        reports.extend_from_slice(&self.atlas_errors);
        reports.extend(self.lib.atlas().check(self.atlas_budget_bytes));
        reports
    }

    /// Check a tile in isolation. Group repeated failures by model and cause in feature ID order.
    pub fn validate_tile(&self, tile: &Tile) -> Vec<GeometryDiagnostic> {
        self.validate_with_uv(tile, &Coordinates::new())
    }

    /// Check a tile including per-vertex texture coordinates.
    pub fn validate_input(&self, tile: TileInput) -> Vec<GeometryDiagnostic> {
        let (tile, uv) = tile.split();
        self.validate_with_uv(&tile, &uv)
    }

    fn validate_with_uv(&self, tile: &Tile, coordinates: &Coordinates) -> Vec<GeometryDiagnostic> {
        let mut reports = Vec::<GeometryDiagnostic>::new();
        let mut groups = HashMap::new();
        let mut mesh_groups = HashMap::<String, usize>::new();
        let mut mapping_groups = HashMap::new();
        let mut corners = 0usize;
        let limit = self.lib.vertex_limit;
        let tile_error = |problem, mesh: Option<&str>, message: &str| GeometryDiagnostic {
            problem, severity: GeometrySeverity::Error, tile_id: Some(tile.id.clone()),
            model_id: None, material: None, pack_id: None, sha256: None, mesh_id: mesh.map(str::to_owned), instance_ids: Vec::new(), count: 1,
            message: match mesh {
                Some(id) => format!("tile {}, mesh {id}: {message}", tile.id),
                None => format!("tile {}: {message}", tile.id),
            },
        };
        if tile.id.is_empty() { reports.push(tile_error(Problem::InvalidTile, None, "invalid tile ID")); }
        if let Some(light) = &tile.light {
            if let Err(e) = light.check() { reports.push(tile_error(Problem::InvalidTile, None, &e)); }
        }
        if let Err(e) = self.lib.tile_lights(&tile.lamps) { reports.push(tile_error(Problem::InvalidTile, None, &e)); }
        let mut previous = None;
        let mut fallback = Vec::<GpuVertex>::new();
        for feature in Feature::ordered(tile) {
            let id = feature.id(tile);
            let invalid_id = id.is_empty() || previous == Some(id);
            previous = Some(id);
            match feature {
                Feature::Mesh(i) => {
                    if let Some(uv) = coordinates.get(&i) {
                        self.lib.mapping(&tile.id, &tile.meshes[i], uv, |issue| {
                            let cause = match issue.problem {
                                Problem::UnsupportedAtlas { reason, .. } => reason,
                                Problem::InvalidUv { vertex: None, .. } => "uv count",
                                Problem::InvalidUv { .. } => "uv pair",
                                _ => unreachable!(),
                            };
                            let key = (issue.material.clone(), cause);
                            let index = *mapping_groups.entry(key).or_insert(reports.len());
                            if index == reports.len() {
                                reports.push(issue);
                            } else {
                                reports[index].count += 1;
                            }
                        });
                    }
                    let mut report = |why, message: &str, material: Option<&str>| {
                        let cause = message.strip_suffix(id).and_then(|s| s.strip_suffix(" in ")).unwrap_or(message);
                        if let Some(&index) = mesh_groups.get(cause) {
                            reports[index].count += 1;
                        } else {
                            mesh_groups.insert(cause.to_owned(), reports.len());
                            let mut issue = tile_error(why, Some(id), message);
                            issue.material = material.map(str::to_owned);
                            reports.push(issue);
                        }
                    };
                    if invalid_id { report(Problem::InvalidFeatureId, "invalid feature ID", None); }
                    if let Some((material, reason)) = self.lib.glass_mesh(&tile.meshes[i]) {
                        report(Problem::GlassMesh, &reason, Some(material));
                        continue;
                    }
                    let mut build = TileBuild::<GpuVertex>::empty(vec![feature], Vec::new(), tile.meshes[i].indices.len());
                    match build.expand(&self.lib, tile, usize::MAX, None) {
                        Ok(_) => corners = corners.saturating_add(build.output.count()),
                        Err(e) if e == GEOMETRY_LIMIT => corners = limit + 1,
                        Err(e) => report(Problem::InvalidMesh, &e, None),
                    }
                }
                Feature::Instance(i) => {
                    let item = &tile.instances[i];
                    let mut report = |why: Problem| {
                        let pane = match why {
                            Problem::NonPlanarGlass { part, .. } | Problem::UnsupportedGlass { part, .. } => Some(part),
                            _ => None,
                        };
                        let key = (item.model.as_str(), std::mem::discriminant(&why), pane);
                        if let Some(&index) = groups.get(&key) {
                            let group: &mut GeometryDiagnostic = &mut reports[index];
                            group.count += 1;
                            if group.instance_ids.len() < 3 { group.instance_ids.push(item.id.clone()); }
                        } else {
                            groups.insert(key, reports.len());
                            reports.push(why.describe(&self.lib, &item.model, Placement::Instance(&tile.id, id)));
                        }
                    };
                    if invalid_id { report(Problem::InvalidFeatureId); }
                    let Ok(state) = InstanceState::feature(item, self.lib.seed) else {
                        report(Problem::InvalidVariation);
                        continue;
                    };
                    if state.validate().is_err() {
                        report(if state.model.is_empty() { Problem::UnknownModel } else { Problem::InvalidTransform });
                        continue;
                    }
                    if let Some(glass) = self.lib.glazing(&item.model) {
                        if !glass.problems.is_empty() {
                            for &problem in &glass.problems { report(problem); }
                            continue;
                        }
                        if let Err(why) = glass.bounds(state.world()) {
                            report(why);
                            continue;
                        }
                        corners = corners.saturating_add(glass.corners);
                        if glass.only { continue; }
                    }
                    match self.models.check_pose(&state, &mut report) {
                        Ok(model) => corners = corners.saturating_add(model.range.len()),
                        Err(why) => {
                            if !why.is_error(&self.lib, state.model) {
                                fallback.clear();
                                match self.lib.append(&mut fallback, state, None, 0., None, None) {
                                    Ok(()) => corners = corners.saturating_add(fallback.len()),
                                    Err(e) if e == GEOMETRY_LIMIT => corners = limit + 1,
                                    Err(_) => report(Problem::InvalidGeometry),
                                }
                            }
                        }
                    }
                }
            }
        }
        if corners > limit {
            reports.push(tile_error(Problem::TileVertexLimit { limit }, None, &format!("{GEOMETRY_LIMIT} (limit {limit})")));
        }
        reports
    }

    pub fn measure(&self, tile: &Tile) -> Result<TileCost> {
        self.measure_with_uv(tile, Coordinates::new())
    }

    pub fn measure_input(&self, tile: TileInput) -> Result<TileCost> {
        let (tile, uv) = tile.split();
        self.measure_with_uv(&tile, uv)
    }

    fn begin(&self, tile: &Tile, uv: Coordinates) -> Result<TileBuild<GpuVertex>> {
        if self.atlas_pages() > 0 {
            if let Some(problem) = self.lib.atlas().check(self.atlas_budget_bytes) { return Err(problem.message); }
            if let Some(issue) = self.atlas_errors.first() { return Err(issue.message.clone()); }
        }
        TileBuild::<GpuVertex>::begin(&self.lib, tile, Some(&self.models))?.with_uv(&self.lib, tile, uv)
    }

    fn measure_with_uv(&self, tile: &Tile, uv: Coordinates) -> Result<TileCost> {
        let models = Some(&self.models);
        let mut build = self.begin(tile, uv)?;
        build.expand(&self.lib, tile, usize::MAX, models)?;
        Ok(build.finish()?.cost())
    }

    /// Consecutive pairs of mesh and instance counts partition the input.
    /// Expansion follows global feature order.
    pub fn measure_parts(&self, tile: &Tile, parts: &[[usize; 2]]) -> Result<(TileCost, Vec<PartCost>)> {
        self.parts_with_uv(tile, Coordinates::new(), parts)
    }

    pub fn measure_input_parts(&self, tile: TileInput, parts: &[[usize; 2]]) -> Result<(TileCost, Vec<PartCost>)> {
        let (tile, uv) = tile.split();
        self.parts_with_uv(&tile, uv, parts)
    }

    fn parts_with_uv(&self, tile: &Tile, uv: Coordinates, parts: &[[usize; 2]]) -> Result<(TileCost, Vec<PartCost>)> {
        let owners = |total, kind: usize| -> Result<Vec<usize>> {
            let mut ids = Vec::with_capacity(total);
            for (i, counts) in parts.iter().enumerate() {
                if counts[kind] > total - ids.len() { return Err("part exceeds tile".into()); }
                ids.resize(ids.len() + counts[kind], i);
            }
            if ids.len() != total { return Err("incomplete tile partition".into()); }
            Ok(ids)
        };
        let meshes = owners(tile.meshes.len(), 0)?;
        let instances = owners(tile.instances.len(), 1)?;
        let models = Some(&self.models);
        let mut build = self.begin(tile, uv)?;
        let mut charges = vec![[0usize; 5]; parts.len()];
        let counts = |g: &TileGeometry<GpuVertex>| [g.count(), g.vertices.len(), g.wires.len(),
            g.instances.poses.len(), g.instances.feet.len()];
        let mut previous = counts(&build.output);
        for i in 0..build.order.len() {
            let (part, quota) = match build.order[i] {
                Feature::Mesh(m) => (meshes[m], tile.meshes[m].indices.len().max(3)),
                Feature::Instance(p) => (instances[p], 3),
            };
            build.expand(&self.lib, tile, quota, models)?;
            if build.output.features.len() != i + 1 { return Err("invalid feature boundary".into()); }
            let current = counts(&build.output);
            for (j, value) in current.iter().enumerate() { charges[part][j] += value - previous[j]; }
            previous = current;
        }
        let costs = charges.into_iter().map(|[logical_corners, vertices, wires, poses, contacts]| PartCost {
            logical_corners, poses, contacts, gpu_bytes: crate::gpu::geometry_size(vertices, wires, poses, contacts),
        }).collect();
        Ok((build.finish()?.cost(), costs))
    }
}

impl super::TileGeometry<GpuVertex> {
    pub(crate) fn cost(&self) -> TileCost {
        let g = self;
        let instances = &g.instances;
        let mut ranges = DrawRanges::default();
        for (draw, cut) in instances.draws(0..g.draw_count() as u32, |_| true, |_| false, None, 1.) {
            ranges.add(&draw, true, cut);
        }
        let gpu_bytes = crate::gpu::tile_size(g.vertices.len(), g.wires.len(), instances);
        TileCost {
            logical_corners: g.count(), triangles: g.count() / 3, mesh_corners: g.vertices.len(), wire_corners: g.wires.len(),
            model_corners: instances.corners + instances.glass_corners(), poses: instances.poses.len(), contacts: instances.feet.len(),
            panels: g.vertices.iter().filter(|v| v.color[3] < 32).count() / 6, gpu_bytes, ranges,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Actor, Distant, Frame, FrameDynamics, Model, Part, Shape, Source};
    use serde_json::{json, Value};

    fn card() -> (Scene, Tile) {
        let mut scene: Scene = serde_json::from_str(include_str!("../../fixtures/hello.json")).unwrap();
        let mut tile = scene.tiles.remove(0);
        tile.meshes.clear();
        tile.instances.truncate(1);
        let text = json!({
            "format": 1, "id": "plants", "version": "1",
            "materials": { "leaf": scene.materials["felt"], "glass": scene.materials["clay"] },
            "cards": { "leaf": { "shape": "spray" } }, "finishes": { "glass": "archedWindow" }, "models": {}
        }).to_string();
        scene.packs.push(Source { sha256: crate::content_hash(&text), text, priority: 0 });
        let p = Part { shape: Shape::Card, material: "leaf".into(), center: [0.; 3], size: [2., 2., 1.],
            ..scene.models["tower"].parts[0].clone() };
        scene.models.get_mut("tower").unwrap().parts = vec![p];
        (scene, tile)
    }

    fn glass(scene: &mut Scene) {
        let parts = &mut scene.models.get_mut("tower").unwrap().parts;
        parts.push(Part { shape: Shape::Box, material: "glass".into(), ..parts[0].clone() });
    }

    fn refusal(meter: &GeometryMeter, tile: &Tile, code: &str) -> Value {
        let problems = meter.validate_tile(tile);
        assert_eq!(problems.len(), 1, "{problems:?}");
        let report = &problems[0];
        let value = serde_json::to_value(report).unwrap();
        assert_eq!(value["code"], code);
        assert_eq!(value["severity"], "error");
        assert_eq!(value["modelId"], "tower");
        assert_eq!(value["tileId"], "base");
        assert_eq!(value["instanceIds"], json!(["beacon"]));
        assert_eq!(report.message, meter.measure(tile).unwrap_err());
        let mut upload = TileBuild::<GpuVertex>::begin(&meter.lib, tile, Some(&meter.models)).unwrap();
        assert_eq!(report.message, upload.expand(&meter.lib, tile, 3, Some(&meter.models)).unwrap_err());
        value
    }

    #[test]
    fn window_material_without_a_stand_in_is_visible_before_any_tile() {
        let (mut scene, tile) = card();
        glass(&mut scene);
        let meter = GeometryMeter::new(scene).unwrap();
        let models = meter.validate_models();
        assert_eq!(models.len(), 1);
        assert!(models[0].tile_id.is_none());
        assert_eq!(models[0].problem, Problem::WindowWithoutStandIn { part: 1 });
        let problem = refusal(&meter, &tile, "windowWithoutStandIn");
        assert_eq!(problem["part"], 1);
        assert_eq!(problem["material"], "glass");
    }

    #[test]
    fn shared_budget_counts_input_corners_in_name_order() {
        let (mut scene, tile) = card();
        let leaf = scene.models["tower"].parts[0].clone();
        let first = Part { shape: Shape::Box, material: "felt".into(), repeat: 2, center: [1e9, 0., 0.], ..leaf.clone() };
        scene.models.insert("first".into(), Model { parts: vec![first], distant: None, reach: None });
        let crown = Part { shape: Shape::Crown, material: "felt".into(), repeat: 64, ..leaf };
        let parts = &mut scene.models.get_mut("tower").unwrap().parts;
        parts.extend(vec![crown.clone(); 24]);
        parts.push(Part { repeat: 24, ..crown });
        let meter = GeometryMeter::new(scene).unwrap();
        let problem = refusal(&meter, &tile, "sharedModelBudget");
        assert_eq!(problem["neededBytes"], (6 + (24 * 64 + 24) * 192) * 28);
        assert_eq!(problem["usedBytes"], 2 * 48 * 28);
        assert_eq!(problem["totalBytes"], 8 << 20);
        let models = meter.validate_models();
        assert!(matches!(models[0].problem, Problem::DegenerateModel { .. }));
        assert_eq!(models[0].severity, GeometrySeverity::Warning);
        assert_eq!(models[1].problem, meter.validate_tile(&tile)[0].problem);
        assert_eq!(meter.shared_model_bytes, 0);
        assert!(meter.lib.models["tower"].iter().all(|p| p.triangles.get().is_none()));
    }

    #[test]
    fn a_collapsed_triangle_identifies_the_degenerate_model() {
        let (mut scene, tile) = card();
        scene.models.get_mut("tower").unwrap().parts[0].center[0] = 1e9;
        let meter = GeometryMeter::new(scene).unwrap();
        assert_eq!(refusal(&meter, &tile, "degenerateModel")["triangle"], 1);
        assert_eq!(meter.shared_model_bytes, 0);
    }

    #[test]
    fn tilted_windows_name_the_actor_or_tile_and_the_window_material() {
        let (mut scene, mut tile) = card();
        scene.models.insert("far".into(), scene.models["tower"].clone());
        glass(&mut scene);
        scene.models.get_mut("tower").unwrap().distant = Some(Distant { model: "far".into(), from: 50. });
        let meter = GeometryMeter::new(scene).unwrap();
        assert!(meter.validate_models().is_empty());
        assert!(meter.validate_tile(&tile).is_empty());
        let tilt = [0.125, -0.25];
        tile.instances[0].tilt = Some(tilt);
        let problem = refusal(&meter, &tile, "tiltedWindow");
        assert_eq!(problem["tilt"], json!(tilt));
        assert_eq!(problem["material"], "glass");
        assert_eq!(problem["part"], 1);
        let mut frame: Frame = serde_json::from_str(include_str!("../../fixtures/frame.json")).unwrap();
        frame.actors.push(Actor { id: "moving".into(), model: "tower".into(), at: [0.; 3], yaw: 0.,
            scale: [1.; 3], tint: [1.; 3] });
        let mut dynamics = FrameDynamics::default();
        dynamics.tilts.insert("moving".into(), tilt);
        let error = meter.lib.collect_actors(&frame, Some(&dynamics), &mut Vec::<GpuVertex>::new(), None,
            Some((&meter.models, &mut super::super::Instances::default())), None).unwrap_err();
        assert_eq!(error, problem["message"].as_str().unwrap().replace("tile base, instance beacon", "actor moving"));
    }

    #[test]
    fn scale_ratio_allows_the_limit_and_reports_the_actual_ratio() {
        let (scene, mut tile) = card();
        let meter = GeometryMeter::new(scene).unwrap();
        tile.instances[0].scale = [128., 2., 4.];
        assert!(meter.validate_tile(&tile).is_empty());
        assert_eq!(meter.measure(&tile).unwrap().poses, 1);
        tile.instances[0].scale[0] = 129.;
        let problem = refusal(&meter, &tile, "scaleRatio");
        assert_eq!(problem["ratio"], 64.5);
        assert_eq!(problem["limit"], 64.);
    }

    #[test]
    fn validation_reports_independent_pose_faults_in_load_order() {
        let (scene, mut tile) = card();
        let meter = GeometryMeter::new(scene).unwrap();
        tile.instances[0].scale = [80., 1., 1.];
        tile.instances[0].at = [0., 2e6, 0.];
        let issues = meter.validate_tile(&tile);
        assert_eq!(issues.len(), 2);
        assert_eq!(issues[0].problem, Problem::ScaleRatio { ratio: 80., limit: 64. });
        assert_eq!(issues[0].message, meter.measure(&tile).unwrap_err());
        assert_eq!(serde_json::to_value(&issues[1]).unwrap()["distance"], 2e6);
    }

    #[test]
    fn valid_tiles_are_quiet_and_the_vertex_limit_keeps_its_error() {
        let (scene, mut tile) = card();
        let mut meter = GeometryMeter::new(scene).unwrap();
        meter.lib.vertex_limit = 6;
        assert!(meter.validate_models().is_empty());
        assert!(meter.validate_tile(&tile).is_empty());
        assert_eq!(meter.measure(&tile).unwrap().logical_corners, 6);
        let mut other = tile.instances[0].clone();
        other.id = "second".into();
        tile.instances.push(other);
        let issues = meter.validate_tile(&tile);
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].problem, Problem::TileVertexLimit { limit: 6 });
        assert_eq!(meter.measure(&tile).unwrap_err(), GEOMETRY_LIMIT);
    }

    #[test]
    fn extent_limit_is_exclusive() {
        let (scene, mut tile) = card();
        let meter = GeometryMeter::new(scene).unwrap();
        tile.instances[0].scale = [1e8; 3];
        let problem = refusal(&meter, &tile, "modelExtent");
        assert_eq!(problem["extent"], 1e8);
        assert_eq!(problem["limit"], 1e8);
    }

    #[test]
    fn precision_includes_thin_solid_faces_beside_cards() {
        let (mut scene, mut tile) = card();
        let parts = &mut scene.models.get_mut("tower").unwrap().parts;
        let height = 1. / 1024.;
        parts.push(Part { shape: Shape::Facets, material: "clay".into(), size: [1.; 3],
            triangles: Some(vec![[[-0.5, 0., 0.], [0.5, 0., 0.], [0., height, 0.]]]), ..parts[0].clone() });
        let meter = GeometryMeter::new(scene).unwrap();
        tile.instances[0].at[0] = 1022.;
        assert!(meter.validate_tile(&tile).is_empty());
        tile.instances[0].at[0] = 1023.;
        assert_eq!(refusal(&meter, &tile, "trianglePrecision")["requiredHeight"], height);
        tile.instances[0].at = [1500., -2000., 0.];
        let problem = refusal(&meter, &tile, "trianglePrecision");
        assert_eq!(problem["thinnestHeight"], height);
        assert_eq!(problem["requiredHeight"], 8. * f32::EPSILON * 2001.);
        assert_eq!(problem["maxCoordinate"], 2000.);
        assert_eq!(problem["extent"], 1.);
        assert_eq!(problem["distance"], 2500.);
        assert!(problem["message"].as_str().unwrap().contains("f32 precision"));
    }
}
