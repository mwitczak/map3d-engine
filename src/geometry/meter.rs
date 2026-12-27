//! Offline tile diagnostics use the renderer's expansion, model sharing, and
//! specialization paths. Only visibility and pass-specific pipelines are absent.
use super::{Feature, GpuVertex, Library, Models, Result, Scene, Tile, TileBuild, TileGeometry};
use super::instances::Draw;
use serde::{Deserialize, Serialize};

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DrawRanges {
    pub building: u32,
    pub ground: u32,
    pub model: u32,
    pub foliage: u32,
    /// Subset of the ranges above that used a cutaway pipeline.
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

/// Cost of a piece of a larger tile if held in a separate buffer. Draw
/// ranges belong to the combined, sorted tile and cannot be summed by piece.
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
    pub shared_model_bytes: usize,
}

impl GeometryMeter {
    /// Final colours after resolving priorities and decoding scene floats.
    pub fn materials(&self) -> &std::collections::BTreeMap<String, crate::Material> { &self.lib.materials }

    pub fn new(scene: Scene) -> Result<Self> {
        let (lib, _) = Library::build(scene)?;
        let (models, vertices) = Models::build(&lib);
        Ok(Self { lib, models, shared_model_bytes: size_of_val(&vertices[..]) })
    }

    pub fn measure(&self, tile: &Tile) -> Result<TileCost> {
        let models = Some(&self.models);
        let mut build = TileBuild::<GpuVertex>::begin(&self.lib, tile, models)?;
        build.expand(&self.lib, tile, usize::MAX, models)?;
        Ok(build.finish()?.cost())
    }

    /// Partition input arrays by consecutive [mesh count, instance count]
    /// pairs. Expansion itself still follows global feature order.
    pub fn measure_parts(&self, tile: &Tile, parts: &[[usize; 2]]) -> Result<(TileCost, Vec<PartCost>)> {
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
        let mut build = TileBuild::<GpuVertex>::begin(&self.lib, tile, models)?;
        let mut charges = vec![[0usize; 5]; parts.len()];
        let counts = |g: &TileGeometry<GpuVertex>| [g.count(), g.vertices.len(), g.wires.len(),
            g.instances.poses.len(), g.instances.feet.len()];
        let mut previous = counts(&build.output);
        for i in 0..build.order.len() {
            // Exactly one mesh or indivisible instance. A minimum quota of
            // three also lets the normal validation reject empty meshes.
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
    /// Also used to verify a worker measurement before its candidate can
    /// enter the allocator. No second decode or expansion on the drawing thread.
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
            model_corners: instances.corners, poses: instances.poses.len(), contacts: instances.feet.len(),
            panels: g.vertices.iter().filter(|v| v.color[3] < 32).count() / 6, gpu_bytes, ranges,
        }
    }
}
