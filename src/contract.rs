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
    /// Sides of a stem, eight if not given.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    sides: Option<u32>,
    /// How much wider the foot of a stem is, as a share of its size.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    flare: Option<f32>,
    /// Local triangles of a faceted part. All copies share the same geometry.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    triangles: Option<Vec<[Point; 3]>>,
});
contract!(Distant { model: String, from: f32 });
contract!(Model {
    parts: Vec<Part>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    distant: Option<Distant>,
    /// How far from the camera blades stand, in metres. Before that they sink into the ground one by one.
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
// A second material that shows through a mesh, more of it the higher the weight of a vertex is.
contract!(MeshBlend { material: String, weights: Vec<f32> });
contract!(Mesh {
    id: String, material: String, vertices: Vec<Point>, indices: Vec<u32>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    blend: Option<MeshBlend>,
    /// Metres from each vertex down to the ground, up to an overhang and to walls that meet this one on its left and
    /// on its right, as seen from outside. `NO_CREASE` or more stands for none.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    creases: Option<Vec<[f32; 4]>>,
});
contract!(Instance {
    id: String, model: String, at: Point, yaw: f32, scale: Point,
    variation: f32,
    /// Angles about X and then Y before the yaw, for a model that leans with the ground.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    tilt: Option<[f32; 2]>,
});
/// Heights above the ground that hold the light of a cell.
pub(crate) const LIGHT_LAYERS: usize = 4;
// What buildings do to the light around them, in cells of 2.5 metres that count from the origin of the scene.
contract!(TileLight {
    /// The south-western cell, as the number of cells to the east and to the north of the origin.
    at: [i32; 2],
    columns: u32, rows: u32,
    /// Height of the ground in each cell, row by row from the south. Nothing where no building is near.
    ground: Vec<Option<f32>>,
    /// Colour of the walls around each cell, 0 to 255 for each channel.
    walls: Vec<u8>,
    /// For each cell and each of the heights 0.5, 3.5, 9.5 and 21.5 metres: the open share of the sky from 0 to 255, then
    /// how much more of it is open towards east and north, with 128 for zero and 1 and 255 for -1 and 1.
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

contract!(Tile {
    id: String, meshes: Vec<Mesh>, instances: Vec<Instance>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    light: Option<TileLight>,
});
contract!(Scene {
    format: u32, generator: u32, seed: u32, packs: Vec<Source>,
    #[serde(deserialize_with = "unique")] materials: BTreeMap<String, Material>,
    #[serde(deserialize_with = "unique")] models: BTreeMap<String, Model>,
    tiles: Vec<Tile>,
    /// Optional bathymetry and wind exposure for the ocean surface.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    sea_floor: Option<SeaFloor>,
});
contract!(Cutaway {
    center: Point, radius: f32,
    /// Up to eight further subject positions, joined in order from the center.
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

// Derived struct readers also accept positional arrays. Wire extensions
// require named fields so that a reordered wire schema can never rebind data.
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
    /// First sample in scene metres. The row axis is a quarter turn left from the column axis.
    origin: [f32; 2],
    column_step: [f32; 2],
    columns: u32,
    rows: u32,
    /// Metres below mean water level, negative inland. Row major.
    depth: Vec<f32>,
    /// Blend from sheltered to open water, in the same order. Absent means open.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    exposure: Vec<f32>,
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
    /// Mean water level at the scene origin. Omit the radius for a flat world.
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

// The glass in the panes of a window grid. A share of the panes can use a second one.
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

named_record!(WeatherStyle {
    wet: Vec<String>,
    snow: Vec<String>,
});

/// Optional procedural detail. Below 32 the discriminants are the tags that vertices hold. Finishes from 65 on are
/// variants: their vertices hold the tag of a related finish and the number of the variant, which starts at 1.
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
    /// Shares the tag of timber. A mark on the vertices tells them apart.
    Bark = 33,
    Meadow = 65, Lawn = 66, Crops = 67, Wetland = 68, Stubble = 69, ForestFloor = 70, Soil = 71,
    Gravel = 72, Dirt = 73, WornAsphalt = 74, Cobblestone = 75, PavingBlocks = 76,
    WeatheredConcrete = 77, WeatheredPlaster = 78, WeatheredBrick = 79,
    Corrugated = 80, RoofingFelt = 81, Planks = 82,
    /// A plain surface with directional return under headlights. No detail texture.
    Retroreflective = 83,
}

impl Finish {
    /// The tag that vertices hold: that of the finish, or of the one that it falls back to without surface detail.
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

    /// The number of a variant, or 0 for a finish with a tag of its own.
    pub(crate) fn variant(self) -> u8 { (self as u8).saturating_sub(64) }

    /// Whether the pattern has rows that can be turned.
    pub(crate) fn has_rows(self) -> bool {
        matches!(self, Self::Crops | Self::Stubble | Self::Cobblestone | Self::PavingBlocks | Self::Planks)
    }
}

/// How a card is cut into leaves. The discriminants match the shader.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[repr(u8)]
pub enum CardShape { Spray, Branch, Blades }

named_record!(SeasonTints { spring: Point, summer: Point, autumn: Point, winter: Point });

// The leaves on the cards of one material and their course through the year.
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

/// Authoring profiles for a selected region. Keep the original Source for the scene.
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
    /// The way of the rows of a finish, in degrees to the left of east on the ground and of level on a wall.
    /// The renderer rounds it to an eighth of half a turn.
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
    /// From a few clouds to a closed cover.
    #[serde(default = "cloud_cover")] cover: f32,
    /// From fair weather clouds to dark towers.
    #[serde(default)] storm: f32,
    /// How far the wind has carried the clouds, in metres. They follow the frame time without a value.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    drift: Option<f32>,
    /// Brightness of the lightning in this frame.
    #[serde(default)] flash: f32,
    /// Place of the lightning. Above the camera target without a value.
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
    /// Standing water on level wet surfaces, from none to most of the ground.
    #[serde(default)] puddles: f32,
    /// Ice in the same hollows, and frost on all open ground that takes snow or water.
    #[serde(default)] ice_cover: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    moon: Option<Moon>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    atmosphere: Option<Atmosphere>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    height_fog: Option<HeightFog>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    seasons: Option<SeasonWeights>,
    /// Clouds with a volume, in place of the `clouds` effect.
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
/// The share of fog that stays above its layer.
fn haze() -> f32 { 0.25 }

named_record!(DepthOfField {
    /// Metres from the camera. The focus of the camera without a value.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    focus: Option<f32>,
    /// Largest blur radius in output pixels.
    #[serde(default = "blur_radius")] radius: f32,
    /// Relative depth error beyond the focus band at which the blur in front of the focus is complete.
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
    /// How fast the picture adapts. One over the lag in seconds.
    #[serde(default = "adaptation_speed")] speed: f32,
    /// Limits of the correction in stops.
    #[serde(default = "lowest_ev")] min_ev: f32,
    #[serde(default = "highest_ev")] max_ev: f32,
    /// Stops added to the wanted brightness, within the limits.
    #[serde(default)] compensation: f32,
    /// The measured share of the pixels, sorted by brightness.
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
    /// Share of light that a metre of clear air scatters. Fog, rain and snow add to it.
    #[serde(default = "air_density")] density: f32,
    /// How much of the light keeps its direction.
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

/// `true` stands for the defaults and `false` for none.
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

// Retain presence on the wire, including explicit zeroes. V2 rejects legacy
// atmosphere effects even when the value happens to be the V1 default.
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

fn zero_strength(value: &f32) -> bool { *value == 0. }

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
    /// How blue the light of a clear sky makes the shade by day.
    #[serde(default = "neutral")] shade_tint: f32,
    /// How dark the ground gets around what stands on it.
    #[serde(default)] ground_contact: f32,
    /// How dark streets, courtyards and walls get where buildings hide the sky.
    #[serde(default)] wall_shelter: f32,
    /// How much sunlight walls and ground send on to what stands around them.
    #[serde(default)] wall_bounce: f32,
    /// How much of their reach blades of grass keep.
    #[serde(default = "neutral")] ground_cover: f32,
    #[serde(default = "neutral")] precipitation: f32,
    #[serde(default = "neutral")] waves: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    ocean: Option<Ocean>,
    #[serde(default = "enabled")] wire_aa: bool,
    #[serde(default)] agx: bool,
    /// Grain, stains and pores from textures, which are made on the first frame that asks for them.
    #[serde(default)] surface_detail: bool,
    /// Strength of the colour table of the renderer.
    #[serde(default)] lut: f32,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    depth_of_field: Option<DepthOfField>,
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    auto_exposure: Option<AutoExposure>,
    /// Light that the air in front of the scene scatters.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    volumetrics: Option<Volumetrics>,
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
            soft_shadows: 0., ground_variation: 0., crown_shading: 0., shade_tint: neutral(), ground_contact: 0., wall_shelter: 0., wall_bounce: 0., ground_cover: neutral(), fog_glow: 0., precipitation: neutral(), waves: neutral(), wire_aa: true, agx: false, surface_detail: false,
            lut: 0., depth_of_field: None, auto_exposure: None, volumetrics: None, gi_probes: None, ocean: None,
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
    /// Only for spots. The one closest to the camera target gets a shadow map.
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

// A flat mark on a surface. Its length runs along local Y, which is where an actor faces.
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

// A round billboard. An additive one gives off light instead of receiving it.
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

/// Most decals and particles that one frame can hold.
pub const MAX_DECALS: usize = 16_384;
pub const MAX_PARTICLES: usize = 65_536;

fn metres(v: f32) -> bool { v > 0. && v <= 10_000. }

impl Decal {
    fn valid(&self) -> bool {
        self.at.iter().all(|v| v.is_finite()) && self.yaw.is_finite()
            && metres(self.width) && metres(self.length)
            && self.normal.is_none_or(|n| {
                let n = glam::Vec3::from(n);
                n.is_finite() && n.length_squared().is_finite() && n.length_squared() > 1e-12
            })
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

// The in-memory environment remains directly usable by all the V1 passes.
// Keep the original SI inputs separate for replay and for the optical path.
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

    /// Switch a native frame to physical weather and synchronize precipitation and surface controls.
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
        /// Standing water on level wet surfaces, from none to most of the ground.
        #[serde(default)] puddles: f32,
        /// Ice in the same hollows, and frost on all open ground that takes snow or water.
        #[serde(default)] ice_cover: f32,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        moon: Option<Moon>,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        atmosphere: Option<Atmosphere>,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        height_fog: Option<HeightFog>,
        #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
        seasons: Option<SeasonWeights>,
        /// Clouds with a volume, in place of the `clouds` effect.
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
        /// Local X and Y rotations in radians, applied after scaling and before yaw.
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

// Absence is allowed. Explicit null, including a nonfinite number stringified
// by a JavaScript caller, must not silently erase an extension.
pub(crate) fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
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
                let valid_dir = |d: Point| {
                    let v = glam::Vec3::from(d);
                    v.is_finite() && v.length_squared() > 1e-12
                };
                if !light.at.iter().all(|v| v.is_finite())
                    || !light.radiance.iter().all(|v| (0.0..=8.0).contains(v))
                    || !light.reach.is_finite() || light.reach <= 0.
                    || (light.kind == LightKind::Spot && !light.direction.is_some_and(valid_dir))
                    || light.direction.is_some_and(|d| !valid_dir(d))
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
