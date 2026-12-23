use super::*;
use crate::lighting::{channel, modes};
use glam::{Mat3, Quat};

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Pose {
    at: Point,
    scale: Point,
    rotation: [f32; 4],
    tint: [u16; 3],
    flags: u16,
}

pub(super) struct Prototype {
    range: Range<u32>,
    pub(super) input_corners: usize,
    bounds: Bounds,
    min_height: f32,
    lamps: Vec<(Vec3, Emitter)>,
}

#[derive(Default)]
pub(crate) struct Models(BTreeMap<String, Prototype>);

impl Models {
    pub fn build(lib: &Library) -> (Self, Vec<GpuVertex>) {
        let mut models = Self::default();
        let mut vertices = Vec::<GpuVertex>::new();
        // Keep the shared library bounded even if a pack declares unused models.
        // Outliers keep the ordinary per-feature expansion and validation path.
        let mut remaining = (8 << 20) / std::mem::size_of::<GpuVertex>();
        for (name, parts) in &lib.models {
            // Window corners are assigned in world space, after actor tilt.
            if parts.iter().any(|p| lib.effects.surfaces.get(&p.spec.material).is_some_and(|s| s & 128 != 0)) {
                continue;
            }
            let corners = lib.corners(name);
            if corners > remaining { continue; }
            remaining -= corners;
            let start = vertices.len();
            let mut lamps = Vec::new();
            let mut min_height = f32::INFINITY;
            let result = lib.visit_parts(name, Mat4::IDENTITY, |p, transform, triangles| {
                let (mut effect, emitter) = lib.effect(&p.material, None, 0.);
                let mut code = u8::from(p.fixed_color);
                if let Some(e) = emitter {
                    code |= channel(e.trigger) << 1;
                    for (i, value) in e.radiance.into_iter().enumerate() {
                        let full = value * (255. / 8.);
                        effect[i] = full.round() as u8;
                        // Preserve the rounding of dim lamps without another RGB attribute.
                        let dim = (full * 0.25).round() as u8;
                        code |= (dim - effect[i] / 4) << (4 + i);
                    }
                }
                let begin = vertices.len();
                let mat = &lib.materials[&p.material];
                for &face in triangles {
                    if face[0] == face[1] || face[0] == face[2] || face[1] == face[2] { continue; }
                    let points = face.map(|v| transform.transform_point3(v));
                    let [a, b, c] = points;
                    let longest = a.distance(b).max(b.distance(c)).max(c.distance(a));
                    let height = (b-a).cross(c-a).length() / longest;
                    if !height.is_finite() || height == 0. { return Err("degenerate model".into()); }
                    min_height = min_height.min(height);
                    triangle(&mut vertices, points, mat, Vec3::ONE, effect)?;
                }
                for v in &mut vertices[begin..] { v.color[3] = code; }
                if let Some(e) = emitter {
                    if e.reach > 0. && e.radiance != [0.; 3] && vertices.len() > begin {
                        lamps.push((transform.transform_point3(Vec3::ZERO), e.clone()));
                    }
                }
                Ok(())
            });
            if result.is_err() || vertices.len() == start {
                vertices.truncate(start);
                continue;
            }
            models.0.insert(name.clone(), Prototype {
                bounds: Bounds::new(&vertices[start..]),
                range: start as u32..vertices.len() as u32,
                input_corners: corners,
                min_height,
                lamps,
            });
        }
        (models, vertices)
    }

    pub(super) fn for_pose(&self, state: &InstanceState) -> Option<&Prototype> {
        let model = self.0.get(state.model)?;
        // Use the canonical triangle path when the world transform could
        // overflow a normal or collapse a small feature at a large offset.
        let scale = Vec3::from(state.scale);
        // Inverse scaling also magnifies the error of packed local normals.
        if scale.max_element() > scale.min_element() * 64. { return None; }
        let b = model.bounds;
        let extent = b.min.abs().max(b.max.abs()).max_element() * scale.max_element();
        let magnitude = Vec3::from(state.at).abs().max_element() + extent;
        let precision = (8. * f32::EPSILON * magnitude).max(1e-8);
        (extent < 1e8 && model.min_height * scale.min_element() > precision).then_some(model)
    }
}

struct Batch {
    logical: Range<u32>,
    model: Range<u32>,
    first_pose: u32,
    preceding: u32,
    bounds: Bounds,
}

#[derive(Default)]
pub(crate) struct Instances {
    pub poses: Vec<Pose>,
    batches: Vec<Batch>,
    pub corners: usize,
    pub bounds: Bounds,
}

impl Default for Bounds {
    fn default() -> Self { Self::EMPTY }
}

#[derive(Debug, PartialEq)]
pub(crate) enum Draw {
    Mesh(Range<u32>),
    Model(Range<u32>, Range<u32>),
}

impl Instances {
    pub(super) fn clear(&mut self) {
        self.poses.clear();
        self.batches.clear();
        self.corners = 0;
        self.bounds = Bounds::EMPTY;
    }

    pub(super) fn push(&mut self, model: &Prototype, state: &InstanceState, mesh: usize,
                       signals: Option<&Signals>, seconds: f32, lights: Option<&mut Vec<Light>>) -> Result<Bounds> {
        state.validate()?;
        let start = mesh + self.corners;
        let end = start + model.range.len();
        if end > MAX_VERTICES { return Err(GEOMETRY_LIMIT.into()); }

        let [x, y] = state.tilt.unwrap_or_default();
        let rotation = Quat::from_rotation_z(state.yaw) * Quat::from_rotation_y(y) * Quat::from_rotation_x(x);
        let basis = Mat3::from_quat(rotation) * Mat3::from_diagonal(state.scale.into());
        let b = model.bounds;
        let center = basis * (0.5 * b.min + 0.5 * b.max) + Vec3::from(state.at);
        let half = Mat3::from_cols(basis.x_axis.abs(), basis.y_axis.abs(), basis.z_axis.abs())
            * (0.5 * b.max - 0.5 * b.min);
        let bounds = Bounds { min: center - half, max: center + half };
        if !bounds.min.is_finite() || !bounds.max.is_finite() { return Err("invalid geometry".into()); }
        if let Some(sources) = lights.filter(|_| !model.lamps.is_empty()) {
            let world = state.world();
            for (p, emitter) in &model.lamps {
                if emission(Some(emitter), signals, seconds)[3] != 0 {
                    sources.push(Light::new(emitter, world.transform_point3(*p), world.transform_vector3(Vec3::Y)));
                }
            }
        }
        self.bounds.include(bounds);
        let index = self.poses.len() as u32;
        let flags = modes(signals, seconds);
        self.poses.push(Pose { at: state.at, scale: state.scale, rotation: rotation.to_array(),
            tint: state.tint.map(|c| (c * 65535.).round() as u16), flags });
        if let Some(last) = self.batches.last_mut().filter(|last|
            last.logical.end == start as u32 && last.model == model.range) {
            last.logical.end = end as u32;
            last.bounds.include(bounds);
        } else {
            self.batches.push(Batch { logical: start as u32..end as u32, model: model.range.clone(),
                first_pose: index, preceding: self.corners as u32, bounds });
        }
        self.corners += model.range.len();
        Ok(bounds)
    }

    // Tile ownership and culling use expanded vertex offsets. Every block
    // touched by an instance contains its entire box. Draw it at its first
    // logical vertex, including when a visible span ends inside the model.
    pub fn draws<'a>(&'a self, range: Range<u32>, visible: impl Fn(&Bounds) -> bool + 'a)
        -> impl Iterator<Item = Draw> + 'a {
        let mut at = range.start;
        let mut i = self.batches.partition_point(|b| b.logical.end <= at);
        std::iter::from_fn(move || {
            while at < range.end {
                let Some(batch) = self.batches.get(i) else {
                    let offset = self.corners as u32;
                    let mesh = at - offset..range.end - offset;
                    at = range.end;
                    return Some(Draw::Mesh(mesh));
                };
                if at < batch.logical.start {
                    let start = at;
                    at = range.end.min(batch.logical.start);
                    return Some(Draw::Mesh(start - batch.preceding..at - batch.preceding));
                }
                let pose = |v: u32| batch.first_pose + (v - batch.logical.start).div_ceil(batch.model.len() as u32);
                let start = pose(at);
                at = range.end.min(batch.logical.end);
                i += 1;
                let end = pose(at);
                if start < end && visible(&batch.bounds) {
                    return Some(Draw::Model(batch.model.clone(), start..end));
                }
            }
            None
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Scene {
        serde_json::from_str(include_str!("../../fixtures/hello.json")).unwrap()
    }

    fn sliced(lib: &Library, tile: &Tile, models: &Models) -> Result<TileGeometry<GpuVertex>> {
        let mut build = TileBuild::begin(lib, tile, Some(models))?;
        while !build.expand(lib, tile, 3, Some(models))? {}
        build.finish()
    }

    #[test]
    fn mixed_draws_keep_feature_order_and_cover_boundary_instances_once() {
        assert_eq!(std::mem::size_of::<Pose>(), 48);
        let (lib, mut tiles) = Library::build(fixture()).unwrap();
        let tile = &mut tiles[0];
        for i in 0..15 {
            let mut item = tile.instances[1].clone();
            item.id = format!("tree{i:02}");
            item.at = [i as f32 * 2., -4., 1.];
            item.yaw = 0.35;
            item.scale = [0.6, 1.2, 0.9];
            tile.instances.push(item);
        }
        let (models, vertices) = Models::build(&lib);
        let cpu = lib.tile(tile).unwrap();
        let gpu = sliced(&lib, tile, &models).unwrap();
        assert_eq!(gpu.features, cpu.features);
        assert_eq!(gpu.count(), cpu.count());
        assert_eq!(gpu.vertices.len(), 6);
        assert_eq!(gpu.instances.poses.len(), 17);
        let model = 0..vertices.len() as u32;
        let end = gpu.count() as u32;
        assert_eq!(gpu.instances.draws(0..end, |_| true).collect::<Vec<_>>(), [
            Draw::Model(model.clone(), 0..1), Draw::Mesh(0..6), Draw::Model(model.clone(), 1..17),
        ]);
        assert_eq!(gpu.instances.draws(0..end, |b| b.max.x > 20.).collect::<Vec<_>>(), [
            Draw::Mesh(0..6), Draw::Model(model, 1..17),
        ]);
        assert_eq!(gpu.instances.draws(0..end, |_| false).collect::<Vec<_>>(), [Draw::Mesh(0..6)]);
        let mut indices = Vec::new();
        for (i, block) in cpu.vertices.chunks(BLOCK as usize).enumerate() {
            let b = gpu.blocks[i];
            for v in block {
                let p = Vec3::from(v.position);
                assert!(p.cmpge(b.min - Vec3::splat(1e-5)).all());
                assert!(p.cmple(b.max + Vec3::splat(1e-5)).all());
            }
            let start = i as u32 * BLOCK;
            for draw in gpu.instances.draws(start..(start + BLOCK).min(end), |_| true) {
                if let Draw::Model(_, poses) = draw { indices.extend(poses); }
            }
        }
        assert_eq!(indices, (0..17).collect::<Vec<_>>());
    }

    #[test]
    fn extreme_poses_use_canonical_validation_for_tiles_and_actors() {
        let (lib, mut tiles) = Library::build(fixture()).unwrap();
        let (models, _) = Models::build(&lib);
        let tile = &mut tiles[0];
        tile.instances.truncate(1);
        tile.instances[0].scale = [1e20; 3];
        let expected = lib.tile(tile).err().unwrap();
        assert_eq!(expected, "invalid geometry");
        assert_eq!(sliced(&lib, tile, &models).err(), Some(expected.clone()));
        let mut frame: Frame = serde_json::from_str(include_str!("../../fixtures/frame.json")).unwrap();
        frame.actors.push(Actor { id: "a".into(), model: "tower".into(), at: [0.; 3], yaw: 0.,
            scale: [1e20; 3], tint: [1.; 3] });
        let mut instances = Instances::default();
        assert_eq!(lib.collect_actors(&frame, None, &mut Vec::<GpuVertex>::new(), None,
            Some((&models, &mut instances))).err(), Some(expected));
        tile.instances[0].scale = [1.; 3];
        tile.instances[0].at = [1e10; 3];
        let gpu = sliced(&lib, tile, &models).unwrap();
        assert_eq!(gpu.features, lib.tile(tile).unwrap().features);
        assert!(gpu.instances.poses.is_empty());
    }

    #[test]
    fn uneven_scale_preserves_world_normals_and_reserves_mesh_space() {
        let mut scene = fixture();
        let parts = &mut scene.models.get_mut("tower").unwrap().parts;
        parts.truncate(1);
        parts[0].shape = Shape::Box;
        parts[0].tilt = 1e-5;
        parts[0].size = [1.; 3];
        let (lib, mut tiles) = Library::build(scene).unwrap();
        let (models, _) = Models::build(&lib);
        let tile = &mut tiles[0];
        tile.instances.truncate(1);
        tile.instances[0].scale = [100_000., 100_000., 1.];
        let gpu = sliced(&lib, tile, &models).unwrap();
        let reference = TileBuild::<GpuVertex>::whole(&lib, tile).unwrap();
        assert!(gpu.instances.poses.is_empty());
        assert_eq!(gpu.vertices.capacity(), reference.vertices.capacity());
        assert_eq!(bytemuck::cast_slice::<_, u8>(&gpu.vertices),
                   bytemuck::cast_slice::<_, u8>(&reference.vertices));
    }

    #[test]
    fn oversized_models_and_world_space_panes_remain_lazy() {
        let mut scene = fixture();
        let model = scene.models.get_mut("tower").unwrap();
        let mut part = model.parts.pop().unwrap();
        part.repeat = 64;
        model.parts = vec![part; 30];
        let (lib, _) = Library::build(scene).unwrap();
        assert!(Models::build(&lib).1.is_empty());
        assert!(lib.models["tower"].iter().all(|p| p.triangles.get().is_none()));

        let (mut lib, tiles) = Library::build(fixture()).unwrap();
        lib.effects.surfaces.insert("clay".into(), 128);
        let (models, vertices) = Models::build(&lib);
        assert!(vertices.is_empty());
        let mixed = sliced(&lib, &tiles[0], &models).unwrap();
        assert!(mixed.instances.poses.is_empty());
        assert_eq!(mixed.count(), lib.tile(&tiles[0]).unwrap().count());
    }

    #[test]
    fn dim_lamps_round_once() {
        let (mut lib, _) = Library::build(fixture()).unwrap();
        let light = Emitter { radiance: [0.05, 0.2, 8.], reach: 1., trigger: Trigger::Taillights };
        lib.effects.emitters.insert("clay".into(), light.clone());
        let (_, vertices) = Models::build(&lib);
        let v = vertices[0];
        let dim: [u8; 3] = std::array::from_fn(|i| v.effect[i] / 4 + ((v.color[3] >> (4+i)) & 1));
        assert_eq!(dim, light.radiance.map(|v| (v * 0.25 * (255. / 8.)).round() as u8));
        assert_eq!((v.color[3] >> 1) & 7, channel(Trigger::Taillights));
    }
}
