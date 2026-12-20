use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const FORMAT: u32 = 1;
pub const GENERATOR: u32 = 1;
pub type Point = [f32; 3];

macro_rules! contract {
    ($name:ident { $($(#[$attr:meta])* $field:ident: $ty:ty),* $(,)? }) => {
        #[derive(Clone, Debug, Deserialize, Serialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        pub struct $name { $($(#[$attr])* pub $field: $ty),* }
    };
}

contract!(Material { color: Point, roughness: f32, metallic: f32 });
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Shape { Box, Frustum, Crown }

contract!(Part {
    shape: Shape, material: String, center: Point, size: Point,
    yaw: f32, tilt: f32, repeat: u32, taper: f32,
});
contract!(Model { parts: Vec<Part> });
contract!(Pack {
    format: u32, id: String, version: String,
    #[serde(deserialize_with = "unique")] materials: BTreeMap<String, Material>,
    #[serde(deserialize_with = "unique")] models: BTreeMap<String, Model>,
});
contract!(Source { text: String, sha256: String, priority: i32 });
contract!(Mesh { id: String, material: String, vertices: Vec<Point>, indices: Vec<u32> });
contract!(Instance {
    id: String, model: String, at: Point, yaw: f32, scale: Point,
    variation: f32,
});
contract!(Tile { id: String, meshes: Vec<Mesh>, instances: Vec<Instance> });
contract!(Scene {
    format: u32, generator: u32, seed: u32, packs: Vec<Source>,
    #[serde(deserialize_with = "unique")] materials: BTreeMap<String, Material>,
    #[serde(deserialize_with = "unique")] models: BTreeMap<String, Model>,
    tiles: Vec<Tile>,
});
contract!(Cutaway { center: Point, radius: f32 });
contract!(Camera {
    eye: Point, target: Point, up: Point,
    fov_y: f32, near: f32, far: f32, focus: f32, blur: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cutaway: Option<Cutaway>,
});
contract!(Actor { id: String, model: String, at: Point, yaw: f32, scale: Point, tint: Point });
contract!(Frame { tick: u32, seconds: f32, camera: Camera, actors: Vec<Actor> });

/// FNV-1a over unambiguous length-prefixed UTF-8 fields, followed by avalanche.
/// One stateless draw per decision. Never consume a shared stream.
pub fn decision(seed: u32, feature: &str, domain: &str, draw: u32) -> u32 {
    let mut h = 2166136261u32;
    let mut add = |b: u8| h = (h ^ u32::from(b)).wrapping_mul(16777619);
    for word in [GENERATOR, seed, draw] {
        word.to_le_bytes().into_iter().for_each(&mut add);
    }
    for field in [feature, domain] {
        (field.len() as u32).to_le_bytes().into_iter().for_each(&mut add);
        field.bytes().for_each(&mut add);
    }
    h ^= h >> 16;
    h = h.wrapping_mul(0x7feb352d);
    h ^= h >> 15;
    h = h.wrapping_mul(0x846ca68b);
    h ^ (h >> 16)
}

fn unique<'de, D, T>(decoder: D) -> Result<BTreeMap<String, T>, D::Error>
where D: serde::Deserializer<'de>, T: Deserialize<'de> {
    use serde::de::{Error, MapAccess, Visitor};
    use std::{fmt, marker::PhantomData};
    struct Registry<T>(PhantomData<T>);
    impl<'de, T: Deserialize<'de>> Visitor<'de> for Registry<T> {
        type Value = BTreeMap<String, T>;
        fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
            f.write_str("a registry with unique IDs")
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            let mut out = BTreeMap::new();
            while let Some((id, item)) = map.next_entry::<String, T>()? {
                if out.insert(id, item).is_some() { return Err(A::Error::custom("duplicate registry ID")); }
            }
            Ok(out)
        }
    }
    decoder.deserialize_map(Registry(PhantomData))
}
