/* global AbortSignal, HTMLCanvasElement */
export type Point = [number, number, number];
export interface Material {
  color: Point;
  roughness: number;
  metallic: number;
}
export interface Part {
  shape: 'box' | 'taperedBox' | 'frustum' | 'crown';
  material: string;
  center: Point;
  size: Point;
  yaw: number;
  tilt: number;
  repeat: number;
  taper: number;
  /** Preserve the material color when the actor is tinted. */
  fixedColor?: boolean;
}
export interface Model {
  parts: Part[];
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
  trigger: 'night' | 'downlight' | 'headlights' | 'taillights' | 'brake' | 'reverse' | 'left' | 'right';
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
export type Finish = 'plaster' | 'brick' | 'tiles' | 'standingSeam' |
  'paving' | 'grain' | 'grass' | 'foliage' | 'window' | 'archedWindow';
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
}
export interface Instance {
  id: string;
  model: string;
  at: Point;
  yaw: number;
  scale: Point;
  variation: number;
}
export interface Tile {
  id: string;
  meshes: Mesh[];
  instances: Instance[];
}
/** A tile, its complete JSON or its packed bytes, for example from a worker. */
export type TileInput =
  | (Tile & { json?: never; packed?: never })
  | { id: string; json: string; packed?: never; meshes?: never; instances?: never }
  | { id: string; packed: ArrayBuffer; json?: never; meshes?: never; instances?: never };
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
  cutaway?: { center: Point; radius: number };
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
  /** Same angles as the sun and a phase-adjusted light fraction. */
  moon?: { azimuth: number; elevation: number; strength: number };
  atmosphere?: Atmosphere;
}
export interface Signals {
  headlights: boolean;
  taillights: boolean;
  braking: boolean;
  reversing: boolean;
  /** Left, off, right or hazards. */
  indicator: -1 | 0 | 1 | 2;
}
export interface FrameDynamics {
  version: 1;
  environment?: Environment;
  /** Optional subset of the current actors, keyed by actor ID. */
  signals: Record<string, Signals>;
  /** Radians about local X and Y, after scaling and before yaw. */
  tilts?: Record<string, [number, number]>;
}
export interface Frame {
  tick: number;
  seconds: number;
  camera: Camera;
  actors: Actor[];
  /** Angles, light fractions, actor signals and inclines for this frame. */
  dynamics?: FrameDynamics;
}
export interface Renderer {
  load(scene: Scene): void;
  addTile(tile: TileInput): Promise<void>;
  addTile(tile: TileInput, options?: { signal?: AbortSignal }): Promise<void>;
  replaceTile(tile: TileInput): Promise<void>;
  replaceTile(
    tile: TileInput,
    options?: { signal?: AbortSignal }
  ): Promise<void>;
  removeTile(id: string): boolean;
  /** False means the canvas is suspended or this presentation was skipped. */
  draw(frame: Frame): boolean;
  dispose(): void;
}
export interface StreamingRenderer extends Renderer {
  /** Stage one resident tile at a time and publish all replacements together. */
  replaceTiles(
    ids: readonly string[],
    build: (id: string) => TileInput | Promise<TileInput>,
    options?: { signal?: AbortSignal }
  ): Promise<void>;
}
export function createRenderer(
  canvas: HTMLCanvasElement,
  options?: { onDeviceLost?: (error: Error) => void; samples?: 1 | 4 }
): Promise<StreamingRenderer>;
export function packSource(text: string, priority?: number): Promise<Source>;
/** Decode one hash-checked pack before building meshes. */
export function readPack(source: Source): Promise<Pack>;
export function bake(scene: Scene): Promise<Float32Array>;
/** Check frame data without a scene or GPU. Model lookup happens on draw. */
export function validateFrame(frame: Frame): Promise<void>;
export function decision(
  seed: number,
  feature: string,
  domain: string,
  draw?: number
): Promise<number>;
export function initialize(bytes?: Uint8Array): Promise<void>;
