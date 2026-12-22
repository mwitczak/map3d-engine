use crate::*;
use crate::lighting::{emission, Light};
use glam::{Mat4, Vec3};
use std::collections::BTreeMap;
use std::f32::consts::{PI, TAU};
use std::ops::Range;
use std::sync::OnceLock;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Vertex {
    pub position: Point,
    normal: Point,
    color: Point,
    surface: [f32; 2],
    effect: [u8; 4],
}

impl Vertex {
    // GPU-only material flags do not alter the canonical public layout.
    pub fn canonical(&self) -> [f32; 11] {
        let [x, y, z] = self.position;
        let [nx, ny, nz] = self.normal;
        let [r, g, b] = self.color;
        let [roughness, metallic] = self.surface;
        [x, y, z, nx, ny, nz, r, g, b, roughness, metallic]
    }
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
    fn feature(i: &'a Instance, seed: u32) -> Result<Self> {
        if !unit(i.variation) { return Err("invalid variation".into()); }
        let draw = |domain| (decision(seed, &i.id, domain, 0) >> 8) as f32 / 16777216.;
        let factor = 1. + i.variation * (draw("scale")-0.5);
        Ok(Self {
            model: &i.model, at: i.at, tint: [1.; 3], tilt: None,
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

// Each half of an upright rectangular pane contains both horizontal and
// vertical extremes. Recover its UV corners even when the diagonal changes.
fn pane_corners(points: [Vec3; 3], normal: Vec3) -> [u8; 3] {
    let along = Vec3::Z.cross(normal);
    let u = points.map(|p| (p - points[0]).dot(along));
    let v = points.map(|p| p.z);
    let middle = |[a, b, c]: [f32; 3]| 0.5 * a.min(b).min(c) + 0.5 * a.max(b).max(c);
    let (x, y) = (middle(u), middle(v));
    std::array::from_fn(|i| (u8::from(u[i] > x) << 3) | (u8::from(v[i] > y) << 4))
}

fn triangle(out: &mut Vec<Vertex>, points: [Vec3; 3], mat: &Material, tint: Vec3, effect: [u8; 4]) -> Result<()> {
    let [a, b, c] = points;
    let n = (b-a).cross(c-a);
    if !n.is_finite() || out.len() >= MAX_VERTICES {
        return Err("invalid or oversized geometry".into());
    }
    let Some(normal) = n.try_normalize() else { return Ok(()) };
    let color = Vec3::from(mat.color) * tint;
    let mut vertices = points.map(|p| Vertex {
        position: p.to_array(), normal: normal.to_array(), color: color.to_array(),
        surface: [mat.roughness, mat.metallic], effect,
    });
    if effect[3] & 128 != 0 {
        if normal.z.abs() < 0.001 {
            for (v, corner) in vertices.iter_mut().zip(pane_corners(points, normal)) {
                v.effect[3] |= corner;
            }
        } else {
            for v in &mut vertices { v.effect[3] &= 7; }
        }
    }
    out.extend(vertices);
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
    effects: crate::packs::Effects,
}

pub(crate) struct TileGeometry {
    pub vertices: Vec<Vertex>,
    pub lights: Vec<Light>,
    pub features: Vec<(String, Range<u32>)>,
}

impl Library {
    pub fn build(mut scene: Scene) -> Result<(Self, Vec<Tile>)> {
        if scene.format != FORMAT || scene.generator != GENERATOR {
            return Err("unsupported format or generator".into());
        }
        let effects = crate::packs::resolve(&mut scene)?;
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
        let lib = Self { seed: scene.seed, materials: scene.materials, models, effects };
        Ok((lib, scene.tiles))
    }

    pub fn weather_seeds(&self) -> [u32; 2] {
        ["rain", "snow"].map(|kind| decision(self.seed, "sky", kind, 0))
    }

    fn effect(&self, material: &str, signals: Option<&Signals>, seconds: f32)
        -> ([u8; 4], Option<&Emitter>) {
        let emitter = self.effects.emitters.get(material);
        let mut value = emission(emitter, signals, seconds);
        value[3] |= self.effects.surfaces.get(material).copied().unwrap_or_default();
        (value, emitter)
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
        let mut out = Vec::new();
        let mut lights = Vec::new();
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
                    let (effect, _) = self.effect(&m.material, None, 0.);
                    let before = out.len();
                    for face in m.indices.chunks_exact(3) {
                        let point = |i: usize| Vec3::from(m.vertices[face[i] as usize]);
                        triangle(&mut out, [point(0), point(1), point(2)], mat, Vec3::ONE, effect)?;
                    }
                    if out.len() == before { return Err("degenerate mesh".into()); }
                }
                Feature::Item(i) => self.append(
                    &mut out, InstanceState::feature(i, self.seed)?, None, 0., Some(&mut lights)
                )?,
            }
            ranges.push((id.clone(), start..out.len() as u32));
        }
        Ok(TileGeometry { vertices: out, features: ranges, lights })
    }

    pub fn actors(&self, frame: &Frame, dynamics: Option<&FrameDynamics>, out: &mut Vec<Vertex>,
                  mut lights: Option<&mut Vec<Light>>) -> Result<()> {
        out.clear();
        for a in frame.ordered_actors(dynamics)?.into_values() {
            let mut state = InstanceState::from(a);
            state.tilt = dynamics.and_then(|data| data.tilts.get(&a.id).copied());
            let signals = dynamics.and_then(|data| data.signals.get(&a.id));
            self.append(out, state, signals, frame.seconds, lights.as_deref_mut())?;
        }
        Ok(())
    }

    fn append(&self, out: &mut Vec<Vertex>, state: InstanceState<'_>, signals: Option<&Signals>,
              seconds: f32, mut lights: Option<&mut Vec<Light>>) -> Result<()> {
        state.validate()?;
        let InstanceState { model, at, yaw, tilt, scale, tint } = state;
        let mut world = Mat4::from_translation(at.into()) * Mat4::from_rotation_z(yaw);
        if let Some([x, y]) = tilt {
            world = world * Mat4::from_rotation_y(y) * Mat4::from_rotation_x(x);
        }
        let world = world * Mat4::from_scale(scale.into());
        for part in self.models.get(model).ok_or("unknown model")? {
            let p = &part.spec;
            let triangles = part.triangles.get_or_init(|| unit_triangles(p));
            let material = &self.materials[&p.material];
            let color = if p.fixed_color { Vec3::ONE } else { Vec3::from(tint) };
            let (effect, emitter) = self.effect(&p.material, signals, seconds);
            for j in 0..p.repeat {
                let angle = p.yaw + TAU * j as f32 / p.repeat as f32;
                // Preserve generator 1 multiplication order and world-space normals.
                let transform = world * Mat4::from_rotation_z(angle) * Mat4::from_translation(p.center.into())
                    * Mat4::from_rotation_y(p.tilt) * Mat4::from_scale(p.size.into());
                let before = out.len();
                for &face in triangles {
                    let points = face.map(|v| transform.transform_point3(v));
                    triangle(out, points, material, color, effect)?;
                }
                if let (Some(e), Some(sources)) = (emitter, lights.as_deref_mut()) {
                    if e.reach > 0. && e.radiance != [0.; 3] && effect[3] & 1 != 0 && out.len() > before {
                        sources.push(Light::new(e, transform.transform_point3(Vec3::ZERO),
                            world.transform_vector3(Vec3::Y)));
                    }
                }
            }
        }
        Ok(())
    }
}

fn unit_triangles(p: &Part) -> Vec<[Vec3; 3]> {
    let mut triangles = Vec::new();
    let sides = if matches!(p.shape, Shape::Box | Shape::TaperedBox) { 4 } else { 8 };
    let rows = if matches!(p.shape, Shape::Crown) { 4 } else { 1 };
    let point = |i: usize, j: usize| {
        let angle = TAU * (i % sides) as f32 / sides as f32;
        let (s,c) = angle.sin_cos();
        let h = j as f32 / rows as f32;
        match p.shape {
            Shape::Box | Shape::TaperedBox => {
                let side = if j > 0 && matches!(p.shape, Shape::TaperedBox) { p.taper } else { 1. };
                Vec3::new([side,-side,-side,side][i%4], [side,side,-side,-side][i%4], 2.*h-1.) * 0.5
            }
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
    fn repeated_parts_keep_the_original_transform_order_and_normals() {
        let mut scene: Scene = serde_json::from_str(include_str!("../fixtures/hello.json")).unwrap();
        let part = Part {
            shape: Shape::Box, material: "clay".into(), center: [0.7, 0., 0.2],
            size: [1., 0.3, 0.5], tilt: 0.25, yaw: 0.5, repeat: 2, taper: 1., fixed_color: false,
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
    fn pane_corners_match_across_both_diagonals_and_preserve_emission_and_weather() {
        let material = Material { color: [0.4; 3], roughness: 0.3, metallic: 0.1 };
        let a = Vec3::new(340., -270., 50.);
        let b = a + Vec3::new(1.2, 0.8, 0.);
        let points = [a, b, b + Vec3::Z * 2., a + Vec3::Z * 2.];
        let corners = [0, 8, 24, 16];
        for finish in [Finish::Window, Finish::ArchedWindow] {
            let mask = ((finish as u8) << 3) | 7;
            let mut out = Vec::new();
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
        pack["id"] = serde_json::json!("solid");
        pack.as_object_mut().unwrap().remove("finishes");
        scene.packs.insert(0, source(pack.to_string(), 1));
        let (overridden, _) = Library::build(scene).unwrap();
        assert_eq!(overridden.effect("clay", None, 1.).0[3], 2);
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
}
