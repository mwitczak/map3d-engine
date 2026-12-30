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
pub enum Shape { Box, Frustum, Crown, #[serde(rename = "taperedBox")] TaperedBox, Card, Stem, Blade, Facets }

contract!(Part {
    shape: Shape, material: String, center: Point, size: Point,
    yaw: f32, tilt: f32, repeat: u32, taper: f32,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    fixed_color: bool,
    /// Stem sides default to eight.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    sides: Option<u32>,
    /// Extra width at the foot of the stem as a fraction of its size.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    flare: Option<f32>,
    /// Local triangles shared by all copies of a faceted part.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    triangles: Option<Vec<[Point; 3]>>,
});
contract!(Distant { model: String, from: f32 });
contract!(Model {
    parts: Vec<Part>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    distant: Option<Distant>,
    /// Maximum blade distance from the camera in metres. Blades sink into the ground as they approach it.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    reach: Option<f32>,
});
contract!(Pack {
    format: u32, id: String, version: String,
    #[serde(deserialize_with = "unique")] materials: BTreeMap<String, Material>,
    #[serde(deserialize_with = "unique")] models: BTreeMap<String, Model>,
});
contract!(Source { text: String, sha256: String, priority: i32 });
contract!(SourceRef { sha256: String, priority: i32 });
impl From<&Source> for SourceRef {
    fn from(s: &Source) -> Self { Self { sha256: s.sha256.clone(), priority: s.priority } }
}
// Higher vertex weights reveal more of the second material.
contract!(MeshBlend { material: String, weights: Vec<f32> });
contract!(Instance {
    id: String, model: String, at: Point, yaw: f32, scale: Point,
    variation: f32,
    /// Rotations in radians about X then Y, before yaw.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    tilt: Option<[f32; 2]>,
});
pub(crate) const LIGHT_LAYERS: usize = 4;
// Building light uses 2.5 m cells measured from the scene origin.
contract!(TileLight {
    /// East and north offsets of the southwest cell in grid cells.
    at: [i32; 2],
    columns: u32, rows: u32,
    /// Ground heights in rows from the south. Cells without nearby buildings have no height.
    ground: Vec<Option<f32>>,
    /// Wall colour in bytes per channel.
    walls: Vec<u8>,
    /// At 0.5, 3.5, 9.5 and 21.5 m per cell, store sky openness (0–255)
    /// and east and north biases (1–255, neutral 128).
    sky: Vec<u8>,
});

impl TileLight {
    pub(crate) fn check(&self) -> crate::Result<()> {
        let count = self.columns as usize * self.rows as usize;
        let sides = [self.columns, self.rows].iter().all(|v| (1..=1024).contains(v));
        let near = self.at.iter().all(|v| v.unsigned_abs() <= 1_000_000);
        let level = self.ground.iter().flatten().all(|z| z.is_finite() && z.abs() <= 1e5);
        if sides && near && level && self.ground.len() == count && self.walls.len() == 3 * count
            && self.sky.len() == 3 * LIGHT_LAYERS * count { Ok(()) } else { Err("invalid tile light".into()) }
    }
}

macro_rules! geometry_records {
    ($scene:ident, $tile:ident, $mesh:ident, $($extra:tt)*) => {
        contract!($mesh {
            id: String, material: String, vertices: Vec<Point>, indices: Vec<u32>,
            #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
            blend: Option<MeshBlend>,
            /// Metres to ground, overhang, left and right walls as seen from outside.
            /// Values at least `NO_CREASE` mean no obstacle.
            #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
            creases: Option<Vec<[f32; 4]>>,
            /// Persistent runoff and growth on masonry and tile roofs with surface detail.
            #[serde(default, skip_serializing_if = "zero_strength")]
            ageing: f32,
            $($extra)*
        });
        contract!($tile {
            id: String, meshes: Vec<$mesh>, instances: Vec<Instance>,
            /// Distant downlights and windows require `cityLights`.
            #[serde(default, skip_serializing_if = "Vec::is_empty")]
            lamps: Vec<TileLamp>,
            #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
            light: Option<TileLight>,
        });
        contract!($scene {
            format: u32, generator: u32, seed: u32, packs: Vec<Source>,
            #[serde(deserialize_with = "unique")] materials: BTreeMap<String, Material>,
            #[serde(deserialize_with = "unique")] models: BTreeMap<String, Model>,
            tiles: Vec<$tile>,
            /// Optional bathymetry and wind exposure for the ocean surface.
            #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
            sea_floor: Option<SeaFloor>,
        });
    };
}

geometry_records!(Scene, Tile, Mesh,);
geometry_records!(SceneInput, TileInput, MeshInput,
    /// One top-left-origin coordinate in the unit square per position.
    #[serde(default, deserialize_with = "uv_pairs", skip_serializing_if = "Option::is_none")]
    uv: Option<Vec<[f32; 2]>>,
);

fn uv_pairs<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Vec<[f32; 2]>>, D::Error> {
    struct Pairs;
    impl<'a> serde::de::Visitor<'a> for Pairs {
        type Value = Vec<[f32; 2]>;
        fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
            out.write_str("an array of uv pairs")
        }
        fn visit_seq<A: serde::de::SeqAccess<'a>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
            let mut pairs = Vec::new();
            while let Some(pair) = seq.next_element::<[f64; 2]>()? {
                if !pair.iter().all(|v| (0.0..=1.0).contains(v)) {
                    return Err(serde::de::Error::custom(format!("expected a finite uv pair in [0, 1] at vertex {}", pairs.len())));
                }
                pairs.push(pair.map(|v| v as f32));
            }
            Ok(pairs)
        }
    }
    d.deserialize_seq(Pairs).map(Some)
}

impl SceneInput {
    /// Extract geometry for a tile set or the eleven-float bake, omitting valid texture coordinates.
    pub fn into_base(self) -> crate::Result<Scene> {
        let (mut scene, tiles) = self.split();
        for input in tiles {
            let (tile, coordinates) = input.split();
            for (i, uv) in coordinates {
                let mesh = &tile.meshes[i];
                if let Some((_, why)) = crate::atlas::invalid_uv(&uv, mesh.vertices.len()) {
                    return Err(format!("tile {}, mesh {}: {why}", tile.id, mesh.id));
                }
            }
            scene.tiles.push(tile);
        }
        Ok(scene)
    }

    pub(crate) fn split(self) -> (Scene, Vec<TileInput>) {
        let Self { format, generator, seed, packs, materials, models, tiles, sea_floor } = self;
        (Scene { format, generator, seed, packs, materials, models, tiles: Vec::new(), sea_floor }, tiles)
    }
}

impl TileInput {
    pub(crate) fn split(self) -> (Tile, crate::atlas::Coordinates) {
        let Self { id, meshes, instances, lamps, light } = self;
        let mut coordinates = BTreeMap::new();
        let meshes = meshes.into_iter().enumerate().map(|(i, m)| {
            let MeshInput { id, material, vertices, indices, blend, creases, ageing, uv } = m;
            if let Some(uv) = uv { coordinates.insert(i, uv); }
            Mesh { id, material, vertices, indices, blend, creases, ageing }
        }).collect();
        (Tile { id, meshes, instances, lamps, light }, coordinates)
    }
}

contract!(Cutaway {
    center: Point, radius: f32,
    /// Up to eight more positions joined in order from the centre.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    path: Option<Vec<Point>>,
    /// Radius of the swept opening, independent of the subject cylinder.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    path_radius: Option<f32>,
});
contract!(Camera {
    eye: Point, target: Point, up: Point,
    fov_y: f32, near: f32, far: f32, focus: f32, blur: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cutaway: Option<Cutaway>,
});
contract!(Actor { id: String, model: String, at: Point, yaw: f32, scale: Point, tint: Point });
contract!(Frame { tick: u32, seconds: f32, camera: Camera, actors: Vec<Actor> });

/// Camera-relative data for a frame rendered with reversed depth.
/// Keep the corresponding world coordinates in the frame for lighting and culling.
#[derive(Clone, Debug, PartialEq)]
pub struct CloseView {
    /// Camera target minus eye, in world axes.
    pub direction: Point,
    /// Actor origin minus eye, in the same order as `Frame::actors`.
    pub actor_offsets: Vec<Point>,
}

impl CloseView {
    /// Subtract the eye before converting the differences to single precision.
    pub fn new(eye: [f64; 3], target: [f64; 3], actors: impl IntoIterator<Item = [f64; 3]>) -> Self {
        let relative = |p: [f64; 3]| std::array::from_fn(|i| (p[i] - eye[i]) as f32);
        Self { direction: relative(target), actor_offsets: actors.into_iter().map(relative).collect() }
    }
}

// Serde's derived struct readers also accept positional arrays. Wire extensions require named fields.
macro_rules! named_record {
    ($(#[$attr_struct:meta])* $name:ident { $($(#[$attr:meta])* $field:ident: $ty:ty),* $(,)? }) => {
        $(#[$attr_struct])*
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

named_record!(SeaFloor {
    /// First sample in scene metres. Rows run 90° left of columns.
    origin: [f32; 2],
    column_step: [f32; 2],
    columns: u32,
    rows: u32,
    /// Metres below mean water level, negative inland. Row major.
    depth: Vec<f32>,
    /// Exposure from sheltered to open in depth order. Defaults to open water.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    exposure: Vec<f32>,
    /// End the water at the outermost grid samples. By default it reaches the far plane.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    bounded: bool,
});

impl SeaFloor {
    pub(crate) fn check(&self) -> crate::Result<()> {
        let count = u64::from(self.columns) * u64::from(self.rows);
        if !(2..=2048).contains(&self.columns) || !(2..=2048).contains(&self.rows)
            || !self.origin.iter().all(|v| v.is_finite() && v.abs() <= 1e7)
            || !(0.1..=10_000.).contains(&self.column_step[0].hypot(self.column_step[1]))
            || self.depth.len() as u64 != count || self.depth.iter().any(|d| !(-12_000.0..=12_000.).contains(d))
            || (!self.exposure.is_empty() && self.exposure.len() as u64 != count)
            || self.exposure.iter().any(|v| !(0.0..=1.).contains(v)) {
            return Err("invalid sea floor".into());
        }
        Ok(())
    }
}

named_record!(#[derive(PartialEq)] SeaState {
    /// Wind velocity at ten metres, east and north in m/s.
    #[serde(rename = "windEN")]
    wind_en: [f32; 2],
    /// Significant wave height in metres and the period at the spectral peak in seconds.
    significant_height: f32,
    peak_period: f32,
});

impl SeaState {
    fn valid(&self) -> bool {
        let wavelength = 9.81 * self.peak_period.powi(2) / std::f32::consts::TAU;
        (0.0..=75.).contains(&self.wind_en[0].hypot(self.wind_en[1]))
            && (0.4..=25.).contains(&self.peak_period)
            && (0.0..=25.).contains(&self.significant_height)
            && self.significant_height <= 0.12 * wavelength
    }
}

named_record!(Ocean {
    /// Mean water level at the scene origin. Omit `planet_radius` for a flat world.
    #[serde(default)] level: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    planet_radius: Option<f32>,
    open: SeaState,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    sheltered: Option<SeaState>,
    /// Linear diffuse reflectance of deep water.
    #[serde(default = "deep_water")] color: Point,
    /// Red, green and blue extinction coefficients per metre.
    #[serde(default = "water_extinction")] attenuation: Point,
    /// Finer displaced geometry and filtering for close views.
    #[serde(default)] fine: bool,
});

fn deep_water() -> Point { [0.005, 0.041, 0.057] }
fn water_extinction() -> Point { [0.69, 0.26, 0.36] }

impl Ocean {
    fn valid(&self) -> bool {
        (-12_000.0..=12_000.).contains(&self.level)
            && self.planet_radius.is_none_or(|r| (1e5..=1e9).contains(&r))
            && self.open.valid() && self.sheltered.as_ref().is_none_or(SeaState::valid)
            && self.color.iter().all(|v| (0.0..=1.0).contains(v))
            && self.attenuation.iter().all(|v| (0.001..=100.0).contains(v))
    }
}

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
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    window_grid: Option<String>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    arched_window_grid: Option<String>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    town_house_levels: Option<[u32; 2]>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    wide_windows_above: Option<u32>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    max_window_rows: Option<u32>,
});

named_record!(InferredRoof { max_rise: f32, flat_from_level: u32, palette: Vec<String> });

named_record!(OccupiedWindows { glazing: String, fraction: f32 });

// A fraction of panes can use the occupied glazing.
named_record!(WindowGrid {
    glazing: String,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    occupied: Option<OccupiedWindows>,
});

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
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pier_spacing: Option<f32>,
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

named_record!(TileLamp {
    material: String, at: Point,
    /// Outward angle in radians from +X for a single window on a distant wall.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    facing: Option<f32>,
});

named_record!(WeatherStyle {
    wet: Vec<String>,
    snow: Vec<String>,
});

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[repr(u8)]
pub enum Finish {
    Plaster = 1, Brick = 2, Tiles = 3, StandingSeam = 4,
    Paving = 5, Grain = 6, Grass = 7, Foliage = 8,
    Asphalt = 9, Timber = 10, Concrete = 11, Water = 12, Evergreen = 13,
    Rock = 14, Sea = 15,
    Window = 16, ArchedWindow = 20,
    Wire = 32,
    Bark = 33,
    Meadow = 65, Lawn = 66, Crops = 67, Wetland = 68, Stubble = 69, ForestFloor = 70, Soil = 71,
    Gravel = 72, Dirt = 73, WornAsphalt = 74, Cobblestone = 75, PavingBlocks = 76,
    WeatheredConcrete = 77, WeatheredPlaster = 78, WeatheredBrick = 79,
    Corrugated = 80, RoofingFelt = 81, Planks = 82,
    /// A plain surface with directional return under headlights. No detail texture.
    Retroreflective = 83,
}

impl Finish {
    pub(crate) fn tag(self) -> u8 {
        match self {
            Self::Retroreflective => 0,
            Self::Bark | Self::Planks => Self::Timber as u8,
            Self::Meadow | Self::Lawn | Self::Crops | Self::Wetland => Self::Grass as u8,
            Self::Stubble | Self::ForestFloor | Self::Soil | Self::Gravel | Self::Dirt => Self::Grain as u8,
            Self::WornAsphalt => Self::Asphalt as u8,
            Self::Cobblestone | Self::PavingBlocks => Self::Paving as u8,
            Self::WeatheredConcrete | Self::RoofingFelt => Self::Concrete as u8,
            Self::WeatheredPlaster => Self::Plaster as u8,
            Self::WeatheredBrick => Self::Brick as u8,
            Self::Corrugated => Self::StandingSeam as u8,
            other => other as u8,
        }
    }

    pub(crate) fn variant(self) -> u8 { (self as u8).saturating_sub(64) }

    pub(crate) fn has_rows(self) -> bool {
        matches!(self, Self::Crops | Self::Stubble | Self::Cobblestone | Self::PavingBlocks | Self::Planks)
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[repr(u8)]
pub enum CardShape { Spray, Branch, Blades }

named_record!(SeasonTints { spring: Point, summer: Point, autumn: Point, winter: Point });

named_record!(CardStyle {
    shape: CardShape,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    tint: Option<SeasonTints>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    turned: Vec<Point>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    turning: Option<SeasonWeights>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    bare: Option<SeasonWeights>,
    #[serde(default)]
    staggered: f32,
    #[serde(default)]
    variation: f32,
    #[serde(default)]
    even: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    accent: Option<Point>,
});

named_record!(Biome {
    terrain: String,
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    cover: BTreeMap<String, String>,
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    placements: BTreeMap<String, String>,
});

named_record!(RegionalPreset {
    biome: String,
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    cover: BTreeMap<String, String>,
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    placements: BTreeMap<String, String>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    road: Option<String>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    wall_palette: Option<Vec<String>>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    climate: Option<Atmosphere>,
});

/// Keep the original source for the scene when using these authoring profiles.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub pack: PackInput,
    pub biome: String,
    pub terrain: String,
    pub cover: BTreeMap<String, String>,
    pub placements: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub climate: Option<Atmosphere>,
}

named_record!(AtlasPage { sha256: String });

fn atlas_pages<'de, D: serde::Deserializer<'de>>(d: D) -> Result<BTreeMap<String, AtlasPage>, D::Error> {
    unique(d).map_err(|e| serde::de::Error::custom(format!("atlasV1 supports masked colour only: {e}")))
}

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
    /// Row direction in degrees left of east on the ground or
    /// left of horizontal on a wall, rounded to 22.5° steps.
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    rows: BTreeMap<String, f32>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    min_engine: Option<String>,
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    biomes: BTreeMap<String, Biome>,
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    regions: BTreeMap<String, RegionalPreset>,
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    cards: BTreeMap<String, CardStyle>,
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    window_grids: BTreeMap<String, WindowGrid>,
    /// SHA-256 of one straight, top-down 256 × 256 sRGB RGBA8 page per material.
    #[serde(default, deserialize_with = "atlas_pages", skip_serializing_if = "BTreeMap::is_empty")]
    atlas_v1: BTreeMap<String, AtlasPage>,
    /// Transmission at a model's two-sided glass facets, from zero to one.
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    glass: BTreeMap<String, f64>,
    /// Fraction of sky fill and indirect light reaching a plain solid.
    #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
    sky_visibility: BTreeMap<String, f64>,
});

named_record!(Moon { azimuth: f32, elevation: f32, strength: f32 });

named_record!(Atmosphere {
    fog: f32, wind: f32, sun_scale: f32, snow_cover: f32,
});

impl Atmosphere {
    pub(crate) fn valid(&self) -> bool {
        [self.fog, self.wind, self.sun_scale, self.snow_cover].into_iter()
            .all(|v| (0.0..=1.0).contains(&v))
    }
}

named_record!(HeightFog { base: f32, scale: f32, #[serde(default = "haze")] haze: f32 });
named_record!(CloudDeck {
    /// Cloud cover from sparse (0) to overcast (1).
    #[serde(default = "cloud_cover")] cover: f32,
    /// Cloud development from fair weather (0) to storm (1).
    #[serde(default)] storm: f32,
    /// Wind displacement in metres. Defaults to motion based on frame time.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    drift: Option<f32>,
    /// Lightning brightness for this frame, from 0 to 1.
    #[serde(default)] flash: f32,
    /// Lightning position defaults to above the camera target.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    flash_at: Option<[f32; 2]>,
});

fn cloud_cover() -> f32 { 0.6 }

impl CloudDeck {
    fn valid(&self) -> bool {
        [self.cover, self.storm, self.flash].into_iter().all(|v| (0.0..=1.0).contains(&v))
            && self.drift.into_iter().chain(self.flash_at.into_iter().flatten()).all(|v| v.abs() <= 1e7)
    }
}

named_record!(SeasonWeights { spring: f32, summer: f32, autumn: f32, winter: f32 });

named_record!(Environment {
    sun_azimuth: f32, sun_elevation: f32, daylight: f32, night: f32,
    wetness: f32, rain: f32, snow: f32,
    /// Standing water on level wet ground, from none to nearly full coverage.
    #[serde(default)] puddles: f32,
    /// Ice in puddles and frost on exposed surfaces that accept water or snow.
    #[serde(default)] ice_cover: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    moon: Option<Moon>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    atmosphere: Option<Atmosphere>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    height_fog: Option<HeightFog>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    seasons: Option<SeasonWeights>,
    /// Volumetric clouds replace the `clouds` effect.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    clouds: Option<CloudDeck>,
});
named_record!(Signals {
    headlights: bool, taillights: bool, braking: bool, reversing: bool, indicator: i8,
});
fn lens_tilt() -> f32 { 0.28 }
fn focus_band() -> f32 { 0.07 }
fn neutral() -> f32 { 1. }
fn enabled() -> bool { true }
fn haze() -> f32 { 0.25 }

named_record!(DepthOfField {
    /// Focus distance in metres. Defaults to the camera's focus.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    focus: Option<f32>,
    /// Largest blur radius in output pixels.
    #[serde(default = "blur_radius")] radius: f32,
    /// Relative depth error beyond the focus band at which foreground blur reaches its maximum.
    #[serde(default = "falloff")] near_falloff: f32,
    #[serde(default = "falloff")] far_falloff: f32,
});

fn blur_radius() -> f32 { 8. }
fn falloff() -> f32 { 0.85 }

impl DepthOfField {
    fn valid(&self) -> bool {
        self.focus.is_none_or(|f| f > 0. && f.is_finite()) && (0.0..=crate::gpu::WIDEST_BLUR).contains(&self.radius)
            && [self.near_falloff, self.far_falloff].into_iter().all(|v| (0.05..=20.0).contains(&v))
    }
}

named_record!(AutoExposure {
    /// Adaptation rate in inverse seconds.
    #[serde(default = "adaptation_speed")] speed: f32,
    /// Limits of the correction in stops.
    #[serde(default = "lowest_ev")] min_ev: f32,
    #[serde(default = "highest_ev")] max_ev: f32,
    /// Exposure offset in stops, subject to the correction limits.
    #[serde(default)] compensation: f32,
    /// Fraction of pixels measured in brightness order.
    #[serde(default = "darkest")] low: f32,
    #[serde(default = "brightest")] high: f32,
});

fn adaptation_speed() -> f32 { 1.5 }
fn lowest_ev() -> f32 { -2. }
fn highest_ev() -> f32 { 2. }
fn darkest() -> f32 { 0.1 }
fn brightest() -> f32 { 0.9 }

impl AutoExposure {
    fn valid(&self) -> bool {
        (0.0..=20.0).contains(&self.speed) && (-5.0..=5.0).contains(&self.compensation)
            && [self.min_ev, self.max_ev].into_iter().all(|v| (-8.0..=8.0).contains(&v)) && self.min_ev <= self.max_ev
            && self.low >= 0. && self.high <= 1. && self.low < self.high
    }
}

named_record!(Volumetrics {
    /// Strength of sunlight or moonlight in the air.
    #[serde(default = "neutral")] sun: f32,
    /// Strength of lamps, beams and headlights in the air.
    #[serde(default = "neutral")] lights: f32,
    /// Fraction scattered per metre in clear air. Fog, rain and snow add to it.
    #[serde(default = "air_density")] density: f32,
    /// Fraction of light that retains its direction.
    #[serde(default = "air_anisotropy")] anisotropy: f32,
    /// Metres from the camera.
    #[serde(default = "air_range")] range: f32,
});

fn air_density() -> f32 { 0.001 }
fn air_anisotropy() -> f32 { 0.6 }
fn air_range() -> f32 { 200. }

impl Volumetrics {
    fn valid(&self) -> bool {
        [self.sun, self.lights].into_iter().all(|v| (0.0..=4.0).contains(&v)) && (0.0..=0.1).contains(&self.density)
            && (0.0..=0.9).contains(&self.anisotropy) && (1.0..=2000.0).contains(&self.range)
    }
}

fn probe_radius() -> f32 { 48. }

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CityQuality {
    Low,
    Medium,
    #[default]
    High,
}

fn city_color() -> Point { [1., 0.53, 0.23] }

named_record!(CityLights {
    /// Upward luminous exitance in the city beyond the resident lamps, in lm/m².
    #[serde(default)] outside_lm_per_m2: f32,
    /// Relative linear RGB of the upward light.
    #[serde(default = "city_color")] color: Point,
    #[serde(default)] quality: CityQuality,
});

impl CityLights {
    fn valid(&self) -> bool {
        (0.0..=10.).contains(&self.outside_lm_per_m2)
            && self.color.iter().all(|v| (0.0..=1.).contains(v)) && self.color != [0.; 3]
    }
}

named_record!(GiProbes {
    #[serde(default = "neutral")] intensity: f32,
    #[serde(default = "neutral")] night_boost: f32,
    #[serde(default = "probe_radius")] radius: f32,
});

impl Default for GiProbes {
    fn default() -> Self { Self { intensity: neutral(), night_boost: neutral(), radius: probe_radius() } }
}

impl GiProbes {
    fn valid(&self) -> bool {
        (0.0..=1.0).contains(&self.intensity) && (0.0..=4.0).contains(&self.night_boost)
            && (16.0..=256.0).contains(&self.radius)
    }
}

fn probes<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<GiProbes>, D::Error> {
    struct Switch;
    impl<'a> serde::de::Visitor<'a> for Switch {
        type Value = Option<GiProbes>;
        fn expecting(&self, out: &mut std::fmt::Formatter) -> std::fmt::Result {
            out.write_str("a boolean or GiProbes object")
        }
        fn visit_bool<E>(self, on: bool) -> Result<Self::Value, E> { Ok(on.then(GiProbes::default)) }
        fn visit_map<A: serde::de::MapAccess<'a>>(self, map: A) -> Result<Self::Value, A::Error> {
            GiProbes::deserialize(serde::de::value::MapAccessDeserializer::new(map)).map(Some)
        }
    }
    d.deserialize_any(Switch)
}

macro_rules! render_effects {
    ($($(#[$attr:meta])* $field:ident: $ty:ty),* $(,)?) => {
        named_record!(RenderEffects {
            #[serde(default)] clouds: f32,
            #[serde(default)] cloud_depth: f32,
            #[serde(default)] fog_glow: f32,
            $($(#[$attr])* $field: $ty,)*
        });
        named_record!(EffectInput {
            #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
            clouds: Option<f32>,
            #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
            cloud_depth: Option<f32>,
            #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
            fog_glow: Option<f32>,
            $($(#[$attr])* $field: $ty,)*
        });
        impl EffectInput {
            fn decode(self, physical: bool) -> Result<RenderEffects, &'static str> {
                if physical && (self.clouds.is_some() || self.cloud_depth.is_some()
                    || self.fog_glow.is_some() || self.volumetrics.is_some()) {
                    return Err("legacy weather effect in dynamics V2");
                }
                Ok(RenderEffects {
                    clouds: self.clouds.unwrap_or_default(),
                    cloud_depth: self.cloud_depth.unwrap_or_default(),
                    fog_glow: self.fog_glow.unwrap_or_default(),
                    $($field: self.$field,)*
                })
            }
        }
        impl RenderEffects {
            fn encode(self, physical: bool) -> EffectInput {
                EffectInput {
                    clouds: (!physical).then_some(self.clouds),
                    cloud_depth: (!physical).then_some(self.cloud_depth),
                    fog_glow: (!physical).then_some(self.fog_glow),
                    $($field: self.$field,)*
                }
            }
        }
    };
}

pub(crate) fn zero_strength(value: &f32) -> bool { *value == 0. }

render_effects! {
    #[serde(default = "lens_tilt")] tilt: f32,
    #[serde(default = "focus_band")] focus_band: f32,
    #[serde(default)] srgb_input: bool,
    #[serde(default)] exposure: f32,
    #[serde(default = "neutral")] saturation: f32,
    #[serde(default)] warmth: f32,
    #[serde(default)] vignette: f32,
    #[serde(default)] bloom: f32,
    /// Veiling light from the visible solar disc, from zero to one.
    #[serde(default, skip_serializing_if = "zero_strength")] sun_veil: f32,
    #[serde(default)] relief: f32,
    #[serde(default)] reflections: f32,
    #[serde(default)] sky: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    mirror: Option<f32>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    shadow_range: Option<f32>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    near_shadow_range: Option<f32>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    wet_mirror: Option<f32>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    weather_shelter: Option<f32>,
    #[serde(default)] soft_shadows: f32,
    #[serde(default)] ground_variation: f32,
    #[serde(default)] crown_shading: f32,
    /// Blue tint of daytime shade under clear skies.
    #[serde(default = "neutral")] shade_tint: f32,
    /// Ground darkening around objects.
    #[serde(default)] ground_contact: f32,
    /// Darkening where buildings block the sky.
    #[serde(default)] wall_shelter: f32,
    /// Sunlight reflected from walls and ground.
    #[serde(default)] wall_bounce: f32,
    /// Fraction of the grass viewing distance to retain.
    #[serde(default = "neutral")] ground_cover: f32,
    #[serde(default = "neutral")] precipitation: f32,
    #[serde(default = "neutral")] waves: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    ocean: Option<Ocean>,
    #[serde(default = "enabled")] wire_aa: bool,
    /// Smooth high-contrast steps in a single-sample live view.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")] edge_aa: bool,
    /// Filter small plant details and simplify cloud and water sampling in live views.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")] compact_shading: bool,
    #[serde(default)] agx: bool,
    /// Surface grain, stains and pores. Textures are generated on first use.
    #[serde(default)] surface_detail: bool,
    /// Strength of the renderer's colour lookup table.
    #[serde(default)] lut: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    depth_of_field: Option<DepthOfField>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    auto_exposure: Option<AutoExposure>,
    /// Light scattered between the camera and the scene.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    volumetrics: Option<Volumetrics>,
    /// Filtered night sources, resident street lighting and scattered upward light.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    city_lights: Option<CityLights>,
    /// On the wire, `true` selects default probes and `false` disables them.
    #[serde(default, deserialize_with = "probes", skip_serializing_if = "Option::is_none")]
    gi_probes: Option<GiProbes>,
}

impl Default for RenderEffects {
    fn default() -> Self {
        Self {
            tilt: lens_tilt(), focus_band: focus_band(), srgb_input: false,
            exposure: 0., saturation: neutral(),
            warmth: 0., vignette: 0., bloom: 0., sun_veil: 0., relief: 0., reflections: 0., sky: 0.,
            clouds: 0., cloud_depth: 0., mirror: None, shadow_range: None, near_shadow_range: None, wet_mirror: None, weather_shelter: None,
            soft_shadows: 0., ground_variation: 0., crown_shading: 0., shade_tint: neutral(), ground_contact: 0., wall_shelter: 0., wall_bounce: 0., ground_cover: neutral(), fog_glow: 0., precipitation: neutral(), waves: neutral(), wire_aa: true, edge_aa: false, compact_shading: false, agx: false, surface_detail: false,
            lut: 0., depth_of_field: None, auto_exposure: None, volumetrics: None, city_lights: None, gi_probes: None, ocean: None,
        }
    }
}

impl RenderEffects {
    fn valid(&self) -> bool {
        (-1.0..=1.0).contains(&self.tilt) && (0.0..=0.65).contains(&self.focus_band)
            && (-5.0..=5.0).contains(&self.exposure) && (0.0..=2.0).contains(&self.saturation)
            && (-1.0..=1.0).contains(&self.warmth)
            && [self.mirror, self.wet_mirror].into_iter().flatten().all(f32::is_finite)
            && [self.shadow_range, self.near_shadow_range, self.weather_shelter].into_iter().flatten().all(|r| (1.0..=10_000.0).contains(&r))
            && self.gi_probes.as_ref().is_none_or(GiProbes::valid)
            && self.ocean.as_ref().is_none_or(Ocean::valid)
            && (1.0..=8.0).contains(&self.precipitation)
            && [self.vignette, self.bloom, self.sun_veil, self.relief, self.reflections, self.sky, self.clouds, self.cloud_depth,
                self.soft_shadows, self.ground_variation, self.waves,
                self.crown_shading, self.shade_tint, self.ground_contact, self.wall_shelter, self.wall_bounce, self.ground_cover, self.fog_glow, self.lut].into_iter()
                .all(|v| (0.0..=1.0).contains(&v))
            && self.depth_of_field.as_ref().is_none_or(DepthOfField::valid)
            && self.auto_exposure.as_ref().is_none_or(AutoExposure::valid)
            && self.volumetrics.as_ref().is_none_or(Volumetrics::valid)
            && self.city_lights.as_ref().is_none_or(CityLights::valid)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LightKind {
    #[default]
    Point,
    Downlight,
    Spot,
}

named_record!(LocalLight {
    at: Point,
    radiance: Point,
    reach: f32,
    #[serde(default)]
    kind: LightKind,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    direction: Option<Point>,
    /// Only the eligible spotlight nearest the camera target casts a shadow.
    #[serde(default)]
    cast_shadow: bool,
});

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
#[repr(u8)]
pub enum DecalShape {
    #[default]
    Rectangle,
    Ellipse,
    Track,
}

fn decal_bias() -> f32 { 0.02 }

// Length runs along local Y, the actor's forward axis.
named_record!(Decal {
    at: Point,
    width: f32,
    length: f32,
    #[serde(default)]
    yaw: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    normal: Option<Point>,
    #[serde(default)]
    color: Point,
    #[serde(default = "neutral")]
    alpha: f32,
    #[serde(default)]
    shape: DecalShape,
    #[serde(default)]
    softness: f32,
    #[serde(default = "decal_bias")]
    bias: f32,
});

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Blend {
    #[default]
    Alpha,
    Additive,
}

// Additive particles emit light. Other particles receive it.
named_record!(Particle {
    at: Point,
    size: f32,
    color: Point,
    #[serde(default = "neutral")]
    alpha: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    softness: Option<f32>,
    #[serde(default)]
    blend: Blend,
});

pub const MAX_DECALS: usize = 16_384;
pub const MAX_PARTICLES: usize = 65_536;

fn metres(v: f32) -> bool { v > 0. && v <= 10_000. }

fn valid_direction(direction: Point) -> bool {
    let squared = glam::Vec3::from(direction).length_squared();
    squared.is_finite() && squared > 1e-12
}

impl Decal {
    fn valid(&self) -> bool {
        self.at.iter().all(|v| v.is_finite()) && self.yaw.is_finite()
            && metres(self.width) && metres(self.length)
            && self.normal.is_none_or(valid_direction)
            && self.color.iter().chain([&self.alpha, &self.softness, &self.bias]).all(|v| (0.0..=1.0).contains(v))
    }
}

impl Particle {
    fn valid(&self) -> bool {
        let brightest = if self.blend == Blend::Additive { 8. } else { 1. };
        self.at.iter().all(|v| v.is_finite()) && metres(self.size)
            && self.color.iter().all(|v| (0.0..=brightest).contains(v))
            && (0.0..=1.0).contains(&self.alpha)
            && self.softness.is_none_or(|v| (0.0..=1_000.).contains(&v))
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(try_from = "wire::FrameDynamics", into = "wire::FrameDynamics")]
pub struct FrameDynamics {
    pub version: u32,
    pub environment: Option<Environment>,
    pub effects: Option<RenderEffects>,
    pub signals: BTreeMap<String, Signals>,
    pub tilts: BTreeMap<String, [f32; 2]>,
    pub lights: Vec<LocalLight>,
    pub decals: Vec<Decal>,
    pub particles: Vec<Particle>,
    pub medium: Option<Box<crate::Medium>>,
}

impl Default for FrameDynamics {
    fn default() -> Self {
        Self {
            version: 1, environment: None, effects: None, signals: BTreeMap::new(),
            tilts: BTreeMap::new(), lights: vec![], decals: vec![], particles: vec![], medium: None,
        }
    }
}

impl FrameDynamics {
    pub fn medium(&self) -> Option<&crate::Medium> { self.medium.as_deref() }

    /// Switch to physical weather and synchronize precipitation and surface controls.
    pub fn set_medium(&mut self, medium: crate::Medium) -> crate::Result<()> {
        if !medium.valid() { return Err("invalid physical medium".into()); }
        let e = self.environment.as_mut().ok_or("physical weather requires an environment")?;
        medium.apply(e);
        e.clouds = None;
        e.height_fog = None;
        self.version = 2;
        self.medium = Some(Box::new(medium));
        Ok(())
    }
}

mod wire {
    use super::*;

    named_record!(Environment {
        sun_azimuth: f32, sun_elevation: f32, daylight: f32, night: f32,
        wetness: f32,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        rain: Option<f32>,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        snow: Option<f32>,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        medium: Option<crate::Medium>,
        #[serde(default)] puddles: f32,
        #[serde(default)] ice_cover: f32,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        moon: Option<Moon>,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        atmosphere: Option<Atmosphere>,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        height_fog: Option<HeightFog>,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        seasons: Option<SeasonWeights>,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        clouds: Option<CloudDeck>,
    });
    named_record!(FrameDynamics {
        version: u32,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        environment: Option<Environment>,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        effects: Option<EffectInput>,
        #[serde(deserialize_with = "unique")] signals: BTreeMap<String, Signals>,
        #[serde(default, deserialize_with = "unique", skip_serializing_if = "BTreeMap::is_empty")]
        tilts: BTreeMap<String, [f32; 2]>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        lights: Vec<LocalLight>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        decals: Vec<Decal>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        particles: Vec<Particle>,
    });

}

impl TryFrom<wire::FrameDynamics> for FrameDynamics {
    type Error = &'static str;
    fn try_from(data: wire::FrameDynamics) -> Result<Self, Self::Error> {
        let wire::FrameDynamics { version, environment, effects, signals, tilts, lights, decals, particles } = data;
        let mut medium = None;
        let environment = if let Some(e) = environment {
            medium = e.medium.map(Box::new);
            let mut env = Environment {
                sun_azimuth: e.sun_azimuth, sun_elevation: e.sun_elevation,
                daylight: e.daylight, night: e.night, wetness: e.wetness,
                rain: e.rain.unwrap_or_default(), snow: e.snow.unwrap_or_default(),
                puddles: e.puddles, ice_cover: e.ice_cover, moon: e.moon, seasons: e.seasons,
                atmosphere: e.atmosphere, height_fog: e.height_fog, clouds: e.clouds,
            };
            if let Some(m) = &medium {
                if version != 2 || e.rain.is_some() || e.snow.is_some() || env.atmosphere.is_some()
                    || env.height_fog.is_some() || env.clouds.is_some() {
                    return Err("medium requires dynamics V2 without legacy weather");
                }
                m.apply(&mut env);
            } else if version == 1 && (e.rain.is_none() || e.snow.is_none()) {
                return Err("V1 environment requires rain and snow");
            }
            Some(env)
        } else { None };
        if version == 2 && medium.is_none() { return Err("unsupported dynamics version without medium"); }
        let effects = effects.map(|fx| fx.decode(version == 2)).transpose()?;
        Ok(Self { version, environment, effects, signals, tilts, lights, decals, particles, medium })
    }
}

impl From<FrameDynamics> for wire::FrameDynamics {
    fn from(data: FrameDynamics) -> Self {
        let FrameDynamics { version, environment, effects, signals, tilts, lights, decals, particles, medium } = data;
        let environment = environment.map(|e| wire::Environment {
            sun_azimuth: e.sun_azimuth, sun_elevation: e.sun_elevation,
            daylight: e.daylight, night: e.night, wetness: e.wetness,
            rain: (version == 1).then_some(e.rain), snow: (version == 1).then_some(e.snow),
            puddles: e.puddles, ice_cover: e.ice_cover, moon: e.moon, seasons: e.seasons,
            atmosphere: e.atmosphere.filter(|_| version == 1), height_fog: e.height_fog, clouds: e.clouds,
            medium: medium.map(|m| *m),
        });
        let effects = effects.map(|fx| fx.encode(version == 2));
        Self { version, environment, effects, signals, tilts, lights, decals, particles }
    }
}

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

// JSON.stringify converts nonfinite numbers to null. Only omission means absent.
pub(crate) fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

impl Frame {
    pub(crate) fn ordered_actors(&self, dynamics: Option<&FrameDynamics>)
        -> crate::Result<BTreeMap<&str, usize>> {
        if !self.seconds.is_finite() || self.seconds < 0. { return Err("invalid time".into()); }
        let mut actors = BTreeMap::new();
        for (index, actor) in self.actors.iter().enumerate() {
            if actor.id.is_empty() || actors.insert(actor.id.as_str(), index).is_some() {
                return Err("invalid actor ID".into());
            }
        }
        if let Some(data) = dynamics {
            match (data.version, data.medium()) {
                (1, None) => (),
                (2, Some(m)) if data.environment.is_some() => {
                    if !m.valid() { return Err("invalid physical medium".into()); }
                    let e = data.environment.as_ref().unwrap();
                    if !m.matches(e) { return Err("inconsistent physical environment".into()); }
                    if data.effects.as_ref().is_some_and(|fx| fx.clouds != 0. || fx.cloud_depth != 0.
                        || fx.fog_glow != 0. || fx.volumetrics.is_some()) {
                        return Err("legacy weather effect in dynamics V2".into());
                    }
                }
                _ => return Err("unsupported dynamics version".into()),
            }
            if data.effects.as_ref().is_some_and(|fx| !fx.valid()) {
                return Err("invalid render effects".into());
            }
            if let Some(e) = &data.environment {
                use std::f32::consts::{FRAC_PI_2, TAU};
                let sky = |azimuth: f32, elevation: f32| (0.0..=TAU).contains(&azimuth)
                    && (-FRAC_PI_2..=FRAC_PI_2).contains(&elevation);
                if !sky(e.sun_azimuth, e.sun_elevation)
                    || e.moon.as_ref().is_some_and(|m| !sky(m.azimuth, m.elevation)
                        || !(0.0..=1.0).contains(&m.strength))
                    || e.atmosphere.as_ref().is_some_and(|a| !a.valid())
                    || e.height_fog.as_ref().is_some_and(|fog|
                        !fog.base.is_finite() || !(0.1..=100_000.).contains(&fog.scale) || !(0.0..=1.0).contains(&fog.haze))
                    || e.clouds.as_ref().is_some_and(|c| !c.valid())
                    || e.seasons.as_ref().is_some_and(|s|
                        ![s.spring, s.summer, s.autumn, s.winter].iter()
                            .all(|v| (0.0..=1.0).contains(v)))
                    || ![e.daylight, e.night, e.wetness, e.rain, e.snow, e.puddles, e.ice_cover].iter()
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
            for light in &data.lights {
                if !light.at.iter().all(|v| v.is_finite())
                    || !light.radiance.iter().all(|v| (0.0..=8.0).contains(v))
                    || !light.reach.is_finite() || light.reach <= 0.
                    || (light.kind == LightKind::Spot && light.direction.is_none())
                    || light.direction.is_some_and(|d| !valid_direction(d))
                    || (light.cast_shadow && light.kind != LightKind::Spot) {
                    return Err("invalid local light".into());
                }
            }
            if data.decals.len() > MAX_DECALS { return Err("too many decals".into()); }
            if !data.decals.iter().all(Decal::valid) { return Err("invalid decal".into()); }
            if data.particles.len() > MAX_PARTICLES { return Err("too many particles".into()); }
            if !data.particles.iter().all(Particle::valid) { return Err("invalid particle".into()); }
        }
        Ok(actors)
    }
}

/// Stateless draw from the seed, feature, domain and draw index. Field lengths count UTF-8 bytes.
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

pub(crate) fn unique<'de, D, T>(decoder: D) -> Result<BTreeMap<String, T>, D::Error>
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
