use super::*;
use crate::lighting::{channel, modes};
use glam::{Mat3, Quat};
use std::sync::Arc;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Pose {
    at: Point,
    scale: Point,
    rotation: [f32; 4],
    tint: [u16; 3],
    flags: u16,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Foot {
    at: Point,
    half: [f32; 2],
    radius: f32,
    turn: [f32; 2],
    strength: f32,
}

impl Foot {
    pub(super) fn of_wall(corners: [Point; 3], away: [[f32; 4]; 3]) -> Option<Self> {
        let i = (0..3).find(|&i| away[i][0] <= 0. && away[(i + 1) % 3][0] <= 0.)?;
        let [a, b, c] = [0, 1, 2].map(|j| Vec3::from(corners[(i + j) % 3]));
        let along = (b - a).truncate();
        let long = along.length();
        let steep = (b - a).cross(c - a).try_normalize()?.z.abs() < 0.3;
        if !steep || long < 0.2 { return None; }
        let (x, y) = (along.x / long, along.y / long);
        let middle = 0.5 * (a + b) - WALL * Vec3::new(y, -x, 0.);
        Some(Self {
            at: [middle.x, middle.y, middle.z - 0.5 * (away[i][0] + away[(i + 1) % 3][0])],
            half: [0.5 * long, WALL], radius: 0., turn: [x, y], strength: WALL_STRENGTH,
        })
    }

    fn placed(&self, state: &InstanceState) -> Self {
        let (s, c) = state.yaw.sin_cos();
        let [x, y] = [self.at[0] * state.scale[0], self.at[1] * state.scale[1]];
        let [a, b] = self.turn;
        let wide = 0.5 * (state.scale[0] + state.scale[1]);
        Self {
            at: [state.at[0] + x * c - y * s, state.at[1] + x * s + y * c, state.at[2]],
            half: self.half.map(|v| v * wide), radius: self.radius * wide,
            turn: [a * c - b * s, a * s + b * c], strength: self.strength,
        }
    }
}

const WALL: f32 = 0.5;
const WALL_STRENGTH: f32 = 0.85;

const FOOT: f32 = 0.2;
const LOW: f32 = 0.5;
const SWARD: f32 = 0.2;
const FEET: usize = 8;

fn feet(lib: &Library, name: &str) -> Vec<Foot> {
    let mut feet = Vec::<Foot>::new();
    let (mut leaves, mut sward) = (Bounds::EMPTY, Bounds::EMPTY);
    let _ = lib.visit_parts(name, Mat4::IDENTITY, true, |p, transform, triangles, _| {
        let faces = triangles.iter().map(|t| t.map(|v| transform.transform_point3(v)));
        if matches!(p.shape, Shape::Blade) {
            for v in triangles.iter().flatten().filter(|v| v.z == 0.) {
                let v = transform.transform_point3(*v);
                sward.include(Bounds { min: v, max: v });
            }
            return Ok(());
        }
        if matches!(p.shape, Shape::Card) {
            let crown = lib.effects.surfaces.get(&p.material).and_then(|s| (s >> 3).checked_sub(crate::cards::FIRST))
                .and_then(|i| lib.effects.cards.get(usize::from(i))).is_some_and(crate::cards::Style::has_crown);
            let points: Vec<_> = faces.flatten().collect();
            if crown && points.iter().any(|v| v.z < LOW) {
                for v in points { leaves.include(Bounds { min: v, max: v }); }
            }
            return Ok(());
        }
        let y = transform.transform_vector3(Vec3::Y).normalize_or_zero();
        let turn = [y.y, -y.x];
        let mut section = Bounds::EMPTY;
        for [a, b, c] in faces {
            for (p, q) in [(a, b), (b, c), (c, a)] {
                if (p.z > FOOT) == (q.z > FOOT) { continue; }
                let v = p + (q - p) * ((FOOT - p.z) / (q.z - p.z));
                let v = Vec3::new(v.x * turn[0] + v.y * turn[1], v.y * turn[0] - v.x * turn[1], 0.);
                section.include(Bounds { min: v, max: v });
            }
        }
        if section.min.x > section.max.x { return Ok(()); }
        let (middle, half) = (0.5 * (section.min + section.max), 0.5 * (section.max - section.min));
        let round = !matches!(p.shape, Shape::Box | Shape::TaperedBox) && half.x < 1.3 * half.y && half.y < 1.3 * half.x;
        feet.push(Foot {
            at: [middle.x * turn[0] - middle.y * turn[1], middle.x * turn[1] + middle.y * turn[0], 0.],
            half: if round { [0.; 2] } else { [half.x, half.y] },
            radius: if round { 0.5 * (half.x + half.y) } else { 0. },
            turn, strength: 1.,
        });
        Ok(())
    });
    feet.sort_by(|a, b| (b.half[0].max(b.half[1]) + b.radius).total_cmp(&(a.half[0].max(a.half[1]) + a.radius)));
    feet.truncate(FEET);
    if leaves.min.x <= leaves.max.x {
        let (middle, half) = (0.5 * (leaves.min + leaves.max), 0.5 * (leaves.max - leaves.min));
        feet.push(Foot { at: [middle.x, middle.y, 0.], half: [0.; 2], radius: 0.35 * (half.x + half.y), turn: [1., 0.], strength: 0.45 });
    }
    if sward.min.x <= sward.max.x {
        let (middle, half) = (0.5 * (sward.min + sward.max), 0.5 * (sward.max - sward.min));
        feet.push(Foot { at: [middle.x, middle.y, 0.], half: [0.; 2], radius: 0.35 * (half.x + half.y), turn: [1., 0.], strength: SWARD });
    }
    feet
}

pub(super) struct Prototype {
    feet: Vec<Foot>,
    pub(super) range: Range<u32>,
    pub(super) input_corners: usize,
    bounds: Bounds,
    min_height: f32,
    window: Option<usize>,
    lamps: Vec<(Vec3, Emitter)>,
    levels: Arc<[Level]>,
}

#[derive(Clone, Debug)]
struct Level {
    from: f32,
    range: Range<u32>,
    cards: Range<u32>,
    reach: Option<f32>,
}

const SHARED_BYTES: u64 = 8 << 20;
const SCALE_LIMIT: f32 = 64.;
const EXTENT_LIMIT: f32 = 1e8;

#[derive(Default)]
pub(crate) struct Models {
    shared: BTreeMap<String, Prototype>,
    pub(super) skipped: BTreeMap<String, GeometryProblem>,
}

impl Models {
    pub fn build(lib: &Library) -> (Self, Vec<GpuVertex>) {
        let mut models = Self::default();
        let mut vertices = Vec::<GpuVertex>::new();
        let mut used_bytes = 0;
        for (name, parts) in &lib.models {
            let glazing = lib.glazing(name);
            if glazing.is_some_and(|g| g.only || !g.problems.is_empty()) { continue; }
            let window = parts.iter().position(|p| lib.effects.surfaces.get(&p.spec.material).is_some_and(|s| s & CUTOUT == 128));
            if let Some(part) = window.filter(|_| !lib.has_stand_in(name)) {
                models.skipped.insert(name.clone(), GeometryProblem::WindowWithoutStandIn { part });
                continue;
            }
            let corners = lib.corners(name);
            let opaque = corners.saturating_sub(glazing.map_or(0, |g| g.corners));
            let needed_bytes = (opaque as u64).saturating_mul(size_of::<GpuVertex>() as u64);
            if needed_bytes > SHARED_BYTES - used_bytes {
                models.skipped.insert(name.clone(), GeometryProblem::SharedModelBudget {
                    needed_bytes, used_bytes, total_bytes: SHARED_BYTES,
                });
                continue;
            }
            used_bytes += needed_bytes;
            let start = vertices.len();
            let mut cards = Vec::new();
            let mut lamps = Vec::new();
            let mut min_height = f32::INFINITY;
            let mut triangle = 0;
            let reach = lib.reach.get(name).copied();
            let result = lib.visit_parts(name, Mat4::IDENTITY, true, |p, transform, triangles, outward| {
                let (mut effect, emitter) = lib.effect(&p.material, None, 0.);
                let mut code = u8::from(p.fixed_color);
                if let Some(e) = emitter {
                    code |= channel(e.trigger) << 1;
                    for (i, value) in e.radiance.into_iter().enumerate() {
                        let full = value * (255. / 8.);
                        effect[i] = full.round() as u8;
                        let dim = (full * 0.25).round() as u8;
                        code |= (dim - effect[i] / 4) << (4 + i);
                    }
                }
                let begin = vertices.len();
                let (mat, bark) = (&lib.materials[&p.material], lib.is_bark(&p.material));
                code |= u8::from(bark) << 7;
                for (index, &face) in triangles.iter().enumerate() {
                    triangle += 1;
                    if face[0] == face[1] || face[0] == face[2] || face[1] == face[2] { continue; }
                    let face = Face { part: p, transform, corners: face, index, outward, bark, variant: lib.variant(&p.material), reach: reach.unwrap_or_default() };
                    let [a, b, c] = face.points();
                    let longest = a.distance(b).max(b.distance(c)).max(c.distance(a));
                    let height = (b-a).cross(c-a).length() / longest;
                    if !height.is_finite() || height == 0. { return Err("degenerate model".into()); }
                    if reach.is_none() { min_height = min_height.min(height); }
                    face.add(&mut vertices, mat, Vec3::ONE, effect)?;
                }
                if let Some(&fraction) = lib.effects.sky_visibility.get(&p.material) {
                    for v in &mut vertices[begin..] { v.sky(mat.roughness, fraction, Some(p.fixed_color)); }
                } else {
                    for v in &mut vertices[begin..] { v.color[3] = code; }
                }
                let solid = vertices.len() > begin;
                if vertices.last().is_some_and(|v| v.effect[3] & CUTOUT == CUTOUT) { cards.extend(vertices.drain(begin..)); }
                if let Some(e) = emitter {
                    if e.reach > 0. && e.radiance != [0.; 3] && solid {
                        lamps.push((transform.transform_point3(Vec3::ZERO), e.clone()));
                    }
                }
                Ok(())
            });
            let first = vertices.len() as u32;
            vertices.append(&mut cards);
            if result.is_err() || vertices.len() == start {
                vertices.truncate(start);
                models.skipped.insert(name.clone(), GeometryProblem::DegenerateModel { triangle });
                continue;
            }
            crown(&mut vertices[start..], &lib.card_styles());
            models.shared.insert(name.clone(), Prototype {
                feet: feet(lib, name),
                bounds: Bounds::new(&vertices[start..]),
                range: start as u32..vertices.len() as u32,
                input_corners: corners,
                min_height,
                window,
                lamps,
                levels: [Level {
                    from: 0., range: start as u32..first, cards: first..vertices.len() as u32,
                    reach,
                }].into(),
            });
        }
        models.link(lib);
        (models, vertices)
    }

    fn link(&mut self, lib: &Library) {
        let linked: Vec<_> = self.shared.keys().filter(|name| lib.distant.contains_key(*name)).map(|name| {
            let mut levels = self.shared[name].levels.to_vec();
            let mut bounds = self.shared[name].bounds;
            let mut next = lib.distant.get(name);
            while let Some((model, from)) = next {
                let Some(other) = self.shared.get(model) else { break };
                levels.push(Level { from: *from, ..other.levels[0].clone() });
                bounds.include(other.bounds);
                next = lib.distant.get(model);
            }
            (name.clone(), levels, bounds)
        }).collect();
        for (name, levels, bounds) in linked {
            if let Some(model) = self.shared.get_mut(&name) { (model.levels, model.bounds) = (levels.into(), bounds); }
        }
    }

    pub fn any_blades(&self) -> bool { self.shared.values().any(|m| m.levels.iter().any(|l| l.reach.is_some())) }

    pub fn any_cutout(&self) -> bool { self.shared.values().any(|m| m.levels.iter().any(|l| !l.cards.is_empty())) }

    pub fn parts(&self, name: &str) -> Option<[Range<u32>; 2]> { self.shared.get(name).map(|m| [m.levels[0].range.clone(), m.levels[0].cards.clone()]) }

    pub fn stand(&self, name: &str, at: Point, yaw: f32, scale: Point, feet: &mut Vec<Foot>) {
        let Some(model) = self.shared.get(name) else { return };
        let state = InstanceState { model: name, at, yaw, tilt: None, scale, tint: [1.; 3] };
        feet.extend(model.feet.iter().map(|f| f.placed(&state)));
    }

    pub(super) fn for_pose(&self, state: &InstanceState) -> std::result::Result<&Prototype, GeometryProblem> {
        self.check_pose(state, |_| {})
    }

    pub(super) fn check_pose(&self, state: &InstanceState, mut report: impl FnMut(GeometryProblem))
        -> std::result::Result<&Prototype, GeometryProblem> {
        let model = self.shared.get(state.model);
        let mut result = model.ok_or_else(|| self.skipped.get(state.model).copied().unwrap_or(GeometryProblem::UnknownModel));
        if let Err(why) = result {
            report(why);
            if why == GeometryProblem::UnknownModel { return result; }
        }
        let mut refuse = |why| {
            if result.is_ok() { result = Err(why); }
            report(why);
        };
        if let (Some(part), Some(tilt)) = (model.and_then(|m| m.window), state.tilt) {
            if tilt != [0.; 2] { refuse(GeometryProblem::TiltedWindow { part, tilt }); }
        }
        let scale = Vec3::from(state.scale);
        let (small, large) = (scale.min_element(), scale.max_element());
        if large > small * SCALE_LIMIT {
            refuse(GeometryProblem::ScaleRatio { ratio: f64::from(large) / f64::from(small), limit: SCALE_LIMIT });
        }
        let Some(model) = model else { return result };
        let b = model.bounds;
        let radius = b.min.abs().max(b.max.abs()).max_element();
        let extent = radius * large;
        if extent >= EXTENT_LIMIT {
            refuse(GeometryProblem::ModelExtent {
                extent: if extent.is_finite() { f64::from(extent) } else { f64::from(radius) * f64::from(large) },
                limit: EXTENT_LIMIT,
            });
            if !extent.is_finite() { return result; }
        }
        let at = Vec3::from(state.at);
        let max_coordinate = at.abs().max_element();
        let required_height = (8. * f32::EPSILON * (max_coordinate + extent)).max(1e-8);
        let thinnest_height = model.min_height * small;
        if thinnest_height <= required_height && required_height.is_finite() {
            refuse(GeometryProblem::TrianglePrecision {
                thinnest_height, required_height, distance: at.as_dvec3().length(), max_coordinate, extent,
            });
        }
        result
    }
}

fn crown(vertices: &mut [GpuVertex], styles: &[crate::cards::Style]) {
    let leafy = |v: &GpuVertex| (v.effect[3] >> 3).checked_sub(crate::cards::FIRST)
        .and_then(|i| styles.get(usize::from(i))).is_some_and(crate::cards::Style::has_crown);
    let mut bounds = Bounds::EMPTY;
    for v in vertices.iter().filter(|v| leafy(v)) { bounds.include(Bounds { min: v.position.into(), max: v.position.into() }); }
    if bounds.min.x > bounds.max.x { return; }
    let wide = bounds.min.abs().max(bounds.max.abs());
    let size = [0.5 * (bounds.min.z + bounds.max.z), wide.x.max(wide.y), 0.5 * (bounds.max.z - bounds.min.z)];
    let size = size.map(|v| ((v.max(0.) / 64.).sqrt() * 255.).round().clamp(1., 255.) as u8);
    for v in vertices.iter_mut().filter(|v| leafy(v)) { v.effect[..3].copy_from_slice(&size); }
}

struct Batch {
    logical: Range<u32>,
    model: Range<u32>,
    first_pose: u32,
    preceding: u32,
    bounds: Bounds,
    diameter_squared: f32,
    first_group: u32,
    levels: Arc<[Level]>,
}

const PLANTS_PER_GROUP: u32 = 24;

impl Batch {
    // The nearest corner of a long stand can be beside the camera even
    // when most of the trees are far away. Use conservative distances
    // for small runs, then coalesce adjacent runs with the same model.
    fn foliage(&self, groups: &[Bounds], range: Range<u32>, eye: Vec3, focal: f32, away: f32) -> Option<(usize, u32)> {
        if away * away > self.diameter_squared * focal * focal { return None; }
        let scale = (600. / focal).max(1.);
        let level = |distance: f32| self.levels.partition_point(|l| l.from <= distance * scale).saturating_sub(1);
        let first = level(away);
        if first + 1 == self.levels.len() { return Some((first, range.end)); }
        let mut selected = None;
        let mut end = range.start;
        while end < range.end {
            let offset = (end - self.first_pose) / PLANTS_PER_GROUP;
            let group = &groups[(self.first_group + offset) as usize];
            let index = level(eye.distance(eye.clamp(group.min, group.max)));
            if *selected.get_or_insert(index) != index { break; }
            end = range.end.min(self.first_pose + (offset + 1) * PLANTS_PER_GROUP);
        }
        selected.map(|index| (index, end))
    }
}

#[derive(Default)]
pub(crate) struct Instances {
    pub glass: Option<Box<glass::Windows>>,
    pub poses: Vec<Pose>,
    batches: Vec<Batch>,
    // Poses move to the upload job. Only these small bounds remain on the CPU.
    plant_groups: Vec<Bounds>,
    pub corners: usize,
    pub bounds: Bounds,
    pub feet: Vec<Foot>,
    pub stretches: Vec<(u32, bool)>,
}

impl Default for Bounds {
    fn default() -> Self { Self::EMPTY }
}

#[derive(Debug, PartialEq)]
pub(crate) enum Draw {
    Mesh(Range<u32>),
    Ground(Range<u32>),
    Model(Range<u32>, Range<u32>),
    Wood(Range<u32>, Range<u32>),
    Cutout(Range<u32>, Range<u32>),
    Blades(Range<u32>, Range<u32>),
}

const PATCH: f32 = 14.;

impl Instances {
    pub(crate) fn glass_corners(&self) -> usize { self.glass.as_ref().map_or(0, |g| g.corners) }

    pub(super) fn stand(&mut self, model: &Prototype, state: &InstanceState) {
        self.feet.extend(model.feet.iter().map(|f| f.placed(state)));
    }

    pub(super) fn clear(&mut self) {
        self.poses.clear();
        self.batches.clear();
        self.plant_groups.clear();
        self.stretches.clear();
        self.corners = 0;
        self.bounds = Bounds::EMPTY;
    }

    pub(super) fn push(&mut self, model: &Prototype, state: &InstanceState, mesh: usize, limit: usize,
                       signals: Option<&Signals>, seconds: f32, lights: Option<&mut Vec<Light>>) -> Result<Bounds> {
        state.validate()?;
        let start = mesh + self.corners;
        let end = start + model.range.len();
        if end > limit { return Err(GEOMETRY_LIMIT.into()); }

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
        let extent = (b.max - b.min) * Vec3::from(state.scale);
        let fixture = !model.lamps.is_empty() && extent.x.min(extent.y) < 1.;
        let flags = modes(signals, seconds) | (u16::from(fixture) << 15);
        self.poses.push(Pose { at: state.at, scale: state.scale, rotation: rotation.to_array(),
            tint: state.tint.map(|c| (c * 65535.).round() as u16), flags });
        if !self.batches.last().is_some_and(|last|
            last.logical.end == start as u32 && last.model == model.range && (model.levels[0].reach.is_none() || {
                let mut both = last.bounds;
                both.include(bounds);
                (both.max - both.min).max_element() < PATCH
            })) {
            self.batches.push(Batch { logical: start as u32..start as u32, model: model.range.clone(),
                first_pose: index, preceding: self.corners as u32, bounds: Bounds::EMPTY, diameter_squared: 0.,
                first_group: self.plant_groups.len() as u32, levels: model.levels.clone() });
        }
        let batch = self.batches.last_mut().unwrap();
        batch.logical.end = end as u32;
        batch.bounds.include(bounds);
        if !batch.levels[0].cards.is_empty() {
            batch.diameter_squared = batch.diameter_squared.max(extent.length_squared());
            if batch.levels.len() > 1 {
                if (index - batch.first_pose) % PLANTS_PER_GROUP == 0 {
                    self.plant_groups.push(bounds);
                } else {
                    self.plant_groups.last_mut().unwrap().include(bounds);
                }
            }
        }
        self.corners += model.range.len();
        Ok(bounds)
    }

    pub fn draws<'a>(&'a self, range: Range<u32>, visible: impl Fn(&Bounds) -> bool + 'a,
                     near: impl Fn(&Bounds) -> bool + 'a, eye: Option<Vec3>, cover: f32)
        -> impl Iterator<Item = (Draw, bool)> + 'a {
        self.draws_at(range, visible, near, eye, cover, None)
    }

    pub fn draws_at<'a>(&'a self, range: Range<u32>, visible: impl Fn(&Bounds) -> bool + 'a,
                        near: impl Fn(&Bounds) -> bool + 'a, eye: Option<Vec3>, cover: f32, compact_focal: Option<f32>)
        -> impl Iterator<Item = (Draw, bool)> + 'a {
        let mut at = range.start;
        let mut i = self.batches.partition_point(|b| b.logical.end <= at);
        let mut leaves = None;
        std::iter::from_fn(move || {
            if leaves.is_some() { return leaves.take(); }
            while at < range.end {
                let Some(batch) = self.batches.get(i) else {
                    let offset = self.corners as u32;
                    let mesh = at - offset..range.end - offset;
                    at = range.end;
                    return Some((Draw::Mesh(mesh), false));
                };
                if at < batch.logical.start {
                    let start = at;
                    at = range.end.min(batch.logical.start);
                    return Some((Draw::Mesh(start - batch.preceding..at - batch.preceding), false));
                }
                let pose = |v: u32| batch.first_pose + (v - batch.logical.start).div_ceil(batch.model.len() as u32);
                let start = pose(at);
                at = range.end.min(batch.logical.end);
                i += 1;
                let mut end = pose(at);
                if start < end && visible(&batch.bounds) {
                    let away = eye.map_or(0., |e| e.distance(e.clamp(batch.bounds.min, batch.bounds.max)));
                    let foliage = eye.zip(compact_focal).filter(|_| !batch.levels[0].cards.is_empty());
                    let level = if let Some((eye, focal)) = foliage {
                        let Some((level, stop)) = batch.foliage(&self.plant_groups, start..end, eye, focal, away) else { continue };
                        if stop < end {
                            end = stop;
                            at = batch.logical.start + (stop - batch.first_pose) * batch.model.len() as u32;
                            i -= 1;
                        }
                        &batch.levels[level]
                    } else {
                        batch.levels.iter().rfind(|l| l.from <= away).unwrap_or(&batch.levels[0])
                    };
                    let near = near(&batch.bounds);
                    if let Some(reach) = level.reach {
                        if away >= reach * cover { continue; }
                        return Some((Draw::Blades(level.range.clone(), start..end), near));
                    }
                    if level.cards.is_empty() { return Some((Draw::Model(level.range.clone(), start..end), near)); }
                    let cards = (Draw::Cutout(level.cards.clone(), start..end), near);
                    if level.range.is_empty() { return Some(cards); }
                    leaves = Some(cards);
                    return Some((Draw::Wood(level.range.clone(), start..end), near));
                }
            }
            None
        }).flat_map(|(draw, near)| {
            let mesh = if let Draw::Mesh(range) = &draw { Some(range.clone()) } else { None };
            let other = mesh.is_none().then_some((draw, near));
            mesh.into_iter().flat_map(|range| self.stretch(range)).map(|draw| (draw, false)).chain(other)
        })
    }

    fn stretch(&self, range: Range<u32>) -> impl Iterator<Item = Draw> + '_ {
        let mut at = range.start;
        let mut i = self.stretches.partition_point(|(end, _)| *end <= at);
        std::iter::from_fn(move || {
            if at >= range.end { return None; }
            let (end, walls) = self.stretches.get(i).copied().unwrap_or((u32::MAX, true));
            i += 1;
            let part = at..range.end.min(end);
            at = part.end;
            Some(if walls { Draw::Mesh(part) } else { Draw::Ground(part) })
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Need { Walls, Land, Neither }

#[derive(Default)]
pub(super) struct Stretches(Vec<(u32, Need)>);

impl Stretches {
    pub fn push(&mut self, end: usize, need: Need) {
        match self.0.last_mut() {
            Some(last) if last.1 == need => last.0 = end as u32,
            _ => self.0.push((end as u32, need)),
        }
    }

    pub fn dense_facades(self) -> Vec<(u32, bool)> {
        if self.0.iter().any(|&(_, need)| need == Need::Land) || !self.0.iter().any(|&(_, need)| need == Need::Walls) {
            return self.finish();
        }
        vec![(self.0.last().unwrap().0, true)]
    }

    pub fn finish(self) -> Vec<(u32, bool)> {
        let mut out = Vec::<(u32, bool)>::new();
        let mut from = 0;
        for (end, need) in self.0 {
            let walls = match (need, out.last()) {
                (Need::Walls, _) => true,
                (Need::Neither, Some(&(_, walls))) if end - from < BLOCK => walls,
                _ => false,
            };
            match out.last_mut() {
                Some(last) if last.1 == walls => last.0 = end,
                _ => out.push((end, walls)),
            }
            from = end;
        }
        out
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
    fn close_view_preserves_sorted_poses_and_expands_relative_to_the_eye() {
        let (lib, _) = Library::build(fixture()).unwrap();
        let (models, _) = Models::build(&lib);
        let mut frame: Frame = serde_json::from_str(include_str!("../../fixtures/frame.json")).unwrap();
        let pupil = Vec3::new(0.00015, 0., -0.0002);
        let mut collect = |x: f64| {
            frame.camera.eye = [x as f32, 0., 0.];
            frame.camera.target = [x as f32, 1., 0.];
            let positions = [[x + 0.125 + 1. / 8192., 0.35, 0.], [x - 255. / 4096., 0.5, 0.], [x + 1. / 4096., 0.75, 0.]];
            frame.actors = ["z", "m", "a"].into_iter().zip(positions).map(|(id, at)| Actor {
                id: id.into(), model: "tower".into(), at: at.map(|p| p as f32), tint: [1.; 3], yaw: 0.,
                scale: if id == "m" { [1., 1., 70.] } else { [1.; 3] },
            }).collect();
            let view = crate::CloseView::new([x, 0., 0.], [x, 1., 0.], positions);
            let (mut vertices, mut instances, mut offsets) = (Vec::new(), Instances::default(), Vec::new());
            lib.moving_actors(&frame, None, &mut vertices, None, (&models, &mut instances),
                              Some((&view, pupil, &mut offsets))).unwrap();
            assert_eq!(instances.poses.len(), 2);
            assert!(!vertices.is_empty());
            assert_eq!(offsets.len(), instances.poses.len() + vertices.len());
            for (draw, input) in [2, 0].into_iter().enumerate() {
                assert_eq!(instances.poses[draw].at, frame.actors[input].at);
                assert_eq!(Vec3::from(offsets[draw]), Vec3::from(view.actor_offsets[input]) - pupil);
            }
            assert!(vertices.iter().all(|v| (v.position[0] - x as f32).abs() < 2.));
            offsets
        };
        assert_eq!(collect(0.), collect(8192.));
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
        assert_eq!(gpu.instances.draws(0..end, |_| true, |_| false, None, 1.).map(|(draw, _)| draw).collect::<Vec<_>>(), [
            Draw::Model(model.clone(), 0..1), Draw::Ground(0..6), Draw::Model(model.clone(), 1..17),
        ]);
        assert_eq!(gpu.instances.draws(0..end, |b| b.max.x > 20., |_| false, None, 1.).map(|(draw, _)| draw).collect::<Vec<_>>(), [
            Draw::Ground(0..6), Draw::Model(model, 1..17),
        ]);
        assert_eq!(gpu.instances.draws(0..end, |_| false, |_| false, None, 1.).map(|(draw, _)| draw).collect::<Vec<_>>(), [Draw::Ground(0..6)]);
        let mut indices = Vec::new();
        for (i, block) in cpu.vertices.chunks(BLOCK as usize).enumerate() {
            let b = gpu.blocks[i];
            for v in block {
                let p = Vec3::from(v.position);
                assert!(p.cmpge(b.min - Vec3::splat(1e-5)).all());
                assert!(p.cmple(b.max + Vec3::splat(1e-5)).all());
            }
            let start = i as u32 * BLOCK;
            for draw in gpu.instances.draws(start..(start + BLOCK).min(end), |_| true, |_| false, None, 1.).map(|(draw, _)| draw) {
                if let Draw::Model(_, poses) = draw { indices.extend(poses); }
            }
        }
        assert_eq!(indices, (0..17).collect::<Vec<_>>());
    }

    #[test]
    fn dense_facades_share_a_pipeline_unless_the_tile_requires_land() {
        for (middle, expected) in [
            (Need::Neither, vec![(7002, true)]),
            (Need::Land, vec![(60, false), (90, true), (6912, false), (7002, true)]),
        ] {
            let mut s = Stretches::default();
            s.push(60, Need::Neither);
            s.push(90, Need::Walls);
            s.push(6912, middle);
            s.push(7002, Need::Walls);
            assert_eq!(s.dense_facades(), expected);
        }
        let mut plain = Stretches::default();
        plain.push(7002, Need::Neither);
        assert_eq!(plain.dense_facades(), [(7002, false)]);
    }

    #[test]
    fn short_plain_stretches_stay_with_their_neighbours_and_long_ones_go_to_the_ground() {
        let mut stretches = Stretches::default();
        let long = 2 * BLOCK as usize;
        let mut end = 0;
        for (count, need) in [(30, Need::Neither), (60, Need::Walls), (30, Need::Neither), (30, Need::Walls), (30, Need::Walls),
                              (long, Need::Neither), (90, Need::Land), (30, Need::Neither), (3, Need::Walls)] {
            end += count;
            stretches.push(end, need);
        }
        let long = long as u32;
        let stretches = stretches.finish();
        assert_eq!(stretches, [(30, false), (180, true), (300 + long, false), (303 + long, true)]);
        let instances = Instances { stretches, ..Default::default() };
        let cut = |range| instances.draws(range, |_| true, |_| true, None, 1.).collect::<Vec<_>>();
        assert_eq!(cut(0..303 + long), [(Draw::Ground(0..30), false), (Draw::Mesh(30..180), false),
            (Draw::Ground(180..300 + long), false), (Draw::Mesh(300 + long..303 + long), false)]);
        assert_eq!(cut(60..90), [(Draw::Mesh(60..90), false)]);
        assert_eq!(cut(180..180), []);
    }

    #[test]
    fn trees_draw_their_wood_and_their_leaves_with_shaders_of_their_own() {
        let mut scene = fixture();
        let wood = scene.models["tower"].parts[0].clone();
        scene.materials.insert("leaf".into(), scene.materials[&wood.material].clone());
        let card = Part { shape: Shape::Card, material: "leaf".into(), ..wood.clone() };
        scene.models.insert("tree".into(), Model { parts: vec![wood.clone(), card.clone(), wood], distant: None, reach: None });
        scene.models.insert("weed".into(), Model { parts: vec![card], distant: None, reach: None });
        let one = scene.tiles[0].instances[0].clone();
        scene.tiles[0].meshes.clear();
        scene.tiles[0].instances = ["tree", "weed"].map(|m| Instance { id: m.into(), model: m.into(), scale: [1.; 3], ..one.clone() }).into();
        let (mut lib, tiles) = Library::build(scene).unwrap();
        lib.effects.surfaces.insert("leaf".into(), crate::cards::FIRST << 3);
        let (models, vertices) = Models::build(&lib);
        let gpu = sliced(&lib, &tiles[0], &models).unwrap();
        let drawn = gpu.instances.draws(0..gpu.count() as u32, |_| true, |_| true, None, 1.).collect::<Vec<_>>();
        let leafy = |range: &Range<u32>| vertices[range.start as usize..range.end as usize].iter().map(|v| v.effect[3] & CUTOUT == CUTOUT).collect::<Vec<_>>();
        let [(Draw::Wood(wood, _), true), (Draw::Cutout(leaves, _), true), (Draw::Cutout(weed, _), true)] = &drawn[..] else { panic!("{drawn:?}") };
        assert!(leafy(wood).iter().all(|l| !l) && leafy(leaves).iter().chain(&leafy(weed)).all(|l| *l));
        assert_eq!(wood.len() + leaves.len() + weed.len(), gpu.count());
    }

    #[test]
    fn compact_foliage_keeps_pose_ranges_and_culls_only_subpixel_batches() {
        let mut scene = fixture();
        let wood = scene.models["tower"].parts[0].clone();
        scene.materials.insert("leaf".into(), scene.materials[&wood.material].clone());
        let card = Part { shape: Shape::Card, material: "leaf".into(), center: [0., 0., 3.],
            size: [4., 4., 1.], ..wood.clone() };
        scene.models.insert("tree".into(), Model { parts: vec![wood, card.clone()],
            distant: Some(Distant { model: "spray".into(), from: 100. }), reach: None });
        scene.models.insert("spray".into(), Model { parts: vec![card], distant: None, reach: None });
        let one = scene.tiles[0].instances[0].clone();
        scene.tiles[0].meshes.clear();
        scene.tiles[0].instances = (0..96).map(|i| Instance {
            id: format!("tree/{i:02}"), model: "tree".into(), scale: [1.; 3],
            at: [if (24..72).contains(&i) { 400. } else { 20. }, i as f32 * 0.1, 0.], ..one.clone()
        }).collect();
        let (mut lib, tiles) = Library::build(scene).unwrap();
        lib.effects.surfaces.insert("leaf".into(), crate::cards::FIRST << 3);
        let (models, _) = Models::build(&lib);
        let mut gpu = sliced(&lib, &tiles[0], &models).unwrap();
        // A streamed tile no longer owns its pose buffer after upload.
        gpu.instances.poses.clear();
        let end = gpu.count() as u32;
        let draw = |range, eye, focal| gpu.instances.draws_at(range, |_| true, |_| false, Some(eye), 1., focal)
            .map(|(draw, _)| match draw {
                Draw::Wood(_, poses) => (true, poses),
                Draw::Cutout(_, poses) => (false, poses),
                other => panic!("{other:?}"),
            }).collect::<Vec<_>>();
        assert_eq!(draw(0..end, Vec3::ZERO, None), [(true, 0..96), (false, 0..96)]);
        assert_eq!(draw(0..end, Vec3::ZERO, Some(700.)), [
            (true, 0..24), (false, 0..24), (false, 24..72), (true, 72..96), (false, 72..96),
        ]);
        let poses = [0..end/2 + 3, end/2 + 3..end].into_iter()
            .flat_map(|range| draw(range, Vec3::ZERO, Some(700.)))
            .filter(|(wood, _)| !wood).flat_map(|(_, poses)| poses).collect::<Vec<_>>();
        assert_eq!(poses, (0..96).collect::<Vec<_>>());
        let high = Vec3::Z * 50_000.;
        assert!(draw(0..end, high, Some(700.)).is_empty());
        assert_eq!(draw(0..end, high, None), [(false, 0..96)]);
    }

    #[test]
    fn blades_are_drawn_in_patches_within_their_reach() {
        let mut scene = fixture();
        let tower = scene.models.get_mut("tower").unwrap();
        tower.parts.truncate(1);
        (tower.parts[0].shape, tower.reach) = (Shape::Blade, Some(20.));
        let (lib, mut tiles) = Library::build(scene).unwrap();
        let tile = &mut tiles[0];
        tile.meshes.clear();
        tile.instances.retain(|i| i.model == "tower");
        let one = tile.instances[0].clone();
        tile.instances = (0..200).map(|i| Instance { id: format!("g{i:03}"), at: [i as f32, 0., 0.], ..one.clone() }).collect();
        let (models, _) = Models::build(&lib);
        assert!(models.any_blades());
        let gpu = sliced(&lib, tile, &models).unwrap();
        let end = gpu.count() as u32;
        let drawn = |eye, cover| gpu.instances.draws(0..end, |_| true, |_| false, Some(eye), cover).map(|(draw, _)| draw).map(|draw| match draw {
            Draw::Blades(_, poses) => poses.len(),
            other => panic!("{other:?}"),
        }).sum::<usize>();
        let near = drawn(Vec3::ZERO, 1.);
        assert!((20..=20 + 2 * PATCH as usize).contains(&near), "{near}");
        assert!(drawn(Vec3::ZERO, 0.5) < near);
        assert_eq!([drawn(Vec3::ZERO, 0.), drawn(Vec3::new(0., 0., 60.), 1.), drawn(Vec3::new(-50., 0., 0.), 1.)], [0; 3]);
    }

    #[test]
    fn lighter_models_stand_in_from_their_distance() {
        let mut scene = fixture();
        let mut light = scene.models["tower"].clone();
        light.parts.truncate(1);
        scene.models.insert("block".into(), light);
        scene.models.get_mut("tower").unwrap().distant = Some(Distant { model: "block".into(), from: 100. });
        let (lib, mut tiles) = Library::build(scene.clone()).unwrap();
        let tile = &mut tiles[0];
        tile.meshes.clear();
        tile.instances.retain(|i| i.model == "tower");
        let (models, _) = Models::build(&lib);
        let gpu = sliced(&lib, tile, &models).unwrap();
        let drawn = |eye| gpu.instances.draws(0..gpu.count() as u32, |_| true, |_| false, eye, 1.).map(|(draw, _)| draw).map(|d| match d {
            Draw::Model(vertices, _) => vertices.len(), _ => 0,
        }).max().unwrap();
        let (full, light) = (models.shared["tower"].range.len(), models.shared["block"].range.len());
        assert!(light < full);
        assert_eq!([drawn(None), drawn(Some(Vec3::ZERO)), drawn(Some(Vec3::Z * 500.))], [full, full, light]);
        assert_eq!(gpu.count(), lib.tile(tile).unwrap().count(), "picking and limits keep the full model");
        for (model, from) in [("missing", 10.), ("tower", 10.), ("block", 0.), ("block", f32::NAN)] {
            scene.models.get_mut("tower").unwrap().distant = Some(Distant { model: model.into(), from });
            assert!(Library::build(scene.clone()).is_err());
        }
    }

    #[test]
    fn a_building_with_windows_shares_its_model_only_beside_a_stand_in() {
        let mut scene = fixture();
        let glass = scene.models["tower"].parts[0].material.clone();
        let shared = |scene: Scene, tilt| {
            let (mut lib, _) = Library::build(scene).unwrap();
            lib.effects.surfaces.insert(glass.clone(), 128);
            let state = InstanceState { model: "tower", at: [0.; 3], yaw: 0.7, tilt, scale: [1.; 3], tint: [1.; 3] };
            Models::build(&lib).0.for_pose(&state).ok().map(|m| m.levels.len())
        };
        assert_eq!(shared(scene.clone(), None), None);
        scene.models.insert("block".into(), scene.models["tower"].clone());
        scene.models.get_mut("tower").unwrap().distant = Some(Distant { model: "block".into(), from: 100. });
        assert_eq!(shared(scene.clone(), None), Some(2));
        assert_eq!(shared(scene.clone(), Some([0.; 2])), Some(2));
        assert_eq!(shared(scene, Some([0.1, 0.])), None);
    }

    #[test]
    fn leaf_cards_are_never_drawn_as_plain_rectangles() {
        let build = |scale: Point, glass: bool| {
            let mut scene = fixture();
            let mut parts = scene.models["tower"].parts.clone();
            let material = parts[0].material.clone();
            parts.push(Part { shape: Shape::Card, material: "leaf".into(), ..parts[0].clone() });
            scene.models.insert("tree".into(), Model { parts, distant: None, reach: None });
            scene.materials.insert("leaf".into(), scene.materials[&material].clone());
            scene.tiles[0].instances.truncate(1);
            scene.tiles[0].instances[0].model = "tree".into();
            scene.tiles[0].instances[0].scale = scale;
            let (mut lib, tiles) = Library::build(scene).unwrap();
            lib.effects.surfaces.insert("leaf".into(), crate::cards::FIRST << 3);
            if glass { lib.effects.surfaces.insert(material, 128); }
            sliced(&lib, &tiles[0], &Models::build(&lib).0).map(|_| ())
        };
        assert_eq!(build([1.; 3], false), Ok(()));
        for (error, cause) in [
            (build([100., 1., 1.], false), "scale ratio 100 exceeds the limit of 64"),
            (build([1.; 3], true), "window material clay requires a distant model link"),
        ] {
            let message = error.unwrap_err();
            assert!(message.contains("tile base, instance beacon, model tree"), "{message}");
            assert!(message.contains(cause), "{message}");
        }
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
            Some((&models, &mut instances)), None).err(), Some(expected));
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
    fn thin_light_fixtures_keep_their_support_at_every_heading() {
        let (mut lib, mut tiles) = Library::build(fixture()).unwrap();
        let light = Emitter { radiance: [1.; 3], reach: 8., trigger: Trigger::Downlight };
        lib.effects.emitters.insert("clay".into(), light);
        let (models, _) = Models::build(&lib);
        let tile = &mut tiles[0];
        tile.instances[0].scale = [0.2, 1., 1.];
        tile.instances[1].scale = [1.; 3];
        for yaw in [0., 0.82, 2.] {
            tile.instances[0].yaw = yaw;
            let poses = sliced(&lib, tile, &models).unwrap().instances.poses;
            assert_eq!(poses[0].flags, poses[1].flags | 0x8000);
            assert_eq!(poses[1].flags & 0x8000, 0);
        }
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
