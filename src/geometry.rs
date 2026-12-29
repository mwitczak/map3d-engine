use crate::*;
use crate::lighting::{emission, Light};
use glam::{Mat4, Vec3};
use std::collections::BTreeMap;
use std::f32::consts::{PI, TAU};
use std::ops::Range;
use std::sync::OnceLock;

pub(crate) mod diagnostics;
mod mapping;
pub(crate) mod glass;
pub(crate) mod instances;
pub(crate) mod meter;
use diagnostics::Placement;
use instances::{Instances, Models, Need, Stretches};

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Vertex {
    pub position: Point,
    normal: Point,
    color: Point,
    surface: [f32; 2],
    effect: [u8; 4],
    grid: [u8; 2],
    padding: [u8; 2],
}

const NO_GRID: [u8; 2] = [255, 0];
const BELOW_SILL: f32 = 0.6;

impl Vertex {
    pub fn canonical(&self) -> [f32; 11] {
        let [x, y, z] = self.position;
        let [nx, ny, nz] = self.normal;
        let [r, g, b] = self.color;
        let [roughness, metallic] = self.surface;
        [x, y, z, nx, ny, nz, r, g, b, roughness, metallic]
    }
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct GpuVertex {
    pub position: Point,
    normal: [i16; 2],
    color: [u8; 4],
    surface: [u16; 2],
    effect: [u8; 4],
}

pub(crate) fn pack_normal([x, y, z]: Point) -> [i16; 2] {
    let length = x.abs() + y.abs() + z.abs();
    let (x, y) = (x / length, y / length);
    let fold = |a: f32, b: f32| (1. - b.abs()) * if a < 0. { -1. } else { 1. };
    let normal = if z < 0. { [fold(x, y), fold(y, x)] } else { [x, y] };
    normal.map(|n| (n * 32767.).round() as i16)
}

impl From<&Vertex> for GpuVertex {
    fn from(v: &Vertex) -> Self {
        let [r, g, b] = v.color.map(|c| (c * 255.).round() as u8);
        let [code, seed] = v.grid;
        let mut surface = v.surface.map(|s| (s * 65535.).round() as u16);
        if v.grid != NO_GRID {
            surface[0] = u16::from_be_bytes([(v.surface[0] * 255.).round() as u8, 255]);
            surface[1] = u16::from_be_bytes([((v.surface[1] * 7.).round() as u8) << 5, seed]);
        } else {
            surface[1] = u16::from_be_bytes([(v.surface[1] * 255.).round() as u8, 0]);
        }
        Self {
            position: v.position,
            normal: pack_normal(v.normal),
            color: [r, g, b, code],
            surface,
            effect: v.effect,
        }
    }
}

impl From<Vertex> for GpuVertex {
    fn from(v: Vertex) -> Self { Self::from(&v) }
}

impl GpuVertex {
    pub(crate) fn window_panel(&self) -> bool { self.color[3] < 32 }

    pub(crate) fn lit_room(&self) -> bool {
        self.color[3] == ROOM && self.effect[3] & 1 != 0 && self.effect[..3] != [0; 3]
    }
}

pub(crate) trait TileVertex: From<Vertex> {
    const DRAWN: bool = false;

    fn position(&self) -> Point;

    fn cut(&mut self, _corner: [f32; 2]) {}

    fn flat(corners: [Vertex; 3]) -> [Self; 3] { corners.map(Self::from) }

    fn wire(v: Vertex) -> Self { v.into() }

    fn bark(&mut self, _place: [u8; 3]) {}

    fn variant(&mut self, _mark: u8) {}

    fn blade(&mut self, _place: BladePlace) {}

    fn blend(&mut self, _weight: f32, _under: &Under) {}

    fn crease(&mut self, _away: [f32; 4]) {}

    fn roof(_vertices: &mut [Self]) {}

    fn room(&mut self) {}

    fn sky(&mut self, _roughness: f32, _visibility: u8, _shared: Option<bool>) {}

    fn mapped(&mut self, _slot: u8, _uv: [f32; 2]) {}

    fn need(&self) -> Need { Need::Neither }
}

impl TileVertex for Vertex {
    fn position(&self) -> Point { self.position }
}

impl TileVertex for GpuVertex {
    const DRAWN: bool = true;

    fn position(&self) -> Point { self.position }

    fn cut(&mut self, corner: [f32; 2]) { self.surface = corner.map(|c| (c * 65535.) as u16); }

    fn flat(corners: [Vertex; 3]) -> [Self; 3] {
        if corners[0].effect[3] & CUTOUT == CUTOUT || corners[0].grid != NO_GRID { return corners.map(Self::from); }
        let shared = Self::from(&corners[0]);
        corners.map(|v| Self { position: v.position, effect: v.effect, ..shared })
    }

    fn wire(v: Vertex) -> Self {
        let mut gpu = Self::from(&v);
        gpu.surface = v.surface.map(|s| (s * 65535.).round() as u16);
        gpu
    }

    fn bark(&mut self, place: [u8; 3]) {
        self.color[3] = BARK;
        self.effect[..3].copy_from_slice(&place);
    }

    fn variant(&mut self, mark: u8) {
        if self.color[3] < 32 {
            self.surface[1] |= u16::from(mark & 31) << 8;
        } else {
            self.surface[1] = self.surface[1] & 0xff00 | u16::from(mark);
        }
    }

    fn blade(&mut self, place: BladePlace) {
        let variant = self.surface[1] as u8 & 31;
        if variant > 0 { self.effect[3] = self.effect[3] & 6 | variant << 3 | 1; }
        self.surface = [place.up, place.side].map(|v| (v * 65535.).round() as u16);
        self.effect[..3].copy_from_slice(&[place.reach, place.own, place.half]);
    }

    fn blend(&mut self, weight: f32, under: &Under) {
        let mark = self.surface[1] as u8;
        if mark & 31 > 0 { self.effect[3] = self.effect[3] & 6 | (mark & 31) << 3 | 1; }
        self.color[3] = BLEND | mark >> 5 | under.turn << 3;
        self.surface = [
            u16::from_be_bytes([(self.surface[0] / 257) as u8, under.roughness]),
            u16::from_be_bytes([(weight * 255.).round() as u8, under.finish]),
        ];
        self.effect[..3].copy_from_slice(&under.color);
    }

    fn crease(&mut self, away: [f32; 4]) {
        let [a, b, c, d] = away.map(crease_code);
        if self.color[3] < 32 {
            self.surface[0] = self.surface[0] & 0xff00 | u16::from(a);
            return;
        }
        self.color[3] = CREASED;
        self.surface[0] = u16::from_be_bytes([(self.surface[0] / 257) as u8, d]);
        self.effect[..3].copy_from_slice(&[a, b, c]);
    }

    fn roof(vertices: &mut [Self]) {
        let bounds = Bounds::new(vertices);
        let rise = (bounds.max.z - bounds.min.z).max(0.1);
        let key = |p: Point| p.map(|x| (x + 0.).to_bits());
        let mut valleys = std::collections::BTreeSet::new();
        if vertices.len() <= BLOCK as usize {
            let mut edges = BTreeMap::<_, Vec3>::new();
            for face in vertices.chunks_exact(3) {
                let [a, b, c] = [0, 1, 2].map(|i| Vec3::from(face[i].position));
                let normal = (b - a).cross(c - a).normalize_or_zero();
                if normal.z <= 0.1 { continue; }
                for (p, q, opposite) in [(a, b, c), (b, c, a), (c, a, b)] {
                    let (u, v) = (key(p.to_array()), key(q.to_array()));
                    if let Some(other) = edges.remove(&(v, u)) {
                        if normal.dot(other - p) > 0.02 { valleys.extend([u, v]); }
                    } else { edges.insert((u, v), opposite); }
                }
            }
        }
        for v in vertices {
            let height = (v.position[2] - bounds.min.z) / rise;
            v.color[3] = ROOF + 2 * (59. * height).round() as u8 + u8::from(valleys.contains(&key(v.position)));
        }
    }

    fn room(&mut self) {
        if (16..24).contains(&(self.effect[3] >> 3)) { self.color[3] = ROOM; }
    }

    fn sky(&mut self, roughness: f32, visibility: u8, shared: Option<bool>) {
        self.surface[0] = u16::from_be_bytes([(roughness * 255.).round() as u8, visibility]);
        if (MAPPED..BLEND).contains(&self.color[3]) {
            self.effect[3] |= 1;
        } else {
            self.color[3] = shared.map_or(SHELTERED, |fixed| SHELTERED_MODEL | u8::from(fixed));
        }
    }

    fn mapped(&mut self, slot: u8, uv: [f32; 2]) {
        let [u, v] = uv.map(|c| (c * 4095.).round() as u32);
        self.effect[..3].copy_from_slice(&(u | (v << 12)).to_le_bytes()[..3]);
        self.color[3] = MAPPED + slot;
    }

    fn need(&self) -> Need {
        match (self.color[3], self.effect[3] >> 3) {
            (BLEND..BLEND_END | BARK, _) => Need::Land,
            (0..32 | ROOM | CREASED, _) | (_, 16..24) => Need::Walls,
            (_, WATER | ROCK | SEA) => Need::Land,
            _ => Need::Neither,
        }
    }
}

pub(crate) const NO_CREASE: f32 = 40.;
const BEHIND: f32 = 2.;

fn crease_code(away: f32) -> u8 {
    if away >= NO_CREASE { return 255; }
    (((away + BEHIND).max(0.) / (NO_CREASE + BEHIND)).sqrt() * 254.).round() as u8
}

#[derive(Clone, Copy)]
pub(crate) struct BladePlace {
    up: f32,
    side: f32,
    reach: u8,
    own: u8,
    half: u8,
}

const WATER: u8 = 12;
const ROCK: u8 = 14;
const SEA: u8 = 15;

#[derive(Clone, Copy, Default, PartialEq)]
pub(crate) struct Rare {
    pub bark: bool,
    pub logs: bool,
    pub rock: bool,
    pub weather: bool,
    pub sky: bool,
    pub atlas: bool,
}

impl Rare {
    pub fn or(self, other: Self) -> Self {
        Self { bark: self.bark || other.bark, logs: self.logs || other.logs, rock: self.rock || other.rock,
            weather: self.weather || other.weather, sky: self.sky || other.sky, atlas: self.atlas || other.atlas }
    }

    pub fn for_scene(self, other: Self) -> Self { Self { sky: other.sky, atlas: other.atlas, ..self.or(other) } }

    pub fn dry(self) -> Self { Self { weather: false, ..self } }
}

pub(crate) struct Under {
    color: [u8; 3],
    roughness: u8,
    finish: u8,
    turn: u8,
}

const BARK: u8 = 254;
const MAPPED: u8 = 32;
const BLEND: u8 = 64;
const BLEND_END: u8 = 128;
const ROOF: u8 = 128;
const SHELTERED_MODEL: u8 = 194;
const SHELTERED: u8 = 248;
const CREASED: u8 = 250;
const ROOM: u8 = 249;

const CUTOUT: u8 = 192;

pub(crate) const BLOCK: u32 = 3 * 512;

#[derive(Clone, Copy)]
pub(crate) struct Bounds { pub min: Vec3, pub max: Vec3 }

impl Bounds {
    pub const EMPTY: Self = Self { min: Vec3::INFINITY, max: Vec3::NEG_INFINITY };

    pub(crate) fn include(&mut self, other: Self) {
        self.min = self.min.min(other.min);
        self.max = self.max.max(other.max);
    }

    fn new(vertices: &[impl TileVertex]) -> Self {
        vertices.iter().map(|v| Vec3::from(v.position())).fold(
            Self::EMPTY,
            |b, p| Self { min: b.min.min(p), max: b.max.max(p) },
        )
    }
}

fn positive(v: Point) -> bool {
    v.iter().all(|n| n.is_finite() && *n > 0.)
}

fn unit(v: f32) -> bool { (0.0..=1.0).contains(&v) }

fn aged_variant(flags: &mut u8, variant: u8, ageing: f32) -> u8 {
    let strength = (ageing * 7.).round() as u8;
    if strength == 0 { return variant; }
    let code = match (*flags >> 3, variant) {
        (1, 0) => 24, (2, 0) => 25, (3, 0) => 26, (11, 0) => 27,
        (11, 13) => 28, (1, 14) => 29, (2, 15) => 30,
        _ => return variant,
    };
    *flags = *flags & 7 | strength << 3;
    code
}

fn valid_facets(p: &Part) -> bool {
    let Some(faces) = &p.triangles else { return !matches!(p.shape, Shape::Facets); };
    matches!(p.shape, Shape::Facets) && !faces.is_empty() && faces.len().saturating_mul(p.repeat as usize) <= 2048 &&
        faces.iter().all(|face| {
            let [a, b, c] = face.map(Vec3::from);
            face.iter().flatten().all(|v| v.abs() <= 1.) && (b - a).cross(c - a).length_squared() > 0.
        })
}

pub(crate) struct InstanceState<'a> {
    model: &'a str,
    at: Point,
    yaw: f32,
    tilt: Option<[f32; 2]>,
    scale: Point,
    tint: Point,
}

impl<'a> From<&'a Actor> for InstanceState<'a> {
    fn from(a: &'a Actor) -> Self {
        Self { model: &a.model, at: a.at, yaw: a.yaw, tilt: None, scale: a.scale, tint: a.tint }
    }
}

impl<'a> InstanceState<'a> {
    pub(crate) fn actor(a: &'a Actor, dynamics: Option<&FrameDynamics>) -> Self {
        Self { tilt: dynamics.and_then(|data| data.tilts.get(&a.id).copied()), ..Self::from(a) }
    }

    pub(crate) fn world(&self) -> Mat4 {
        let mut world = Mat4::from_translation(self.at.into()) * Mat4::from_rotation_z(self.yaw);
        if let Some([x, y]) = self.tilt {
            world = world * Mat4::from_rotation_y(y) * Mat4::from_rotation_x(x);
        }
        world * Mat4::from_scale(self.scale.into())
    }

    fn feature(i: &'a Instance, seed: u32) -> Result<Self> {
        if !unit(i.variation) { return Err("invalid variation".into()); }
        let draw = |domain| if i.variation == 0. { 0. } else {
            (decision(seed, &i.id, domain, 0) >> 8) as f32 / 16777216.
        };
        let factor = 1. + i.variation * (draw("scale")-0.5);
        Ok(Self {
            model: &i.model, at: i.at, tint: [1.; 3], tilt: i.tilt,
            scale: i.scale.map(|x| x * factor),
            yaw: i.yaw + i.variation * TAU * draw("yaw"),
        })
    }

    pub fn validate(&self) -> Result<()> {
        if self.model.is_empty() { return Err("unknown model".into()); }
        if !positive(self.scale) || !self.tint.into_iter().all(unit)
            || !self.yaw.is_finite() || !Vec3::from(self.at).is_finite() || !self.tilt.unwrap_or_default().iter().all(|v| v.is_finite()) {
            return Err("invalid transform or tint".into());
        }
        Ok(())
    }
}

pub(crate) const MAX_VERTICES: usize = 6_000_000;
pub(crate) const GEOMETRY_LIMIT: &str = "geometry vertex budget exceeded";

fn pane_corners(points: [Vec3; 3], normal: Vec3) -> [u8; 3] {
    let along = Vec3::Z.cross(normal);
    let u = points.map(|p| (p - points[0]).dot(along));
    let v = points.map(|p| p.z);
    let middle = |[a, b, c]: [f32; 3]| 0.5 * a.min(b).min(c) + 0.5 * a.max(b).max(c);
    let (x, y) = (middle(u), middle(v));
    std::array::from_fn(|i| (u8::from(u[i] > x) << 3) | (u8::from(v[i] > y) << 4))
}

fn triangle<V: TileVertex>(out: &mut Vec<V>, points: [Vec3; 3], mat: &Material, tint: Vec3, effect: [u8; 4]) -> Result<()> {
    let Some(vertices) = flat_triangle(points, mat, tint, effect)? else { return Ok(()) };
    if out.len() >= MAX_VERTICES { return Err(GEOMETRY_LIMIT.into()); }
    out.extend(V::flat(vertices));
    Ok(())
}

fn flat_triangle(points: [Vec3; 3], mat: &Material, tint: Vec3, effect: [u8; 4]) -> Result<Option<[Vertex; 3]>> {
    let [a, b, c] = points;
    let n = (b-a).cross(c-a);
    if !n.is_finite() { return Err("invalid geometry".into()); }
    let Some(normal) = n.try_normalize() else { return Ok(None) };
    let color = Vec3::from(mat.color) * tint;
    let mut vertices = points.map(|p| Vertex {
        position: p.to_array(), normal: normal.to_array(), color: color.to_array(),
        surface: [mat.roughness, mat.metallic], effect, grid: NO_GRID, padding: [0; 2],
    });
    if effect[3] & CUTOUT == 128 {
        if normal.z.abs() < 0.001 {
            for (v, corner) in vertices.iter_mut().zip(pane_corners(points, normal)) {
                v.effect[3] |= corner;
            }
        } else {
            for v in &mut vertices { v.effect[3] &= 7; }
        }
    } else if effect[3] & CUTOUT == CUTOUT {
        for v in &mut vertices { v.effect[3] &= 7; }
    }
    Ok(Some(vertices))
}

fn card<V: TileVertex>(out: &mut Vec<V>, points: [Vec3; 3], half: usize, outward: Vec3,
                       mat: &Material, tint: Vec3, effect: [u8; 4]) -> Result<()> {
    const CORNERS: [[f32; 2]; 4] = [[0., 0.], [1., 0.], [1., 1.], [0., 1.]];
    let before = out.len();
    let Some(mut flat) = flat_triangle(points, mat, tint, effect)? else { return Ok(()) };
    if before >= MAX_VERTICES { return Err(GEOMETRY_LIMIT.into()); }
    let normal = outward.try_normalize().unwrap_or(Vec3::Z).to_array();
    for v in &mut flat {
        v.normal = normal;
        v.effect = effect;
    }
    let mut corners = V::flat(flat);
    if effect[3] & CUTOUT == CUTOUT {
        for (v, i) in corners.iter_mut().zip([[0, 1, 2], [0, 2, 3]][half % 2]) { v.cut(CORNERS[i]); }
    }
    out.extend(corners);
    Ok(())
}

struct Face<'a> {
    part: &'a Part,
    transform: Mat4,
    corners: [Vec3; 3],
    index: usize,
    outward: Vec3,
    bark: bool,
    variant: u8,
    reach: f32,
}

impl Face<'_> {
    fn points(&self) -> [Vec3; 3] { self.corners.map(|v| self.transform.transform_point3(v)) }

    fn add<V: TileVertex>(&self, out: &mut Vec<V>, mat: &Material, tint: Vec3, effect: [u8; 4]) -> Result<()> {
        let before = out.len();
        match self.part.shape {
            Shape::Card => card(out, self.points(), self.index, self.outward, mat, tint, effect)?,
            Shape::Stem => return self.stem(out, mat, tint, effect),
            Shape::Blade => return self.blade(out, mat, tint, effect),
            _ => triangle(out, self.points(), mat, tint, effect)?,
        }
        if self.bark { for v in &mut out[before..] { v.bark([0; 3]); } }
        if self.variant > 0 { for v in &mut out[before..] { v.variant(self.variant); } }
        Ok(())
    }

    fn blade<V: TileVertex>(&self, out: &mut Vec<V>, mat: &Material, tint: Vec3, effect: [u8; 4]) -> Result<()> {
        let mut flat = Vec::<Vertex>::with_capacity(3);
        triangle(&mut flat, self.points(), mat, tint, effect)?;
        if out.len() + flat.len() > MAX_VERTICES { return Err(GEOMETRY_LIMIT.into()); }
        let normal = self.transform.transform_vector3(if V::DRAWN { Vec3::Y } else { Vec3::Z }).normalize_or(Vec3::Z).to_array();
        let foot = self.transform.transform_point3(Vec3::ZERO);
        let own = (foot.x * 127.1 + foot.y * 311.7).sin().abs() * 437.585;
        for (mut v, at) in flat.into_iter().zip(self.corners) {
            (v.normal, v.effect) = (normal, effect);
            let mut v = V::from(v);
            v.variant(self.variant);
            v.blade(BladePlace {
                up: at.z, side: at.y + 0.5, reach: self.reach.round() as u8, own: (own.fract() * 255.) as u8,
                half: (at.y.abs() * self.part.size[1] * 1000.).round().min(255.) as u8,
            });
            out.push(v);
        }
        Ok(())
    }

    fn stem<V: TileVertex>(&self, out: &mut Vec<V>, mat: &Material, tint: Vec3, effect: [u8; 4]) -> Result<()> {
        let mut flat = Vec::<Vertex>::with_capacity(3);
        triangle(&mut flat, self.points(), mat, tint, effect)?;
        if flat.is_empty() { return Ok(()); }
        if out.len() >= MAX_VERTICES { return Err(GEOMETRY_LIMIT.into()); }
        if V::DRAWN && !self.bark && follows_faces(effect[3] >> 3) {
            let Ok(corners) = <[Vertex; 3]>::try_from(flat) else { return Ok(()) };
            let mut corners = V::flat(corners);
            for v in &mut corners { v.variant(self.variant); }
            out.extend(corners);
            return Ok(());
        }
        let p = self.part;
        let sides = stem_sides(p);
        let normals = self.transform.inverse().transpose();
        let byte = |v: f32| v.round().clamp(1., 255.) as u8;
        let girth = byte(0.5 * (p.size[0] + p.size[1]) * PI * 50.);
        let rows = stem_rows(p);
        let lean = |j: usize| rows[j].1 - rows[j + 1].1;
        for (mut v, (side, j)) in flat.into_iter().zip(stem_corners(self.index, rows.len() - 1)) {
            let share = side as f32 / sides as f32;
            let (s, c) = (TAU * share).sin_cos();
            let steep = |j: usize| lean(j) / (rows[j + 1].0 - rows[j].0);
            let last = rows.len() - 2;
            let slope = 0.5 * (steep(j.saturating_sub(1)) + steep(j.min(last)));
            let normal = normals.transform_vector3(Vec3::new(c, s, slope));
            if let Some(n) = normal.try_normalize() { v.normal = n.to_array(); }
            let mut v = V::from(v);
            v.variant(self.variant);
            if self.bark { v.bark([(share * 255.).round() as u8, girth, (rows[j].0 * p.size[2] * 10.).round().min(255.) as u8]); }
            out.push(v);
        }
        Ok(())
    }
}

fn follows_faces(tag: u8) -> bool { matches!(tag, 1..=7 | 9..=11) }

fn stem_sides(p: &Part) -> usize { p.sides.unwrap_or(8) as usize }

fn stem_rows(p: &Part) -> Vec<(f32, f32)> {
    let radius = |h: f32| 0.5 * (1. + (p.taper - 1.) * h);
    let flare = p.flare.unwrap_or(0.);
    if flare == 0. { return vec![(0., radius(0.)), (1., radius(1.))]; }
    let buried = if p.tilt == 0. { (0.5 - p.center[2] / p.size[2]).clamp(0., 0.5) } else { 0. };
    let high = (1.5 * p.size[0].max(p.size[1]) / p.size[2]).min(0.5 * (1. - buried));
    let bend = buried + high;
    let spread = (0.5 * (1. + flare) - radius(bend)) / high;
    vec![(0., 0.5 * (1. + flare) + buried * spread), (bend, radius(bend)), (1., radius(1.))]
}

fn stem_corners(face: usize, rows: usize) -> [(usize, usize); 3] {
    let (i, j) = (face / 2 / rows, face / 2 % rows);
    if face % 2 == 0 { [(i, j), (i + 1, j), (i + 1, j + 1)] } else { [(i, j), (i + 1, j + 1), (i, j + 1)] }
}

fn pack_oct_u8(dir: Vec3) -> [u8; 2] {
    let length = dir.x.abs() + dir.y.abs() + dir.z.abs();
    if !(length > 0. && length.is_finite()) { return [128, 128]; }
    let (x, y) = (dir.x / length, dir.y / length);
    let fold = |a: f32, b: f32| (1. - b.abs()) * if a < 0. { -1. } else { 1. };
    let oct = if dir.z < 0. { [fold(x, y), fold(y, x)] } else { [x, y] };
    oct.map(|v| ((v * 0.5 + 0.5) * 255.).round().clamp(0., 255.) as u8)
}

fn wire_triangle<V: TileVertex>(out: &mut Vec<V>, points: [Vec3; 3], mat: &Material, tint: Vec3,
                                effect: [u8; 4]) -> Result<()> {
    let [a, b, c] = points;
    let n = (b - a).cross(c - a);
    if !n.is_finite() { return Err("invalid geometry".into()); }
    let Some(normal) = n.try_normalize() else { return Ok(()) };
    if out.len() >= MAX_VERTICES { return Err(GEOMETRY_LIMIT.into()); }
    let edges = [
        (a, b, a.distance(b)),
        (b, c, b.distance(c)),
        (c, a, c.distance(a)),
    ];
    let (p0, p1, shortest) = edges.into_iter().min_by(|u, v| u.2.total_cmp(&v.2)).unwrap();
    let longest = (a.distance(b)).max(b.distance(c)).max(c.distance(a));
    let color = (Vec3::from(mat.color) * tint).to_array();
    let w_phys;
    let encode: [[u8; 3]; 3];
    if longest < 2.2 * shortest {
        let centroid = (a + b + c) * (1. / 3.);
        w_phys = (longest * 0.866).clamp(0.002, 0.255);
        encode = points.map(|p| {
            let [ox, oy] = pack_oct_u8((p - centroid).normalize_or_zero());
            [ox, oy, 128]
        });
    } else {
        let w_vec = p1 - p0;
        let w_len = w_vec.length().max(1e-6);
        let w_dir = w_vec / w_len;
        w_phys = w_len.clamp(0.002, 0.255);
        encode = points.map(|p| {
            let sign = if (p - p0).dot(w_dir) <= 0.5 * w_len { -1. } else { 1. };
            let [ox, oy] = pack_oct_u8(w_dir * sign);
            [ox, oy, if sign < 0. { 0 } else { 255 }]
        });
    }
    let w_mm = (w_phys * 1000.).round().clamp(1., 255.) as u8;
    for (p, [ox, oy, u_side]) in points.into_iter().zip(encode) {
        out.push(V::wire(Vertex {
            position: p.to_array(),
            normal: normal.to_array(),
            color,
            surface: [mat.roughness, mat.metallic],
            effect: [ox, oy, u_side, effect[3]],
            grid: [w_mm, 0],
            padding: [0; 2],
        }));
    }
    Ok(())
}

fn pane_face<V: TileVertex>(out: &mut Vec<V>, vertices: &[Point], face: &[u32], (grid, wall, flags): (u8, &Material, u8),
                            seed_key: (u32, Option<u32>), sills: Option<&[[f32; 4]]>) -> Result<()> {
    const ERROR: &str = "invalid window grid";
    let first = face[0] as usize / 6 * 6;
    let corners = [0, 1, 2].map(|i| (face[i] as usize).wrapping_sub(first));
    if corners.iter().any(|&corner| corner >= 4) { return Err(ERROR.into()); }
    let six = vertices.get(first..first + 6).ok_or(ERROR)?;
    let panel = crate::grids::panel(six).ok_or(ERROR)?;
    let points = [0, 1, 2].map(|j| Vec3::from(six[corners[j]]));
    let Some(mut flat) = flat_triangle(points, wall, Vec3::ONE, [0, 0, 0, flags])? else { return Ok(()) };
    if out.len() >= MAX_VERTICES { return Err(GEOMETRY_LIMIT.into()); }
    let seed = crate::grids::pane_seed(seed_key.0, seed_key.1, (first / 6) as u32, six[0]);
    let apron = sills.is_some_and(|c| c[first..first + 2].iter().all(|d| (0.8..NO_CREASE).contains(&d[0])));
    let flags = flags | (u8::from(apron) << 6);
    for (v, &k) in flat.iter_mut().zip(&corners) {
        v.grid = [[0, 1, 3, 2][k] | (grid << 2), seed];
        v.effect = [panel.counts, panel.share[0], panel.share[1], flags];
    }
    out.extend(V::flat(flat));
    Ok(())
}

struct ModelPart {
    spec: Part,
    triangles: OnceLock<Vec<[Vec3; 3]>>,
}

fn part_transform(world: Mat4, p: &Part, repeat: u32) -> (Mat4, f32) {
    let angle = p.yaw + TAU * repeat as f32 / p.repeat as f32;
    let transform = world * Mat4::from_rotation_z(angle) * Mat4::from_translation(p.center.into())
        * Mat4::from_rotation_y(p.tilt) * Mat4::from_scale(p.size.into());
    (transform, angle)
}

pub(crate) struct Library {
    pub seed: u32,
    pub sea_floor: Option<SeaFloor>,
    materials: BTreeMap<String, Material>,
    models: BTreeMap<String, Vec<ModelPart>>,
    glazing: BTreeMap<String, glass::Glazing>,
    distant: BTreeMap<String, (String, f32)>,
    reach: BTreeMap<String, f32>,
    pub vertex_limit: usize,
    effects: crate::packs::Effects,
}

pub(crate) struct TileGeometry<V = Vertex> {
    pub vertices: Vec<V>,
    pub wires: Vec<V>,
    pub instances: Instances,
    pub blocks: Vec<Bounds>,
    pub facade_batches: bool,
    pub wire_bounds: Bounds,
    pub lights: Vec<Light>,
    pub features: Vec<(String, Range<u32>)>,
}

impl<V> TileGeometry<V> {
    pub fn count(&self) -> usize { self.draw_count() + self.wires.len() + self.instances.glass_corners() }

    pub fn draw_count(&self) -> usize { self.vertices.len() + self.instances.corners }
}

#[derive(Clone, Copy)]
enum Feature { Mesh(usize), Instance(usize) }

impl Feature {
    fn ordered(tile: &Tile) -> Vec<Self> {
        let mut order: Vec<_> = (0..tile.meshes.len()).map(Self::Mesh)
            .chain((0..tile.instances.len()).map(Self::Instance)).collect();
        order.sort_unstable_by(|a, b| a.id(tile).cmp(b.id(tile)));
        order
    }

    fn id(self, tile: &Tile) -> &str {
        match self {
            Self::Mesh(i) => &tile.meshes[i].id,
            Self::Instance(i) => &tile.instances[i].id,
        }
    }
}

pub(crate) struct TileBuild<V> {
    order: Vec<Feature>,
    mapped: BTreeMap<usize, (u8, Vec<[f32; 2]>)>,
    offset: usize,
    wire_start: usize,
    stretches: Stretches,
    output: TileGeometry<V>,
}

impl<V: TileVertex> TileBuild<V> {
    pub fn new(lib: &Library, tile: &Tile) -> Result<Self> {
        Self::begin(lib, tile, None)
    }

    pub fn begin(lib: &Library, tile: &Tile, models: Option<&Models>) -> Result<Self> {
        let order = Feature::ordered(tile);
        if order.first().is_some_and(|f| f.id(tile).is_empty())
            || order.windows(2).any(|p| p[0].id(tile) == p[1].id(tile)) {
            return Err("invalid feature ID".into());
        }
        if let Some(light) = &tile.light { light.check()?; }
        let lights = lib.tile_lights(&tile.lamps)?;
        // WebAssembly memory cannot shrink after a large allocation.
        let mut corners = tile.meshes.iter().map(|m| m.indices.len()).fold(0, usize::saturating_add);
        for item in &tile.instances {
            if let Some(cache) = models {
                let state = InstanceState::feature(item, lib.seed)?;
                if cache.for_pose(&state).is_ok() || lib.requires_shared(state.model) { continue; }
            }
            let input = lib.corners(&item.model);
            let panes = if V::DRAWN { lib.glazing(&item.model).map_or(0, |g| g.corners) } else { 0 };
            corners = corners.saturating_add(input.saturating_sub(panes));
        }
        Ok(Self::empty(order, lights, corners))
    }

    fn empty(order: Vec<Feature>, lights: Vec<Light>, corners: usize) -> Self {
        let output = TileGeometry {
            vertices: Vec::with_capacity(corners.min(MAX_VERTICES)),
            wires: Vec::new(),
            instances: Instances::default(),
            blocks: Vec::new(),
            facade_batches: false,
            wire_bounds: Bounds::EMPTY,
            features: Vec::with_capacity(order.len()),
            lights,
        };
        Self { order, mapped: BTreeMap::new(), offset: 0, wire_start: 0, stretches: Stretches::default(), output }
    }

    pub fn whole(lib: &Library, tile: &Tile) -> Result<TileGeometry<V>> {
        let mut build = Self::new(lib, tile)?;
        build.advance(lib, tile, usize::MAX)?;
        build.finish()
    }

    #[cfg(target_arch = "wasm32")]
    pub fn vertex_count(&self) -> usize { self.output.count() }

    pub fn finish(mut self) -> Result<TileGeometry<V>> {
        if self.output.features.len() != self.order.len() {
            return Err("incomplete tile geometry".into());
        }
        self.output.facade_batches &= self.output.blocks.len() > 4 && self.output.instances.poses.is_empty();
        self.output.instances.stretches = if self.output.facade_batches {
            self.stretches.dense_facades()
        } else {
            self.stretches.finish()
        };
        self.output.facade_batches &= matches!(self.output.instances.stretches.as_slice(), [(_, true)]);
        Ok(self.output)
    }

    pub fn advance(&mut self, lib: &Library, tile: &Tile, quota: usize) -> Result<bool> {
        self.expand(lib, tile, quota, None)
    }

    pub fn expand(&mut self, lib: &Library, tile: &Tile, mut quota: usize, models: Option<&Models>) -> Result<bool> {
        let TileGeometry { vertices, wires, features, lights, blocks, wire_bounds, instances, facade_batches } = &mut self.output;
        while let Some(&feature) = self.order.get(features.len()) {
            if quota < 3 { return Ok(false); }
            let start = features.last().map_or(0, |(_, range)| range.end);
            let before = vertices.len();
            let before_wires = wires.len();
            let mut sills = None;
            match feature {
                Feature::Mesh(i) => {
                    let m = &tile.meshes[i];
                    if let Some((_, reason)) = lib.glass_mesh(m) {
                        return Err(format!("tile {}, mesh {}: {reason}", tile.id, m.id));
                    }
                    if self.offset == 0 { self.wire_start = before_wires; }
                    let mat = lib.materials.get(&m.material);
                    let mut panels = if mat.is_none() { lib.panel_wall(&m.material) } else { None };
                    let sky = if lib.has_sky_visibility() {
                        let map = &lib.effects.sky_visibility;
                        let value = map.get(&m.material).copied();
                        if (value.is_some() && (m.blend.is_some() || m.creases.is_some()))
                            || m.blend.as_ref().is_some_and(|b| map.contains_key(&b.material))
                            || (panels.is_some() && m.material.split_once('/').is_some_and(|(_, wall)| map.contains_key(wall))) {
                            return Err(format!("skyVisibility requires a plain mesh without grids, blend or creases in {}", m.id));
                        }
                        value
                    } else { None };
                    let batch = panels.and_then(|_| crate::grids::batch_key(&m.id));
                    *facade_batches |= batch.is_some();
                    if mat.is_none() && panels.is_none() { return Err("unknown material".into()); }
                    if m.indices.is_empty() || m.indices.len() % 3 != 0 {
                        return Err("invalid triangle indices".into());
                    }
                    let is_wire = V::DRAWN && mat.is_some() && lib.is_wire(&m.material);
                    let bark = lib.is_bark(&m.material);
                    let mut variant = lib.variant(if panels.is_some() { m.material.split_once('/').map_or("", |(_, wall)| wall) } else { &m.material });
                    let under = m.blend.as_ref().map(|b| lib.under(m, b)).transpose()?;
                    let (mut effect, _) = lib.effect(&m.material, None, 0.);
                    let room = panels.is_none() && matches!(effect[3] >> 3, 16..24);
                    let creases = match &m.creases {
                        Some(c) => lib.creases(m, c)?,
                        None => None,
                    };
                    if !unit(m.ageing) { return Err(format!("invalid ageing in {}", m.id)); }
                    if V::DRAWN && m.ageing > 0. && under.is_none() {
                        if let Some((_, _, flags)) = &mut panels {
                            variant = aged_variant(flags, variant, m.ageing);
                            if batch.is_some() && m.id.contains("/panes/~grid1-") && matches!(variant, 24 | 25 | 27..=30) {
                                sills = creases;
                            }
                        } else if creases.is_some() || effect[3] >> 3 == Finish::Tiles.tag() {
                            variant = aged_variant(&mut effect[3], variant, m.ageing);
                        }
                    }
                    let count = (m.indices.len() - self.offset).min(quota - quota % 3);
                    let mapping = self.mapped.get(&i);
                    for face in m.indices[self.offset..self.offset + count].chunks_exact(3) {
                        let first = vertices.len();
                        if face.iter().any(|&i| i as usize >= m.vertices.len()) {
                            return Err("invalid triangle indices".into());
                        }
                        if let Some(mat) = mat {
                            let first = if V::DRAWN && room { shared_corner([0, 1, 2].map(|j| m.vertices[face[j] as usize].into())) } else { 0 };
                            let point = |j: usize| Vec3::from(m.vertices[face[(first + j) % 3] as usize]);
                            if is_wire {
                                wire_triangle(wires, [point(0), point(1), point(2)], mat, Vec3::ONE, effect)?;
                            } else {
                                triangle(vertices, [point(0), point(1), point(2)], mat, Vec3::ONE, effect)?;
                            }
                        } else if let Some(panel) = panels {
                            pane_face(vertices, &m.vertices, face, panel, (lib.seed, batch), sills)?;
                        }
                        if bark { for v in &mut vertices[first..] { v.bark([0; 3]); } }
                        if variant > 0 { for v in &mut vertices[first..] { v.variant(variant); } }
                        if room { for v in &mut vertices[first..] { v.room(); } }
                        if let Some((slot, uv)) = mapping {
                            for (v, &index) in vertices[first..].iter_mut().zip(face) {
                                v.mapped(*slot, uv[index as usize]);
                            }
                        }
                        if let Some(creases) = creases {
                            let away = [0, 1, 2].map(|j| creases[face[j] as usize]);
                            for (v, away) in vertices[first..].iter_mut().zip(away) { v.crease(away); }
                            if V::DRAWN && panels.is_none() { instances.feet.extend(instances::Foot::of_wall([0, 1, 2].map(|j| m.vertices[face[j] as usize]), away)); }
                        }
                        if let Some((weights, under)) = &under {
                            let weights = [0, 1, 2].map(|j| weights[face[j] as usize]);
                            if weights == [0.; 3] { continue; }
                            for (v, weight) in vertices[first..].iter_mut().zip(weights) { v.blend(weight, under); }
                        }
                    }
                    if let (Some(fraction), Some(mat)) = (sky, mat) {
                        for v in &mut vertices[before..] { v.sky(mat.roughness, fraction, None); }
                    }
                    quota -= count;
                    self.offset += count;
                    if self.offset == m.indices.len() {
                        self.offset = 0;
                        if !is_wire && vertices.len() + instances.corners == start as usize {
                            return Err("degenerate mesh".into());
                        }
                        if is_wire && wires.len() == self.wire_start {
                            return Err("degenerate mesh".into());
                        }
                        if variant == 26 && creases.is_none() && panels.is_none() {
                            V::roof(&mut vertices[start as usize - instances.corners..]);
                        }
                    }
                }
                Feature::Instance(i) => {
                    let item = &tile.instances[i];
                    let state = InstanceState::feature(item, lib.seed)?;
                    let glass = if V::DRAWN && lib.has_glass() {
                        lib.check_glass(state.model, Placement::Instance(&tile.id, &item.id))?
                    } else { None };
                    if let Some(g) = glass {
                        state.validate()?;
                        instances.glass.get_or_insert_with(Default::default)
                            .push(&item.id, state.model, state.world(), g)
                            .map_err(|why| why.describe(lib, state.model, Placement::Instance(&tile.id, &item.id)).message)?;
                    }
                    let sharing = models.map(|m| m.for_pose(&state)).transpose();
                    if let Some(g) = glass.filter(|g| g.only) {
                        quota = quota.saturating_sub(g.corners);
                    } else if let Ok(Some(model)) = sharing {
                        quota = quota.saturating_sub(model.input_corners);
                        let bounds = instances.push(model, &state, before, lib.vertex_limit, None, 0., Some(lights))?;
                        instances.stand(model, &state);
                        let end = before + instances.corners;
                        extend_blocks(blocks, start as usize, end, |_, _| bounds);
                    } else {
                        quota = quota.saturating_sub(lib.corners(&item.model).max(3));
                        let refusal = sharing.err().map(|why| (why, Placement::Instance(&tile.id, &item.id)));
                        lib.append(vertices, state, None, 0., Some(lights), refusal)?;
                    }
                }
            }
            if before_wires < wires.len() {
                wire_bounds.include(Bounds::new(&wires[before_wires..]));
            }
            if V::DRAWN {
                for i in (before..vertices.len()).step_by(3) { self.stretches.push(i + 3, vertices[i].need()); }
            }
            let end = vertices.len() + instances.corners;
            if end + wires.len() + instances.glass_corners() > lib.vertex_limit { return Err(GEOMETRY_LIMIT.into()); }
            if before < vertices.len() {
                let offset = instances.corners;
                extend_blocks(blocks, before + offset, end, |a, b| {
                    let mut bounds = Bounds::new(&vertices[a-offset..b-offset]);
                    if sills.is_some() { bounds.min.z -= BELOW_SILL; }
                    bounds
                });
            }
            if self.offset != 0 { return Ok(false); }
            features.push((feature.id(tile).to_owned(), start..end as u32));
        }
        Ok(true)
    }
}

fn shared_corner(points: [Vec3; 3]) -> usize {
    let long = |i: usize| points[i].distance_squared(points[(i + 1) % 3]);
    let i = (0..3).max_by(|&a, &b| long(a).total_cmp(&long(b))).unwrap_or(0);
    let j = (i + 1) % 3;
    let key = |k: usize| { let p = points[k]; [p.z, p.x, p.y] };
    if key(j) < key(i) { j } else { i }
}

fn extend_blocks(blocks: &mut Vec<Bounds>, mut at: usize, end: usize,
                 bounds: impl Fn(usize, usize) -> Bounds) {
    while at < end {
        let i = at / BLOCK as usize;
        if blocks.len() == i { blocks.push(Bounds::EMPTY); }
        let next = end.min((i + 1) * BLOCK as usize);
        blocks[i].include(bounds(at, next));
        at = next;
    }
}

impl Library {
    pub fn build(scene: Scene) -> Result<(Self, Vec<Tile>)> {
        let (lib, tiles) = Self::registry(scene)?;
        lib.check_materials()?;
        Ok((lib, tiles))
    }

    pub(crate) fn check_materials(&self) -> Result<()> {
        if let Some(issue) = self.atlas_problems().first() { return Err(issue.message.clone()); }
        for (name, glass) in &self.glazing {
            if let Some(why) = glass.problems.first() {
                return Err(why.describe(self, name, Placement::Model).message);
            }
        }
        Ok(())
    }

    pub(crate) fn registry(mut scene: Scene) -> Result<(Self, Vec<Tile>)> {
        if let Some(floor) = &scene.sea_floor { floor.check()?; }
        if scene.format != FORMAT || scene.generator != GENERATOR {
            return Err("unsupported format or generator".into());
        }
        let effects = crate::packs::resolve(&mut scene)?;
        for (id, m) in &scene.materials {
            if id.is_empty() || !m.color.into_iter().all(unit) || !unit(m.roughness) || !unit(m.metallic) {
                return Err(format!("invalid material {id}"));
            }
        }
        let distant: BTreeMap<_, _> = scene.models.iter()
            .filter_map(|(id, m)| m.distant.as_ref().map(|d| (id.clone(), (d.model.clone(), d.from)))).collect();
        for (id, (model, from)) in &distant {
            if !scene.models.contains_key(model) || !from.is_finite() || *from <= 0. || model == id
                || distant.get(model).is_some_and(|(_, next)| next <= from) {
                return Err(format!("invalid distant model in {id}"));
            }
        }
        let plain = |id: &str| effects.surfaces.get(id).is_none_or(|s| s >> 3 < 16) && !effects.emitters.contains_key(id)
            && !effects.wires.contains(id) && !effects.barks.contains(id);
        let mut reach = BTreeMap::new();
        for (id, model) in &scene.models {
            let blades = model.parts.iter().filter(|p| matches!(p.shape, Shape::Blade)).count();
            if blades == 0 && model.reach.is_none() { continue; }
            if model.parts.iter().any(|p| matches!(p.shape, Shape::Blade) && effects.glass.contains_key(&p.material)) {
                continue;
            }
            if model.parts.iter().any(|p| effects.sky_visibility.contains_key(&p.material)) {
                return Err(format!("skyVisibility cannot be used on blades in {id}"));
            }
            let Some(far) = model.reach.filter(|r| (1.0..=255.0).contains(r) && blades == model.parts.len()
                && model.distant.is_none() && model.parts.iter().all(|p| plain(&p.material))) else {
                return Err(format!("invalid blades in {id}"));
            };
            reach.insert(id.clone(), far);
        }
        if distant.values().any(|(model, _)| reach.contains_key(model)) { return Err("blades cannot stand in for a model".into()); }
        let mut models = BTreeMap::new();
        for (id, model) in scene.models {
            if id.is_empty() || model.parts.is_empty() { return Err("empty model".into()); }
            let mut parts = Vec::with_capacity(model.parts.len());
            for p in model.parts {
                if !scene.materials.contains_key(&p.material) || !positive(p.size)
                    || !(1..=64).contains(&p.repeat) || (!effects.glass.contains_key(&p.material) && !valid_facets(&p))
                    || !p.taper.is_finite() || p.taper < 0.
                    || !Vec3::from(p.center).is_finite() || !p.yaw.is_finite() || !p.tilt.is_finite()
                    || p.sides.is_some_and(|n| !matches!(p.shape, Shape::Stem) || !(3..=32).contains(&n))
                    || p.flare.is_some_and(|f| !matches!(p.shape, Shape::Stem) || !(0.0..=2.0).contains(&f)) {
                    return Err(format!("invalid part in {id}"));
                }
                parts.push(ModelPart { spec: p, triangles: OnceLock::new() });
            }
            models.insert(id, parts);
        }
        let mut lib = Self { seed: scene.seed, sea_floor: scene.sea_floor, materials: scene.materials, models,
            glazing: BTreeMap::new(), distant, reach, effects, vertex_limit: MAX_VERTICES };
        lib.glazing = glass::Glazing::build(&lib);
        Ok((lib, scene.tiles))
    }

    fn has_stand_in(&self, model: &str) -> bool {
        self.distant.contains_key(model) || self.distant.values().any(|(other, _)| other == model)
    }

    pub fn weather_seeds(&self) -> [u32; 2] {
        ["rain", "snow"].map(|kind| decision(self.seed, "sky", kind, 0))
    }

    pub fn has_wires(&self) -> bool { !self.effects.wires.is_empty() }

    pub fn is_wire(&self, material: &str) -> bool { self.effects.wires.contains(material) }

    pub fn is_bark(&self, material: &str) -> bool { self.effects.barks.contains(material) }

    fn variant(&self, material: &str) -> u8 { self.effects.variants.get(material).copied().unwrap_or_default() }

    fn under<'a>(&self, mesh: &Mesh, blend: &'a crate::MeshBlend) -> Result<(&'a [f32], Under)> {
        let plain = |id: &str| {
            let material = self.materials.get(id)?;
            let flags = self.effects.surfaces.get(id).copied().unwrap_or_default();
            let ground = flags >> 3 < 16 && !matches!(flags >> 3, 12 | 15) && material.metallic == 0.
                && !self.effects.emitters.contains_key(id) && !self.is_wire(id) && !self.is_bark(id)
                && self.variant(id) != Finish::Retroreflective.variant();
            ground.then_some((material, flags))
        };
        if blend.weights.len() != mesh.vertices.len() || !blend.weights.iter().copied().all(unit) || plain(&mesh.material).is_none() {
            return Err(format!("invalid blend in {}", mesh.id));
        }
        let (material, flags) = plain(&blend.material).ok_or_else(|| format!("invalid blend in {}", mesh.id))?;
        Ok((&blend.weights, Under {
            color: material.color.map(|c| (c * 255.).round() as u8),
            roughness: (material.roughness * 255.).round() as u8,
            finish: match self.variant(&blend.material) & 31 { 0 => flags >> 3, v => 31 + v } << 2 | flags >> 1 & 3,
            turn: self.variant(&blend.material) >> 5,
        }))
    }

    fn creases<'a>(&self, mesh: &Mesh, creases: &'a [[f32; 4]]) -> Result<Option<&'a [[f32; 4]]>> {
        if mesh.blend.is_some() || creases.len() != mesh.vertices.len() || creases.as_flattened().iter().any(|v| v.is_nan()) {
            return Err(format!("invalid creases in {}", mesh.id));
        }
        let id = &mesh.material;
        let solid = self.effects.surfaces.get(id).is_none_or(|s| s >> 3 < 12)
            && !self.effects.emitters.contains_key(id) && !self.is_wire(id) && !self.is_bark(id);
        Ok(solid.then_some(creases))
    }

    pub fn has_bark(&self) -> bool { self.models.values().flatten().any(|p| self.is_bark(&p.spec.material)) }

    pub fn has_sky_visibility(&self) -> bool { !self.effects.sky_visibility.is_empty() }

    pub fn rare(&self, tile: &Tile) -> Rare {
        let finish = |id: &str| self.effects.surfaces.get(id).copied().unwrap_or_default();
        let mut rare = Rare::default();
        for m in &tile.meshes {
            rare.logs |= self.is_bark(&m.material);
            let Some(blend) = &m.blend else { continue };
            let (a, b) = (finish(&m.material), finish(&blend.material));
            rare.rock |= a >> 3 == ROCK || b >> 3 == ROCK;
            rare.weather |= (a ^ b) & 6 != 0;
        }
        rare
    }

    pub fn card_styles(&self) -> &[crate::cards::Style] { &self.effects.cards }

    pub fn leaves(&self, material: &str) -> Option<(Point, usize)> {
        let style = (self.effects.surfaces.get(material)? >> 3).checked_sub(crate::cards::FIRST)?;
        Some((self.materials.get(material)?.color, style.into()))
    }

    pub fn grid_styles(&self) -> Vec<crate::grids::Style> {
        self.effects.grids.iter().map(|(_, style)| *style).collect()
    }

    fn panel_wall(&self, material: &str) -> Option<(u8, &Material, u8)> {
        let (name, wall) = material.split_once('/')?;
        let grid = self.effects.grids.iter().position(|(n, _)| n == name)?;
        let flags = self.effects.surfaces.get(wall).copied().unwrap_or_default();
        let flags = if flags >> 3 >= 16 { flags & 6 } else { flags & !1 };
        Some((grid as u8, self.materials.get(wall)?, flags))
    }

    fn tile_lights(&self, lamps: &[TileLamp]) -> Result<Vec<Light>> {
        if lamps.len() > 65_536 { return Err("too many tile lamps".into()); }
        let mut lights = Vec::with_capacity(lamps.len());
        for lamp in lamps {
            let emitter = self.effects.emitters.get(&lamp.material).ok_or("unknown tile lamp emitter")?;
            let at = Vec3::from(lamp.at);
            if !at.is_finite() { return Err("invalid tile lamp position".into()); }
            let light = if let Some(angle) = lamp.facing {
                let tag = self.effects.surfaces.get(&lamp.material).map_or(0, |s| s >> 3);
                if !angle.is_finite() || emitter.trigger != Trigger::Night || emitter.reach != 0.
                    || (tag != Finish::Window as u8 && tag != Finish::ArchedWindow as u8) {
                    return Err("facing requires a finite angle and a night window with zero reach".into());
                }
                Light::tile_window(emitter, at, angle)
            } else {
                if emitter.trigger != Trigger::Downlight || emitter.reach <= 0. || emitter.reach > 64. {
                    return Err("tile lamps require a downlight with reach in (0, 64]".into());
                }
                Light::tile_lamp(emitter, at)
            };
            if emitter.radiance != [0.; 3] { lights.push(light); }
        }
        Ok(lights)
    }

    fn effect(&self, material: &str, signals: Option<&Signals>, seconds: f32)
        -> ([u8; 4], Option<&Emitter>) {
        let emitter = self.effects.emitters.get(material);
        let mut value = emission(emitter, signals, seconds);
        value[3] |= self.effects.surfaces.get(material).copied().unwrap_or_default();
        (value, emitter)
    }

    fn corners(&self, model: &str) -> usize {
        self.models.get(model).into_iter().flatten().map(|part| {
            let count = match part.spec.shape {
                Shape::Box | Shape::TaperedBox => 48,
                Shape::Frustum => 96,
                Shape::Crown => 192,
                Shape::Card => 6,
                Shape::Facets => 3 * part.spec.triangles.as_ref().map_or(0, Vec::len),
                Shape::Blade => if part.spec.taper == 0. { 3 } else { 9 },
                Shape::Stem => 6 * stem_sides(&part.spec) * (stem_rows(&part.spec).len() - 1),
            };
            count * part.spec.repeat as usize
        }).fold(0, usize::saturating_add)
    }

    pub fn tile(&self, tile: &Tile) -> Result<TileGeometry> {
        TileBuild::whole(self, tile)
    }

    #[cfg(test)]
    fn actors(&self, frame: &Frame, dynamics: Option<&FrameDynamics>, out: &mut Vec<Vertex>,
              lights: Option<&mut Vec<Light>>) -> Result<()> {
        self.collect_actors(frame, dynamics, out, lights, None, None)
    }

    pub fn moving_actors(&self, frame: &Frame, dynamics: Option<&FrameDynamics>, out: &mut Vec<GpuVertex>,
                         lights: Option<&mut Vec<Light>>, batches: (&Models, &mut Instances),
                         close: Option<(&crate::CloseView, Vec3, &mut Vec<Point>)>) -> Result<()> {
        let Some((view, pupil, offsets)) = close else {
            return self.collect_actors(frame, dynamics, out, lights, Some(batches), None);
        };
        offsets.clear();
        self.collect_actors(frame, dynamics, out, lights, Some(batches), Some((&view.actor_offsets, offsets)))?;
        let eye = Vec3::from(frame.camera.eye);
        for vertex in out {
            let p = Vec3::from(vertex.position);
            offsets.push(vertex.position);
            vertex.position = (p + eye).to_array();
        }
        if pupil != Vec3::ZERO {
            for p in offsets { *p = (Vec3::from(*p) - pupil).to_array(); }
        }
        Ok(())
    }

    fn collect_actors<V: TileVertex>(&self, frame: &Frame, dynamics: Option<&FrameDynamics>, out: &mut Vec<V>,
                  mut lights: Option<&mut Vec<Light>>, mut batches: Option<(&Models, &mut Instances)>,
                  mut relative: Option<(&[Point], &mut Vec<Point>)>) -> Result<()> {
        out.clear();
        if let Some((_, instances)) = &mut batches { instances.clear(); }
        let mut stretches = Stretches::default();
        let mut glass_corners = 0usize;
        for i in frame.ordered_actors(dynamics)?.into_values() {
            let a = &frame.actors[i];
            let mut state = InstanceState::actor(a, dynamics);
            if V::DRAWN && self.has_glass() {
                if let Some(g) = self.glazing(state.model) {
                    glass_corners += g.corners;
                    if glass_corners + out.len() + batches.as_ref().map_or(0, |(_, b)| b.corners) > MAX_VERTICES {
                        return Err(GEOMETRY_LIMIT.into());
                    }
                    if g.only { state.validate()?; continue; }
                }
            }
            let signals = dynamics.and_then(|data| data.signals.get(&a.id));
            let refusal = if let Some((models, instances)) = &mut batches {
                match models.for_pose(&state) {
                    Ok(model) => {
                        instances.push(model, &state, out.len(), MAX_VERTICES - glass_corners, signals, frame.seconds, lights.as_deref_mut())?;
                        if let Some((offsets, poses)) = &mut relative { poses.push(offsets[i]); }
                        continue;
                    }
                    Err(why) => Some((why, Placement::Actor(&a.id))),
                }
            } else { None };
            let before = out.len();
            if let Some((offsets, _)) = &relative {
                state.validate()?;
                state.at = offsets[i];
                let first = lights.as_ref().map_or(0, |v| v.len());
                self.append(out, state, signals, frame.seconds, lights.as_deref_mut(), refusal)?;
                if let Some(sources) = &mut lights {
                    for lamp in &mut sources[first..] {
                        for (v, eye) in lamp.position.iter_mut().zip(frame.camera.eye) { *v += eye; }
                    }
                }
            } else {
                self.append(out, state, signals, frame.seconds, lights.as_deref_mut(), refusal)?;
            }
            for i in (before..out.len()).step_by(3) { stretches.push(i + 3, out[i].need()); }
            if glass_corners + out.len() + batches.as_ref().map_or(0, |(_, i)| i.corners) > MAX_VERTICES {
                return Err(GEOMETRY_LIMIT.into());
            }
        }
        if let Some((_, instances)) = &mut batches { instances.stretches = stretches.finish(); }
        Ok(())
    }

    fn requires_shared(&self, model: &str) -> bool {
        self.models.get(model).is_some_and(|parts| parts.iter().any(|p| {
            matches!(p.spec.shape, Shape::Blade) || matches!(p.spec.shape, Shape::Card)
                && self.effects.surfaces.get(&p.spec.material).is_some_and(|s| s & CUTOUT == CUTOUT)
        }))
    }

    fn append<V: TileVertex>(&self, out: &mut Vec<V>, state: InstanceState<'_>, signals: Option<&Signals>,
              seconds: f32, mut lights: Option<&mut Vec<Light>>, refusal: Option<(GeometryProblem, Placement)>) -> Result<()> {
        state.validate()?;
        if V::DRAWN && self.requires_shared(state.model) {
            return Err(match refusal {
                Some((why, at)) => why.describe(self, state.model, at).message,
                None => format!("model {} requires shared geometry for cut-out cards or blades", state.model),
            });
        }
        let world = state.world();
        self.visit_parts(state.model, world, V::DRAWN, |p, transform, triangles, outward| {
            let color = if p.fixed_color { Vec3::ONE } else { Vec3::from(state.tint) };
            let (effect, emitter) = self.effect(&p.material, signals, seconds);
            let before = out.len();
            let (mat, bark) = (&self.materials[&p.material], self.is_bark(&p.material));
            for (index, &corners) in triangles.iter().enumerate() {
                Face { part: p, transform, corners, index, outward, bark, variant: self.variant(&p.material), reach: 0. }.add(out, mat, color, effect)?;
            }
            if let Some(&fraction) = self.effects.sky_visibility.get(&p.material) {
                for v in &mut out[before..] { v.sky(mat.roughness, fraction, None); }
            }
            if let (Some(e), Some(sources)) = (emitter, lights.as_deref_mut()) {
                if e.reach > 0. && e.radiance != [0.; 3] && effect[3] & 1 != 0 && out.len() > before {
                    sources.push(Light::new(e, transform.transform_point3(Vec3::ZERO),
                        world.transform_vector3(Vec3::Y)));
                }
            }
            Ok(())
        })
    }

    fn visit_parts(&self, model: &str, world: Mat4, opaque: bool,
                   mut visit: impl FnMut(&Part, Mat4, &[[Vec3; 3]], Vec3) -> Result<()>) -> Result<()> {
        let parts = self.models.get(model).ok_or("unknown model")?;
        let cards = || parts.iter().map(|p| &p.spec).filter(|p| matches!(p.shape, Shape::Card));
        let middle = cards().map(|p| p.center[2]).sum::<f32>() / cards().count().max(1) as f32;
        for part in parts {
            let p = &part.spec;
            if opaque && self.effects.glass.contains_key(&p.material) { continue; }
            let triangles = part.triangles.get_or_init(|| unit_triangles(p));
            for j in 0..p.repeat {
                let (transform, angle) = part_transform(world, p, j);
                let [x, y, z] = p.center;
                let outward = Mat4::from_rotation_z(angle).transform_vector3(Vec3::new(x, y, z - middle));
                visit(p, transform, triangles, world.transform_vector3(outward))?;
            }
        }
        Ok(())
    }
}

fn unit_triangles(p: &Part) -> Vec<[Vec3; 3]> {
    if let Some(faces) = &p.triangles {
        return faces.iter().map(|t| t.map(Vec3::from)).collect();
    }
    if matches!(p.shape, Shape::Card) {
        let [a, b, c, d] = [(0.5, -0.5), (0.5, 0.5), (-0.5, 0.5), (-0.5, -0.5)].map(|(x, y)| Vec3::new(x, y, 0.));
        return vec![[a, b, c], [a, c, d]];
    }
    if matches!(p.shape, Shape::Blade) {
        if p.taper == 0. { return vec![[Vec3::new(0., -0.5, 0.), Vec3::new(0., 0.5, 0.), Vec3::new(1., 0., 1.)]]; }
        let half = 0.5 * p.taper;
        let [a, b, c, d, tip] = [(0., -0.5, 0.), (0., 0.5, 0.), (0.25, half, 0.5), (0.25, -half, 0.5), (1., 0., 1.)].map(|(x, y, z)| Vec3::new(x, y, z));
        return vec![[a, b, c], [a, c, d], [d, c, tip]];
    }
    let mut triangles = Vec::new();
    let sides = match p.shape {
        Shape::Box | Shape::TaperedBox => 4,
        Shape::Stem => stem_sides(p),
        _ => 8,
    };
    let stem = if matches!(p.shape, Shape::Stem) { stem_rows(p) } else { Vec::new() };
    let rows = if matches!(p.shape, Shape::Crown) { 4 } else { stem.len().max(2) - 1 };
    let point = |i: usize, j: usize| {
        let angle = TAU * (i % sides) as f32 / sides as f32;
        let (s,c) = angle.sin_cos();
        let h = j as f32 / rows as f32;
        match p.shape {
            Shape::Box | Shape::TaperedBox => {
                let side = if j > 0 && matches!(p.shape, Shape::TaperedBox) { p.taper } else { 1. };
                Vec3::new([side,-side,-side,side][i%4], [side,side,-side,-side][i%4], 2.*h-1.) * 0.5
            }
            Shape::Stem => Vec3::new(c * stem[j].1, s * stem[j].1, stem[j].0 - 0.5),
            Shape::Frustum => {
                let r = 0.5 * (1. + (p.taper-1.)*h);
                Vec3::new(c*r,s*r,h-0.5)
            }
            Shape::Crown => {
                if j == 0 || j == rows { return Vec3::Z * (h-0.5); }
                let (z,r) = (PI*(h-0.5)).sin_cos();
                Vec3::new(c*r,s*r,z) * 0.5
            }
            Shape::Card | Shape::Blade | Shape::Facets => Vec3::ZERO,
        }
    };
    for i in 0..sides {
        for j in 0..rows {
            let (a,b,c,d) = (point(i,j),point(i+1,j),point(i+1,j+1),point(i,j+1));
            triangles.push([a,b,c]);
            triangles.push([a,c,d]);
        }
        if rows == 1 && !matches!(p.shape, Shape::Stem) {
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
    fn only_cards_carry_a_leaf_pattern_and_face_away_from_the_crown() {
        let leaf = Material { color: [0.3, 0.4, 0.2], roughness: 0.9, metallic: 0. };
        let points = [Vec3::ZERO, Vec3::X, Vec3::X + Vec3::Y];
        let effect = [0, 0, 0, crate::cards::FIRST << 3 | 4];
        let (mut solid, mut baked, mut leaves) = (Vec::<Vertex>::new(), Vec::<Vertex>::new(), Vec::<GpuVertex>::new());
        triangle(&mut solid, points, &leaf, Vec3::ONE, effect).unwrap();
        card(&mut baked, points, 0, Vec3::new(0., 3., 0.), &leaf, Vec3::ONE, effect).unwrap();
        card(&mut leaves, points, 0, Vec3::new(0., 3., 0.), &leaf, Vec3::ONE, effect).unwrap();
        assert!(solid.iter().all(|v| v.effect[3] == 4 && v.surface == [0.9, 0.]));
        assert!(baked.iter().all(|v| v.surface == [0.9, 0.] && v.normal == [0., 1., 0.]));
        assert!(leaves.iter().all(|v| v.effect == effect && v.normal == [0, 32767]));
        assert_eq!([0, 1, 2].map(|i| leaves[i].surface), [[0, 0], [65535, 0], [65535, 65535]]);
    }

    #[test]
    fn sliced_uploads_keep_cpu_order_and_block_extents_through_degenerate_faces() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let indices = &mut scene.tiles[0].meshes[0].indices;
        *indices = [0, 0, 0, 0, 1, 2, 0, 2, 3].repeat(590);
        let (library, tiles) = Library::build(scene).unwrap();
        let tile = &tiles[0];
        let reference = library.tile(tile).unwrap();
        let expected: Vec<_> = reference.vertices.iter().map(GpuVertex::from).collect();
        for quota in [3, 10, 1024, 1536, 65536] {
            let mut build = TileBuild::<GpuVertex>::new(&library, tile).unwrap();
            while !build.advance(&library, tile, quota).unwrap() {}
            let result = build.finish().unwrap();
            assert_eq!(bytemuck::cast_slice::<_, u8>(&result.vertices), bytemuck::cast_slice::<_, u8>(&expected));
            assert_eq!(result.features, reference.features);
            assert_eq!(result.blocks.len(), reference.vertices.len().div_ceil(BLOCK as usize));
            for (bounds, points) in result.blocks.iter().zip(reference.vertices.chunks(BLOCK as usize)) {
                let b = Bounds::new(points);
                assert_eq!((bounds.min, bounds.max), (b.min, b.max));
            }
        }
        let mut partial = TileBuild::<GpuVertex>::new(&library, tile).unwrap();
        assert!(!partial.advance(&library, tile, 3).unwrap());
        assert_eq!(partial.finish().err().unwrap(), "incomplete tile geometry");
    }

    #[test]
    fn a_wire_mesh_needs_one_drawable_triangle_across_all_upload_slices() {
        let scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let (mut library, mut tiles) = Library::build(scene).unwrap();
        let tile = &mut tiles[0];
        tile.instances.clear();
        library.effects.wires.insert(tile.meshes[0].material.clone());
        tile.meshes[0].indices.extend([0, 0, 0]);
        let expected = TileBuild::<GpuVertex>::whole(&library, tile).unwrap();
        let mut build = TileBuild::<GpuVertex>::new(&library, tile).unwrap();
        assert!(!build.advance(&library, tile, 6).unwrap());
        assert!(build.advance(&library, tile, 3).unwrap());
        let result = build.finish().unwrap();
        assert_eq!(result.wires.len(), 6);
        assert_eq!(bytemuck::cast_slice::<_, u8>(&result.wires), bytemuck::cast_slice::<_, u8>(&expected.wires));
        assert_eq!((result.wire_bounds.min, result.wire_bounds.max), (expected.wire_bounds.min, expected.wire_bounds.max));

        tile.meshes.push(Mesh { id: "second".into(), indices: vec![0; 6], ..tile.meshes[0].clone() });
        let mut build = TileBuild::<GpuVertex>::new(&library, tile).unwrap();
        assert!(!build.advance(&library, tile, 12).unwrap());
        assert_eq!(build.advance(&library, tile, 3).unwrap_err(), "degenerate mesh");
    }

    #[test]
    fn only_a_drawable_triangle_can_exceed_the_vertex_limit() {
        #[derive(Clone)]
        struct Count;
        impl From<Vertex> for Count {
            fn from(_: Vertex) -> Self { Count }
        }
        impl TileVertex for Count {
            fn position(&self) -> Point { [0.; 3] }
        }
        let mut out = vec![Count; MAX_VERTICES];
        let material = Material { color: [1.; 3], roughness: 1., metallic: 0. };
        let mut add = |b| triangle(&mut out, [Vec3::ZERO, b, Vec3::Y], &material, Vec3::ONE, [0; 4]);
        assert!(add(Vec3::ZERO).is_ok());
        assert_eq!(add(Vec3::NAN).unwrap_err(), "invalid geometry");
        assert_eq!(add(Vec3::X).unwrap_err(), GEOMETRY_LIMIT);
    }

    #[test]
    fn a_rejected_late_slice_cannot_finish_a_mesh() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let tile = &mut scene.tiles[0];
        tile.instances.clear();
        tile.meshes[0].indices[4] = 999;
        let (library, tiles) = Library::build(scene).unwrap();
        let mut build = TileBuild::<GpuVertex>::new(&library, &tiles[0]).unwrap();
        assert!(!build.advance(&library, &tiles[0], 3).unwrap());
        assert_eq!(build.advance(&library, &tiles[0], 3).unwrap_err(), "invalid triangle indices");
        assert!(build.finish().is_err());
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
        let TileGeometry { vertices: still, features, .. } = library.tile(&tiles[0]).unwrap();
        let shared = parts[0].triangles.get().unwrap().as_ptr();
        assert_eq!(parts[0].triangles.get().unwrap().len(), 32);
        assert_eq!(parts[1].triangles.get().unwrap().len(), 64);
        let mut frame: Frame = serde_json::from_str(include_str!("../fixtures/frame.json")).unwrap();
        frame.actors = tiles[0].instances.iter().rev().map(|i| Actor {
            id: i.id.clone(), model: i.model.clone(), at: i.at, yaw: i.yaw,
            scale: i.scale, tint: [1.; 3],
        }).collect();
        let mut moving = Vec::new();
        library.actors(&frame, None, &mut moving, None).unwrap();
        assert_eq!(bytes(&still), bytes(&moving));

        frame.actors[0].at[0] += 2.;
        frame.actors[0].tint = [0.5, 0.8, 1.];
        library.actors(&frame, None, &mut moving, None).unwrap();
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
    fn a_tapered_shade_can_keep_its_color_on_a_tinted_stand() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let parts = &mut scene.models.get_mut("tower").unwrap().parts;
        assert!(!parts[0].fixed_color);
        assert!(serde_json::to_value(&parts[0]).unwrap().get("fixedColor").is_none());
        parts[1] = serde_json::from_str(r#"{
            "shape":"taperedBox","material":"felt","center":[0,0,3],"size":[2,4,1],
            "yaw":0,"tilt":0,"repeat":1,"taper":0.5,"fixedColor":true
        }"#).unwrap();
        let (library, _) = Library::build(scene).unwrap();
        let mut frame: Frame = serde_json::from_str(include_str!("../fixtures/frame.json")).unwrap();
        frame.actors.push(Actor {
            id: "stand".into(), model: "tower".into(), at: [0.; 3], yaw: 0.,
            scale: [1.; 3], tint: [0.; 3],
        });
        let mut vertices = Vec::new();
        library.actors(&frame, None, &mut vertices, None).unwrap();
        assert_eq!(vertices[0].color, [0.; 3]);
        let shade = &vertices[vertices.len()-48..];
        assert!(shade.iter().all(|v| v.color == [0.18, 0.52, 0.42]));
        assert_eq!(shade[0].position, [1., 2., 2.5]);
        assert_eq!(shade[2].position, [-0.5, 1., 3.5]);
        let mut plain = library.models["tower"][1].spec.clone();
        plain.shape = Shape::Box;
        assert_eq!(unit_triangles(&plain)[0][2], Vec3::new(-0.5, 0.5, 0.5));
    }

    #[test]
    fn blades_stand_across_their_foot_and_models_of_them_need_a_reach() {
        let fixture = |taper: f32| {
            let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
            let blade: Part = serde_json::from_value(serde_json::json!({
                "shape": "blade", "material": "clay", "center": [0.2, 0, -0.1], "size": [0.3, 0.04, 0.8], "yaw": 0, "tilt": 0, "repeat": 2, "taper": taper
            })).unwrap();
            let tower = scene.models.get_mut("tower").unwrap();
            (tower.parts, tower.reach) = (vec![blade], Some(40.));
            scene
        };
        for (taper, corners) in [(0., 3), (0.8, 9)] {
            let (library, _) = Library::build(fixture(taper)).unwrap();
            assert_eq!(library.corners("tower"), 2 * corners);
            let state = || InstanceState { model: "tower", at: [0.; 3], yaw: 0., tilt: None, scale: [1.; 3], tint: [1.; 3] };
            let mut baked = Vec::<Vertex>::new();
            library.append(&mut baked, state(), None, 0., None, None).unwrap();
            assert!(library.append(&mut Vec::<GpuVertex>::new(), state(), None, 0., None, None).is_err());
            let (_, drawn) = instances::Models::build(&library);
            assert_eq!((baked.len(), drawn.len()), (2 * corners, 2 * corners));
            let tip = baked[..corners].iter().map(|v| Vec3::from(v.position)).max_by(|a, b| a.z.total_cmp(&b.z)).unwrap();
            assert!(tip.abs_diff_eq(Vec3::new(0.5, 0., 0.7), 1e-5), "{tip}");
            assert!(baked.iter().all(|v| v.normal[2] > 0.99));
            assert!(drawn.iter().all(|v| v.effect[0] == 40 && v.effect[2] <= 20));
            assert_eq!([0, 65535].map(|up| drawn.iter().filter(|v| v.surface[0] == up).count()), [if taper == 0. { 4 } else { 6 }, 2]);
        }
        let refused = |change: &dyn Fn(&mut Scene)| { let mut scene = fixture(0.); change(&mut scene); Library::build(scene).is_err() };
        assert!(!refused(&|_| ()));
        for reach in [None, Some(0.), Some(256.), Some(f32::NAN)] { assert!(refused(&|s| s.models.get_mut("tower").unwrap().reach = reach), "{reach:?}"); }
        assert!(refused(&|s| { let m = s.models.get_mut("tower").unwrap(); let mut p = m.parts[0].clone(); p.shape = Shape::Box; m.parts.push(p); }));
        assert!(refused(&|s| s.models.get_mut("tower").unwrap().parts[0].shape = Shape::Card));
        assert!(refused(&|s| { let lawn = s.models["tower"].clone(); s.models.insert("lawn".into(), lawn); s.models.get_mut("tower").unwrap().distant = Some(Distant { model: "lawn".into(), from: 9. }); }));
    }

    #[test]
    fn a_stem_is_smooth_and_open_and_carries_its_bark_only_to_the_renderer() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let stem: Part = serde_json::from_str(r#"{
            "shape":"stem","material":"clay","center":[0,0,2],"size":[1,1,4],
            "yaw":0,"tilt":0,"repeat":1,"taper":0.5,"sides":12,"flare":0.4
        }"#).unwrap();
        assert_eq!(serde_json::to_value(&stem).unwrap()["sides"], 12);
        scene.models.get_mut("tower").unwrap().parts = vec![stem.clone()];
        let (mut library, _) = Library::build(scene.clone()).unwrap();
        let state = || InstanceState { model: "tower", at: [0.; 3], yaw: 0., tilt: None, scale: [1.; 3], tint: [1.; 3] };
        let mut plain = Vec::<Vertex>::new();
        library.append(&mut plain, state(), None, 0., None, None).unwrap();
        assert_eq!((plain.len(), library.corners("tower")), (12 * 2 * 6, 12 * 2 * 6));
        for v in &plain {
            let (p, n) = (Vec3::from(v.position), Vec3::from(v.normal));
            assert!((n.length() - 1.).abs() < 1e-5 && n.truncate().normalize().dot(p.truncate().normalize()) > 0.9999 && n.z > 0., "{p} {n}");
            assert!(plain.iter().all(|w| w.position != v.position || Vec3::from(w.normal).distance(n) < 1e-5));
        }
        let widest = |low: f32, high: f32| plain.iter().filter(|v| (low..=high).contains(&v.position[2]))
            .map(|v| Vec3::from(v.position).truncate().length()).fold(0., f32::max);
        assert!((widest(0., 0.) - 0.7).abs() < 1e-5 && (widest(4., 4.) - 0.25).abs() < 1e-5 && widest(1., 2.) < 0.5);

        library.effects.surfaces.insert("clay".into(), (Finish::Timber as u8) << 3);
        library.effects.barks.insert("clay".into());
        let (mut baked, mut drawn) = (Vec::<Vertex>::new(), Vec::<GpuVertex>::new());
        library.append(&mut baked, state(), None, 0., None, None).unwrap();
        library.append(&mut drawn, state(), None, 0., None, None).unwrap();
        assert!(baked.iter().zip(&plain).all(|(a, b)| a.canonical() == b.canonical()));
        assert!(drawn.iter().all(|v| v.color[3] == BARK && v.effect[1] == 157));
        for i in [0, 2] { assert_eq!(drawn.iter().map(|v| v.effect[i]).min(), Some(0)); }
        assert_eq!([0, 2].map(|i| drawn.iter().map(|v| v.effect[i]).max()), [Some(255), Some(40)]);
        for face in drawn.chunks(3) { assert!(face.iter().map(|v| v.effect[0]).max().unwrap() - face.iter().map(|v| v.effect[0]).min().unwrap() <= 22); }
        let (_, shared) = instances::Models::build(&library);
        assert!(shared.iter().any(|v| v.color[3] & 128 != 0) && library.has_bark());

        library.effects.barks.clear();
        assert!(!library.has_bark());
        baked.clear();
        library.append(&mut baked, state(), None, 0., None, None).unwrap();
        assert!(baked.iter().zip(&plain).all(|(a, b)| a.canonical() == b.canonical()));
        drawn.clear();
        library.append(&mut drawn, state(), None, 0., None, None).unwrap();
        assert!(drawn.chunks(3).all(|f| f[0].normal == f[1].normal && f[0].normal == f[2].normal));

        let radius = |tilt| {
            let rows = stem_rows(&Part { center: [0., 0., 1.], tilt, ..stem.clone() });
            let ((low, wide), (high, thin)) = (rows[0], rows[1]);
            (high * 4., wide + (thin - wide) * (0.25 - low) / (high - low))
        };
        assert!((radius(0.).0 - 2.5).abs() < 1e-5 && (radius(0.).1 - 0.7).abs() < 1e-5, "{:?}", radius(0.));
        assert!((radius(0.1).0 - 1.5).abs() < 1e-5);

        for (shape, sides, flare) in [(Shape::Stem, Some(2), None), (Shape::Stem, Some(33), None), (Shape::Stem, None, Some(-0.1)),
            (Shape::Frustum, Some(8), None), (Shape::Box, None, Some(0.))] {
            scene.models.get_mut("tower").unwrap().parts = vec![Part { shape, sides, flare, ..stem.clone() }];
            assert!(Library::build(scene.clone()).is_err(), "{shape:?} {sides:?} {flare:?}");
        }
    }

    #[test]
    fn repeated_parts_keep_the_original_transform_order_and_normals() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let part = Part {
            shape: Shape::Box, material: "clay".into(), center: [0.7, 0., 0.2],
            size: [1., 0.3, 0.5], tilt: 0.25, yaw: 0.5, repeat: 2, taper: 1., fixed_color: false, sides: None, flare: None, triangles: None,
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
        library.actors(&frame, None, &mut vertices, None).unwrap();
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
    fn a_local_tilt_rotates_scaled_geometry_before_heading_and_translation() {
        let scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let (library, _) = Library::build(scene).unwrap();
        let input: FrameInput = serde_json::from_str(include_str!("../fixtures/dynamic.json")).unwrap();
        let (mut frame, data) = input.into_parts();
        let mut data = data.unwrap();
        let mut flat = Vec::new();
        frame.actors[0].at = [0.; 3];
        frame.actors[0].yaw = 0.;
        library.actors(&frame, None, &mut flat, None).unwrap();
        let [x, y, yaw] = [0.2, -0.3, 0.8];
        let at = Vec3::new(4., -1., 3.);
        frame.actors[0].at = at.into();
        frame.actors[0].yaw = yaw;
        data.tilts.insert(frame.actors[0].id.clone(), [x, y]);
        let mut other = frame.actors[0].clone();
        other.id = "stationary".into();
        frame.actors.insert(0, other);
        let mut tilted = Vec::new();
        library.actors(&frame, Some(&data), &mut tilted, None).unwrap();
        assert_eq!(tilted.len(), 2 * flat.len());
        for (i, v) in flat.iter().enumerate() {
            let p = Vec3::from(v.position);
            let rotated = glam::Quat::from_rotation_x(x) * p;
            let rotated = glam::Quat::from_rotation_y(y) * rotated;
            let heading = glam::Quat::from_rotation_z(yaw);
            assert!(Vec3::from(tilted[i].position).abs_diff_eq(at + heading * rotated, 1e-5));
            assert!(Vec3::from(tilted[i + flat.len()].position).abs_diff_eq(at + heading * p, 1e-5));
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
        library.actors(&frame, None, &mut first, None).unwrap();
        frame.actors.reverse();
        library.actors(&frame, None, &mut second, None).unwrap();
        let mut expected = Vec::new();
        for actor in [a.clone(), b] {
            let mut single = Vec::new();
            frame.actors = vec![actor];
            library.actors(&frame, None, &mut single, None).unwrap();
            assert!(!single.is_empty());
            expected.extend(single);
        }
        for actual in [first, second] {
            assert_eq!(bytes(&actual), bytes(&expected));
        }
        frame.actors = vec![a.clone(), a];
        assert_eq!(library.actors(&frame, None, &mut expected, None).unwrap_err(), "invalid actor ID");
        frame.actors[0].id.clear();
        assert_eq!(library.actors(&frame, None, &mut expected, None).unwrap_err(), "invalid actor ID");
    }

    #[test]
    fn window_grids_take_their_glass_from_the_highest_pack() {
        let pack = |id: &str, red: f32, more: serde_json::Value, priority| {
            let glass = |r: f32| serde_json::json!({"color": [r, 0.2, 0.2], "roughness": 0.5, "metallic": 0.6});
            let mut pack = serde_json::json!({"format": 1, "id": id, "version": "1", "models": {},
                "materials": {"glass": glass(red), "warm": glass(0.8), "arch": glass(0.6), "shade": glass(0.4)},
                "finishes": {"glass": "window", "warm": "window", "arch": "archedWindow", "shade": "window"},
                "weather": {"wet": ["shade"], "snow": []},
                "lighting": {"fixtures": {}, "emitters": {"warm": {"trigger": "night", "radiance": [4, 2, 1], "reach": 0}}}});
            pack.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            let text = pack.to_string();
            Source { sha256: content_hash(&text), text, priority }
        };
        let grids = serde_json::json!({"windowGrids": {
            "plain": {"glazing": "glass"}, "arches": {"glazing": "arch"},
            "lights": {"glazing": "glass", "occupied": {"glazing": "warm", "fraction": 0.25}}}});
        let higher = serde_json::json!({"windowGrids": {"plain": {"glazing": "arch"}}});
        let library = |packs: Vec<Source>| {
            let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
            scene.packs = packs;
            Library::build(scene).unwrap().0
        };
        let style = |library: &Library, name: &str| -> Vec<f32> {
            let at = library.effects.grids.iter().position(|(n, _)| n == name).unwrap();
            bytemuck::cast_slice(&library.grid_styles()[at..=at]).to_vec()
        };
        let one = library(vec![pack("low", 0.2, grids.clone(), 0)]);
        let plain = style(&one, "plain");
        assert_eq!((plain[0], plain[7], plain[9]), (51. / 255., 0., 0.));
        assert_eq!((&plain[12..22], plain[22]), (&plain[..10], 0.));
        assert_eq!(style(&one, "arches")[9], 1.);
        let lights = style(&one, "lights");
        assert_eq!((lights[12], lights[19], lights[22]), (204. / 255., 1., 0.25));
        assert!(lights[16] > lights[17] && lights[17] > lights[18] && lights[18] > 0.);

        for swap in [false, true] {
            let mut packs = vec![pack("low", 0.2, grids.clone(), 0), pack("high", 0.2, higher.clone(), 1)];
            if swap { packs.reverse(); }
            assert_eq!(style(&library(packs), "plain")[9], 1.);
        }
        assert_eq!(one.effects.surfaces["shade"] >> 3, Finish::Window as u8);
        assert_eq!(one.panel_wall("plain/shade").unwrap().2, 2);
    }

    #[test]
    fn window_panels_keep_their_layout_and_seed_in_every_slice() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let material = |color: f32| serde_json::json!({"color": [color, color, color], "roughness": 0.5, "metallic": 0.6});
        let text = serde_json::json!({"format": 1, "id": "city", "version": "1", "models": {},
            "materials": {"glass": material(0.2), "warm": material(0.8), "plaster": material(0.4)},
            "finishes": {"glass": "archedWindow", "warm": "archedWindow", "plaster": "plaster"},
            "weather": {"wet": ["plaster"], "snow": []},
            "lighting": {"fixtures": {}, "emitters": {"warm": {"trigger": "night", "radiance": [4, 2, 1], "reach": 0}}},
            "windowGrids": {"w": {"glazing": "glass", "occupied": {"glazing": "warm", "fraction": 0.25}}}}).to_string();
        scene.packs = vec![Source { sha256: content_hash(&text), text, priority: 0 }];
        let panel = |id: &str| Mesh {
            id: id.into(), material: "w/plaster".into(), indices: vec![0, 1, 2, 0, 2, 3], ageing: 0., blend: None, creases: None,
            vertices: vec![[1., -0.045, 1.], [11., -0.045, 1.], [11., -0.045, 5.5], [1., -0.045, 5.5],
                           [3., -0.045, 2.5], [5., -0.045, 4.]],
        };
        scene.tiles[0].meshes = vec![panel("a"), panel("b")];
        scene.tiles[0].instances.clear();
        let (library, tiles) = Library::build(scene).unwrap();
        let style = library.grid_styles();
        assert_eq!(style.len(), 1);
        assert_eq!(bytemuck::cast_slice::<_, f32>(&style)[9..12], [1., 0., 0.]);
        assert_eq!(bytemuck::cast_slice::<_, f32>(&style)[20..23], [(0.6f32 * 65535.).round() / 65535., 1., 0.25]);

        let mut build = TileBuild::<GpuVertex>::new(&library, &tiles[0]).unwrap();
        while !build.advance(&library, &tiles[0], 3).unwrap() {}
        let drawn = build.finish().unwrap().vertices;
        let baked: Vec<GpuVertex> = library.tile(&tiles[0]).unwrap().vertices.iter().map(GpuVertex::from).collect();
        assert_eq!(bytemuck::cast_slice::<_, u8>(&drawn), bytemuck::cast_slice::<_, u8>(&baked));
        assert_eq!(drawn.len(), 12);
        let seed = crate::grids::seed(42, [1., -0.045, 1.]);
        for (v, corner) in drawn.iter().zip([0, 1, 3, 0, 3, 2].into_iter().cycle()) {
            assert_eq!(v.color, [102, 102, 102, corner]);
            assert_eq!(v.effect, [2 | (1 << 4), 128, 128, (Finish::Plaster as u8) << 3 | 2]);
            assert_eq!(v.surface, [0x80ff, u16::from_be_bytes([4 << 5, seed])]);
        }
        let placed = |name, offset| {
            let mut tile = tiles[0].clone();
            let mut m = panel(name);
            for corner in &mut m.vertices { corner[0] += offset; }
            tile.meshes = vec![m];
            TileBuild::<GpuVertex>::whole(&library, &tile).unwrap().vertices[0].surface[1] as u8
        };
        assert_eq!(placed("one/~grid1-48f03a65/window-grid", 0.), placed("two/~grid1-48f03a65/window-grid", -512.));
        assert_eq!(placed("old/window-grid", 0.), seed);
        assert_eq!(placed("old/window-grid", -512.), crate::grids::seed(42, [-511., -0.045, 1.]));
        let mut tile = tiles[0].clone();
        tile.meshes[0].ageing = 1.;
        let aged = TileBuild::<GpuVertex>::whole(&library, &tile).unwrap().vertices;
        for (v, base) in aged[..6].iter().zip(&drawn) {
            assert_eq!(v.effect[..3], base.effect[..3]);
            assert_eq!(v.effect[3], 7 << 3 | 2);
            assert_eq!(v.surface, [base.surface[0], base.surface[1] | (24 << 8)]);
            assert_eq!(v.color, base.color);
        }
        tile.meshes[0].id = "a/panes/~grid1-48f03a65/window-grid".into();
        for (height, apron) in [(0.15, false), (1., true), (99., false)] {
            tile.meshes[0].creases = Some(vec![[height, 99., 99., 99.]; 6]);
            let city = TileBuild::<GpuVertex>::whole(&library, &tile).unwrap();
            assert!(city.vertices[..6].iter().all(|v| (v.effect[3] & 64 != 0) == apron));
            if apron { assert!(city.blocks[0].min.z <= 1. - BELOW_SILL); }
        }
        let (ordinary, tiles) = Library::build(serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap()).unwrap();
        let geometry = ordinary.tile(&tiles[0]).unwrap();
        assert!(geometry.vertices.iter().all(|v| GpuVertex::from(v).color[3] == 255));
    }

    #[test]
    fn ageing_distinguishes_a_roof_valley_from_a_ridge() {
        let fold = |middle, side| {
            let a = [0., -1., middle];
            let b = [0., 1., middle];
            let mut vertices = [a, b, [-2., 0., side], b, a, [2., 0., side]].map(|position| GpuVertex {
                position, normal: [0; 2], color: [255; 4], surface: [0; 2], effect: [0; 4],
            });
            GpuVertex::roof(&mut vertices);
            vertices.map(|v| v.color[3])
        };
        assert_eq!(fold(0., 1.), [129, 129, 246, 129, 129, 246]);
        assert_eq!(fold(1., 0.), [246, 246, 128, 246, 246, 128]);
        assert_eq!(fold(0., 0.), [128; 6]);
    }

    #[test]
    fn ageing_keeps_finish_and_weather_in_the_compact_vertex() {
        let finishes = [Finish::Plaster, Finish::Brick, Finish::Tiles, Finish::Concrete,
            Finish::WeatheredConcrete, Finish::WeatheredPlaster, Finish::WeatheredBrick];
        let tags = finishes.map(|f| if f.variant() == 0 { f.tag() } else { 31 + f.variant() });
        assert!(include_str!("world.wgsl").contains(&format!("const AGE_TAGS = array<u32, 7>({});",
            tags.map(|t| t.to_string()).join(", "))));
        for (i, finish) in finishes.into_iter().enumerate() {
            let original = finish.tag() << 3 | 6;
            let mut flags = original;
            assert_eq!(aged_variant(&mut flags, finish.variant(), 0.), finish.variant());
            assert_eq!(flags, original);
            assert_eq!(aged_variant(&mut flags, finish.variant(), 0.5), 24 + i as u8);
            assert_eq!(flags, 4 << 3 | 6);
        }
        let mut flags = Finish::RoofingFelt.tag() << 3;
        assert_eq!(aged_variant(&mut flags, Finish::RoofingFelt.variant(), 1.), Finish::RoofingFelt.variant());
        assert_eq!(flags, Finish::Concrete.tag() << 3);
    }

    #[test]
    fn creases_keep_their_distances_and_leave_the_vertices_alone() {
        let away = |code: u8| if code == 255 { f32::INFINITY } else { 42. * (f32::from(code) / 254.).powi(2) - 2. };
        for (metres, error) in [(-2., 0.01), (-1., 0.03), (0., 0.04), (0.3, 0.05), (1., 0.05), (10., 0.1), (39.9, 0.2)] {
            assert!((away(crease_code(metres)) - metres).abs() <= error, "{metres}: {}", away(crease_code(metres)));
        }
        assert_eq!([-9., NO_CREASE, 99., f32::INFINITY].map(crease_code), [0, 255, 255, 255]);

        let wall = |creases| {
            let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
            let material = scene.tiles[0].meshes[0].material.clone();
            scene.tiles[0].instances.clear();
            scene.tiles[0].meshes = vec![Mesh { id: "wall".into(), material, ageing: 0., blend: None, creases, indices: vec![0, 1, 2, 0, 2, 3],
                vertices: vec![[0., 0., -1.], [8., 0., -1.], [8., 0., 6.], [0., 0., 6.]] }];
            let (library, tiles) = Library::build(scene).unwrap();
            let mut build = TileBuild::<GpuVertex>::new(&library, &tiles[0])?;
            while !build.advance(&library, &tiles[0], usize::MAX)? {}
            build.finish()
        };
        let plain = wall(None).unwrap();
        assert!(plain.instances.feet.is_empty());
        let tile = wall(Some(vec![[-1., 7., 99., 8.], [-1., 7., 99., 0.], [6., 0., 99., 0.], [6., 0., 99., 8.]])).unwrap();
        assert_eq!(tile.instances.feet.len(), 1);
        for (a, b) in tile.vertices.iter().zip(&plain.vertices) {
            assert_eq!((a.position, a.normal, &a.color[..3], a.surface[1], a.effect[3]), (b.position, b.normal, &b.color[..3], b.surface[1], b.effect[3]));
            assert_eq!((a.color[3], a.effect[2]), (CREASED, 255));
            assert_eq!(a.surface[0] >> 8, b.surface[0] / 257);
        }
        assert_eq!(wall(Some(vec![[0.; 4]; 3])).err().unwrap(), "invalid creases in wall");
        assert_eq!(wall(Some(vec![[0., f32::NAN, 0., 0.]; 4])).err().unwrap(), "invalid creases in wall");
    }

    #[test]
    fn only_windows_in_walls_have_rooms() {
        let text = serde_json::json!({"format": 1, "id": "city", "version": "1", "finishes": {"glass": "window"},
            "materials": {"glass": {"color": [0.2, 0.2, 0.2], "roughness": 0.2, "metallic": 0}},
            "models": {"tram": {"parts": [{"shape": "box", "material": "glass", "center": [0, 0, 1], "size": [2, 8, 2], "yaw": 0, "tilt": 0, "repeat": 1, "taper": 1}]}}}).to_string();
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        scene.packs = vec![Source { sha256: content_hash(&text), text, priority: 0 }];
        scene.tiles[0].instances.clear();
        let mesh = |id: &str, vertices: [Point; 4]| Mesh { id: id.into(), material: "glass".into(), ageing: 0., blend: None, creases: None, indices: vec![0, 1, 2, 0, 2, 3], vertices: vertices.to_vec() };
        scene.tiles[0].meshes = vec![
            mesh("flat", [[0., 0., 4.], [1., 0., 4.], [1., 1., 4.], [0., 1., 4.]]),
            mesh("sloped", [[0., 0., 5.], [1., 0., 5.], [1., 1., 6.], [0., 1., 6.]]),
            mesh("upright", [[0., 0., 1.], [1., 0., 1.], [1., 0., 3.], [0., 0., 3.]]),
        ];
        let (library, tiles) = Library::build(scene).unwrap();
        let mut build = TileBuild::<GpuVertex>::new(&library, &tiles[0]).unwrap();
        while !build.advance(&library, &tiles[0], usize::MAX).unwrap() {}
        let codes: Vec<u8> = build.finish().unwrap().vertices.iter().map(|v| v.color[3]).collect();
        assert_eq!(codes, [[255; 6], [255; 6], [ROOM; 6]].concat());
        let frame: crate::Frame = serde_json::from_value(serde_json::json!({ "tick": 0, "seconds": 0,
            "camera": { "eye": [0, -9, 3], "target": [0, 0, 1], "up": [0, 0, 1], "fovY": 0.8, "near": 0.1, "far": 100, "focus": 9, "blur": 0 },
            "actors": [{ "id": "t", "model": "tram", "at": [0, 0, 0], "yaw": 0.4, "scale": [1, 2, 1], "tint": [1, 1, 1] }] })).unwrap();
        let mut moving = Vec::<GpuVertex>::new();
        library.collect_actors(&frame, None, &mut moving, None, None, None).unwrap();
        assert!(!moving.is_empty() && moving.iter().all(|v| v.color[3] == 255));
    }

    #[test]
    fn pane_corners_match_across_both_diagonals_and_preserve_emission_and_weather() {
        let material = Material { color: [0.4; 3], roughness: 0.3, metallic: 0.1 };
        let a = Vec3::new(340., -270., 50.);
        let b = a + Vec3::new(1.2, 0.8, 0.);
        let points = [a, b, b + Vec3::Z * 2., a + Vec3::Z * 2.];
        let corners = [0, 8, 24, 16];
        for finish in [Finish::Window, Finish::ArchedWindow] {
            let mask = ((finish as u8) << 3) | 7;
            let mut out: Vec<Vertex> = Vec::new();
            for face in [[0, 1, 2], [0, 2, 3], [0, 1, 3], [1, 2, 3]] {
                out.clear();
                triangle(&mut out, face.map(|i| points[i]), &material, Vec3::ONE, [10, 4, 2, mask]).unwrap();
                assert_eq!(out.len(), 3);
                for (v, i) in out.iter().zip(face) {
                    assert_eq!(v.effect, [10, 4, 2, mask | corners[i]]);
                }
            }
        }
    }

    #[test]
    fn finishing_a_surface_preserves_weather_until_the_material_is_replaced() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let mut pack = serde_json::json!({
            "format": 1, "id": "course", "version": "1", "models": {},
            "materials": {"clay": scene.materials.remove("clay").unwrap()},
            "weather": {"wet": ["clay"], "snow": []},
            "finishes": {"clay": "tiles"}
        });
        let source = |text: String, priority| Source { sha256: content_hash(&text), text, priority };
        scene.packs.push(source(pack.to_string(), 0));
        let (library, _) = Library::build(scene.clone()).unwrap();
        assert_eq!(library.effect("clay", None, 1.).0[3], 2 | ((Finish::Tiles as u8) << 3));
        let mut fields = scene.clone();
        pack["finishes"]["clay"] = serde_json::json!("soil");
        fields.packs[0] = source(pack.to_string(), 0);
        let (earth, tiles) = Library::build(fields).unwrap();
        assert_eq!(earth.effect("clay", None, 1.).0[3], 2 | ((Finish::Grain as u8) << 3));
        let mut mesh = tiles[0].meshes[0].clone();
        mesh.material = "clay".into();
        let tile = Tile { id: "field".into(), meshes: vec![mesh], instances: vec![], lamps: vec![], light: None };
        let [plain, marked] = [&library, &earth].map(|l| TileBuild::<GpuVertex>::whole(l, &tile).unwrap().vertices);
        assert!(plain.iter().all(|v| v.surface[1] == 0) && marked.iter().all(|v| v.surface[1] == u16::from(Finish::Soil.variant())));
        assert!(plain.iter().zip(&marked).all(|(a, b)| (a.position, a.normal) == (b.position, b.normal)));
        pack["id"] = serde_json::json!("solid");
        pack.as_object_mut().unwrap().remove("finishes");
        scene.packs.insert(0, source(pack.to_string(), 1));
        let (overridden, _) = Library::build(scene).unwrap();
        assert_eq!(overridden.effect("clay", None, 1.).0[3], 2);
        assert_eq!(overridden.variant("clay"), 0);
    }

    #[test]
    fn facets_keep_winding_scale_and_counts_in_shared_models() {
        let make = |shape, triangles| {
            let mut s: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
            let p = Part { shape, triangles, center: [0., 0., 2.], size: [1., 2., 3.],
                yaw: 0., tilt: 0., repeat: 1, fixed_color: true, ..s.models["tower"].parts[0].clone() };
            s.models.get_mut("tower").unwrap().parts = vec![p];
            Library::build(s)
        };
        let triangle = [[0.; 3], [0., 0.5, 0.], [0., 0., 0.5]];
        let (lib, _) = make(Shape::Facets, Some(vec![triangle])).unwrap();
        let state = InstanceState { model: "tower", at: [0.; 3], yaw: 0., tilt: None, scale: [1.; 3], tint: [1.; 3] };
        let mut baked = Vec::<Vertex>::new();
        lib.append(&mut baked, state, None, 0., None, None).unwrap();
        assert_eq!(baked.iter().map(|v| v.position).collect::<Vec<_>>(), [[0.,0.,2.], [0.,1.,2.], [0.,0.,3.5]]);
        assert_eq!(baked[0].normal, [1.,0.,0.]);
        assert_eq!(lib.corners("tower"), 3);
        assert_eq!(Models::build(&lib).0.parts("tower").unwrap()[0].len(), 3);
        assert!(make(Shape::Facets, None).is_err());
        assert!(make(Shape::Box, Some(vec![triangle])).is_err());
        for invalid in [vec![], vec![[[0.; 3]; 3]], vec![triangle; 2049], vec![[triangle[0], triangle[1], [0.,0.,1.1]]]] {
            assert!(make(Shape::Facets, Some(invalid)).is_err());
        }
    }

    #[test]
    fn retroreflective_models_have_no_emitters_and_share_the_plain_material_layout() {
        let mut s: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let mut pack = serde_json::json!({
            "format": 1, "id": "foil", "version": "1", "models": {},
            "materials": {"clay": s.materials.remove("clay").unwrap()},
            "finishes": {"clay": "retroreflective"}
        });
        let source = |text: String| Source { sha256: content_hash(&text), text, priority: 1 };
        s.packs.push(source(pack.to_string()));
        let (lib, tiles) = Library::build(s.clone()).unwrap();
        assert_eq!(lib.effect("clay", None, 0.).0, [0; 4]);
        assert!(lib.tile(&tiles[0]).unwrap().lights.is_empty());
        let mark = lib.variant("clay");
        assert_eq!(mark, Finish::Retroreflective.variant());
        assert!(include_str!("world.wgsl").contains(&format!("const RETROREFLECTIVE: u32 = {}u;", 31 + mark)));
        let (models, vertices) = Models::build(&lib);
        let face = models.parts("tower").unwrap()[0].start;
        assert_eq!(vertices[face as usize].surface[1] as u8, mark);
        pack["lighting"] = serde_json::json!({"fixtures": {}, "emitters": {
            "clay": {"trigger": "night", "radiance": [1,1,1], "reach": 1}
        }});
        s.packs[0] = source(pack.to_string());
        assert!(Library::build(s).is_err());
    }

    #[test]
    fn weather_masks_follow_the_winning_material_and_do_not_activate_headlights() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let mut pack = serde_json::json!({
            "format": 1, "id": "coat", "version": "1", "models": {},
            "materials": {"clay": scene.materials.remove("clay").unwrap()},
            "weather": {"wet": ["clay"], "snow": ["clay"]},
            "lighting": {"fixtures": {}, "emitters": {
                "clay": {"trigger": "headlights", "radiance": [4,2,1], "reach": 12}
            }}
        });
        let source = |text: String, priority| Source { sha256: content_hash(&text), text, priority };
        scene.packs.push(source(pack.to_string(), 0));
        let (library, tiles) = Library::build(scene.clone()).unwrap();
        assert_eq!(library.effect("clay", None, 1.).0, [0, 0, 0, 6]);
        assert_eq!(library.effect("felt", None, 1.).0, [0; 4]);
        assert!(library.tile(&tiles[0]).unwrap().lights.is_empty());
        assert_ne!(library.weather_seeds()[0], library.weather_seeds()[1]);
        pack["id"] = serde_json::json!("dry");
        pack.as_object_mut().unwrap().remove("weather");
        scene.packs.insert(0, source(pack.to_string(), 1));
        let (overridden, _) = Library::build(scene).unwrap();
        assert_eq!(overridden.effect("clay", None, 1.).0, [0; 4]);
        assert_eq!(overridden.weather_seeds(), library.weather_seeds());
    }

    #[test]
    fn black_fixtures_do_not_displace_active_lamps() {
        let scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let (mut library, mut tiles) = Library::build(scene).unwrap();
        let tile = &mut tiles[0];
        let mut dark = library.models["tower"][0].spec.clone();
        dark.repeat = 8;
        let mut bright = dark.clone();
        bright.repeat = 1;
        bright.center = [4., 0., 1.5];
        bright.material = "felt".into();
        tile.instances.truncate(1);
        library.models.insert("tower".into(), [dark, bright].into_iter().map(|spec| {
            ModelPart { spec, triangles: OnceLock::new() }
        }).collect());
        for (id, radiance) in [("clay", [0.; 3]), ("felt", [1.; 3])] {
            library.effects.emitters.insert(id.into(), Emitter { radiance, reach: 10., trigger: Trigger::Night });
        }
        let result = library.tile(tile).unwrap();
        assert_eq!(result.lights.len(), 1);
        assert_eq!(result.lights[0].position, [4., 0., 1.5, 10.]);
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
    fn packed_vertices_keep_direction_color_and_surface() {
        assert_eq!(std::mem::size_of::<GpuVertex>(), 28);
        let unfold = |[x, y]: [i16; 2]| {
            let (x, y) = (f32::from(x) / 32767., f32::from(y) / 32767.);
            let z = 1. - x.abs() - y.abs();
            let fold = (-z).max(0.);
            let side = |v: f32| v - if v >= 0. { fold } else { -fold };
            Vec3::new(side(x), side(y), z).normalize()
        };
        let pack = |normal: Vec3| GpuVertex::from(&Vertex {
            position: [1., 2., 3.], normal: normal.to_array(), color: [0., 0.72, 1.],
            surface: [0.35, 1.], effect: [1, 2, 3, 4], grid: NO_GRID, padding: [0; 2],
        });
        for axis in [Vec3::X, Vec3::Y, Vec3::Z] {
            assert_eq!(unfold(pack(axis).normal), axis);
            assert_eq!(unfold(pack(-axis).normal), -axis);
        }
        for i in 0..2000 {
            let (z, turn) = (1. - (i as f32 + 0.5) / 1000., i as f32 * 2.399963);
            let r = (1. - z * z).sqrt();
            let normal = Vec3::new(r * turn.cos(), r * turn.sin(), z).normalize();
            let error = (unfold(pack(normal).normal) - normal).length();
            assert!(error < 1e-4, "{normal} is off by {error}");
        }
        let v = pack(Vec3::Z);
        assert_eq!((v.position, v.color, v.effect), ([1., 2., 3.], [0, 184, 255, 255], [1, 2, 3, 4]));
        assert_eq!(v.surface, [22937, 0xff00]);
    }

    #[test]
    fn a_tile_reserves_its_vertices_once() {
        let scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let (library, tiles) = Library::build(scene).unwrap();
        assert!(!tiles[0].meshes.is_empty() && !tiles[0].instances.is_empty());
        let corners = tiles[0].meshes.iter().map(|m| m.indices.len()).sum::<usize>()
            + tiles[0].instances.iter().map(|i| library.corners(&i.model)).sum::<usize>();
        let vertices = library.tile(&tiles[0]).unwrap().vertices;
        assert!(vertices.len() <= corners);
        assert_eq!(vertices.capacity(), corners);
    }

    #[test]
    fn wire_materials_split_to_wire_buffers_and_encode_width_and_expansion() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        scene.materials.insert("cable".into(), Material { color: [0.2, 0.24, 0.22], roughness: 0.5, metallic: 0.8 });
        let source_text = serde_json::json!({
            "format": 1, "id": "wires", "version": "1",
            "materials": { "cable": { "color": [0.2, 0.24, 0.22], "roughness": 0.5, "metallic": 0.8 } },
            "models": {},
            "finishes": { "cable": "wire" }
        }).to_string();
        scene.packs.push(crate::Source {
            sha256: crate::packs::content_hash(&source_text),
            text: source_text,
            priority: 1,
        });
        scene.materials.remove("cable");
        scene.tiles[0].meshes.push(Mesh {
            id: "catenary".into(),
            material: "cable".into(),
            vertices: vec![[0., -0.025, 5.5], [12., -0.025, 5.5], [12., 0.025, 5.5], [0., 0.025, 5.5]],
            indices: vec![0, 1, 2, 0, 2, 3],
            ageing: 0., blend: None, creases: None,
        });
        let baked = library_and_count(&scene);
        assert_eq!(baked, 0);

        let (lib, tiles) = Library::build(scene).unwrap();
        assert!(lib.has_wires() && lib.is_wire("cable"));
        let mut build = TileBuild::<GpuVertex>::begin(&lib, &tiles[0], None).unwrap();
        assert!(build.expand(&lib, &tiles[0], usize::MAX, None).unwrap());
        let geom = build.finish().unwrap();
        assert_eq!(geom.wires.len(), 6);
        assert!(geom.wire_bounds.min.z > 5.4 && geom.wire_bounds.max.z < 5.6);
        assert!(geom.wires.iter().all(|v| v.color[3] == 50 && v.effect[3] == 0));
        assert!(geom.wires.iter().any(|v| v.effect[2] == 0) && geom.wires.iter().any(|v| v.effect[2] == 255));
        assert_eq!(geom.wires[0].surface, [(0.5_f32 * 65535.).round() as u16, (0.8_f32 * 65535.).round() as u16]);

        fn library_and_count(scene: &Scene) -> usize {
            let (lib, tiles) = Library::build(scene.clone()).unwrap();
            let cpu = lib.tile(&tiles[0]).unwrap();
            cpu.wires.len()
        }
    }
}
