use crate::*;
use glam::{Mat4, Vec3};
use std::collections::BTreeMap;
use std::f32::consts::{PI, TAU};
use std::ops::Range;
use std::sync::OnceLock;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Vertex {
    position: Point,
    normal: Point,
    color: Point,
    surface: [f32; 2],
}

fn positive(v: Point) -> bool {
    v.iter().all(|n| n.is_finite() && *n > 0.)
}

fn unit(v: f32) -> bool { (0.0..=1.0).contains(&v) }

/// The same placement data drives a static feature and a moving actor.
pub(crate) struct InstanceState<'a> {
    model: &'a str,
    at: Point,
    yaw: f32,
    scale: Point,
    tint: Point,
}

impl<'a> From<&'a Actor> for InstanceState<'a> {
    fn from(a: &'a Actor) -> Self {
        Self { model: &a.model, at: a.at, yaw: a.yaw, scale: a.scale, tint: a.tint }
    }
}

impl<'a> InstanceState<'a> {
    fn feature(i: &'a Instance, seed: u32) -> Result<Self> {
        if !unit(i.variation) { return Err("invalid variation".into()); }
        let draw = |domain| (decision(seed, &i.id, domain, 0) >> 8) as f32 / 16777216.;
        let factor = 1. + i.variation * (draw("scale")-0.5);
        Ok(Self {
            model: &i.model, at: i.at, tint: [1.; 3],
            scale: i.scale.map(|x| x * factor),
            yaw: i.yaw + i.variation * TAU * draw("yaw"),
        })
    }

    pub fn validate(&self) -> Result<()> {
        if self.model.is_empty() { return Err("unknown model".into()); }
        if !positive(self.scale) || !self.tint.into_iter().all(unit)
            || !self.yaw.is_finite() || !Vec3::from(self.at).is_finite() {
            return Err("invalid transform or tint".into());
        }
        Ok(())
    }
}

pub(crate) const MAX_VERTICES: usize = 6_000_000;

fn triangle(out: &mut Vec<Vertex>, points: [Vec3; 3], mat: &Material, tint: Vec3) -> Result<()> {
    let [a, b, c] = points;
    let n = (b-a).cross(c-a);
    if !n.is_finite() || out.len() >= MAX_VERTICES {
        return Err("invalid or oversized geometry".into());
    }
    let Some(normal) = n.try_normalize() else { return Ok(()) };
    let color = Vec3::from(mat.color) * tint;
    out.extend(points.map(|p| Vertex {
        position: p.to_array(), normal: normal.to_array(), color: color.to_array(),
        surface: [mat.roughness, mat.metallic],
    }));
    Ok(())
}

/// Unit triangles belong to the resolved part. An unused model needs no mesh.
struct ModelPart {
    spec: Part,
    triangles: OnceLock<Vec<[Vec3; 3]>>,
}

pub(crate) struct Library {
    seed: u32,
    materials: BTreeMap<String, Material>,
    models: BTreeMap<String, Vec<ModelPart>>,
}

fn snorm16(v: f32) -> i16 {
    (v.clamp(-1.0, 1.0) * 32767.0).round() as i16
}

fn unorm16(v: f32) -> u16 {
    (v.clamp(0.0, 1.0) * 65535.0).round() as u16
}

fn linear_u16(c: f32) -> u16 {
    unorm16(c.clamp(0.0, 1.0).powf(2.2))
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct ShadeAttr {
    normal_metal: [i16; 4],
    color_rough: [u16; 4],
}

impl ShadeAttr {
    pub fn new(normal: Vec3, srgb_color: Point, roughness: f32, metallic: f32) -> Self {
        Self {
            normal_metal: [snorm16(normal.x), snorm16(normal.y), snorm16(normal.z), snorm16(metallic)],
            color_rough: [
                linear_u16(srgb_color[0]),
                linear_u16(srgb_color[1]),
                linear_u16(srgb_color[2]),
                unorm16(roughness),
            ],
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct GpuInstance {
    pub at_yaw: [f32; 4],
    pub scale_mov: [f32; 4],
    pub tint: [f32; 4],
}

impl GpuInstance {
    pub fn new(at: Point, yaw: f32, scale: Point, tint_srgb: Point, moving: bool) -> Self {
        Self {
            at_yaw: [at[0], at[1], at[2], yaw],
            scale_mov: [scale[0], scale[1], scale[2], if moving { 1.0 } else { 0.0 }],
            tint: [tint_srgb[0].powf(2.2), tint_srgb[1].powf(2.2), tint_srgb[2].powf(2.2), 0.0],
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Aabb {
    pub min: Vec3,
    pub max: Vec3,
}

impl Aabb {
    pub const EMPTY: Self = Self {
        min: Vec3::splat(f32::INFINITY),
        max: Vec3::splat(f32::NEG_INFINITY),
    };

    pub fn is_empty(&self) -> bool {
        self.min.x > self.max.x
    }

    pub fn expand(&mut self, p: Vec3) {
        self.min = self.min.min(p);
        self.max = self.max.max(p);
    }

    pub fn merge(&mut self, other: Self) {
        if other.is_empty() { return; }
        self.min = self.min.min(other.min);
        self.max = self.max.max(other.max);
    }

    pub fn center(&self) -> Vec3 {
        (self.min + self.max) * 0.5
    }

    pub fn dist_sq(&self, eye: Vec3) -> f32 {
        self.center().distance_squared(eye)
    }

    pub fn transformed_instance(&self, at: Vec3, yaw: f32, scale: Vec3) -> Self {
        if self.is_empty() { return Self::EMPTY; }
        let (s, c) = yaw.sin_cos();
        let mut out = Self::EMPTY;
        for &x in &[self.min.x, self.max.x] {
            for &y in &[self.min.y, self.max.y] {
                for &z in &[self.min.z, self.max.z] {
                    let sx = x * scale.x;
                    let sy = y * scale.y;
                    let sz = z * scale.z;
                    out.expand(Vec3::new(sx * c - sy * s + at.x, sx * s + sy * c + at.y, sz + at.z));
                }
            }
        }
        out
    }
}

pub(crate) struct GpuModelInfo {
    pub index: u32,
    pub range: Range<u32>,
    pub bounds: Aabb,
    pub vertex_count: usize,
}

pub(crate) struct GpuModelLibrary {
    pub positions: Vec<[f32; 3]>,
    pub attrs: Vec<ShadeAttr>,
    pub by_name: BTreeMap<String, u32>,
    pub models: Vec<GpuModelInfo>,
}

pub(crate) struct GpuTileGeometry {
    pub mesh_positions: Vec<[f32; 3]>,
    pub mesh_attrs: Vec<ShadeAttr>,
    pub mesh_bounds: Aabb,
    pub instances: Vec<GpuInstance>,
    pub inst_groups: Vec<(u32, Range<u32>)>,
    pub inst_bounds: Aabb,
    pub features: Vec<(String, Range<u32>)>,
    pub logical_vertices: usize,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct BinaryMeshMeta {
    pub id: String,
    pub material: String,
    pub vertex_count: usize,
    pub index_count: usize,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct BinaryTileMeta {
    pub id: String,
    pub meshes: Vec<BinaryMeshMeta>,
    pub instances: Vec<Instance>,
}

fn push_gpu_triangle(
    positions: &mut Vec<[f32; 3]>,
    attrs: &mut Vec<ShadeAttr>,
    bounds: &mut Aabb,
    points: [Vec3; 3],
    mat: &Material,
) -> Result<()> {
    let [a, b, c] = points;
    let n = (b - a).cross(c - a);
    if !n.is_finite() || positions.len() >= MAX_VERTICES {
        return Err("invalid or oversized geometry".into());
    }
    let Some(normal) = n.try_normalize() else { return Ok(()) };
    let attr = ShadeAttr::new(normal, mat.color, mat.roughness, mat.metallic);
    for p in points {
        positions.push(p.to_array());
        attrs.push(attr);
        bounds.expand(p);
    }
    Ok(())
}

pub(crate) fn pack_instance_groups(
    mut entries: Vec<(u32, GpuInstance)>,
    out: &mut Vec<GpuInstance>,
    groups: &mut Vec<(u32, Range<u32>)>,
) {
    out.clear();
    groups.clear();
    if entries.is_empty() { return; }
    entries.sort_by_key(|(idx, _)| *idx);
    out.reserve(entries.len());
    let mut start = 0u32;
    let mut current = entries[0].0;
    for (idx, inst) in entries {
        if idx != current {
            groups.push((current, start..out.len() as u32));
            current = idx;
            start = out.len() as u32;
        }
        out.push(inst);
    }
    groups.push((current, start..out.len() as u32));
}

pub(crate) struct TileGeometry {
    pub vertices: Vec<Vertex>,
    pub features: Vec<(String, Range<u32>)>,
}

impl Library {
    pub fn build(mut scene: Scene) -> Result<(Self, Vec<Tile>)> {
        if scene.format != FORMAT || scene.generator != GENERATOR {
            return Err("unsupported format or generator".into());
        }
        crate::packs::resolve(&mut scene)?;
        for (id, m) in &scene.materials {
            if id.is_empty() || !m.color.into_iter().all(unit) || !unit(m.roughness) || !unit(m.metallic) {
                return Err(format!("invalid material {id}"));
            }
        }
        let mut models = BTreeMap::new();
        for (id, model) in scene.models {
            if id.is_empty() || model.parts.is_empty() { return Err("empty model".into()); }
            let mut parts = Vec::with_capacity(model.parts.len());
            for p in model.parts {
                if !scene.materials.contains_key(&p.material) || !positive(p.size)
                    || !(1..=64).contains(&p.repeat) || !p.taper.is_finite() || p.taper < 0.
                    || !Vec3::from(p.center).is_finite() || !p.yaw.is_finite() || !p.tilt.is_finite() {
                    return Err(format!("invalid part in {id}"));
                }
                parts.push(ModelPart { spec: p, triangles: OnceLock::new() });
            }
            models.insert(id, parts);
        }
        let lib = Self { seed: scene.seed, materials: scene.materials, models };
        Ok((lib, scene.tiles))
    }

    pub fn tile(&self, tile: &Tile) -> Result<TileGeometry> {
        enum Feature<'a> { Surface(&'a Mesh), Item(&'a Instance) }
        let mut features = BTreeMap::new();
        for m in &tile.meshes {
            if m.id.is_empty() || features.insert(&m.id, Feature::Surface(m)).is_some() {
                return Err("invalid feature ID".into());
            }
        }
        for i in &tile.instances {
            if i.id.is_empty() || features.insert(&i.id, Feature::Item(i)).is_some() {
                return Err("invalid feature ID".into());
            }
        }
        let est: usize = tile.meshes.iter().map(|m| m.indices.len()).sum();
        let mut out = Vec::with_capacity(est);
        let mut ranges = Vec::with_capacity(features.len());
        for (id, feature) in features {
            let start = out.len() as u32;
            match feature {
                Feature::Surface(m) => {
                    let mat = self.materials.get(&m.material).ok_or("unknown material")?;
                    if m.indices.is_empty() || m.indices.len() % 3 != 0 ||
                        m.indices.iter().any(|&i| i as usize >= m.vertices.len()) {
                        return Err("invalid triangle indices".into());
                    }
                    let before = out.len();
                    for face in m.indices.chunks_exact(3) {
                        let point = |i: usize| Vec3::from(m.vertices[face[i] as usize]);
                        triangle(&mut out, [point(0), point(1), point(2)], mat, Vec3::ONE)?;
                    }
                    if out.len() == before { return Err("degenerate mesh".into()); }
                }
                Feature::Item(i) => self.append(&mut out, InstanceState::feature(i, self.seed)?)?,
            }
            ranges.push((id.clone(), start..out.len() as u32));
        }
        Ok(TileGeometry { vertices: out, features: ranges })
    }

    pub fn actors(&self, frame: &Frame, dynamics: Option<&FrameDynamics>, out: &mut Vec<Vertex>) -> Result<()> {
        out.clear();
        for a in frame.ordered_actors(dynamics)?.into_values() {
            self.append(out, InstanceState::from(a))?;
        }
        Ok(())
    }

    pub fn build_gpu_models(&self) -> Result<GpuModelLibrary> {
        let mut positions = Vec::new();
        let mut attrs = Vec::new();
        let mut by_name = BTreeMap::new();
        let mut models = Vec::with_capacity(self.models.len());
        for (name, parts) in &self.models {
            let index = models.len() as u32;
            let start = positions.len() as u32;
            let mut bounds = Aabb::EMPTY;
            for part in parts {
                let p = &part.spec;
                let triangles = part.triangles.get_or_init(|| unit_triangles(p));
                let material = &self.materials[&p.material];
                for j in 0..p.repeat {
                    let angle = p.yaw + TAU * j as f32 / p.repeat as f32;
                    let transform = Mat4::from_rotation_z(angle) * Mat4::from_translation(p.center.into())
                        * Mat4::from_rotation_y(p.tilt) * Mat4::from_scale(p.size.into());
                    for &face in triangles {
                        let points = face.map(|v| transform.transform_point3(v));
                        push_gpu_triangle(&mut positions, &mut attrs, &mut bounds, points, material)?;
                    }
                }
            }
            let end = positions.len() as u32;
            by_name.insert(name.clone(), index);
            models.push(GpuModelInfo { index, range: start..end, bounds, vertex_count: (end - start) as usize });
        }
        Ok(GpuModelLibrary { positions, attrs, by_name, models })
    }

    pub fn gpu_tile(&self, tile: &Tile, models: &GpuModelLibrary) -> Result<GpuTileGeometry> {
        enum Feature<'a> { Surface(&'a Mesh), Item(&'a Instance) }
        let mut features = BTreeMap::new();
        for m in &tile.meshes {
            if m.id.is_empty() || features.insert(&m.id, Feature::Surface(m)).is_some() {
                return Err("invalid feature ID".into());
            }
        }
        for i in &tile.instances {
            if i.id.is_empty() || features.insert(&i.id, Feature::Item(i)).is_some() {
                return Err("invalid feature ID".into());
            }
        }
        let est: usize = tile.meshes.iter().map(|m| m.indices.len()).sum();
        let mut mesh_positions = Vec::with_capacity(est);
        let mut mesh_attrs = Vec::with_capacity(est);
        let mut mesh_bounds = Aabb::EMPTY;
        let mut inst_bounds = Aabb::EMPTY;
        let mut inst_entries = Vec::with_capacity(tile.instances.len());
        let mut ranges = Vec::with_capacity(features.len());
        let mut logical_vertices = 0usize;
        for (id, feature) in features {
            match feature {
                Feature::Surface(m) => {
                    let mat = self.materials.get(&m.material).ok_or("unknown material")?;
                    if m.indices.is_empty() || m.indices.len() % 3 != 0 ||
                        m.indices.iter().any(|&i| i as usize >= m.vertices.len()) {
                        return Err("invalid triangle indices".into());
                    }
                    let start = mesh_positions.len() as u32;
                    for face in m.indices.chunks_exact(3) {
                        let point = |i: usize| Vec3::from(m.vertices[face[i] as usize]);
                        push_gpu_triangle(
                            &mut mesh_positions, &mut mesh_attrs, &mut mesh_bounds,
                            [point(0), point(1), point(2)], mat,
                        )?;
                    }
                    let end = mesh_positions.len() as u32;
                    if end == start { return Err("degenerate mesh".into()); }
                    logical_vertices = logical_vertices.checked_add((end - start) as usize)
                        .filter(|&n| n <= MAX_VERTICES)
                        .ok_or("invalid or oversized geometry")?;
                    ranges.push((id.clone(), start..end));
                }
                Feature::Item(i) => {
                    let state = InstanceState::feature(i, self.seed)?;
                    state.validate()?;
                    let &model_idx = models.by_name.get(state.model).ok_or("unknown model")?;
                    let info = &models.models[model_idx as usize];
                    logical_vertices = logical_vertices.checked_add(info.vertex_count)
                        .filter(|&n| n <= MAX_VERTICES)
                        .ok_or("invalid or oversized geometry")?;
                    inst_bounds.merge(info.bounds.transformed_instance(state.at.into(), state.yaw, state.scale.into()));
                    inst_entries.push((model_idx, GpuInstance::new(state.at, state.yaw, state.scale, state.tint, false)));
                    ranges.push((id.clone(), 0..0));
                }
            }
        }
        let mut instances = Vec::new();
        let mut inst_groups = Vec::new();
        pack_instance_groups(inst_entries, &mut instances, &mut inst_groups);
        Ok(GpuTileGeometry {
            mesh_positions, mesh_attrs, mesh_bounds,
            instances, inst_groups, inst_bounds,
            features: ranges, logical_vertices,
        })
    }

    pub fn gpu_tile_binary(
        &self,
        meta: &BinaryTileMeta,
        mesh_vertices: &[f32],
        mesh_indices: &[u32],
        models: &GpuModelLibrary,
    ) -> Result<GpuTileGeometry> {
        enum Feature<'a> {
            Surface(&'a BinaryMeshMeta, &'a [f32], &'a [u32]),
            Item(&'a Instance),
        }
        let mut features = BTreeMap::new();
        let mut v_off = 0usize;
        let mut i_off = 0usize;
        for m in &meta.meshes {
            let v_len = m.vertex_count.checked_mul(3).ok_or("invalid mesh buffer")?;
            let v_end = v_off.checked_add(v_len).ok_or("invalid mesh buffer")?;
            let i_end = i_off.checked_add(m.index_count).ok_or("invalid mesh buffer")?;
            if v_end > mesh_vertices.len() || i_end > mesh_indices.len() {
                return Err("invalid mesh buffer".into());
            }
            let verts = &mesh_vertices[v_off..v_end];
            let idxs = &mesh_indices[i_off..i_end];
            v_off = v_end;
            i_off = i_end;
            if m.id.is_empty() || features.insert(&m.id, Feature::Surface(m, verts, idxs)).is_some() {
                return Err("invalid feature ID".into());
            }
        }
        if v_off != mesh_vertices.len() || i_off != mesh_indices.len() {
            return Err("invalid mesh buffer".into());
        }
        for i in &meta.instances {
            if i.id.is_empty() || features.insert(&i.id, Feature::Item(i)).is_some() {
                return Err("invalid feature ID".into());
            }
        }
        let mut mesh_positions = Vec::with_capacity(mesh_indices.len());
        let mut mesh_attrs = Vec::with_capacity(mesh_indices.len());
        let mut mesh_bounds = Aabb::EMPTY;
        let mut inst_bounds = Aabb::EMPTY;
        let mut inst_entries = Vec::with_capacity(meta.instances.len());
        let mut ranges = Vec::with_capacity(features.len());
        let mut logical_vertices = 0usize;
        for (id, feature) in features {
            match feature {
                Feature::Surface(m, verts, idxs) => {
                    let mat = self.materials.get(&m.material).ok_or("unknown material")?;
                    if idxs.is_empty() || idxs.len() % 3 != 0 ||
                        idxs.iter().any(|&i| i as usize >= m.vertex_count) {
                        return Err("invalid triangle indices".into());
                    }
                    let start = mesh_positions.len() as u32;
                    for face in idxs.chunks_exact(3) {
                        let point = |k: usize| {
                            let base = face[k] as usize * 3;
                            Vec3::new(verts[base], verts[base + 1], verts[base + 2])
                        };
                        push_gpu_triangle(
                            &mut mesh_positions, &mut mesh_attrs, &mut mesh_bounds,
                            [point(0), point(1), point(2)], mat,
                        )?;
                    }
                    let end = mesh_positions.len() as u32;
                    if end == start { return Err("degenerate mesh".into()); }
                    logical_vertices = logical_vertices.checked_add((end - start) as usize)
                        .filter(|&n| n <= MAX_VERTICES)
                        .ok_or("invalid or oversized geometry")?;
                    ranges.push((id.clone(), start..end));
                }
                Feature::Item(i) => {
                    let state = InstanceState::feature(i, self.seed)?;
                    state.validate()?;
                    let &model_idx = models.by_name.get(state.model).ok_or("unknown model")?;
                    let info = &models.models[model_idx as usize];
                    logical_vertices = logical_vertices.checked_add(info.vertex_count)
                        .filter(|&n| n <= MAX_VERTICES)
                        .ok_or("invalid or oversized geometry")?;
                    inst_bounds.merge(info.bounds.transformed_instance(state.at.into(), state.yaw, state.scale.into()));
                    inst_entries.push((model_idx, GpuInstance::new(state.at, state.yaw, state.scale, state.tint, false)));
                    ranges.push((id.clone(), 0..0));
                }
            }
        }
        let mut instances = Vec::new();
        let mut inst_groups = Vec::new();
        pack_instance_groups(inst_entries, &mut instances, &mut inst_groups);
        Ok(GpuTileGeometry {
            mesh_positions, mesh_attrs, mesh_bounds,
            instances, inst_groups, inst_bounds,
            features: ranges, logical_vertices,
        })
    }

    pub fn validate_and_collect_actors(
        &self,
        frame: &Frame,
        dynamics: Option<&FrameDynamics>,
        models: &GpuModelLibrary,
        scratch: &mut Vec<(u32, GpuInstance)>,
        out: &mut Vec<GpuInstance>,
        groups: &mut Vec<(u32, Range<u32>)>,
    ) -> Result<()> {
        if !frame.seconds.is_finite() || frame.seconds < 0. {
            return Err("invalid time".into());
        }
        let mut ids: Vec<&str> = Vec::with_capacity(frame.actors.len());
        for actor in &frame.actors {
            if actor.id.is_empty() { return Err("invalid actor ID".into()); }
            ids.push(actor.id.as_str());
        }
        ids.sort_unstable();
        for pair in ids.windows(2) {
            if pair[0] == pair[1] { return Err("invalid actor ID".into()); }
        }
        if let Some(data) = dynamics {
            if data.version != 1 { return Err("unsupported dynamics version".into()); }
            if let Some(e) = &data.environment {
                use std::f32::consts::FRAC_PI_2;
                if !(0.0..=TAU).contains(&e.sun_azimuth)
                    || !(-FRAC_PI_2..=FRAC_PI_2).contains(&e.sun_elevation)
                    || ![e.daylight, e.night, e.wetness, e.rain, e.snow].iter()
                        .all(|v| (0.0..=1.0).contains(v)) {
                    return Err("invalid frame environment".into());
                }
            }
            for (id, value) in &data.signals {
                if ids.binary_search(&id.as_str()).is_err() {
                    return Err("unknown signal actor".into());
                }
                if !(-1..=2).contains(&value.indicator) {
                    return Err("invalid indicator".into());
                }
            }
        }
        scratch.clear();
        scratch.reserve(frame.actors.len());
        for actor in &frame.actors {
            let state = InstanceState::from(actor);
            state.validate()?;
            let &model_idx = models.by_name.get(state.model).ok_or("unknown model")?;
            scratch.push((model_idx, GpuInstance::new(state.at, state.yaw, state.scale, state.tint, true)));
        }
        pack_instance_groups(std::mem::take(scratch), out, groups);
        Ok(())
    }

    fn append(&self, out: &mut Vec<Vertex>, state: InstanceState<'_>) -> Result<()> {
        state.validate()?;
        let InstanceState { model, at, yaw, scale, tint } = state;
        let world = Mat4::from_translation(at.into()) * Mat4::from_rotation_z(yaw)
            * Mat4::from_scale(scale.into());
        for part in self.models.get(model).ok_or("unknown model")? {
            let p = &part.spec;
            let triangles = part.triangles.get_or_init(|| unit_triangles(p));
            let material = &self.materials[&p.material];
            for j in 0..p.repeat {
                let angle = p.yaw + TAU * j as f32 / p.repeat as f32;
                // Preserve generator 1 multiplication order and world-space normals.
                let transform = world * Mat4::from_rotation_z(angle) * Mat4::from_translation(p.center.into())
                    * Mat4::from_rotation_y(p.tilt) * Mat4::from_scale(p.size.into());
                for &face in triangles {
                    let points = face.map(|v| transform.transform_point3(v));
                    triangle(out, points, material, tint.into())?;
                }
            }
        }
        Ok(())
    }
}

fn unit_triangles(p: &Part) -> Vec<[Vec3; 3]> {
    let mut triangles = Vec::new();
    let sides = if matches!(p.shape, Shape::Box) { 4 } else { 8 };
    let rows = if matches!(p.shape, Shape::Crown) { 4 } else { 1 };
    let point = |i: usize, j: usize| {
        let angle = TAU * (i % sides) as f32 / sides as f32;
        let (s,c) = angle.sin_cos();
        let h = j as f32 / rows as f32;
        match p.shape {
            Shape::Box => Vec3::new([1.,-1.,-1.,1.][i%4], [1.,1.,-1.,-1.][i%4], 2.*h-1.) * 0.5,
            Shape::Frustum => {
                let r = 0.5 * (1. + (p.taper-1.)*h);
                Vec3::new(c*r,s*r,h-0.5)
            }
            Shape::Crown => {
                if j == 0 || j == rows { return Vec3::Z * (h-0.5); }
                let (z,r) = (PI*(h-0.5)).sin_cos();
                Vec3::new(c*r,s*r,z) * 0.5
            }
        }
    };
    for i in 0..sides {
        for j in 0..rows {
            let (a,b,c,d) = (point(i,j),point(i+1,j),point(i+1,j+1),point(i,j+1));
            triangles.push([a,b,c]);
            triangles.push([a,c,d]);
        }
        if rows == 1 {
            triangles.push([Vec3::NEG_Z * 0.5, point(i+1,0), point(i,0)]);
            triangles.push([Vec3::Z * 0.5, point(i,1), point(i+1,1)]);
        }
    }
    triangles
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(vertices: &[Vertex]) -> &[u8] {
        bytemuck::cast_slice(vertices)
    }

    #[test]
    fn a_tile_and_moving_actors_share_the_same_model_without_sharing_pose() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        scene.tiles[0].meshes.clear();
        scene.tiles[0].instances[1].scale = [0.75, 0.5, 1.25];
        scene.tiles[0].instances[1].yaw = 0.3;
        let (library, tiles) = Library::build(scene).unwrap();
        let parts = &library.models["tower"];
        assert!(parts.iter().all(|p| p.triangles.get().is_none()));
        let TileGeometry { vertices: still, features } = library.tile(&tiles[0]).unwrap();
        let shared = parts[0].triangles.get().unwrap().as_ptr();
        assert_eq!(parts[0].triangles.get().unwrap().len(), 32);
        assert_eq!(parts[1].triangles.get().unwrap().len(), 64);
        let mut frame: Frame = serde_json::from_str(include_str!("../fixtures/frame.json")).unwrap();
        frame.actors = tiles[0].instances.iter().rev().map(|i| Actor {
            id: i.id.clone(), model: i.model.clone(), at: i.at, yaw: i.yaw,
            scale: i.scale, tint: [1.; 3],
        }).collect();
        let mut moving = Vec::new();
        library.actors(&frame, None, &mut moving).unwrap();
        assert_eq!(bytes(&still), bytes(&moving));

        frame.actors[0].at[0] += 2.;
        frame.actors[0].tint = [0.5, 0.8, 1.];
        library.actors(&frame, None, &mut moving).unwrap();
        assert_eq!(features.len(), 2);
        assert_eq!(moving.len(), still.len());
        for (id, range) in features {
            let span = range.start as usize..range.end as usize;
            assert!(!span.is_empty());
            if id == frame.actors[0].id {
                assert_ne!(moving[span.start].position, still[span.start].position);
                assert_ne!(moving[span.start].color, still[span.start].color);
            } else {
                assert_eq!(bytes(&moving[span.clone()]), bytes(&still[span]));
            }
        }
        assert_eq!(parts[0].triangles.get().unwrap().as_ptr(), shared);
        assert_eq!(bytes(&library.tile(&tiles[0]).unwrap().vertices), bytes(&still));
    }

    #[test]
    fn repeated_parts_keep_the_original_transform_order_and_normals() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let part = Part {
            shape: Shape::Box, material: "clay".into(), center: [0.7, 0., 0.2],
            size: [1., 0.3, 0.5], tilt: 0.25, yaw: 0.5, repeat: 2, taper: 1.,
        };
        scene.models.get_mut("tower").unwrap().parts = vec![part.clone()];
        let (library, _) = Library::build(scene).unwrap();
        let mut frame: Frame = serde_json::from_str(include_str!("../fixtures/frame.json")).unwrap();
        let actor = Actor {
            id: "pair".into(), model: "tower".into(), at: [3., 1., 0.],
            yaw: 0.4, scale: [2., 4., 1.], tint: [0.5, 1., 0.25],
        };
        frame.actors.push(actor.clone());
        let mut vertices = Vec::new();
        library.actors(&frame, None, &mut vertices).unwrap();
        // Four sides, each with two wall triangles and two cap triangles.
        assert_eq!(vertices.len(), 2 * 48);
        let world = Mat4::from_translation(actor.at.into()) * Mat4::from_rotation_z(actor.yaw)
            * Mat4::from_scale(actor.scale.into());
        for (copy, angle) in [part.yaw, part.yaw + PI].into_iter().enumerate() {
            let transform = world * Mat4::from_rotation_z(angle) * Mat4::from_translation(part.center.into())
                * Mat4::from_rotation_y(part.tilt) * Mat4::from_scale(part.size.into());
            let [a, b, c] = [
                Vec3::new(0.5, 0.5, -0.5), Vec3::new(-0.5, 0.5, -0.5), Vec3::new(-0.5, 0.5, 0.5),
            ].map(|p| transform.transform_point3(p));
            let normal = (b-a).cross(c-a).try_normalize().unwrap();
            for (i, point) in [a, b, c].into_iter().enumerate() {
                let v = vertices[copy * 48 + i];
                assert_eq!(v.position, point.to_array());
                assert_eq!(v.normal, normal.to_array());
                assert_eq!(v.color, [0.46, 0.31, 0.03]);
                assert_eq!(v.surface, [0.65, 0.]);
            }
        }
    }

    #[test]
    fn actor_order_depends_only_on_unique_source_ids() {
        let scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let (library, _) = Library::build(scene).unwrap();
        let mut frame: Frame = serde_json::from_str(include_str!("../fixtures/frame.json")).unwrap();
        let a = Actor {
            id: "a".into(), model: "tower".into(), at: [5., 0., 0.], yaw: 0.,
            scale: [1.; 3], tint: [1.; 3],
        };
        let b = Actor { id: "b".into(), at: [4., 1., 0.], ..a.clone() };
        frame.actors = vec![b.clone(), a.clone()];
        let mut first = Vec::new();
        let mut second = Vec::new();
        library.actors(&frame, None, &mut first).unwrap();
        frame.actors.reverse();
        library.actors(&frame, None, &mut second).unwrap();
        let mut expected = Vec::new();
        for actor in [a.clone(), b] {
            let mut single = Vec::new();
            frame.actors = vec![actor];
            library.actors(&frame, None, &mut single).unwrap();
            assert!(!single.is_empty());
            expected.extend(single);
        }
        for actual in [first, second] {
            assert_eq!(bytes(&actual), bytes(&expected));
        }
        frame.actors = vec![a.clone(), a];
        assert_eq!(library.actors(&frame, None, &mut expected).unwrap_err(), "invalid actor ID");
        frame.actors[0].id.clear();
        assert_eq!(library.actors(&frame, None, &mut expected).unwrap_err(), "invalid actor ID");
    }

    #[test]
    fn rejects_bad_indices_and_empty_surfaces() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        scene.tiles[0].meshes[0].indices = vec![0,1,99];
        assert_eq!(bake(scene.clone()).err().as_deref(), Some("invalid triangle indices"));
        scene.tiles[0].meshes[0].indices = vec![0,0,0];
        assert_eq!(bake(scene).err().as_deref(), Some("degenerate mesh"));
    }

    #[test]
    fn shade_attr_packs_linear_color_and_normal() {
        let attr = ShadeAttr::new(Vec3::Z, [0.5, 1.0, 0.0], 0.5, 1.0);
        assert_eq!(attr.normal_metal, [0, 0, 32767, 32767]);
        assert_eq!(attr.color_rough[1], 65535);
        assert_eq!(attr.color_rough[2], 0);
        let expected_r = (0.5f32.powf(2.2) * 65535.0).round() as u16;
        assert_eq!(attr.color_rough[0], expected_r);
        assert_eq!(attr.color_rough[3], 32768);
    }

    #[test]
    fn transformed_aabb_bounds_rotated_scaled_instance() {
        let mut box_bounds = Aabb::EMPTY;
        box_bounds.expand(Vec3::new(-1.0, -0.5, 0.0));
        box_bounds.expand(Vec3::new(1.0, 0.5, 2.0));
        let world = box_bounds.transformed_instance(Vec3::new(10.0, 20.0, 3.0), std::f32::consts::FRAC_PI_2, Vec3::new(2.0, 4.0, 1.0));
        assert!((world.min.x - 8.0).abs() < 1e-4);
        assert!((world.max.x - 12.0).abs() < 1e-4);
        assert!((world.min.y - 18.0).abs() < 1e-4);
        assert!((world.max.y - 22.0).abs() < 1e-4);
        assert!((world.min.z - 3.0).abs() < 1e-4);
        assert!((world.max.z - 5.0).abs() < 1e-4);
        assert!(Aabb::EMPTY.transformed_instance(Vec3::ZERO, 0.0, Vec3::ONE).is_empty());
    }
}
