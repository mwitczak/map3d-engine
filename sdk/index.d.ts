/* global AbortSignal, HTMLCanvasElement */
export type Point = [number, number, number];
export * from './buildings.js';
export interface Material {
  color: Point;
  roughness: number;
  metallic: number;
}
export interface Part {
  /**
   * A `card` is one flat rectangle in X and Y. A pack can cut it into leaves with `cards`.
   * A `stem` is a tapered tube without lids that is lit as if it were perfectly round,
   * unless its finish lays out bricks, boards or grain. Then its sides are flat like those of a `frustum`.
   */
  shape: 'box' | 'taperedBox' | 'frustum' | 'crown' | 'card' | 'stem' | 'blade' | 'facets';
  /** Only on a faceted part. Non-degenerate triangles in local coordinates (each component -1..1)
   * before size, tilt and translation. Winding sets the normal. At most 2048 including repeats. */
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
   * How much wider the foot of a `stem` is than its size, 0..2. Default 0. An upright stem that
   * starts below the ground of its model has this width on the ground.
   */
  flare?: number;
}
export interface Model {
  parts: Part[];
  /** A lighter model that stands in from a distance in metres. It can name a further one. */
  distant?: { model: string; from: number };
  /**
   * How far from the camera a model of `blade` parts stands, 1..255 metres. Such a model needs it and holds no other shape.
   * Towards that distance the blades sink into the ground one by one, and beyond it they cost nothing.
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
  /** Least and most storeys of houses with arches and ledges. Default `[3, 5]`; `[0, 0]` for none. */
  townHouseLevels?: [number, number];
  /** Large blocks with more storeys than this have wide windows and no block balconies. Default 10. */
  wideWindowsAbove?: number;
  /** Most rows of windows on a wall. Default 12. */
  maxWindowRows?: number;
}
/** The glass in the panes of a window grid: materials with the same `window` or `archedWindow` finish. */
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
  /** Ploughed earth. */
  | 'soil'
  | 'grass'
  | 'foliage'
  | 'asphalt'
  | 'timber'
  /** For trunks and branches, best on `stem` parts. Not together with an emitter. */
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
  /** With `surfaceDetail` these have surfaces of their own. Without it they look like a related finish above. */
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
/** One value per season. The current season weights blend them. */
export interface Seasonal<T> {
  spring: T;
  summer: T;
  autumn: T;
  winter: T;
}
/** How the `card` parts of a material are cut into leaves, and what the seasons do to them. */
export interface CardStyle {
  /** `spray` has clusters of leaves on forked twigs, `branch` combed needles and `blades` stand upright. */
  shape: 'spray' | 'branch' | 'blades';
  /** Multiplies the material colour in each season. */
  tint?: Seasonal<Point>;
  /** One to three linear RGB colours that plants take on when they turn. Each plant takes one. Needs `turning`. */
  turned?: Point[];
  /** How far plants turn in each season, 0..1. Needs `turned`. */
  turning?: Seasonal<number>;
  /** How many leaves fall in each season, 0..1, which shows the twigs. Not for `blades`. */
  bare?: Seasonal<number>;
  /** Spreads the start of a change over the plants, 0..1. At full change all of them are done. Default 0. */
  staggered?: number;
  /** How much plants differ in brightness, 0..1. Default 0. */
  variation?: number;
  /** Gives `blades` one height and more of them a plume, 0..1. Use it for crops. Default 0. */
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
  /** Effective profiles for authoring. Use the original Source for the scene. */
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
  /** Map material IDs in this source to their surface finish. */
  finishes?: Record<string, Finish>;
  /**
   * Turns the rows of `crops`, `stubble`, `cobblestone`, `pavingBlocks` and `planks`, by material ID. Degrees to the
   * left of east on the ground and of level on a wall, rounded to steps of 22.5.
   */
  rows?: Record<string, number>;
  biomes?: Record<string, Biome>;
  regions?: Record<string, RegionalPreset>;
  /** Map material IDs in this source to the look of their `card` parts. A scene holds eight different styles. */
  cards?: Record<string, CardStyle>;
  /** Glass for window panels, by grid name. A mesh uses one with the material `<grid>/<wall material>`. */
  windowGrids?: Record<string, WindowGrid>;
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
  /**
   * A second material that shows through, from not at all at weight 0 to alone at 1. Up close the two grow into
   * each other in tufts, and from afar they fade evenly. Neither may be metal, water, glass, bark, a wire or a light.
   */
  blend?: { material: string; weights: number[] };
  /**
   * What hides the sky from each vertex of a wall: metres down to the ground, up to an overhang, and to a wall that
   * meets this one on the left and on the right, seen from outside. 40 or more stands for nothing. The wall gets darker
   * and dirtier there, and with `groundContact` so does the ground at its foot. Not with `blend`, and without effect
   * on glass, water, plants, bark, wires and lights. A window grid reads only the first number.
   */
  creases?: [ground: number, overhang: number, left: number, right: number][];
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
  /** What the buildings do to the light around them, for `wallShelter` and `wallBounce`. Without it the tile counts as open land.
   * `Buildings.light` of `@map3d/city` makes it. */
  light?: TileLight;
}
/** A grid of cells of 2.5 m, row by row from the south, that count from the origin of the scene. */
export interface TileLight {
  /** The south-western cell, as whole numbers of cells east and north of the origin. */
  at: [number, number];
  /** 1..1024. */
  columns: number;
  /** 1..1024. */
  rows: number;
  /** Height of the ground in each cell, or null where no building is near. */
  ground: (number | null)[];
  /** Colour of the walls around each cell: three whole numbers 0..255, on the scale of material colours. */
  walls: number[];
  /** Twelve whole numbers 0..255 per cell, three for each of the heights 0.5, 3.5, 9.5 and 21.5 m above the ground: the open share
   * of the sky, then how far it leans to the east and to the north, with 1 for -1, 128 for 0 and 255 for 1. */
  sky: number[];
}
/** A tile, its complete JSON or its packed bytes, for example from a worker. */
export type TileInput =
  | (Tile & { json?: never; packed?: never })
  | {
      id: string;
      json: string;
      packed?: never;
      meshes?: never;
      instances?: never;
      light?: never;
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
    };
/** Encode in a worker and transfer the buffer. No renderer or WASM initialization needed. */
export function packTile(tile: Tile): ArrayBuffer;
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
  /** Clear the sightline to a subject and optionally 1–8 further positions in metres. The path radius defaults to the subject radius. */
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
/** Normalized controls for visibility, drift, direct light and deposited snow. */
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
  /** Metres above scene zero, density scale height in metres (0.1..100000) and the share of fog that stays above, 0..1. Default `haze` is 0.25. */
  heightFog?: { base: number; scale: number; haze?: number };
  /** Independent 0..1 palette weights. All zero preserves the pack tones. */
  seasons?: Seasonal<number>;
  /** Clouds with a volume, in place of the `clouds` effect. Needs the `sky` effect. An empty object uses the defaults. */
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
  /** At most two components. */
  mist?: MistLayer[];
  /** At most three disjoint layers in ascending Z. Only the lowest may be cumulus. */
  layers?: CloudLayer[];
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
  /** Metres that the wind has carried the clouds. Default: a steady pace with frame time. */
  drift?: number;
  /** Brightness of lightning in this frame, 0..1. It lights the clouds and the scene. Default 0. */
  flash?: number;
  /** World X and Y of the lightning. Default: above the camera target. */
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
  /** Horizon gradient and solar or lunar disc, 0..1. */
  sky?: number;
  /** Shade a tree crown as a volume with a sunny side and a dark inside, 0..1. For `spray` and `branch` cards. */
  crownShading?: number;
  /** How much of their `reach` models of blades keep, 0..1. Zero draws none. Default 1. */
  groundCover?: number;
  /** Sunlight that fog scatters towards the camera, 0..1. */
  fogGlow?: number;
  /** Clouds in the sky and their shadows on the ground, 0..1. Clear nights show stars. */
  clouds?: number;
  /** Give clouds a flat base, round tops and a shaded side, 0..1. Needs `clouds`. */
  cloudDepth?: number;
  /** Height in metres of level water that reflects the scene. Other water reflects the sky. Costs another scene pass. */
  mirror?: number;
  /** Height in metres of the wet or icy ground around the camera target, which then reflects the scene.
   * Needs `reflections`. Ground more than 4 m above or below it reflects only the sky.
   * Costs another scene pass while the ground is wet or icy. */
  wetMirror?: number;
  /** Half the width in metres of the area in which decks and roofs keep rain, snow, puddles and ice
   * off the ground below them, 1..10000. Omit it to let the weather through. */
  weatherShelter?: number;
  /** Distance in metres around the camera target that casts shadows, 1..10000. */
  shadowRange?: number;
  /** Half the width in metres of a second, sharper shadow map on the ground ahead of the camera, 1..10000.
   * It blends into the wide map at its border, and is never wider than it. Omit it to draw only the wide map. */
  nearShadowRange?: number;
  /** Shadows that soften away from the object, 0..1. */
  softShadows?: number;
  /** Large dry, moist and worn patches on `grass`, `grain`, `soil` and `asphalt`, and tar seams on `asphalt`, 0..1. */
  groundVariation?: number;
  /** How blue the light of a clear sky makes the shade by day, 0..1. Clouds, a low sun and the night take it away.
   * Default 1. 0 leaves shade as neutral as sunlight. Needs an `environment`. */
  shadeTint?: number;
  /** Darker, littered ground close around walls with `creases` and around trunks, posts and shrubs that models stand on it with, 0..1. */
  groundContact?: number;
  /** Darker streets, courtyards and walls where buildings hide the sky, 0..1. Needs the `light` of the tiles and draws
   * nothing. Default 0. */
  wallShelter?: number;
  /** Light and colour that sunlit walls and ground send on to walls and ground around them, 0..1. Needs the same `light`. Default 0. */
  wallBounce?: number;
  /** Wave height and foam of the `sea` finish, from 0 for a sheltered lake to 1 for open sea. Default 1. */
  waves?: number;
  /** Displaced, spectral water reaching the horizon. Independent of a mesh with a sea finish. */
  ocean?: Ocean;
  /** Rain and snow density, 1..8. Default 1. */
  precipitation?: number;
  /** Stabilize thin wires and catenary lines with screen-space coverage attenuation. Default true. */
  wireAa?: boolean;
  /** Use the AgX film curve instead of the default one. */
  agx?: boolean;
  /** Strength of the colour table from `renderer.setLut`, 0..1. Without a table it changes nothing. Default 0. */
  lut?: number;
  /** Blur with separate layers in front of the focus and behind it. Replaces `camera.blur`. Omit it for the simple blur. */
  depthOfField?: DepthOfField;
  /** Measure the picture on the GPU and correct its exposure over time. Omit it for a fixed exposure. */
  autoExposure?: AutoExposure;
  /** Sunlight, moonlight and lamps that the air scatters towards the camera, with shadows. Omit it to skip the passes. */
  volumetrics?: Volumetrics;
  /** Even light that the scene around the camera sends from surface to surface, also from outside the image.
   * `true` takes the defaults of `GiProbes`. Default off, without any cost. */
  giProbes?: boolean | GiProbes;
  /** Grain, stains and pores from textures on masonry, roofs and ground with a finish, which stay visible at low angles.
   * Water follows them too, and near tree crowns get denser. The first frame that asks for it makes the textures, about 7 MiB. Default off. */
  surfaceDetail?: boolean;
}
/** An empty object uses the defaults. */
export interface Volumetrics {
  /** Strength of the sun or moon, 0..4. Default 1. */
  sun?: number;
  /** Strength of all local lights, 0..4. They shine at night, as on surfaces. Default 1. */
  lights?: number;
  /** Share of light that a metre of clear air scatters, 0..0.1. Fog, rain and snow add to it. Default 0.001. */
  density?: number;
  /** How much of the light keeps its direction, 0..0.9. Higher values brighten the air around the sun. Default 0.6. */
  anisotropy?: number;
  /** Distance from the camera in metres that is lit, 1..2000. Default 200. */
  range?: number;
}
/** `focusBand` sets the sharp region and `tilt` turns the focal plane, as for `camera.blur`. */
export interface DepthOfField {
  /** Focus distance in metres (> 0). Default `camera.focus`. */
  focus?: number;
  /** Largest blur radius in output pixels, 0..32. Zero keeps the whole picture sharp. Default 8. */
  radius?: number;
  /** Relative depth error past the focus band at which the blur is complete, 0.05..20. Smaller blurs sooner. Default 0.85. */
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
  /** Measured share of the pixels sorted by brightness, 0..1. Default 0.1 to 0.9, which leaves out lamps and deep shadows. */
  low?: number;
  high?: number;
}
/** A cube of RGBA values for sRGB colours. Red runs fastest, then green, then blue. Alpha is not used. */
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
  /** Half the width in metres of the area around the camera and ahead of it, 16..256.
   * A larger area has coarser light at the same cost. Default 48. */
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
  /** Let buildings and other obstacles stop this light. Only for `'spot'`, and for one light per frame:
   * the closest to the camera target. Default false. */
  castShadow?: boolean;
}
/** A flat mark on a surface, such as a wheel track, a contact shadow or a painted sign. */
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
  /** Share of the half size over which the edge fades, 0..1. Default 0. */
  softness?: number;
  /** Metres that the decal is lifted towards the camera, 0..1, against flicker. Default 0.02. */
  bias?: number;
}
/** A round billboard for smoke, steam, spray or sparks. */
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
/** Most entries that one frame can hold. */
export const OVERLAY_LIMITS: Readonly<{ decals: number; particles: number }>;
export interface FrameDynamics {
  version: 1;
  environment?: Environment;
  effects?: RenderEffects;
  /** Optional subset of the current actors, keyed by actor ID. */
  signals: Record<string, Signals>;
  /** Radians about local X and Y, after scaling and before yaw. */
  tilts?: Record<string, [number, number]>;
  /** Dynamic frame-local point, downlight and spot lights. */
  lights?: LocalLight[];
  /** Marks on surfaces. A later one lies on top. */
  decals?: Decal[];
  /** Billboards in any order. The renderer sorts them by distance. */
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
 * Incremental edits that exceed the aggregate static vertex limit reject
 * with a RangeError named TileVertexLimitError and preserve resident tiles.
 */
export interface Renderer {
  load(scene: Scene): void;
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
  /** `groundContact`: drawing where trunks, posts and walls stand. Zero while the map stays as it is. */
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
  /** `giProbes`. Zero while their light is settled. */
  probes: number;
  /** `mirror` and `wetMirror` together. */
  mirror: number;
  /** Everything visible, with the sky, decals, particles, rain and snow. */
  scene: number;
  /** Indirect light. */
  light: number;
  /** `environment.clouds`. */
  clouds: number;
  /** `volumetrics`, and laying the light and the clouds over the scene. */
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
/** One drawn frame. Work between two frames belongs to the later one. */
export interface FrameRecord {
  /** Drawn frames since the renderer opened, from 1. */
  frame: number;
  /** When `draw` began, on the clock of `performance.now()`. */
  at: number;
  /** Milliseconds since `draw` began for the frame before. Zero for the first one. */
  interval: number;
  cpu: {
    /** The whole call of `draw`. */
    draw: number;
    /** The part of `draw` inside WASM: culling, buffers and commands for the GPU. */
    engine: number;
    /** Tile edits since the frame before, including their commits. */
    upload: number;
  };
  /** Changes of the resident tiles since the frame before. */
  tiles: { type: 'commit' | 'remove' | 'load'; ids: string[]; at: number; ms: number }[];
  /** Null until the result arrives a few frames later, and where the browser has no timestamp queries. */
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
  /** Payload of the two legacy half-size RGBA16F targets replaced by the volume route. */
  displacedBytes: number;
  netBytes: number;
}
export interface StreamingRenderer extends Renderer {
  /** Copy an immutable terrain snapshot or use uniform ground with null. */
  setWeatherTerrain(field: WeatherTerrain | null): void;
  /** Nominal texture and buffer payload. Excludes allocator overhead, pipelines and swapchain. */
  weatherMemory(): WeatherMemory;
  /** Exclusive 1080p still. A live draw or scene edit cancels it. */
  capture(frame: Frame, options?: CaptureOptions): Promise<CaptureResult>;
  cancelCapture(): void;
  /** Nominal job payload on the GPU, zero when released. */
  captureBytes(): number;
  /** Active geometry sample count. */
  readonly samples: 1 | 4;
  /** Change edge quality on the next nonzero draw, keeping the scene and pending edits. */
  setSamples(count: 1 | 4): void;
  /** Active output limit relative to SDR white. Returns 1 on an SDR fallback. */
  readonly displayPeak: number;
  /** Request a new limit, 1..8, applied on the next presentation. */
  setDisplayPeak(peak: number): void;
  /** Upload a colour table for `effects.lut`, or remove it with null. It stays until the renderer is disposed. */
  setLut(lut: ColorLut | null): void;
  /** GPU milliseconds of a recent frame. Null before the first result, without the `timings`
   * option, or where the browser has no timestamp queries. */
  timings(): Timings | null;
  /** The last 600 frames, oldest first, with the `timings` option. Empty without it. */
  frameLog(): FrameRecord[];
  /** Draws of static tile ranges in the most recently rendered frame, after culling and pipeline selection.
   * Excludes actors, wires, overlays, procedural planting, and screen-space passes. */
  drawRanges(): FrameRanges;
  /** Logical triangle corners in committed static tiles, including expanded poses and wires. */
  tileCorners(): number;
  /** Requested tile bytes, high-water mark and explicit byte-budget rejections since opening. */
  tileMemory(): {
    liveBytes: number;
    peakBytes: number;
    budgetRejections: number;
  };
  /** Stage one tile at a time and publish the group together. IDs must
   * already be resident except the explicit subset `add`, which must be new.
   * TileVertexLimitError applies to the whole proposed replacement set.
   * A positive sliceMs may shorten an existing upload budget for this edit.
   * Each decode, bake chunk, buffer write and final commit stays indivisible. */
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
    /** Cap the canvas at 1920 by 1080 on creation and draw. Enabled by ultra. */
    clamp1080p?: boolean;
    samples?: 1 | 4;
    indirectLight?: boolean;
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
  /** Subset using a camera cutaway pipeline. */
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
export interface GeometryMeter {
  readonly sharedModelBytes: number;
  /** Winning scene materials decoded at renderer precision. */
  readonly materials: Record<string, Material>;
  measure(tile: Tile | ArrayBuffer): TileCost;
  /** Consecutive counts in the input arrays, before feature sorting. Each part's
   * memory includes the minimum allocation it would need as a separate tile. */
  measureParts(tile: Tile | ArrayBuffer, counts: [meshes: number, instances: number][]): {
    cost: TileCost; parts: Pick<TileCost, 'logicalCorners' | 'poses' | 'contacts' | 'gpuBytes'>[];
  };
  dispose(): void;
}
/** Uses the scene's packs, seed, materials and models. Supplied tiles are ignored. */
export function createGeometryMeter(scene: Omit<Scene, 'tiles'> | Scene): Promise<GeometryMeter>;
/** Check frame data without a scene or GPU. Model lookup happens on draw. */
export function validateFrame(frame: Frame): Promise<void>;
export function decision(
  seed: number,
  feature: string,
  domain: string,
  draw?: number
): Promise<number>;
export function initialize(bytes?: Uint8Array): Promise<void>;

/** A tile with plants: its ordinary part under the same ID and the bytes of `compileFoliage`. Both appear together. */
export interface VegetatedTile {
  id: string;
  base: TileInput;
  foliageV1: ArrayBuffer;
}
/** Hands over the bytes of an asset from wherever the application keeps them. The engine checks their hash. */
export type OpenFoliage = (role: 'A' | 'B' | 'C' | 'D', asset: FoliageAsset) => ArrayBuffer | Uint8Array | Promise<ArrayBuffer | Uint8Array>;
export interface FoliageStats {
  /** Plants of all resident tiles. */
  plants: number;
  /**
   * Plants in the last picture at each level of detail. A plant between two levels counts at both.
   * `canopies` are squares of 64 m in which one surface stands for the inner plants of a wood.
   */
  visible: { full: number; medium: number; light: number; far: number; pictures: number; canopies: number };
  /** Draw calls for plants in the main view, then in shadows and reflections. */
  draws: number;
  otherDraws: number;
  /** GPU bytes of the records of all plants, of the pictures and masks and of the lists of visible plants. */
  recordBytes: number;
  textureBytes: number;
  listBytes: number;
}
export interface Renderer {
  /**
   * Load a scene together with the forms that its plants can take. Its packs must include those of the manifest.
   * The current scene stays until every asset has arrived and passed its check. A scene that loads in between wins.
   */
  loadWithFoliage(scene: Scene, manifest: FoliageManifest, open: OpenFoliage, options?: { signal?: AbortSignal }): Promise<void>;
  /** Null for a scene without a foliage manifest. */
  foliageStats(): FoliageStats | null;
}

/** What this engine can do beyond its first format, such as `foliageV1`. Ask before relying on it. */
export const CAPABILITIES: readonly string[];

/** One form that plants can take. Lengths are metres of its models, which plants stretch to their own size. */
export interface FoliageForm {
  key: string;
  /** Models for up to 28 m, up to 80 m and until pictures take over. */
  models: [string, string, string];
  /** A model for afar, for a form without a layer. */
  far?: string;
  /** Layer of the atlas with its pictures, 0 to 7. */
  layer?: number;
  /** Width, depth and height of the models. */
  size: Point;
  /** Lower and upper end of the leaves, and their radius. */
  crown: Point;
  /** Material of the leaves, which needs an entry in `cards`. */
  leaves: string;
  /** Colours of the wood. Up to `footHeight`, a share of the height, a stem looks like its foot. */
  wood: { foot: Point; trunk: Point; twig: Point; footHeight: number };
  /** The first of its spray masks and how many there are. */
  sprays: [first: number, count: number];
  /** How far wind moves its tips at most, in metres. */
  bend: number;
  /** How much sunlight shines through its leaves, 0 to 1. */
  transmission: number;
  shrub?: boolean;
}
export interface Habitat {
  role: string;
  /** From where few plants stand to where many do. */
  stemsPerHa: [number, number];
  /** No two trunks stand closer, in metres. At most 12. */
  minSpacing: number;
  /** Metres across a patch in which one form and one age dominate. */
  patch: [number, number];
  forms: { key: string; weight: number }[];
  /** Share of plants that differ from their patch. */
  mixing: number;
  /** Weights of young, half-grown, grown and old patches. */
  ages: [number, number, number, number];
  /** What grows along the edge instead, and how deep. */
  fringe?: { role: string; depth: [number, number] };
  /** For plants in rows. `aligned` ones turn with the row. */
  row?: { spacing: number; jitter?: number; aligned?: boolean; gaps?: number };
}
export interface FoliageRules {
  version: 1;
  habitats: Habitat[];
  /** Other names for forms, such as those of a map. */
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
/** Pins everything that decides how plants look and where they stand. */
export interface FoliageManifest {
  schema: 1;
  /** Capabilities that an engine needs for it. */
  requires: string[];
  minEngine: string;
  preset: string;
  /** Packs that the scene must hold. */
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
/** What is known about the land around one tile. Pass everything within 32 m beyond its bounds. */
export interface FoliageSite {
  id: string;
  revision: string;
  terrainRevision: string;
  originId: string;
  /** West, south, east and north. The tile owns what stands on its western and southern border. */
  bounds: [number, number, number, number];
  /** Heights from west to east and then northwards. The ground lies at zero without them. */
  ground?: { at: [number, number]; step: number; columns: number; rows: number; values: number[] };
  /** Areas of an outline and its holes. */
  stands?: { key: string; role: string; rings: Ring[] }[];
  /** Always pass the whole line, not the part in this tile. */
  rows?: { key: string; role: string; line: Ring }[];
  /** Plants that somebody has seen. What is left out follows the rules. */
  plants?: {
    key: string;
    at: [number, number];
    role?: string;
    /** A form or one of its other names. */
    kind?: string;
    height?: number;
    diameter?: [number, number];
    yaw?: number;
    /** Stays visible however small it gets. */
    landmark?: boolean;
  }[];
  /** Glades, where nothing is scattered. */
  openings?: Ring[];
  /** Roads and paths. `clearance` stays free on each side, 1 m unless given. */
  routes?: { line: Ring; width: number; clearance?: number }[];
  /** Houses and water. */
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
/** Check a manifest, with its hashes and references, and read what it holds. */
export function readFoliage(manifest: FoliageManifest): Promise<{ forms: FoliageForm[]; rules: FoliageRules }>;
/**
 * Decide which plants stand in one tile. Neighbours agree about their border in any order. Works without a GPU.
 * `dropped` names given plants that stood on a road, in a house or in water.
 */
export function compileFoliage(site: FoliageSite, manifest: FoliageManifest, seed?: number): Promise<{ bytes: ArrayBuffer; count: number; dropped: string[] }>;
/** Read the bytes of `compileFoliage` for tools and tests. */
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
  /** The plants of the scene. The streamer then calls `loadWithFoliage`, also after a lost device. */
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
  /** Frames in the rolling window. All values below cover these frames. */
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
  /** Mark the end of a frame. A phase that is still open continues in the next one. */
  frame(): void;
  /** Rolling results. Pass the previous result to fill the same object again. */
  stats(out?: FrameTimerStats): FrameTimerStats;
  /** Forget all times and close every phase, for example when a hidden page returns. */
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
/** Cost limits for one class of hardware. Profiles are frozen. */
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
  };
  /** What a frame may use. The strength of an effect stays with the application. */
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
    /** Light in the air and clouds with a volume: `volumetrics`, `cloudDepth` and `environment.clouds`. */
    readonly volumetrics: boolean;
    readonly giProbes: boolean;
    /** Baked grain and stains on surfaces with a finish, and denser crowns up close. */
    readonly surfaceDetail: boolean;
    /** Steady thin wires. The renderer has them on, so `limitFrame` writes `wireAa: false` without this. */
    readonly wireAa: boolean;
    /** Upper limit for `groundCover` of a frame, which `limitFrame` also writes where a frame has none. */
    readonly groundCover: number;
    /** Most entries in `dynamics.lights`, 0..2048. Lights of tiles and actors do not count. */
    readonly maxLights: number;
  };
  readonly streaming: {
    /** Tiles on each side of the middle one: 1 is a grid of 3 by 3. */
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
    /** The class of hardware that the tier is meant for. */
    readonly hardware: string;
  };
}
type TierSection = 'renderer' | 'effects' | 'streaming' | 'frameBudget';
export type TierOverrides = {
  [S in TierSection]?: Partial<QualityTier[S]>;
};
export const QUALITY_TIERS: Readonly<Record<TierName, QualityTier>>;
/** All profiles from `low` to `ultra`. */
export function listTiers(): readonly QualityTier[];
/** Throws a RangeError for an unknown name. */
export function getTier(name: string): QualityTier;
/**
 * Change single fields of a tier. Unknown fields and values out of range throw.
 * `budgetMs` follows `targetFps` unless you give both.
 */
export function resolveTier(
  name: string,
  overrides?: TierOverrides
): QualityTier;
/** What the host knows about the device. Leave out what it does not know. */
export interface DeviceCapabilities {
  /** False without WebGPU. `createRenderer` needs WebGPU, so `low` is then for a fallback of your own. */
  webgpu?: boolean;
  /** A software adapter. */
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
/** Choose the first tier for a device. The same input always gives the same tier. */
export function pickTier(capabilities?: DeviceCapabilities): TierName;
/** Times over the same recent frames, in milliseconds. */
export interface TierFrameStats {
  /** Number of measured frames. */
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
   * `gpu`, `cpu` and `interval` name what is over its limit, `headroom` allows an upgrade.
   * `steady`, `samples`, `cooldown` and `unmeasured` explain a hold, and `elsewhere` is
   * a low frame rate that the measured work does not explain. `range` comes from
   * `minTier` and `maxTier`.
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
/** Advise on a change of tier. Keeps no state and changes nothing. */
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
  vertexLimit: number;
  uploadBudgetMs: number;
}
/** Options for `createRenderer`. */
export function tierRendererOptions(
  tier: TierName | QualityTier
): TierRendererOptions;
/** Options for `createTileStreamer`. */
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
/** Scale camera.blur and depthOfField.radius by the drawing-buffer ratio. */
export function scaleLens(frame: Frame, ratio: number): Frame;

export type CaptureSamples = 16 | 32 | 64;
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
