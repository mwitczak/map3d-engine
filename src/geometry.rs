use crate::*;
use glam::{Mat4, Vec3};
use std::collections::BTreeMap;
use std::ops::Range;
use std::f32::consts::{PI, TAU};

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

pub(crate) fn validate_pose(model: &str, at: Point, yaw: f32, scale: Point, tint: Point) -> Result<()> {
    if model.is_empty() { return Err("unknown model".into()); }
    if !positive(scale) || !tint.into_iter().all(unit) || !yaw.is_finite() || !Vec3::from(at).is_finite() {
        return Err("invalid transform or tint".into());
    }
    Ok(())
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

pub(crate) struct Library {
    seed: u32,
    materials: BTreeMap<String, Material>,
    models: BTreeMap<String, Model>,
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
        let lib = Self { seed: scene.seed, materials: scene.materials, models: scene.models };
        for (id, m) in &lib.materials {
            if id.is_empty() || !m.color.into_iter().all(unit) || !unit(m.roughness) || !unit(m.metallic) {
                return Err(format!("invalid material {id}"));
            }
        }
        for (id, model) in &lib.models {
            if id.is_empty() || model.parts.is_empty() { return Err("empty model".into()); }
            for p in &model.parts {
                if !lib.materials.contains_key(&p.material) || !positive(p.size)
                    || !(1..=64).contains(&p.repeat) || !p.taper.is_finite() || p.taper < 0.
                    || !Vec3::from(p.center).is_finite() || !p.yaw.is_finite() || !p.tilt.is_finite() {
                    return Err(format!("invalid part in {id}"));
                }
            }
        }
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
        let mut out = Vec::new();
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
                Feature::Item(i) => {
                    if !unit(i.variation) { return Err("invalid variation".into()); }
                    let draw = |domain| (decision(self.seed, &i.id, domain, 0) >> 8) as f32 / 16777216.;
                    let factor = 1. + i.variation * (draw("scale")-0.5);
                    let scale = i.scale.map(|x| x * factor);
                    let yaw = i.yaw + i.variation * TAU * draw("yaw");
                    self.append(&mut out, &i.model, i.at, yaw, scale, [1.; 3])?;
                }
            }
            ranges.push((id.clone(), start..out.len() as u32));
        }
        Ok(TileGeometry { vertices: out, features: ranges })
    }

    pub fn actors(&self, frame: &Frame, dynamics: Option<&FrameDynamics>, out: &mut Vec<Vertex>) -> Result<()> {
        out.clear();
        for a in frame.ordered_actors(dynamics)?.into_values() {
            self.append(out, &a.model, a.at, a.yaw, a.scale, a.tint)?;
        }
        Ok(())
    }

    fn append(&self, out: &mut Vec<Vertex>, model: &str, at: Point, yaw: f32,
              scale: Point, tint: Point) -> Result<()> {
        validate_pose(model, at, yaw, scale, tint)?;
        let world = Mat4::from_translation(at.into()) * Mat4::from_rotation_z(yaw)
            * Mat4::from_scale(scale.into());
        for p in &self.models.get(model).ok_or("unknown model")?.parts {
            for j in 0..p.repeat {
                let angle = p.yaw + TAU * j as f32 / p.repeat as f32;
                let transform = world * Mat4::from_rotation_z(angle) * Mat4::from_translation(p.center.into())
                    * Mat4::from_rotation_y(p.tilt) * Mat4::from_scale(p.size.into());
                part(out, p, transform, &self.materials[&p.material], tint.into())?;
            }
        }
        Ok(())
    }
}

fn part(out: &mut Vec<Vertex>, p: &Part, transform: Mat4, mat: &Material, tint: Vec3) -> Result<()> {
    let mut emit = |a, b, c| triangle(out, [a,b,c].map(|v| transform.transform_point3(v)), mat, tint);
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
            emit(a,b,c)?;
            emit(a,c,d)?;
        }
        if rows == 1 {
            emit(Vec3::NEG_Z * 0.5, point(i+1,0), point(i,0))?;
            emit(Vec3::Z * 0.5, point(i,1), point(i+1,1))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
            assert_eq!(bytemuck::cast_slice::<_, u8>(&actual), bytemuck::cast_slice::<_, u8>(&expected));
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
}
