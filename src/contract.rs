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
pub enum Shape { Box, Frustum, Crown, #[serde(rename = "taperedBox")] TaperedBox }

contract!(Part {
    shape: Shape, material: String, center: Point, size: Point,
    yaw: f32, tilt: f32, repeat: u32, taper: f32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    fixed_color: bool,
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

// Derived struct readers also accept positional arrays. Wire extensions
// require named fields so that a reordered wire schema can never rebind data.
macro_rules! named_record {
    ($name:ident { $($(#[$attr:meta])* $field:ident: $ty:ty),* $(,)? }) => {
        #[derive(Clone, Debug, Serialize)]
        #[serde(rename_all = "camelCase")]
        pub struct $name { $($(#[$attr])* pub $field: $ty),* }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
                struct Named;
                impl<'a> serde::de::Visitor<'a> for Named {
                    type Value = $name;
                    fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
                        out.write_str(concat!(stringify!($name), " object"))
                    }
                    fn visit_map<A: serde::de::MapAccess<'a>>(self, map: A) -> Result<$name, A::Error> {
                        #[derive(Deserialize)]
                        #[serde(deny_unknown_fields, rename_all = "camelCase")]
                        struct Fields { $($(#[$attr])* $field: $ty),* }
                        let Fields { $($field),* } = Fields::deserialize(
                            serde::de::value::MapAccessDeserializer::new(map)
                        )?;
                        Ok($name { $($field),* })
                    }
                }
                d.deserialize_map(Named)
            }
        }
    };
}

pub(crate) use named_record;

// Adapters choose a profile from a source explicitly. Material roles and
// dimensions are data, independent of any map format or traffic rules.
named_record!(StreetStyle {
    road: String, sidewalk: String, kerb: String, lane: String, crossing: String,
    sidewalk_width: f32, kerb_width: f32, kerb_height: f32,
    line_width: f32, dash_length: f32, dash_gap: f32,
    crossing_width: f32, stripe_width: f32, stripe_gap: f32,
    junction_clearance: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    cycleway: Option<String>,
});

named_record!(ArchitectureStyle {
    wall_palette: Vec<String>,
    #[serde(deserialize_with = "unique")] facades: BTreeMap<String, String>,
    #[serde(deserialize_with = "unique")] roof_materials: BTreeMap<String, String>,
    flat_roof: String, pitched_roof: String, glazing: String, trim: String,
    balcony_kinds: Vec<String>, balcony_every: u32, balcony_depth: f32,
    bay_width: f32, storey_height: f32, window_width: f32, window_height: f32,
    sill_height: f32, roof_slope: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    inferred_roof: Option<InferredRoof>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    occupied: Option<OccupiedWindows>,
});

named_record!(InferredRoof { max_rise: f32, flat_from_level: u32, palette: Vec<String> });

named_record!(OccupiedWindows { glazing: String, fraction: f32 });

named_record!(VegetationStyle {
    terrain: String, park: String, garden: String,
    broadleaf: String, conifer: String, shrub: String,
    variation: f32,
    #[serde(deserialize_with = "unique")] species: BTreeMap<String, PlantForm>,
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    cover: BTreeMap<String, String>,
});

named_record!(PlantForm { model: String, spread: f32 });

named_record!(BridgeStyle {
    slab: String, parapet: String, thickness: f32, parapet_height: f32,
});

named_record!(RailStyle {
    ballast: String, steel: String, wire: String,
    mast: String, tram: String, train: String, tram_wire: bool,
    gauge: f32, rail_width: f32, rail_height: f32, bed_margin: f32,
    wire_width: f32, wire_height: f32, mast_offset: f32, mast_spacing: f32,
});

named_record!(LightingStyle {
    #[serde(deserialize_with = "unique")] fixtures: BTreeMap<String, String>,
    #[serde(deserialize_with = "unique")] emitters: BTreeMap<String, Emitter>,
});

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Trigger { Night, Downlight, Headlights, Taillights, Brake, Reverse, Left, Right }

named_record!(Emitter { trigger: Trigger, radiance: Point, reach: f32 });

named_record!(WeatherStyle {
    wet: Vec<String>,
    snow: Vec<String>,
});

/// Optional procedural detail. The discriminants match the GPU material tags.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[repr(u8)]
pub enum Finish {
    Plaster = 1, Brick = 2, Tiles = 3, StandingSeam = 4,
    Paving = 5, Grain = 6, Grass = 7, Foliage = 8,
    // The two low tag bits hold a rectangle corner on upright glazing.
    Window = 16, ArchedWindow = 20,
}

// Keep existing Pack literals and the original decoder's field order.
contract!(PackInput {
    format: u32, id: String, version: String,
    #[serde(deserialize_with = "unique")] materials: BTreeMap<String, Material>,
    #[serde(deserialize_with = "unique")] models: BTreeMap<String, Model>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    streets: Option<StreetStyle>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    architecture: Option<ArchitectureStyle>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    vegetation: Option<VegetationStyle>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    bridges: Option<BridgeStyle>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    rail: Option<RailStyle>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    lighting: Option<LightingStyle>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    weather: Option<WeatherStyle>,
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    finishes: BTreeMap<String, Finish>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    min_engine: Option<String>,
});

named_record!(Moon { azimuth: f32, elevation: f32, strength: f32 });

named_record!(Atmosphere {
    fog: f32, wind: f32, sun_scale: f32, snow_cover: f32,
});

named_record!(Environment {
    sun_azimuth: f32, sun_elevation: f32, daylight: f32, night: f32,
    wetness: f32, rain: f32, snow: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    moon: Option<Moon>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    atmosphere: Option<Atmosphere>,
});
named_record!(Signals {
    headlights: bool, taillights: bool, braking: bool, reversing: bool, indicator: i8,
});
named_record!(FrameDynamics {
    version: u32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    environment: Option<Environment>,
    #[serde(deserialize_with = "unique")] signals: BTreeMap<String, Signals>,
    /// Local X and Y rotations in radians, applied after scaling and before yaw.
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    tilts: BTreeMap<String, [f32; 2]>,
});

// Keep Frame and Actor struct literals source-compatible. The wire reader accepts
// the original four fields and an optional, independently versioned extension.
named_record!(FrameInput {
    tick: u32, seconds: f32, camera: Camera, actors: Vec<Actor>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    dynamics: Option<FrameDynamics>,
});

impl FrameInput {
    pub fn into_parts(self) -> (Frame, Option<FrameDynamics>) {
        let Self { tick, seconds, camera, actors, dynamics } = self;
        (Frame { tick, seconds, camera, actors }, dynamics)
    }
}

// Absence is allowed. Explicit null, including a nonfinite number stringified
// by a JavaScript caller, must not silently erase an extension.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

impl Frame {
    pub(crate) fn ordered_actors(&self, dynamics: Option<&FrameDynamics>)
        -> crate::Result<BTreeMap<&str, &Actor>> {
        if !self.seconds.is_finite() || self.seconds < 0. { return Err("invalid time".into()); }
        let mut actors = BTreeMap::new();
        for actor in &self.actors {
            if actor.id.is_empty() || actors.insert(actor.id.as_str(), actor).is_some() {
                return Err("invalid actor ID".into());
            }
        }
        if let Some(data) = dynamics {
            if data.version != 1 { return Err("unsupported dynamics version".into()); }
            if let Some(e) = &data.environment {
                use std::f32::consts::{FRAC_PI_2, TAU};
                let sky = |azimuth: f32, elevation: f32| (0.0..=TAU).contains(&azimuth)
                    && (-FRAC_PI_2..=FRAC_PI_2).contains(&elevation);
                if !sky(e.sun_azimuth, e.sun_elevation)
                    || e.moon.as_ref().is_some_and(|m| !sky(m.azimuth, m.elevation)
                        || !(0.0..=1.0).contains(&m.strength))
                    || e.atmosphere.as_ref().is_some_and(|a|
                        ![a.fog, a.wind, a.sun_scale, a.snow_cover].iter()
                            .all(|v| (0.0..=1.0).contains(v)))
                    || ![e.daylight, e.night, e.wetness, e.rain, e.snow].iter()
                        .all(|v| (0.0..=1.0).contains(v)) {
                    return Err("invalid frame environment".into());
                }
            }
            for (id, value) in &data.signals {
                if !actors.contains_key(id.as_str()) { return Err("unknown signal actor".into()); }
                if !(-1..=2).contains(&value.indicator) { return Err("invalid indicator".into()); }
            }
            for (id, tilt) in &data.tilts {
                if !actors.contains_key(id.as_str()) { return Err("unknown tilt actor".into()); }
                if !tilt.iter().all(|v| v.is_finite()) { return Err("invalid actor tilt".into()); }
            }
        }
        Ok(actors)
    }
}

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
