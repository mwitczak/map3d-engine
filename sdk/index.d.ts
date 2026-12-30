export type Point = [number, number, number];
export * from './buildings.js';
export interface Material {
  color: Point;
  roughness: number;
  metallic: number;
}
export interface Part {
  /**
   * Cards lie in XY. Stems are open tapered tubes with smooth
   * shading unless the finish uses bricks, boards or grain.
   */
  shape: 'box' | 'taperedBox' | 'frustum' | 'crown' | 'card' | 'stem' | 'blade' | 'facets';
  /**
   * Facets require nondegenerate local triangles in [−1, 1] before transforms.
   * Winding sets normals. Maximum 2048 including repeats.
   */
  triangles?: [Point, Point, Point][];
  material: string;
  center: Point;
  size: Point;
  yaw: number;
  tilt: number;
  repeat: number;
  taper: number;
  /** Preserve the material color when the actor is tinted. */
  fixedColor?: boolean;
  /** Sides of a `stem`, 3 to 32. Default 8. */
  sides?: number;
  /**
   * Extra width at the stem foot as a fraction of size, from 0 to 2, default 0.
   * Buried upright stems reach this width at ground level.
   */
  flare?: number;
}
export interface Model {
  parts: Part[];
  /** A lighter model that stands in from a distance in metres. It can name a further one. */
  distant?: { model: string; from: number };
  /**
   * Required for blade-only models, from 1 to 255 m.
   * Blades sink into the ground as the camera approaches this distance.
   */
  reach?: number;
}
/** Material IDs in this pack and street dimensions in metres. */
export interface StreetStyle {
  road: string;
  sidewalk: string;
  kerb: string;
  lane: string;
  crossing: string;
  /** Optional finish for cycle paths and their crossings. */
  cycleway?: string;
  /** Importer default. Streets draws the widths supplied on each way. */
  sidewalkWidth: number;
  kerbWidth: number;
  kerbHeight: number;
  lineWidth: number;
  dashLength: number;
  dashGap: number;
  crossingWidth: number;
  stripeWidth: number;
  stripeGap: number;
  junctionClearance: number;
}
/** Facade and roof materials, adapter categories and dimensions in metres. */
export interface ArchitectureStyle {
  wallPalette: string[];
  facades: Record<string, string>;
  roofMaterials: Record<string, string>;
  flatRoof: string;
  pitchedRoof: string;
  glazing: string;
  trim: string;
  balconyKinds: string[];
  balconyEvery: number;
  balconyDepth: number;
  bayWidth: number;
  storeyHeight: number;
  windowWidth: number;
  windowHeight: number;
  sillHeight: number;
  /** Rise divided by horizontal run. */
  roofSlope: number;
  /** Fallback for missing roof data. Palette entries are local pitched roof materials. */
  inferredRoof?: { maxRise: number; flatFromLevel: number; palette: string[] };
  occupied?: { glazing: string; fraction: number };
  /** Name in the pack's `windowGrids`. Joins equal windows of a wall into panels. */
  windowGrid?: string;
  /** The same for arched storeys. Needs `windowGrid`. */
  archedWindowGrid?: string;
  /** Storey range for arches and ledges. Defaults to [3, 5]. Use [0, 0] to disable them. */
  townHouseLevels?: [number, number];
  /** Large blocks with more storeys than this have wide windows and no block balconies. Default 10. */
  wideWindowsAbove?: number;
  /** Most rows of windows on a wall. Default 12. */
  maxWindowRows?: number;
}
/** Both glazing materials must share the same window or arched window finish. */
export interface WindowGrid {
  glazing: string;
  /** A second glass for a share of the panes, from 0 to 1. */
  occupied?: { glazing: string; fraction: number };
}
export interface PlantForm {
  model: string;
  /** Multiplier for the mapped crown diameter. */
  spread: number;
}
export interface VegetationStyle {
  terrain: string;
  park: string;
  garden: string;
  broadleaf: string;
  conifer: string;
  shrub: string;
  variation: number;
  species: Record<string, PlantForm>;
  /** Map adapter-defined land cover classes to local materials. */
  cover?: Record<string, string>;
}
export interface BridgeStyle {
  slab: string;
  parapet: string;
  thickness: number;
  parapetHeight: number;
  /** Nominal support spacing in metres. Omit for a deck without generated piers. */
  pierSpacing?: number;
}
export interface RailStyle {
  ballast: string;
  steel: string;
  wire: string;
  mast: string;
  tram: string;
  train: string;
  tramWire: boolean;
  gauge: number;
  railWidth: number;
  railHeight: number;
  bedMargin: number;
  wireWidth: number;
  wireHeight: number;
  mastOffset: number;
  mastSpacing: number;
}
export interface Emitter {
  trigger:
    | 'night'
    | 'downlight'
    | 'headlights'
    | 'taillights'
    | 'brake'
    | 'reverse'
    | 'left'
    | 'right';
  /** Linear RGB in [0,8]. */
  radiance: Point;
  /** Metres. Use zero for a self-lit surface only. */
  reach: number;
}
export interface LightingStyle {
  /** Adapter-defined model aliases. */
  fixtures: Record<string, string>;
  /** Material IDs in the same source. */
  emitters: Record<string, Emitter>;
}
/** Materials whose upward surfaces respond to wetness or snow cover. */
export interface WeatherStyle {
  wet: string[];
  snow: string[];
}
/** World-scale surface detail. Window finishes use upright rectangular panels. */
export type Finish =
  | 'plaster'
  | 'brick'
  | 'tiles'
  | 'standingSeam'
  | 'paving'
  | 'grain'
  | 'soil'
  | 'grass'
  | 'foliage'
  | 'asphalt'
  | 'timber'
  /** Bark applies to trunks and branches and cannot share a material with an emitter. */
  | 'bark'
  | 'concrete'
  | 'water'
  | 'evergreen'
  | 'rock'
  | 'sea'
  | 'window'
  | 'archedWindow'
  | 'wire'
  /** Directional return towards vehicle headlamps, with no emission. */
  | 'retroreflective'
  /** Without `surfaceDetail` these variants use their base finish. */
  | 'meadow'
  | 'lawn'
  | 'crops'
  | 'wetland'
  | 'stubble'
  | 'forestFloor'
  | 'gravel'
  | 'dirt'
  | 'wornAsphalt'
  | 'cobblestone'
  | 'pavingBlocks'
  | 'weatheredConcrete'
  | 'weatheredPlaster'
  | 'weatheredBrick'
  | 'corrugated'
  | 'roofingFelt'
  | 'planks';
/** Season weights blend the four values. */
export interface Seasonal<T> {
  spring: T;
  summer: T;
  autumn: T;
  winter: T;
}
export interface CardStyle {
  /** `spray` has clusters of leaves on forked twigs, `branch` combed needles and `blades` stand upright. */
  shape: 'spray' | 'branch' | 'blades';
  /** Multiplies the material colour in each season. */
  tint?: Seasonal<Point>;
  /** One to three linear RGB colours that plants take on when they turn. Each plant takes one. Needs `turning`. */
  turned?: Point[];
  /** Fraction of seasonal colour change from 0 to 1. Requires `turned`. */
  turning?: Seasonal<number>;
  /** Fraction of leaves shed per season, from 0 to 1. Excludes blades. */
  bare?: Seasonal<number>;
  /** Spreads the onset of seasonal changes across plants from 0 to 1. All finish together. */
  staggered?: number;
  /** Plant brightness variation from 0 to 1, default 0. */
  variation?: number;
  /** Blade height uniformity and plume frequency from 0 to 1, default 0. */
  even?: number;
  /** Colour of the twigs, or of the plumes of `blades`. Darkened material colour by default. */
  accent?: Point;
}
export interface Biome {
  terrain: string;
  /** Adapter-defined surface roles mapped to local material IDs. */
  cover?: Record<string, string>;
  /** Adapter-defined placement roles mapped to local model IDs. */
  placements?: Record<string, string>;
}
export interface RegionalPreset {
  biome: string;
  cover?: Record<string, string>;
  placements?: Record<string, string>;
  road?: string;
  wallPalette?: string[];
  climate?: Atmosphere;
}
export interface Region {
  /** Use the effective profiles for authoring and the original source for the scene. */
  pack: Pack;
  biome: string;
  terrain: string;
  cover: Record<string, string>;
  placements: Record<string, string>;
  climate?: Atmosphere;
}
export interface Pack {
  format: 1;
  id: string;
  version: string;
  /** Minimum stable engine release in major.minor.patch form. */
  minEngine?: string;
  materials: Record<string, Material>;
  models: Record<string, Model>;
  streets?: StreetStyle;
  architecture?: ArchitectureStyle;
  vegetation?: VegetationStyle;
  bridges?: BridgeStyle;
  rail?: RailStyle;
  lighting?: LightingStyle;
  weather?: WeatherStyle;
  /** Keys must name materials in this pack. */
  finishes?: Record<string, Finish>;
  /**
   * Material row angles in degrees left of east on the ground
   * or left of horizontal on a wall, rounded to 22.5° steps.
   */
  rows?: Record<string, number>;
  biomes?: Record<string, Biome>;
  regions?: Record<string, RegionalPreset>;
  /** Maps material IDs to card styles. A scene supports up to eight styles. */
  cards?: Record<string, CardStyle>;
  /** Reference a named glazing grid with a `<grid>/<wall material>` mesh material. */
  windowGrids?: Record<string, WindowGrid>;
  /** One masked 256 × 256 sRGB colour page per local material, keyed by material ID. */
  atlasV1?: Record<string, { sha256: string }>;
  /** Transmission in [0, 1] for planar, two-sided model facets, by material ID. */
  glass?: Record<string, number>;
  /** Sky fill and indirect light on plain solids, by material ID, from 0 to 1 (default 1). */
  skyVisibility?: Record<string, number>;
}
export interface Source {
  text: string;
  sha256: string;
  priority: number;
}
export interface Mesh {
  id: string;
  material: string;
  vertices: Point[];
  indices: number[];
  /** One finite pair in [0, 1] per vertex, with (0, 0) at top left. Split seams. */
  uv?: [u: number, v: number][];
  /**
   * One weight per vertex from 0 (base only) to 1 (second only).
   * Excludes metals, water, glass, bark, wires and lights.
   */
  blend?: { material: string; weights: number[] };
  /**
   * Distances in metres as seen from outside. Values of 40 or more mean no obstacle.
   * Incompatible with `blend`. Window grids read only ground distance.
   */
  creases?: [ground: number, overhang: number, left: number, right: number][];
  /**
   * Runoff and growth on detailed masonry with creases or window grids and on tile roofs.
   * Range 0 to 1, default 0. Blends ignore it.
   */
  ageing?: number;
}
export interface Instance {
  id: string;
  model: string;
  at: Point;
  yaw: number;
  scale: Point;
  variation: number;
  /** Angles about X and then Y before the yaw, for example to lean grass with a slope. Default none. */
  tilt?: [number, number];
}
export interface Tile {
  id: string;
  meshes: Mesh[];
  instances: Instance[];
  /**
   * Up to 65,536 city lights. Downlights reach (0, 64] m.
   * Zero-reach windows require an outward angle in radians counterclockwise from +X.
   */
  lamps?: { material: string; at: Point; facing?: number }[];
  /** Supplies `wallShelter` and `wallBounce`. Tiles without this data count as open land. */
  light?: TileLight;
}
/** Cells measure 2.5 m from the scene origin. Rows start in the south. */
export interface TileLight {
  /** The south-western cell, as whole numbers of cells east and north of the origin. */
  at: [number, number];
  /** 1..1024. */
  columns: number;
  /** 1..1024. */
  rows: number;
  /** Ground height per cell or null without nearby buildings. */
  ground: (number | null)[];
  /** Three wall colour bytes per cell on the material colour scale. */
  walls: number[];
  /**
   * For each cell at 0.5, 3.5, 9.5 and 21.5 m, store sky openness (0–255)
   * and east and north biases (1–255, neutral 128).
   */
  sky: number[];
}
export type TileInput =
  | (Tile & { json?: never; packed?: never })
  | {
      id: string;
      json: string;
      packed?: never;
      meshes?: never;
      instances?: never;
      light?: never;
      lamps?: never;
    }
  | {
      id: string;
      packed: ArrayBuffer;
      /** Verify this geometry meter result before staging the tile. A mismatch cancels the exchange. */
      expectedCost?: TileCost;
      json?: never;
      meshes?: never;
      instances?: never;
      light?: never;
      lamps?: never;
    };
/** The packed buffer is transferable. Packing requires neither a renderer nor WebAssembly initialization. */
export function packTile(tile: Tile): ArrayBuffer;
/** Arrays commit as a single edit. */
export type SceneEdit = Tile | readonly Tile[];
/** Level-zero RGBA8 bytes keyed by lowercase SHA-256. False selects base finishes. */
export type Atlas = Readonly<Record<string, Uint8Array>> | ReadonlyMap<string, Uint8Array> | false;
export interface SceneAssets {
  atlas?: Atlas;
}
export interface LoadSceneOptions extends SceneAssets {
  /** Start a new scene (default), or edit tiles in the current scene without reloading its header. */
  mode?: 'load' | 'add' | 'replace';
  seed?: number;
  pack?: Pack | Source;
  /** In place of pack. Prepared sources keep their hash and priority. */
  packs?: readonly (Pack | Source)[];
  materials?: Scene['materials'];
  models?: Scene['models'];
  seaFloor?: SeaFloor;
  tiles?: Iterable<SceneEdit> | AsyncIterable<SceneEdit>;
  signal?: AbortSignal;
  /** Committed tiles. The total is known for arrays. */
  onProgress?: (progress: { completed: number; total: number | undefined }) => void;
}
/** Pack each tile on demand and await each edit. Cancellation leaves previous commits in place. */
export function loadScene(
  renderer: Pick<StreamingRenderer, 'load' | 'addTile' | 'replaceTile' | 'replaceTiles'>,
  options: LoadSceneOptions
): Promise<void>;
export interface Scene {
  format: 1;
  generator: 1;
  seed: number;
  packs: Source[];
  materials: Record<string, Material>;
  models: Record<string, Model>;
  tiles: Tile[];
  /** Static coastal depth and exposure. Only read by effects.ocean. */
  seaFloor?: SeaFloor;
}
export interface SeaFloor {
  /** East and north of the first sample, in metres. */
  origin: [number, number];
  /** Vector from one column to the next, 0.1..10000 m. Rows step a quarter turn left. */
  columnStep: [number, number];
  /** Sample counts in 2..2048. */
  columns: number;
  rows: number;
  /** Signed depth in metres relative to mean water level, row major. Negative inland. */
  depth: number[];
  /** From sheltered (0) to open (1) at each sample. Defaults to open. */
  exposure?: number[];
  /** End the water at the outermost grid samples. Default false extends it to the far plane. */
  bounded?: boolean;
}
export interface SeaState {
  /** Velocity towards east and north at 10 m above the water, m/s. */
  windEN: [number, number];
  /** Metres, four times the RMS displacement. Zero gives a flat surface. */
  significantHeight: number;
  /** Seconds, 0.4..25. */
  peakPeriod: number;
}
export interface Ocean {
  /** Water level in metres at the scene origin. Default zero. */
  level?: number;
  /** Mean radius in metres. Supply matching curved terrain. Omit for a plane. */
  planetRadius?: number;
  open: SeaState;
  /** Optional second wave field, blended by the sea floor exposure. */
  sheltered?: SeaState;
  /** Linear RGB diffuse reflectance of deep water. */
  color?: Point;
  /** Extinction per metre in RGB. */
  attenuation?: Point;
  /** Finer mesh and filtering. Default false. */
  fine?: boolean;
}
export interface Camera {
  eye: Point;
  target: Point;
  up: Point;
  fovY: number;
  near: number;
  far: number;
  focus: number;
  blur: number;
  /**
   * Clears the sightline through up to eight further positions in metres.
   * Path radius defaults to the subject radius.
   */
  cutaway?: { center: Point; radius: number; path?: Point[]; pathRadius?: number };
}
export interface Actor {
  id: string;
  model: string;
  at: Point;
  yaw: number;
  scale: Point;
  tint: Point;
}
export interface Atmosphere {
  fog: number;
  wind: number;
  sunScale: number;
  snowCover: number;
}
export interface Environment {
  /** Radians clockwise from north, and above the horizon. */
  sunAzimuth: number;
  sunElevation: number;
  daylight: number;
  night: number;
  wetness: number;
  rain: number;
  snow: number;
  /** Standing water in the hollows of level wet surfaces, 0..1. Needs `wetness`. Rain leaves rings on it. Default 0. */
  puddles?: number;
  /** Ice in the same hollows, and frost on open ground listed in `weather`, 0..1. Default 0. */
  iceCover?: number;
  /** Same angles as the sun and a phase-adjusted light fraction. */
  moon?: { azimuth: number; elevation: number; strength: number };
  atmosphere?: Atmosphere;
  /**
   * Base above scene zero and scale height (0.1 to 100000) in metres.
   * Residual haze ranges from 0 to 1, default 0.25.
   */
  heightFog?: { base: number; scale: number; haze?: number };
  /** Independent 0..1 palette weights. All zero preserves the pack tones. */
  seasons?: Seasonal<number>;
  /** V1 deck in place of flat clouds. Sky draws the deck. Shadows and flash can work without it. */
  clouds?: CloudDeck;
}
/** Clear atmosphere at scene zero. RGB coefficients are inverse metres. */
export interface ClearAir {
  molecularPerM?: Point;
  aerosolPerM?: Point;
  absorberPerM?: Point;
  molecularScaleM?: number;
  aerosolScaleM?: number;
  aerosolAlbedo?: number;
  groundAlbedo?: number;
  planetRadiusM?: number;
  originAltitudeM?: number;
  solarScale?: number;
}
export interface MistLayer {
  baseZ: number;
  scaleM: number;
  sigmaPerM: number;
  haze?: number;
  albedo?: number;
  g?: number;
  terrain?: boolean;
}
export type CloudKind = 'cumulus' | 'sheet' | 'cirrus' | 'closed';
export interface CloudLayer {
  kind: CloudKind;
  /** Scene altitude in metres. */
  baseZ: number;
  topZ: number;
  /** Area fraction. Closed decks require 1. */
  cover: number;
  /** Vertical optical depth at full density. */
  tau: number;
  erosion?: number;
  g?: number;
  /** Integrated east/north displacement in metres. */
  offsetEN?: [number, number];
}
export type WeatherQuality = 'fast' | 'volume';
export interface Medium {
  /** Default fast without a tier. Explicit fast survives limitFrame. */
  quality?: WeatherQuality;
  /** Volume and photo only. Cover 64 km of air and a 96 km outer cloud shadow map at lower resolution. Default false. */
  extendedRange?: boolean;
  /** Resolve illuminated cumulus edges in fast weather. Default false. */
  cloudDetail?: boolean;
  seed?: number;
  sampleIndex?: number;
  timeS?: number;
  reset?: boolean;
  /** Independent linear multipliers, each defaulting to 1. */
  direct?: number;
  diffuse?: number;
  air?: ClearAir;
  /** At most two mist components. */
  mist?: MistLayer[];
  /** At most three disjoint layers in ascending Z. Only the lowest may be cumulus. */
  layers?: CloudLayer[];
  /** Validated replay metadata. The visible cover comes from layers. */
  totalCover?: number;
  /** Velocity towards east and north in m/s. */
  windEN?: [number, number];
  /** Integrated east and north displacement of terrain mist in metres. */
  mistOffsetEN?: [number, number];
  /** Liquid depth and snow water equivalent in m/s. */
  rainRate?: number;
  snowWaterRate?: number;
  snowCover?: number;
}
type Without<T, K extends keyof T> = Omit<T, K> & { [P in K]?: never };
export type PhysicalEnvironment = Without<Environment, 'atmosphere' | 'heightFog' | 'clouds' | 'rain' | 'snow'> & {
  medium: Medium;
};
export type PhysicalEffects = Without<RenderEffects, 'clouds' | 'cloudDepth' | 'fogGlow' | 'volumetrics'>;
export interface CloudDeck {
  /** From a few clouds to a closed cover, 0..1. Default 0.6. */
  cover?: number;
  /** From fair weather clouds to dark towers, 0..1. Default 0. */
  storm?: number;
  /** Wind displacement in metres. Defaults to motion based on frame time. */
  drift?: number;
  /** Brightness of lightning in this frame, 0..1. It lights the clouds and the scene. Default 0. */
  flash?: number;
  /** World X and Y, defaulting to the camera target. */
  flashAt?: [number, number];
}
export interface Signals {
  headlights: boolean;
  taillights: boolean;
  braking: boolean;
  reversing: boolean;
  /** Left, off, right or hazards. */
  indicator: -1 | 0 | 1 | 2;
}
export interface RenderEffects {
  /** Fractional change in focal distance from the top to the bottom, -1..1. Default 0.28. */
  tilt?: number;
  /** Relative depth error within the sharp region, 0..0.65. Default 0.07. */
  focusBand?: number;
  /** Decode material colors with the sRGB transfer. Default false uses gamma 2.2. */
  srgbInput?: boolean;
  /** Linear exposure in stops, -5..5. */
  exposure?: number;
  /** 0..2. Default 1. */
  saturation?: number;
  /** -1..1, cool to warm. */
  warmth?: number;
  /** Corner darkening, 0..1. */
  vignette?: number;
  /** Quarter-resolution highlight glow, 0..1. */
  bloom?: number;
  /** Light scattered in the lens by the visible sun, 0..1. Absent or zero disables the pass. */
  sunVeil?: number;
  /** Filtered surface normal detail, 0..1. */
  relief?: number;
  /** Sky and light reflections on water and wet surfaces, 0..1. */
  reflections?: number;
  /** V1 horizon gradient and solar or lunar disc, 0..1. V2 uses the physical sky. */
  sky?: number;
  /** Shade a tree crown as a volume with a sunny side and a dark inside, 0..1. For `spray` and `branch` cards. */
  crownShading?: number;
  /** Fraction of blade viewing distance from 0 to 1. Zero hides all blades. Defaults to 1. */
  groundCover?: number;
  /** Sunlight that fog scatters towards the camera, 0..1. */
  fogGlow?: number;
  /** Clouds in the sky and their shadows on the ground, 0..1. Clear nights show stars. */
  clouds?: number;
  /** Give clouds a flat base, round tops and a shaded side, 0..1. Needs `clouds`. */
  cloudDepth?: number;
  /**
   * Water plane height in metres, including zero.
   * Omit to skip the pass. Mesh water requires positive reflections.
   */
  mirror?: number;
  /**
   * Wet or icy ground reflection height in metres.
   * Requires `reflections` and another scene pass. Beyond ±4 m only the sky reflects.
   */
  wetMirror?: number;
  /**
   * Half-width of rain and snow shelter under roofs and decks in metres, 1 to 10000.
   * Omit to let weather through.
   */
  weatherShelter?: number;
  /** Radius in metres around the camera target, 1..10000. Defaults to 1.3 times focus, clamped to 16..350. */
  shadowRange?: number;
  /**
   * Near shadow map half-width in metres, 1 to 10000,
   * capped at the wide map's extent. Omit for the wide map alone.
   */
  nearShadowRange?: number;
  /** Shadows that soften away from the object, 0..1. */
  softShadows?: number;
  /** Large dry, moist and worn patches on `grass`, `grain`, `soil` and `asphalt`, and tar seams on `asphalt`, 0..1. */
  groundVariation?: number;
  /** Blue tint of clear daytime shade in a V1 environment. Range 0 to 1, default 1. Zero is neutral. */
  shadeTint?: number;
  /** Ground darkening near walls with creases, trunks, posts and shrubs, from 0 to 1. */
  groundContact?: number;
  /** Darkening where buildings block the sky. Requires tile lighting. Range 0 to 1, default 0. */
  wallShelter?: number;
  /** Reflected sunlight from nearby walls and ground. Requires tile lighting. Range 0 to 1, default 0. */
  wallBounce?: number;
  /** Wave height and foam of the `sea` finish, from 0 for a sheltered lake to 1 for open sea. Default 1. */
  waves?: number;
  /** Displaced spectral water. Use scene.seaFloor.bounded to stop it at the survey edge. */
  ocean?: Ocean;
  /** Rain and snow density, 1..8. Default 1. */
  precipitation?: number;
  /** Stabilize thin wires and catenary lines with screen-space coverage attenuation. Default true. */
  wireAa?: boolean;
  /** Smooth high-contrast steps in a single-sample live view without lens blur. Default false. */
  edgeAa?: boolean;
  /** Adapt plant detail in small groups, cull subpixel batches and reduce cloud and bounded-water sampling in single-sample live views. Default false. */
  compactShading?: boolean;
  /** Use the AgX film curve instead of the default one. */
  agx?: boolean;
  /** Strength of the colour table from `renderer.setLut`, 0..1. Without a table it changes nothing. Default 0. */
  lut?: number;
  /** Separate foreground and background blur replaces `camera.blur`. */
  depthOfField?: DepthOfField;
  /** Measure the picture on the GPU and correct its exposure over time. Omit it for a fixed exposure. */
  autoExposure?: AutoExposure;
  /** Scatters sunlight, moonlight and lamp light in air. Omit to skip these passes. */
  volumetrics?: Volumetrics;
  /** Filter night sources and scatter street light in either weather model. Omit to switch off. */
  cityLights?: CityLights;
  /**
   * Includes indirect light from outside the view. True selects the default probe settings. Defaults to off.
   */
  giProbes?: boolean | GiProbes;
  /**
   * Adds surface textures and denser nearby crowns.
   * Allocates the detail textures on first use. Defaults to off.
   */
  surfaceDetail?: boolean;
}
/** An empty object uses the defaults. */
export interface CityLights {
  /** Upward light outside the resident streets in lumens per square metre, 0..10. Default 0. */
  outsideLmPerM2?: number;
  /** Nonblack relative linear RGB of the outside light, components 0..1. Default [1, 0.53, 0.23]. */
  color?: [number, number, number];
  /** Street grid and atmospheric sampling budget. Default high. */
  quality?: 'low' | 'medium' | 'high';
}
/** An empty object uses the defaults. */
export interface Volumetrics {
  /** Strength of the sun or moon, 0..4. Default 1. */
  sun?: number;
  /** Strength of all local lights, 0..4. They shine at night, as on surfaces. Default 1. */
  lights?: number;
  /** Share of light that a metre of clear air scatters, 0..0.1. Fog, rain and snow add to it. Default 0.001. */
  density?: number;
  /** Forward scattering from 0 to 0.9. Higher values brighten the air near the sun. Defaults to 0.6. */
  anisotropy?: number;
  /** Lit distance from the camera in metres, from 1 to 2000. Defaults to 200. */
  range?: number;
}
/** `focusBand` sets the sharp region and `tilt` turns the focal plane, as for `camera.blur`. */
export interface DepthOfField {
  /** Focus distance in metres (> 0). Default `camera.focus`. */
  focus?: number;
  /** Largest blur radius in output pixels, 0..32. Zero keeps the whole picture sharp. Default 8. */
  radius?: number;
  /** Relative depth error beyond the focus band for full blur, from 0.05 to 20. Defaults to 0.85. */
  nearFalloff?: number;
  farFalloff?: number;
}
/** An empty object uses the defaults. `exposure` still applies on top. */
export interface AutoExposure {
  /** One over the lag in seconds, 0..20. Zero keeps the first measurement. Default 1.5. */
  speed?: number;
  /** Limits of the correction in stops, -8..8. Default -2 and 2. */
  minEv?: number;
  maxEv?: number;
  /** Stops added to the wanted brightness, within the limits, -5..5. Default 0. */
  compensation?: number;
  /** Brightness quantiles to measure, from 0 to 1. Default interval is 0.1 to 0.9. */
  low?: number;
  high?: number;
}
/** RGBA entries use sRGB with red varying fastest, then green and blue. Alpha is ignored. */
export interface ColorLut {
  /** Entries along one side, 2..64. */
  size: number;
  /** `4 * size ** 3` values. Bytes from 0 to 255 or floats from 0 to 1. */
  data: Uint8Array | Uint8ClampedArray | Float32Array;
}
export interface GiProbes {
  /** Share of the probe light in the even light, 0..1. Zero turns the probes off. Default 1. */
  intensity?: number;
  /** Strength of the light that lamps and lit windows add to the probes, 0..4. Default 1. */
  nightBoost?: number;
  /** Half-width in metres, from 16 to 256, default 48. A wider area reduces resolution. */
  radius?: number;
}
export interface LocalLight {
  at: Point;
  /** Linear RGB in [0,8]. */
  radiance: Point;
  /** Illumination reach in metres (> 0). */
  reach: number;
  /** Beam profile. Default `'point'`. */
  kind?: 'point' | 'downlight' | 'spot';
  /** Spot direction vector (required when `kind` is `'spot'`). */
  direction?: Point;
  /** Only the eligible spotlight nearest the camera target casts a shadow. Defaults to false. */
  castShadow?: boolean;
}
export interface Decal {
  /** Centre on the surface, in metres. */
  at: Point;
  /** Metres across, along local X. Up to 10000. */
  width: number;
  /** Metres along local Y, the way an actor faces. Up to 10000. */
  length: number;
  /** Radians about the up axis, as for an actor. Default 0. */
  yaw?: number;
  /** Direction away from the surface, of any length. Default `[0, 0, 1]`. */
  normal?: Point;
  /** Surface colour in [0,1], as in a `Material`. Default black, for a shadow. */
  color?: Point;
  /** Opacity, 0..1. Default 1. */
  alpha?: number;
  /** `track` has the bars of a tyre and sharp ends, so that strips can join. Default `'rectangle'`. */
  shape?: 'rectangle' | 'ellipse' | 'track';
  /** Fraction of the half-size used for edge fading, from 0 to 1. Defaults to zero. */
  softness?: number;
  /** Metres that the decal is lifted towards the camera, 0..1, against flicker. Default 0.02. */
  bias?: number;
}
/** Particles are round billboards. */
export interface Particle {
  /** Centre in metres. */
  at: Point;
  /** Diameter in metres. Up to 10000. */
  size: number;
  /** Surface colour in [0,1] for `alpha`. Linear light in [0,8] for `additive`. */
  color: Point;
  /** Opacity or strength at the centre, 0..1. Default 1. */
  alpha?: number;
  /** Metres over which the particle fades in front of a surface, 0..1000. Default half its size. */
  softness?: number;
  /** `alpha` covers and receives light. `additive` gives off light. Default `'alpha'`. */
  blend?: 'alpha' | 'additive';
}
/** Maximum entries per frame. */
export const OVERLAY_LIMITS: Readonly<{ decals: number; particles: number }>;
export interface FrameDynamics {
  version: 1;
  environment?: Environment;
  effects?: RenderEffects;
  /** Required map keyed by actor ID. Any subset of actors is valid, including an empty map. */
  signals: Record<string, Signals>;
  /** Radians about local X and Y, after scaling and before yaw. */
  tilts?: Record<string, [number, number]>;
  lights?: LocalLight[];
  /** Later decals cover earlier ones. */
  decals?: Decal[];
  /** Input order is arbitrary. Rendering follows distance order. */
  particles?: Particle[];
}
export interface FrameDynamicsV2 extends Omit<FrameDynamics, 'version' | 'environment' | 'effects'> {
  version: 2;
  environment: PhysicalEnvironment;
  effects?: PhysicalEffects;
}
export interface Frame {
  tick: number;
  seconds: number;
  camera: Camera;
  actors: Actor[];
  /** Angles, light fractions, actor signals and inclines for this frame. */
  dynamics?: FrameDynamics | FrameDynamicsV2;
}
/**
 * Edits over the total static vertex limit raise a RangeError
 * named TileVertexLimitError and preserve resident tiles.
 */
export interface Renderer {
  load(scene: Scene, options?: SceneAssets): void;
  addTile(tile: TileInput | VegetatedTile): Promise<void>;
  addTile(tile: TileInput | VegetatedTile, options?: { signal?: AbortSignal }): Promise<void>;
  replaceTile(tile: TileInput | VegetatedTile): Promise<void>;
  replaceTile(
    tile: TileInput | VegetatedTile,
    options?: { signal?: AbortSignal }
  ): Promise<void>;
  removeTile(id: string): boolean;
  /** False means the canvas is suspended or this presentation was skipped. */
  draw(frame: Frame): boolean;
  dispose(): void;
}
export interface Timings {
  /** Ground contact map draw time, zero when reused. */
  rootMap: number;
  atmosphereLut: number;
  cloudShadow: number;
  skyEnvironment: number;
  weatherDepth: number;
  fogGrid: number;
  cloudHistory: number;
  weatherResolve: number;
  weatherOverlay: number;
  /** All shadow maps and the shelter map together. */
  shadow: number;
  /** Probe time is zero after lighting settles. */
  probes: number;
  /** `mirror` and `wetMirror` together. */
  mirror: number;
  /** Includes sky, decals, particles and precipitation. */
  scene: number;
  /** Indirect light. */
  light: number;
  /** `environment.clouds`. */
  clouds: number;
  /** Includes compositing light and clouds over the scene. */
  volumetrics: number;
  /** Visibility of the solar disc before the lens pass. */
  sunVeil: number;
  bloom: number;
  /** Contact shading at half resolution. */
  contact: number;
  /** `depthOfField`. */
  focus: number;
  /** `autoExposure`. */
  exposure: number;
  /** Simple blur, colour, tone curve and `lut`. */
  photo: number;
}
/** Work between frames counts toward the later frame. */
export interface FrameRecord {
  /** Drawn frames since the renderer opened, from 1. */
  frame: number;
  /** Draw start time on the `performance.now()` clock. */
  at: number;
  /** Milliseconds between draw starts, zero for the first frame. */
  interval: number;
  cpu: {
    /** Total draw time in milliseconds, including `engine`. */
    draw: number;
    /** Time inside WebAssembly during `draw`, including culling, buffer work and GPU command recording. */
    engine: number;
    /** Tile edits since the frame before, including their commits. */
    upload: number;
  };
  /** Changes of the resident tiles since the frame before. */
  tiles: { type: 'commit' | 'remove' | 'load'; ids: string[]; at: number; ms: number }[];
  /** Null until GPU measurements arrive or when timestamp queries are unavailable. */
  gpu: Timings | null;
  /** Time between the first and last pass timestamps, including inter-pass gaps. */
  gpuSpanMs: number | null;
}
/** Map cell centres from southwest to northeast. Heights are absolute scene Z in metres. */
export interface WeatherTerrain {
  centerEN: readonly [number, number];
  spanM: number;
  datumZ?: number;
  /** 512 × 512 samples. Each valid height must be in [datumZ − 2048, datumZ + 2048). */
  heights: Float32Array;
  /** Optional moisture fraction in [0, 1] per sample. */
  moisture?: Float32Array;
  /** A byte per sample, 1 for ground and 0 for missing data. */
  valid?: Uint8Array;
}
export interface WeatherMemory {
  opticsBytes: number;
  terrainBytes: number;
  fogGridBytes: number;
  depthBytes: number;
  traceBytes: number;
  historyBytes: number;
  /** Extra HDR destination bytes. Zero when the opaque resolve is reused after indirect lighting. */
  hdrBytes: number;
  uniformBytes: number;
  allocatedBytes: number;
  /** Bytes in the two half-resolution RGBA16F targets replaced by the volume path. */
  displacedBytes: number;
  netBytes: number;
}
/** Committed scene and renderer inputs. Material flags describe the available packs. */
export interface SceneFacts {
  tileLight: boolean;
  lamps: boolean;
  blades: boolean;
  finishes: boolean;
  waterMaterials: boolean;
  weatherMaterials: boolean;
  lut: boolean;
}
export interface LookFacts extends Partial<SceneFacts> {
  /** Height in metres of one visible water plane. Zero is valid. Omit for no added mirror. */
  waterPlane?: number;
  /** Day/night hint for soft shadows when the frame omits environment. */
  night?: number | boolean;
  /** Local hour, 0..24. Used only if neither the frame nor the facts give night. */
  hour?: number;
  /** Allow the look to enable history-dependent probes on ultra. */
  allowHistory?: boolean;
}
export type LookEffect = 'sky' | 'bloom' | 'sunVeil' | 'relief' | 'reflections' | 'mirror' | 'wetMirror' |
  'weatherShelter' | 'nearShadowRange' | 'softShadows' | 'groundVariation' | 'groundContact' | 'groundCover' |
  'wallShelter' | 'wallBounce' | 'crownShading' | 'shadeTint' | 'waves' | 'wireAa' | 'edgeAa' | 'compactShading' | 'cloudDepth' | 'fogGlow' |
  'surfaceDetail' | 'volumetrics' | 'cityLights' | 'giProbes' | 'depthOfField' | 'autoExposure' | 'lut';
export interface LookOptions {
  /** Default medium. */
  tier?: TierName | QualityTier;
  facts?: LookFacts;
  /** Applied even to explicit requests. Disabling reflections removes both planes. */
  disable?: readonly LookEffect[];
}
export interface OptionWarning {
  option: string;
  /** Only callbacks receive tier reports for requests removed by the limiter. */
  cause: 'tier' | 'input' | 'replaced';
  message: string;
}
export interface StreamingRenderer extends Renderer {
  /** A tile edit is in progress. */
  readonly uploading: boolean;
  /** Estimated live GPU payload and the limits of this device. Byte counts exclude driver overhead. */
  gpuInfo(): {
    knownBytes: number;
    maxTextureDimension2D: number;
    maxBufferSize: number;
    maxStorageBufferBindingSize: number;
  };
  /** Read again after scene edits or setLut. */
  readonly facts: Readonly<SceneFacts>;
  /** Copy an immutable terrain snapshot or use uniform ground with null. */
  setWeatherTerrain(field: WeatherTerrain | null): void;
  /** Nominal texture and buffer bytes excluding allocator overhead, pipelines and swap chain. */
  weatherMemory(): WeatherMemory;
  /** Exclusive 1080p still. A live draw or scene edit cancels it. */
  capture(frame: Frame, options?: CaptureOptions): Promise<CaptureResult>;
  cancelCapture(): void;
  /** Nominal job payload on the GPU, zero when released. */
  captureBytes(): number;
  readonly samples: 1 | 4;
  /** After loading a scene, create optional city light and wet/snowy ground pipelines at the active sample count. Does not draw. */
  preparePipelines(options?: { cityLights?: boolean; weather?: boolean }): void;
  /** Change edge quality on the next nonzero draw, keeping the scene and pending edits. */
  setSamples(count: 1 | 4): void;
  /** Active output limit relative to SDR white. Returns 1 on an SDR fallback. */
  readonly displayPeak: number;
  /** Request a new limit, 1..8, applied on the next presentation. */
  setDisplayPeak(peak: number): void;
  /** Persists until replaced or disposed. Pass null to remove the table. */
  setLut(lut: ColorLut | null): void;
  /**
   * GPU milliseconds for a recent frame. Null until a result arrives or if timing is disabled or unsupported.
   */
  timings(): Timings | null;
  /** The last 600 frames, oldest first, with the `timings` option. Empty without it. */
  frameLog(): FrameRecord[];
  /**
   * Static tile ranges drawn after culling in the last frame.
   * Excludes actors, wires, overlays, procedural planting and screen passes.
   */
  drawRanges(): FrameRanges;
  /** Logical triangle corners in committed static tiles, including expanded poses and wires. */
  tileCorners(): number;
  /** Requested tile bytes, high-water mark and explicit byte-budget rejections since opening. */
  tileMemory(): {
    liveBytes: number;
    peakBytes: number;
    budgetRejections: number;
  };
  /**
   * Publishes atomically. Only `add` IDs must be new. The vertex limit applies to the whole edit.
   * Positive `sliceMs` can shorten the upload budget between indivisible steps.
   */
  replaceTiles(
    ids: readonly string[],
    build: (id: string) => TileInput | VegetatedTile | Promise<TileInput | VegetatedTile>,
    options?: { signal?: AbortSignal; add?: readonly string[]; sliceMs?: number }
  ): Promise<void>;
}
export function createRenderer(
  canvas: HTMLCanvasElement,
  options?: {
    onDeviceLost?: (error: Error) => void;
    /**
     * Once per renderer, option and cause. The default logger reports input and replaced values.
     * Callbacks receive all causes. False disables warnings.
     */
    onWarning?: false | ((warning: OptionWarning) => void);
    /** Cap the canvas at 1920 by 1080 on creation and draw. Enabled by ultra. */
    clamp1080p?: boolean;
    samples?: 1 | 4;
    indirectLight?: boolean;
    /**
     * Use reversed camera depth for live views and stills. Compute actor offsets from the eye
     * in double precision before upload. Static tiles keep f32 positions. Default false.
     */
    closeView?: boolean;
    /** Width of the square shadow map in pixels, 512..8192. Default 1536. */
    shadowSize?: number;
    /** Width of the map for `nearShadowRange` in pixels, 512..8192. Default `shadowSize`, but at most 2048. */
    nearShadowSize?: number;
    /** Width of the map for a light with `castShadow` in pixels, 256..4096. Default 1024. */
    spotShadowSize?: number;
    /** Maximum linear brightness relative to SDR white, 1..8. Default 1. */
    displayPeak?: number;
    /** Maximum resident plus staged tile buffer bytes. Zero adds no extra limit. */
    tileBudgetBytes?: number;
    /** Maximum resident atlas bytes including mipmaps, per scene. Default 4 MiB. */
    atlasBudgetBytes?: number;
    /** Most vertices in all tiles, counting every instance in full, 1..48000000. Default 6000000. */
    vertexLimit?: number;
    /** Measure frames for `renderer.timings()` and `renderer.frameLog()`. Default false. */
    timings?: boolean;
    /** Restrict drawRanges() diagnostics to tile IDs starting with this prefix. Drawing is unchanged. */
    drawTilePrefix?: string;
    /** Soft CPU time slice in ms. Decoding, single instances and commits remain atomic. */
    uploadBudgetMs?: number;
    /** Reserve work with the host. Receives CPU time spent since the previous call. */
    scheduleUpload?: (spentMs: number, signal?: AbortSignal) => Promise<void>;
    /** Synchronously report CPU time not yet sent to scheduleUpload, including commit or failure. */
    onUploadEnd?: (spentMs: number) => void;
  }
): Promise<StreamingRenderer>;
export type PageTier = TierName | QualityTier | 'auto';
export interface PageQuality {
  /** Effective frame profile. Absent for an unprofiled page. */
  readonly tier?: TierName;
  readonly automatic: boolean;
  /** Zero through seven, in order of decreasing cost. Zero for fixed profiles. */
  readonly step: number;
  /** Multiplier on both sides of the base drawing buffer. */
  readonly scale: number;
}
export interface PageFrameStats {
  /** Queue completions can be observed. This does not measure screen presentation. */
  supported: boolean;
  /** Excessive queue depth or latency, even if both rates look healthy. */
  behind: boolean;
  submittedFps: number | null;
  finishedFps: number | null;
  /** FPS from the slowest 1% of completions, or submissions without queue feedback. */
  lowFps: number | null;
  /** Includes delivery of the queue callback. */
  medianLatencyMs: number | null;
  inFlight: number | null;
}
export interface Page {
  /** Queue one frame. Repeated requests before the next frame coalesce. */
  request(): void;
  /** Change buffer sizing, sample count and live effects without rerunning setup. */
  setTier(value: PageTier): void;
  /** Set a draw cap from 1 through 240. Omit the value to restore the profile default. */
  setMaxFps(value?: number): void;
  /** Local rolling statistics. Missing measurements are null. */
  frameStats(): PageFrameStats | null;
  /** Aborted on disposal or terminal failure. Remains live across a recovery. */
  readonly signal: AbortSignal;
  dispose(): void;
}
export interface PageSetup extends Pick<Page, 'request' | 'signal'> {
  /** Aborted when this renderer closes, including before a recovery. */
  readonly signal: AbortSignal;
  renderer: StreamingRenderer;
  quality: PageQuality;
  /** Stop the page and report a failure from asynchronous application work. */
  fail(error: unknown): void;
}
export interface PageFrame extends Pick<PageSetup, 'request' | 'signal' | 'renderer' | 'quality'> {
  /** Animation timestamp and time since the preceding callback, in milliseconds. */
  now: number;
  interval: number;
  /** In onDraw, milliseconds between eligible draws, or zero across a break. */
  drawInterval: number;
  aspect: number;
  /** The buffer changed size since the last successful draw. */
  resized: boolean;
  /** Initial frame, request, resume, resize or skipped presentation. */
  requested: boolean;
}
export interface PageOptions {
  /** Supply missing outdoor settings and apply the tier. Defaults to medium with this look. */
  look?: 'outdoor-v1';
  /** Additional facts override the renderer snapshot for this view. */
  facts?: LookFacts | ((info: PageFrame, frame: Frame) => LookFacts);
  disable?: readonly LookEffect[];
  /** Use 'auto' for device selection and adaptive resolution and effects. */
  tier?: PageTier;
  /** Draw cap in frames per second, 1..240. Auto defaults to 30 on phones and tablets. */
  maxFps?: number;
  /** Also track queue completion on fixed desktop profiles. Auto and mobile pages already track it. */
  trackGpu?: boolean;
  /** Stable identifier for the current scene. A change starts a fresh timing window after a successful draw. */
  sceneKey?: () => string | number;
  /** Once per renderer, after its first successful draw completes, if observation fails, or after 30 seconds. */
  onFirstFrame?: (reason: 'completed' | 'unavailable' | 'timeout') => void;
  /** Ignore intervals during application loading in addition to SDK tile uploads. */
  loading?: () => boolean;
  /** Reopen once at lower settings on device loss. Defaults to true for an initial 'auto' tier. */
  recoverDevice?: boolean;
  /** Called after closing the lost renderer and before opening its replacement. */
  onRecover?: (error: Error) => void;
  /** Without a look, set false to use the tier only for sizing and renderer creation. */
  limitFrames?: boolean;
  rendererOptions?: Omit<NonNullable<Parameters<typeof createRenderer>[1]>, 'onDeviceLost'>;
  /** Cap on device pixels per CSS pixel. */
  pixelRatio?: number;
  maxPixels?: number;
  /** Override the default buffer size given CSS dimensions and the capped ratio. */
  size?: (input: { width: number; height: number; ratio: number; quality: PageQuality }) =>
    { width: number; height: number } | undefined;
  /** Default true. Use false for a still or a function for play and pause. */
  continuous?: boolean | (() => boolean);
  /** Called once per renderer, including on recovery. Optionally return a cleanup function. */
  setup?: (page: PageSetup) => void | (() => void) | Promise<void | (() => void)>;
  frame: (info: PageFrame) => Frame | null | undefined;
  /** Receives the frame sent to draw, after any tier limits. A promise delays the next frame. */
  onDraw?: (info: PageFrame, frame: Frame) => void | Promise<void>;
  onError?: (error: unknown) => void;
}
/** Create and own a WebGPU renderer until disposal or a non-persisted pagehide. */
export function runPage(canvas: HTMLCanvasElement, options: PageOptions): Page;
/** Build a colour table from a function on sRGB values. The default is a neutral table with 16 entries per side. */
export function createLut(size?: number, map?: (color: Point) => Point): ColorLut;
export function packSource(text: string, priority?: number): Promise<Source>;
/** Decode one hash-checked pack before building meshes. */
export function readPack(source: Source): Promise<Pack>;
/** Select a preset and merge its roles over the named biome before building tiles. */
export function readRegion(source: Source, name: string): Promise<Region>;
export function bake(scene: Scene): Promise<Float32Array>;
export interface DrawRanges {
  building: number; ground: number; model: number; foliage: number;
  /** Already included in the draw totals. */
  cutaway: number;
}
export interface FrameRanges {
  frame: number; main: DrawRanges; nearShadow: DrawRanges; farShadow: DrawRanges; spotShadow: DrawRanges;
  weatherShelter: DrawRanges; waterReflection: DrawRanges; groundReflection: DrawRanges;
  probes: [DrawRanges, DrawRanges, DrawRanges]; contacts: number;
}
export interface TileCost {
  logicalCorners: number; triangles: number; meshCorners: number; wireCorners: number; modelCorners: number;
  poses: number; contacts: number; panels: number; gpuBytes: number; packedBytes: number;
  /** The complete tile with no frustum culling, full detail and a separate ground pipeline. */
  ranges: DrawRanges;
}
export type AtlasLimit = { material: string; packId: string; sha256: string } & (
  | { code: 'atlasBudget'; neededBytes: number; usedBytes: number; totalBytes: number }
  | { code: 'atlasPageLimit'; pages: number; limit: number }
);
export type AtlasBudgetError = RangeError & AtlasLimit & { severity: 'error'; name: 'AtlasBudgetError' };
export const AtlasBudgetError: {
  new (issue: AtlasLimit & { severity: 'error'; message: string }): AtlasBudgetError;
};
/** Numbers and message describe the first occurrence of this cause per model and tile. */
export type GeometryDiagnostic = {
  severity: 'error' | 'warning';
  message: string;
  count: number;
  modelId?: string;
  tileId?: string;
  /** Zero-based input order. Omitted for model definitions. */
  tileIndex?: number;
  meshId?: string;
  /** Up to three IDs in UTF-8 order. */
  instanceIds: string[];
} & (
  | AtlasLimit
  | { code: 'unsupportedAtlas'; material: string; packId: string; sha256: string; reason: string; part?: number }
  | { code: 'invalidUv'; meshId: string; material: string; vertices: number; pairs: number; vertex: number | null }
  | { code: 'nonPlanarGlass'; material: string; part: number; triangle: number; deviation: number; tolerance: number }
  | { code: 'unsupportedGlass'; material: string; part: number; reason: string }
  | { code: 'glassMesh'; material: string; meshId: string }
  | { code: 'windowWithoutStandIn'; material: string; part: number }
  | { code: 'sharedModelBudget'; neededBytes: number; usedBytes: number; totalBytes: number }
  | { code: 'degenerateModel'; triangle: number }
  | { code: 'tiltedWindow'; material: string; part: number; tilt: [number, number] }
  | { code: 'scaleRatio'; ratio: number; limit: number }
  | { code: 'modelExtent'; extent: number; limit: number }
  | { code: 'trianglePrecision'; thinnestHeight: number; requiredHeight: number; distance: number;
      maxCoordinate: number; extent: number }
  | { code: 'tileVertexLimit'; limit: number }
  | { code: 'unknownModel' | 'invalidVariation' | 'invalidTransform' | 'invalidGeometry' | 'invalidFeatureId'
      | 'invalidMesh' | 'invalidTile' }
);
export interface GeometryMeter {
  readonly sharedModelBytes: number;
  /** Distinct winning colour layers for the entire scene, including streamed materials. */
  readonly atlasPages: number;
  readonly atlasBytes: number;
  readonly atlasBudgetBytes: number;
  /** Winning scene materials decoded at renderer precision. */
  readonly materials: Record<string, Material>;
  /** Check resolved models, then each supplied tile independently, without a GPU. */
  validate(tiles?: Iterable<Tile | ArrayBuffer>): GeometryDiagnostic[];
  measure(tile: Tile | ArrayBuffer): TileCost;
  /**
   * Counts follow input order before sorting. Each part includes the minimum allocation for a separate tile.
   */
  measureParts(tile: Tile | ArrayBuffer, counts: [meshes: number, instances: number][]): {
    cost: TileCost; parts: Pick<TileCost, 'logicalCorners' | 'poses' | 'contacts' | 'gpuBytes'>[];
  };
  dispose(): void;
}
export interface GeometryMeterOptions {
  /** Match the renderer's per-scene limit, in bytes. Default 4 MiB. */
  atlasBudgetBytes?: number;
  /** Measure the scene with base finishes only. */
  atlas?: false;
}
/** Uses the scene's packs, seed, materials and models. Supplied tiles are ignored. */
export function createGeometryMeter(scene: Omit<Scene, 'tiles'> | Scene, options?: GeometryMeterOptions): Promise<GeometryMeter>;
/** Check frame data without a scene or GPU. Model lookup happens on draw. */
export function validateFrame(frame: Frame): Promise<void>;
export function decision(
  seed: number,
  feature: string,
  domain: string,
  draw?: number
): Promise<number>;
export function initialize(bytes?: Uint8Array): Promise<void>;

/** Tile and compiled plant bytes share an ID and appear together. */
export interface VegetatedTile {
  id: string;
  base: TileInput;
  foliageV1: ArrayBuffer;
}
/** The engine verifies the hash of each asset supplied by the caller. */
export type OpenFoliage = (role: 'A' | 'B' | 'C' | 'D', asset: FoliageAsset) => ArrayBuffer | Uint8Array | Promise<ArrayBuffer | Uint8Array>;
export interface FoliageStats {
  /** Plants of all resident tiles. */
  plants: number;
  /** A transition counts at both detail levels. Each canopy covers a 64 m square. */
  visible: { full: number; medium: number; light: number; far: number; pictures: number; canopies: number };
  /** Draw calls for plants in the main view, then in shadows and reflections. */
  draws: number;
  otherDraws: number;
  /** GPU byte counts cover plant records, atlas images, masks and visibility lists. */
  recordBytes: number;
  textureBytes: number;
  listBytes: number;
}
export interface Renderer {
  /**
   * Requires the manifest's packs. Keeps the current scene until all
   * assets pass verification. An intervening load takes precedence.
   */
  loadWithFoliage(scene: Scene, manifest: FoliageManifest, open: OpenFoliage, options?: SceneAssets & { signal?: AbortSignal }): Promise<void>;
  /** Null for a scene without a foliage manifest. */
  foliageStats(): FoliageStats | null;
}

/** Check for optional engine features before using them. */
export const CAPABILITIES: readonly string[];

/** Model dimensions are in metres before scaling to each plant. */
export interface FoliageForm {
  key: string;
  /** Models for up to 28 m, up to 80 m and until pictures take over. */
  models: [string, string, string];
  /** Required only for forms without an atlas layer. */
  far?: string;
  /** Layer of the atlas with its pictures, 0 to 7. */
  layer?: number;
  /** Width, depth and height of the models. */
  size: Point;
  /** Lower and upper end of the leaves, and their radius. */
  crown: Point;
  /** Leaf material must have a card style. */
  leaves: string;
  /** Colours of the wood. Up to `footHeight`, a share of the height, a stem looks like its foot. */
  wood: { foot: Point; trunk: Point; twig: Point; footHeight: number };
  /** First spray mask and mask count. */
  sprays: [first: number, count: number];
  /** Maximum wind displacement of the tips in metres. */
  bend: number;
  /** Fraction of sunlight transmitted by the leaves, from 0 to 1. */
  transmission: number;
  shrub?: boolean;
}
export interface Habitat {
  role: string;
  /** Minimum and maximum stems per hectare. */
  stemsPerHa: [number, number];
  /** No two trunks stand closer, in metres. At most 12. */
  minSpacing: number;
  /** Patch width range in metres for a dominant form and age. */
  patch: [number, number];
  forms: { key: string; weight: number }[];
  /** Fraction of plants that differ from their patch. */
  mixing: number;
  /** Weights for young, half-grown, mature and old patches. */
  ages: [number, number, number, number];
  /** Replacement vegetation and depth at the edge. */
  fringe?: { role: string; depth: [number, number] };
  /** Aligned plants turn with the row. */
  row?: { spacing: number; jitter?: number; aligned?: boolean; gaps?: number };
}
export interface FoliageRules {
  version: 1;
  habitats: Habitat[];
  /** Maps alternate plant names to form keys in `growth`. */
  aliases?: Record<string, string>;
  /** Size of a grown plant in metres. */
  growth: Record<string, { height: [number, number]; diameter: [number, number] }>;
}
export interface FoliageAsset {
  /** `A` leaf colour and cover, `B` normal, depth and openness, `C` wood cover and depth, `D` spray masks. */
  role: 'A' | 'B' | 'C' | 'D';
  /** SHA-256 of the bytes. */
  hash: string;
  bytes: number;
  width: number;
  height: number;
  layers: number;
}
export interface FoliageManifest {
  schema: 1;
  requires: string[];
  minEngine: string;
  preset: string;
  /** The scene must supply the listed packs. */
  sources: { sha256: string; priority: number }[];
  /** `FoliageRules` as JSON text with its SHA-256. */
  rules: string;
  rulesHash: string;
  /** All forms as JSON text with its SHA-256. */
  registry: string;
  registryHash: string;
  atlas: { n: 3 | 4; pitch: 96 | 128; gutter: 8; assets: FoliageAsset[] };
  /** SHA-256 over a line for the registry and one for each asset. */
  bakeHash: string;
}
type Ring = [number, number][];
/** Include site data up to 32 m beyond the tile bounds. */
export interface FoliageSite {
  id: string;
  revision: string;
  terrainRevision: string;
  originId: string;
  /** West, south, east and north. The tile includes its west and south boundaries. */
  bounds: [number, number, number, number];
  /** Heights run east in rows from the south. Missing ground defaults to zero. */
  ground?: { at: [number, number]; step: number; columns: number; rows: number; values: number[] };
  /** Areas of an outline and its holes. */
  stands?: { key: string; role: string; rings: Ring[] }[];
  /** Supply the entire row across tile boundaries. */
  rows?: { key: string; role: string; line: Ring }[];
  /** Each observed plant needs a habitat role, a form name (or alias), or both. */
  plants?: ({
    key: string;
    at: [number, number];
    height?: number;
    diameter?: [number, number];
    yaw?: number;
    /** Remains visible at any projected size. */
    landmark?: boolean;
  } & ({ role: string; kind?: string } | { role?: string; kind: string }))[];
  /** Clearings exclude scattered plants. */
  openings?: Ring[];
  /** Roads and paths. `clearance` stays free on each side, 1 m unless given. */
  routes?: { line: Ring; width: number; clearance?: number }[];
  /** Excludes trunks from these outlines, including individually placed plants. */
  solids?: Ring[];
}
export interface PlantedTile {
  id: string;
  revision: string;
  terrainRevision: string;
  originId: string;
  registryHash: string;
  bounds: [number, number, number, number];
  plants: {
    id: string;
    /** Position of its form in the registry. */
    form: number;
    /** 1 on its own, 2 at an edge, 4 a shrub, 8 a landmark, 16 deep inside a closed wood. */
    flags: number;
    at: Point;
    height: number;
    diameter: [number, number];
    yaw: number;
    seed: number;
  }[];
}
/** Verifies manifest hashes and references. */
export function readFoliage(manifest: FoliageManifest): Promise<{ forms: FoliageForm[]; rules: FoliageRules }>;
/**
 * Plants one tile without a GPU. Neighbouring borders agree in any order.
 * `dropped` lists supplied plants displaced by routes or solids.
 */
export function compileFoliage(site: FoliageSite, manifest: FoliageManifest, seed?: number): Promise<{ bytes: ArrayBuffer; count: number; dropped: string[] }>;
export function unpackFoliage(bytes: ArrayBuffer): Promise<PlantedTile>;

export interface TileDescriptor {
  id: string;
  coords?: [number, number];
  bounds?: [number, number, number, number];
  center?: [number, number];
  distance: number;
  revision?: string | number | symbol;
}
export interface DetailLevel {
  name: string;
  maxDistance: number;
}
export interface TileBuildRequest extends TileDescriptor {
  detail: string;
  levels: string[];
}
export interface TileBuildResult {
  tile: TileInput | VegetatedTile;
  bytes?: number;
}
export interface ResidentTileInfo {
  id: string;
  detail: string;
  bytes: number;
  distance: number;
  lastUsed: number;
  revision?: string | number | symbol;
}
export interface TileStreamerStats {
  state: 'idle' | 'opening' | 'ready' | 'recovering' | 'failed' | 'disposed';
  desired: number;
  resident: number;
  inFlight: number;
  residentBytes: number;
  memoryBudgetBytes: number;
  evictions: number;
  cancellations: number;
  deviceLosses: number;
  recoveries: number;
}
export type StreamerRenderer = Pick<
  Renderer,
  'addTile' | 'replaceTile' | 'removeTile' | 'draw' | 'dispose'
> &
  Partial<Pick<Renderer, 'load' | 'loadWithFoliage'>>;
export interface TileStreamerOptions {
  renderer?: StreamerRenderer;
  createRenderer?: (
    onDeviceLost: (error: Error) => void
  ) => Promise<StreamerRenderer>;
  canvas?: HTMLCanvasElement;
  rendererOptions?: Parameters<typeof createRenderer>[1];
  scene?: Scene | (() => Scene | Promise<Scene>);
  /** Retained for the initial scene and device recovery. */
  atlas?: Atlas;
  /** The streamer loads the foliage manifest with the scene, including during device recovery. */
  foliage?: { manifest: FoliageManifest; open: OpenFoliage };
  buildTile: (
    request: TileBuildRequest,
    signal: AbortSignal
  ) => TileInput | VegetatedTile | TileBuildResult | Promise<TileInput | VegetatedTile | TileBuildResult>;
  selectTiles?: (focus: [number, number]) => TileDescriptor[];
  tileSize?: number;
  radius?: number;
  origin?: [number, number];
  tileId?: (cx: number, cy: number) => string;
  revision?: (cx: number, cy: number, id: string) => string | number;
  levels?: DetailLevel[];
  hysteresis?: number;
  memoryBudgetBytes?: number;
  maxResidentTiles?: number;
  evictOutsideRange?: boolean;
  evictionPolicy?: 'distance-lru' | 'lru';
  maxConcurrent?: number;
  recoveryBackoffMs?: number[];
  minRecoveryIntervalMs?: number;
  maxRecoveries?: number;
  disposeRenderer?: boolean;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  onTileLoaded?: (info: {
    id: string;
    detail: string;
    bytes: number;
    distance: number;
    replaced: boolean;
  }) => void;
  onTileEvicted?: (info: {
    id: string;
    detail: string;
    bytes: number;
    distance: number;
    reason: 'out-of-range' | 'budget' | 'cancelled';
  }) => void;
  onTileDegraded?: (info: {
    id: string;
    detail: string;
    reason: unknown;
  }) => void;
  onTileError?: (id: string, error: unknown) => void;
  onDeviceLost?: (info: {
    error: Error;
    recovering: boolean;
    losses: number;
  }) => void;
  onRecovered?: (info: {
    losses: number;
    recoveries: number;
    reloadedIds: string[];
  }) => void;
  onRecoveryFailed?: (info: { error: unknown; losses: number }) => void;
}
export interface TileStreamer {
  readonly state: TileStreamerStats['state'];
  readonly renderer: StreamerRenderer | undefined;
  open(): Promise<TileStreamer>;
  update(
    focus: [number, number] | Point,
    options?: { levels?: DetailLevel[] }
  ): TileStreamerStats;
  invalidate(id?: string): void;
  draw(frame: Frame): boolean;
  handleDeviceLost(error: Error): Promise<boolean>;
  waitForIdle(): Promise<void>;
  residentTiles(): ResidentTileInfo[];
  stats(): TileStreamerStats;
  dispose(): void;
}
export function tileRing(
  focus: [number, number] | Point,
  options?: {
    tileSize?: number;
    radius?: number;
    origin?: [number, number];
    tileId?: (cx: number, cy: number) => string;
    revision?: (cx: number, cy: number, id: string) => string | number;
  }
): TileDescriptor[];
export function nearReach(
  featureSize: number,
  focalPixels: number,
  bounds?: { min?: number; max?: number }
): number;
export function selectDetail(
  distance: number,
  currentDetail: string | undefined,
  levels?: DetailLevel[],
  hysteresis?: number
): string;
export function estimateTileBytes(tile: TileInput | VegetatedTile): number;
export function createTileStreamer(options: TileStreamerOptions): TileStreamer;

export interface TimeSummary {
  /** Milliseconds of the latest frame. */
  last: number;
  mean: number;
  p95: number;
  max: number;
}
export interface FrameTimerStats {
  /** Frames since the start or the last reset. */
  frames: number;
  /** Frames in the rolling window used for the statistics. */
  samples: number;
  budgetMs: number;
  /** Frames with more CPU time than the budget. */
  overBudget: number;
  /** `overBudget` divided by `samples`. */
  overBudgetShare: number;
  /** Frames over the budget since the start or the last reset. */
  overBudgetTotal: number;
  /** Time in at least one phase. Nested phases count once. */
  cpu: TimeSummary;
  /** Time between `frame` calls, including waiting. */
  interval: TimeSummary;
  /** Time in each phase, with zero for a frame that did not use it. */
  phases: Record<string, TimeSummary>;
}
export interface FrameTimer {
  /** Start a phase. Different phases can overlap. One phase can run many times in a frame. */
  begin(name: string): void;
  end(name: string): void;
  /** Time a synchronous function and return its result. Time spent waiting for a promise is not included. */
  measure<T>(name: string, work: () => T): T;
  /** Add milliseconds measured elsewhere, such as those that `onUploadEnd` reports. */
  add(name: string, ms: number): void;
  /** Ends the frame. Open phases continue in the next frame. */
  frame(): void;
  /** Rolling results. Pass the previous result to fill the same object again. */
  stats(out?: FrameTimerStats): FrameTimerStats;
  /** Clears all times and closes every phase. */
  reset(): void;
}
/** Measure the CPU time of named phases of a frame. `renderer.timings()` gives the GPU time. */
export function createFrameTimer(options?: {
  /** Milliseconds. Default 1000 / 60. */
  budgetMs?: number;
  /** Number of frames to keep, 1..100000. Default 240. */
  window?: number;
  /** Clock in milliseconds. Default `performance.now`. */
  now?: () => number;
}): FrameTimer;

export type TierName = 'low' | 'medium' | 'high' | 'ultra';
/** Quality profiles are frozen. */
export interface QualityTier {
  readonly name: TierName;
  readonly renderer: {
    /** Multiplies the pixel ratio, 0.25..2. */
    readonly resolutionScale: number;
    /** Highest device pixel ratio to draw, 0.5..4. */
    readonly dprCap: number;
    /** Most pixels in the drawing buffer. */
    readonly maxPixels: number;
    readonly samples: 1 | 4;
    /** Width of the shadow map in pixels, 512..8192. */
    readonly shadowSize: number;
    /** Width of the map for `nearShadowRange` in pixels, 512..8192. */
    readonly nearShadowSize: number;
    /** Width of the map for a light with `castShadow` in pixels, 256..4096. */
    readonly spotShadowSize: number;
    readonly atlasBudgetBytes: number;
  };
  /** Specifies allowed effects. The application controls their strength. */
  readonly effects: {
    /** Upper limit in metres for `shadowRange` of a frame. */
    readonly shadowRange: number;
    /** Upper limit in metres for `nearShadowRange` of a frame, or 0 for none. */
    readonly nearShadowRange: number;
    readonly softShadows: boolean;
    readonly indirectLight: boolean;
    readonly reflections: boolean;
    /** The scene in level water. */
    readonly mirror: boolean;
    /** The scene in puddles and wet ground. */
    readonly wetMirror: boolean;
    /** Upper limit in metres for `weatherShelter` of a frame, or 0 for none. */
    readonly weatherShelter: number;
    /** The simple blur. False sets `camera.blur` to zero. */
    readonly bokeh: boolean;
    /** The layered blur. Without it a frame keeps `camera.blur`. */
    readonly depthOfField: boolean;
    readonly autoExposure: boolean;
    readonly bloom: boolean;
    readonly sunVeil: boolean;
    /** Controls volumetric lighting, cloud depth and environment cloud volumes. */
    readonly volumetrics: boolean;
    /** Maximum quality for an explicitly requested cityLights effect. */
    readonly cityLights: 'low' | 'medium' | 'high';
    readonly giProbes: boolean;
    /** Baked grain and stains on surfaces with a finish, and denser crowns up close. */
    readonly surfaceDetail: boolean;
    /** Disabling this tier option makes `limitFrame` turn off wire antialiasing. */
    readonly wireAa: boolean;
    /** Caps `groundCover` and supplies it to frames that omit it. */
    readonly groundCover: number;
    /** Most entries in `dynamics.lights`, 0..2048. Lights of tiles and actors do not count. */
    readonly maxLights: number;
  };
  readonly streaming: {
    /** Tiles on each side of the centre. A radius of one gives a 3 × 3 grid. */
    readonly radius: number;
    readonly levels: readonly Readonly<DetailLevel>[];
    /** Metres past a level before a tile changes. */
    readonly hysteresis: number;
    /** Limit for the tile sizes that the streamer counts. Zero for none. */
    readonly memoryBudgetBytes: number;
    readonly vertexLimit: number;
    readonly maxConcurrent: number;
    readonly uploadBudgetMs: number;
  };
  readonly frameBudget: {
    readonly targetFps: number;
    /** Milliseconds for the CPU, and as many for the GPU. */
    readonly budgetMs: number;
    readonly hardware: string;
  };
}
type TierSection = 'renderer' | 'effects' | 'streaming' | 'frameBudget';
export type TierOverrides = {
  [S in TierSection]?: Partial<QualityTier[S]>;
};
export const QUALITY_TIERS: Readonly<Record<TierName, QualityTier>>;
/** Profiles in ascending order from `low` to `ultra`. */
export function listTiers(): readonly QualityTier[];
/** Throws a RangeError for an unknown name. */
export function getTier(name: string): QualityTier;
/**
 * Unknown fields and out-of-range values throw.
 * The budget follows the target frame rate unless both are supplied.
 */
export function resolveTier(
  name: string,
  overrides?: TierOverrides
): QualityTier;
/** Omit unknown device properties. */
export interface DeviceCapabilities {
  /** Without WebGPU the low tier describes a host fallback. Renderer creation still requires WebGPU. */
  webgpu?: boolean;
  software?: boolean;
  /** A phone. When missing, a pixel ratio of 2.5 or more counts as one. */
  mobile?: boolean;
  tablet?: boolean;
  /** Whether the GPU shares its memory with the CPU. */
  integrated?: boolean;
  /** `GPUAdapterInfo.vendor`. */
  vendor?: string;
  /** From the limits of the adapter. */
  maxTextureDimension2D?: number;
  devicePixelRatio?: number;
  /** Gigabytes, from `navigator.deviceMemory`. */
  deviceMemory?: number;
  hardwareConcurrency?: number;
}
/** Read synchronous browser hints for pickTier without requesting a GPU adapter. */
export function pageCapabilities(win?: Window): DeviceCapabilities;
/** Returns a deterministic initial tier for the device. */
export function pickTier(capabilities?: DeviceCapabilities): TierName;
/** Times over the same recent frames, in milliseconds. */
export interface TierFrameStats {
  samples: number;
  /** Work per frame on the main thread. */
  cpu?: { mean: number; p95?: number };
  /** Time from one frame to the next, including waiting. */
  interval?: { mean: number };
  /** Total, or the parts from `renderer.timings()`. Null when unknown. */
  gpu?: number | Timings | null;
}
export interface TierShiftOptions {
  /** Range of tiers to choose from. Default `low` to `ultra`. */
  minTier?: TierName;
  maxTier?: TierName;
  /** Fewest frames for an opinion. Default 120. */
  minSamples?: number;
  /** Time since the last change of tier. Default Infinity. */
  sinceChangeMs?: number;
  /** Default 5000. */
  downgradeCooldownMs?: number;
  /** Default 30000. */
  upgradeCooldownMs?: number;
  /** A frame time above this multiple of its target is late, 1 or more. Default 1.1. */
  downgradeRatio?: number;
  /** Share of the budget that CPU and GPU may use before an upgrade, below 1. Default 0.3. */
  upgradeRatio?: number;
}
export interface TierAdvice {
  readonly action: 'hold' | 'downgrade' | 'upgrade';
  /** The current tier for `hold`. */
  readonly targetTier: TierName;
  /**
   * Identifies the limiting metric, headroom for an upgrade or the reason for holding.
   * `elsewhere` means measured work does not explain the low frame rate.
   */
  readonly reason:
    | 'gpu'
    | 'cpu'
    | 'interval'
    | 'headroom'
    | 'steady'
    | 'samples'
    | 'cooldown'
    | 'unmeasured'
    | 'elsewhere'
    | 'range';
  /** The larger of CPU and GPU time divided by `budgetMs`. Null when neither is known. */
  readonly load: number | null;
  /** Remaining cooldown in milliseconds, otherwise 0. */
  readonly waitMs: number;
}
/** Returns advice without changing tier or retaining state. */
export function recommendTierShift(
  currentTier: TierName | QualityTier,
  frameStats: TierFrameStats,
  options?: TierShiftOptions
): TierAdvice;
export interface TierRendererOptions {
  clamp1080p?: boolean;
  samples: 1 | 4;
  indirectLight: boolean;
  shadowSize: number;
  nearShadowSize: number;
  spotShadowSize: number;
  atlasBudgetBytes: number;
  vertexLimit: number;
  uploadBudgetMs: number;
}
export function tierRendererOptions(
  tier: TierName | QualityTier
): TierRendererOptions;
export function tierStreamerOptions(
  tier: TierName | QualityTier
): Required<
  Pick<
    TileStreamerOptions,
    'radius' | 'levels' | 'hysteresis' | 'memoryBudgetBytes' | 'maxConcurrent'
  >
>;
/** Drawing buffer for a canvas in CSS pixels. `ratio` is buffer pixels per CSS pixel. */
export function tierCanvasSize(
  tier: TierName | QualityTier,
  width: number,
  height: number,
  devicePixelRatio?: number
): { width: number; height: number; ratio: number };
/** Limit effects and lights and select the V2 weather path without mutating the input. */
export function limitFrame(tier: TierName | QualityTier, frame: Frame): Frame;
/** Returns a new frame after applying outdoor defaults, disabled effects and tier limits. */
export function applyLook(look: 'outdoor-v1', frame: Frame, options?: LookOptions): Frame;
/** Scale camera.blur and depthOfField.radius by the drawing-buffer ratio. */
export function scaleLens(frame: Frame, ratio: number): Frame;

export type CaptureSamples = 16 | 32 | 64;
/** Capture and offer a PNG. Returns the renderer's capture result, including statistics. */
export function savePicture(filename: string, options: Omit<CaptureOptions, 'format'> & {
  renderer: Pick<StreamingRenderer, 'capture'>;
  frame: Frame;
}): Promise<CaptureResult & { png: Blob }>;
/** Encode the current drawing buffer at its own size. Call immediately after draw. */
export function savePicture(filename: string, options: {
  canvas: HTMLCanvasElement;
  signal?: AbortSignal;
  onProgress?: (progress: { stage: 'developing' | 'ready' | 'cancelled' | 'failed'; completed: number; total: 1 }) => void;
}): Promise<{ png: Blob }>;
export interface CaptureProgress {
  stage: 'preparing' | 'accumulating' | 'developing' | 'ready' | 'cancelled' | 'failed';
  completed: number;
  total: CaptureSamples;
  elapsedMs: number;
  /** Remaining sampling time. Null before completion of the first sample. */
  etaMs: number | null;
  /** Estimated active capture payload on the GPU. */
  bytes: number;
}
export interface CaptureOptions {
  /** Default 32. */
  samples?: CaptureSamples;
  /** Unsigned 32-bit sampling seed. Default zero. */
  seed?: number;
  /** Default png. Both formats return RGBA. */
  format?: 'png' | 'rgba';
  /** Parallel thin lens focused at camera.focus. Default 0.0088 m and f/4. */
  lens?: { sensorHeightM?: number; fNumber?: number };
  signal?: AbortSignal;
  onProgress?: (progress: CaptureProgress) => void;
}
export interface CaptureResult {
  width: 1920;
  height: 1080;
  samples: CaptureSamples;
  seed: number;
  /** Top row first, sRGB, opaque alpha. */
  rgba: Uint8Array;
  png?: Blob;
  stats: {
    elapsedMs: number;
    prepareMs: number;
    /** Time from invocation through delivery of the mapped RGBA bytes. */
    readableMs: number;
    encodeMs: number;
    /** Sum of GPU spans. Null if any sample lacked timestamp results. */
    gpuMs: number | null;
    peakBytes: number;
    postBytes: number;
    log: Array<{
      sample: number;
      wallMs: number;
      gpuMs: number | null;
      parts: (Omit<Timings, 'exposure'> & { accumulate: number }) | null;
    }>;
  };
}
