import type { Actor, Camera, CardStyle, Environment, Medium, PhysicalEnvironment, PhysicalEffects, Frame, LocalLight, Mesh, Model, Part, Point, RenderEffects, SeaState, Seasonal, Signals, Tile } from '@map3d/engine';

type Ground = [number, number];
export type Field = (x: number, y: number) => number;

/** The seed determines a repeatable sequence in [0, 1). */
export function random(seed: number): () => number;
/** A value moved into [0, length). The default length is one turn in radians. */
export function wrap(value: number, length?: number): number;
/** Smooth value noise around zero, about -1 to 1. */
export function noise(seed: number): (x: number, y: number, octaves?: number) => number;
export function clamp(value: number, low?: number, high?: number): number;
export function mix(a: number, b: number, t: number): number;
/** Smooth step from 0 at `low` to 1 at `high`. */
export function step(low: number, high: number, value: number): number;
/** Returns the shortest ground distance to the finite segment. */
export function toSegment(x: number, y: number, a: Ground, b: Ground): number;
/** Uses the even-odd rule on a closed ring. */
export function inside(ring: Ground[], x: number, y: number): boolean;
/** Splits a convex polygon at zero and returns the positive side first. */
export function cut<P extends number[]>(polygon: P[], field: (point: P) => number): [P[], P[]];
/** Local X and Y turned by yaw and moved to a place in the world. */
export function frame(at: Point, yaw: number): (x: number, y: number, z: number) => Point;
export function part(shape: Part['shape'], material: string, center: Point, size: Point, extra?: Partial<Part>): Part;
/** Groups triangles by material. */
export class Shapes {
  /** Each vertex has a blend weight from 0 to 1. */
  polygon(material: string, points: number[][], blend?: [material: string, weights: number[]]): void;
  /** Orients the polygon front away from the reference point. */
  facing(material: string, points: Point[], behind: Point): void;
  box(material: string, frame: (x: number, y: number, z: number) => Point, center: Point, size: Point): void;
  meshes(name: string): Mesh[];
}

/** Bounds are ordered [minX, minY, maxX, maxY]. */
export type Bounds = [number, number, number, number];
/** A turned box on the ground. `size` runs along its own X and Y. */
export interface TurnedBox {
  at: Ground;
  size: [number, number];
  yaw: number;
}
export function bounds(points: Iterable<readonly number[]>): Bounds;
/** Shortest ground distance to the polyline, or Infinity for an empty line. */
export function toLine(x: number, y: number, line: Ground[]): number;
/** Supply the outline before the holes. */
export function insideArea(rings: Ground[][], x: number, y: number): boolean;
/** Box around a ring, turned along the longest edge of the ring. */
export function orientedBox(ring: Ground[]): TurnedBox;
/** The four corners of a turned box, counterclockwise. */
export function boxRing(box: TurnedBox): Ground[];
export class SpatialIndex<T> {
  /** Cell size in metres, near the size of a usual item. Default 16. */
  constructor(cell?: number);
  readonly cell: number;
  readonly size: number;
  add(item: T, box: Bounds): void;
  /** Touching boxes count as matches. Results follow insertion order. */
  query(box: Bounds): T[];
  /** Items whose boxes touch a square of `reach` metres around a point. Default 0. */
  near(x: number, y: number, reach?: number): T[];
}
export class Obstacles {
  /** Cell size of the index in metres. Default 16. */
  constructor(cell?: number);
  circle(at: Ground, radius: number): this;
  /** A line of the given full width, with round ends. Default 0. */
  line(points: Ground[], width?: number): this;
  /** Supply the outline before the holes. */
  area(rings: Ground[][]): this;
  /** Distance in metres. Returns 0 inside an obstacle or Infinity if none is within `reach`. */
  distance(x: number, y: number, reach?: number): number;
  /** Requires an obstacle-free circle in metres. Radius defaults to zero. */
  free(x: number, y: number, radius?: number): boolean;
}

export type TypedArray = Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array
  | Float32Array | Float64Array | BigInt64Array | BigUint64Array;
/** Base64 text of the bytes of a typed array, a `DataView` or an `ArrayBuffer`. */
export function toBase64(data: ArrayBufferView | ArrayBuffer): string;
/** Decodes in host byte order. Defaults to Uint8Array. */
export function fromBase64(text: string): Uint8Array;
export function fromBase64<T extends TypedArray>(text: string, Type: new (buffer: ArrayBuffer) => T): T;

export function year<T>(spring: T, summer: T, autumn: T, winter: T): Seasonal<T>;
/** Leaves use `turned` colours in autumn and fall in winter. */
export function deciduous(turned: Point[], options?: { turning?: number; shed?: number; spring?: Point; twigs?: Point }): CardStyle;
/** Needles retain a winter tint. */
export function evergreen(winter?: Point): CardStyle;
/** Blades retain the straw colour until new growth. */
export function reeds(straw?: Point[], plumes?: Point): CardStyle;
/** A deciduous tree. All sizes are in metres. */
export function broadleafTree(seed: number, options: {
  bark: string; leaves: string;
  /** Default 20. */
  height?: number;
  /** Width of the crown. */
  width: number;
  /** Share of the height below the crown, 0..1. */
  low: number;
  /** Number of leaf cards. Use 40 to 70. */
  sprays: number;
  /** Width of one leaf card. */
  size: number;
  /** Trunk at the ground. Default 0.5. */
  thick?: number;
  /** Large branches, which carry the leaf cards. Default 4. */
  branches?: number;
}): Model;
/** A tree with whorls of branches around its trunk. All sizes are in metres. */
export function coniferTree(seed: number, options: {
  bark: string; needles: string;
  /** Default 20. */
  height?: number;
  /** Width of the crown. */
  width: number;
  /** Share of the height below the crown, 0..1. */
  low: number;
  /** Levels of branches. */
  whorls: number;
  /** Branches on each level. */
  each: number;
  /** Trunk at the ground. Default 0.45. */
  thick?: number;
  /** Selects a rounded crown with branches near the top. */
  round?: boolean;
}): Model;
/** Undergrowth without a trunk, about 4 m wide and 3 m high. */
export function shrub(seed: number, leaves: string): Model;
/** Trees lie within `spread` metres. The light option omits a third of the cards. */
export function grove(seed: number, options: { leaves: string; count: number; spread: number; height?: number; light?: boolean }): Model;
/** Crossed upright cards for reeds, tall grass or crops. Sizes in metres. */
export function clump(material: string, wide: number, tall: number, count?: number): Model;
/** Sizes in metres. View distance ranges from 1 to 255 m and defaults to 35 m. */
export interface Herb {
  tall?: number;
  wide?: number;
  reach?: number;
}
/** Use the same grass material as the ground. */
export function turf(seed: number, material: string, options?: {
  /** Default 0.95. */
  radius?: number;
  /** Default 420. */
  blades?: number;
  /** Lowest and highest blade. Default 0.09 and 0.27. */
  tall?: [number, number];
  /** Width of a blade at its foot. Default 0.017. */
  wide?: number;
  reach?: number;
}): Model;
/** `ears` sets the seed head material. */
export function tallGrass(seed: number, material: string, options?: Herb & { ears?: string; stems?: number; blades?: number }): Model;
/** A patch spans about 2.7 m. Supply the ground material and counts for each type of growth. */
export function meadow(seed: number, material: string, options?: {
  straw?: string; leaves?: string; flowers?: string; seeds?: string;
  /** Default 1.35. */
  radius?: number;
  /** Height of the stalks. Default 0.7. */
  tall?: number;
  /** Defaults to 120 blades, 24 stalks, five herbs, no heads and no spikes. */
  blades?: number; stalks?: number; herbs?: number; heads?: number; spikes?: number;
  reach?: number;
}): Model;
export function weeds(seed: number, material: string, options?: Herb & { stalks?: number; leaves?: number }): Model;
export function fern(seed: number, material: string, options?: Herb & { fronds?: number; leaflets?: number }): Model;
/** A low tangle of leaves for the foot of trees and hedges. */
export function bramble(seed: number, material: string, options?: Herb & { leaves?: number }): Model;
/** Returns local tilt at this yaw. Samples `step` metres to each side, default 0.5. */
export function leaning(ground: Field, x: number, y: number, yaw: number, step?: number): [number, number];
export interface Thinning {
  /** Keep every nth card. */
  every: number;
  /** Enlarge the cards that stay by this factor. */
  grow: number;
  /** Retains a solid trunk in place of crossed cards. */
  trunk?: boolean;
}
/** The same plant with fewer and larger cards, for the distance. */
export function lighter(model: Model, options: Thinning): Model;
/** Each model applies from its distance in metres. IDs start at `id/1`. */
export function withDistance(plants: Record<string, Model>, steps: (Thinning & { from: number })[]): Record<string, Model>;

export interface PlantKind {
  model: string;
  /** Share in the mix, relative to the other kinds. Default 1. */
  weight?: number;
  /** Scale of the model, or its range. Default 1. */
  scale?: number | [number, number];
  /** Width in relation to the height, or its range. Default 1. */
  broad?: number | [number, number];
  /** Radius in metres that `free` gets for this kind. Default 0. */
  room?: number;
}
export interface Plant {
  model: string;
  at: Point;
  yaw: number;
  scale: Point;
  /** In [0,1). */
  variation: number;
}
export interface Planting {
  kinds: PlantKind[] | ((x: number, y: number) => PlantKind[]);
  /** Share of the places that get a plant, 0..1. Default 1. */
  density?: number | Field;
  /** Tests clearance in metres around a candidate plant. */
  free?(at: Ground, room: number): boolean;
  /** Ground height. A place without a finite height stays empty. Default 0. */
  height?: Field;
  /** Steepest ground for a plant, as rise per metre. Needs `height`. */
  steep?: number;
  /** Metres that plants stand in the ground. Default 0. */
  sink?: number;
  /** Default 0. */
  seed?: number;
}
/** One of `kinds` by weight, for a number in [0,1). */
export function pick<K extends { weight?: number }>(kinds: K[], value: number): K | undefined;
/** Adjacent boxes match their union. Callbacks may sample up to `apart` metres plus one cell beyond the box. */
export function scatter(options: Planting & {
  /** Supply the outline before the holes. */
  area?: Ground[][];
  /** Maximum edges are exclusive. */
  box?: Bounds;
  /** Cell size of the grid in metres. A cell has one plant at most. */
  spacing: number;
  /** Fraction of the cell available for movement, from 0 to 1. Defaults to 0.8. */
  jitter?: number;
  /** Minimum plant spacing, default 0. Closer candidates can be omitted. */
  apart?: number;
}): Plant[];
/** Plants in rows along a line, at equal distances measured on the line. */
export function alley(options: Planting & {
  line: Ground[];
  /** Distance between the plants of a row in metres. */
  spacing: number;
  /** Width of the strip between the rows before applying offsets, in metres. Defaults to zero. */
  width?: number;
  /** Metres from the edge to a row. Default 0. */
  offset?: number;
  /** Extra outward variation in metres, default 0. */
  spread?: number;
  /** Seen along the line. Default `both`. */
  sides?: 'left' | 'right' | 'both';
  /** Fraction of the spacing available for movement along the line, from 0 to 1. Defaults to zero. */
  jitter?: number;
}): Plant[];

/** The ridge runs along local X. Omit a material to omit that part. */
export function house(out: Shapes, place: (x: number, y: number, z: number) => Point, options: {
  /** Length, depth and wall height in metres. */
  w: number; d: number; tall: number;
  /** Rise of the roof per metre. */
  pitch: number;
  wall: string; roof: string; trim?: string; plinth?: string; window?: string; chimney?: string; canopy?: boolean | string;
}): void;

/** Values start at `-half` and run along X first. Columns and rows count samples. */
export interface FieldGrid { half: Ground; cell: number; columns: number; rows: number; values: ArrayLike<number> }
/** Bilinear interpolation, clamped to the grid. */
export function field(grid: FieldGrid): Field;
/**
 * Supply at least two samples on each axis. Each grid strictly encloses the previous one
 * with a larger cell size. Keep the samples and points unchanged.
 */
export function joinFields(grids: readonly FieldGrid[]): {
  /** Counterclockwise outer edge, without the repeated first point. */
  edge: Point[];
  /** Height on the triangles, clamped to the outer rectangle. */
  height: Field;
  /** Visits upward-facing triangles, with level zero for the finest grid. */
  triangles(visit: (points: [Point, Point, Point], level: number) => void): void;
};
/** Cells meet without gaps if they stay within a grid cell of side `size`. */
export function levelled(height: Field, size: number): Field;
/**
 * Shore distance in metres, positive on land and negative
 * in water, capped at `reach`. Land rings exclude water.
 */
export function shoreField(options: { land: Ground[][]; lake: Ground[][]; half: Ground; cell: number; reach: number }): Field;
/** Assigns shapes and plants to square tiles. */
export class Tiles {
  constructor(size: number);
  at(x: number, y: number): Shapes;
  plant(model: string, at: Point, yaw: number, scale: Point, variation?: number, tilt?: [number, number]): void;
  list(name: string): Tile[];
}

export interface Lake {
  outline: Ground[][][];
  level?: number;
}
export interface LakeBank {
  level: number;
  distance(x: number, y: number): number;
}
/** Validate a reported lake elevation against a measured sample within `tolerance` metres. */
export function lakeLevel(elevation: number | undefined, measured: number | undefined, provisional: number | undefined, tolerance?: number): number | undefined;
/** Compute a flat water level and signed shore distance for one standing-water lake outline. */
export function lakeBank(lake: Lake, height: (x: number, y: number) => number | undefined, reach: number): LakeBank | undefined;
/** Flattens vertices within `diagonal` of the lake and blends back to terrain height over `blend` metres. */
export function bankHeight(banks: LakeBank[], x: number, y: number, z: number, diagonal: number, blend: number): number;
/** Wrap a terrain `height` field so standing-water lakes are flat and shores blend smoothly. */
export function flattenLakes(height: Field, lakes: Lake[], options?: { cell?: number; diagonal?: number; blend?: number }): Field;
/** Separate triangles whose slope is at least `minGrade` into `<mesh.id>/rock`. */
export function slopeMeshes(mesh: Mesh, rock: string, minGrade?: number): Mesh[];
/**
 * Blends the centre material with at most one other corner material.
 * Three-way joins can show a step. Solid materials keep sharp edges.
 */
export function layCell(out: Shapes, points: number[][], kindAt: (x: number, y: number) => string, solid?: string[]): void;
/** Traverse `[minX, maxX) × [minY, maxY)` in cells of `step`, subdividing while `split` returns true. */
export function refine(area: { minX: number; minY: number; maxX: number; maxY: number; step: number }, split: (x: number, y: number, size: number) => boolean, emit: (x: number, y: number, size: number) => void): void;
/**
 * Applies layers in order to a convex polygon and returns the remainder.
 * Edge pairs give fade material and width.
 */
export function cutLayers<P extends number[]>(out: Shapes, polygon: P[], layers: [material: string, field: (point: P) => number, map?: (point: P) => number[], edge?: [material: string, width: number]][]): P[];

/** Tilt of the sun over the equator in radians on a day of the year, 1 to 365. */
export function declination(day: number): number;
/** Azimuth and elevation of the sun in radians at an hour of local solar time. */
export function sunAt(options: { latitude: number; tilt: number; hour: number }): { azimuth: number; elevation: number };
/** Days since J2000.0 for a UTC timestamp in milliseconds, ISO string, or Date. */
export function ephemerisDays(time: number | string | Date): number;
/** Takes UTC time and coordinates in radians. Returns azimuth and elevation in radians. */
export function sunPosition(options: { latitude: number; longitude?: number; time: number | string | Date }): { azimuth: number; elevation: number };
/**
 * A sun direction places a full moon opposite the sun. Geographic inputs use UTC time and angles in radians.
 */
export function moonAt(input: { azimuth: number; elevation: number }): { azimuth: number; elevation: number; strength: number };
export function moonAt(input: { latitude: number; longitude?: number; time: number | string | Date; sunElevation?: number }): {
  azimuth: number; elevation: number; illumination: number; age: number; strength: number;
};
/** Smooth daylight/night weights and phase name from solar elevation in radians. */
export function twilight(elevation: number): { daylight: number; night: number; phase: 'night' | 'blue' | 'golden' | 'day' };

export type SeasonName = 'spring' | 'summer' | 'autumn' | 'winter';
export type WeatherName = 'clear' | 'fair' | 'cloudy' | 'rain' | 'storm' | 'fog' | 'snow';

export const SEASONS: Record<SeasonName, { tilt: number; weights: [number, number, number, number] }>;
export const WEATHER: Record<WeatherName, {
  clouds: number; sun: number; fog: number; wind: number; rain: number; snow: number; wet: number; light: number;
}>;

export interface Conditions {
  environment: Environment;
  warmth: number;
  clouds: number;
  soft: number;
  wind: number;
  day: number;
  sun: { azimuth: number; elevation: number };
  glow: number;
  exposure: number;
}

/** Sun direction for a season, hour and latitude, lifting low winter noon slightly. */
export function lifted(season: SeasonName, hour: number, latitude: number): { azimuth: number; elevation: number };
export function conditions(
  state: { season: SeasonName; hour: number; weather: WeatherName },
  place: { latitude: number; mist?: { height: number; fog: number; haze: number }; clear?: number },
): Conditions;
/** Cyclic smoothstep keyframe interpolation over `[t, ...values]` rows. */
export function keyframes<K extends string>(table: number[][], fields: readonly K[], time: number, loop?: number): Record<K, number>;

export interface FilmScene {
  season: SeasonName;
  hour: number;
  weather: WeatherName;
}
/** Select the active scene of a film at `time`, applying optional `choice` overrides. */
export function sceneAt<S extends FilmScene>(scenes: S[], length: number, time: number, choice?: Partial<FilmScene>, free?: unknown): {
  scene: S;
  u: number;
  fade: number;
  chosen: FilmScene;
};
/**
 * Explicit effects override `now` defaults, including the 0
 * m mirror and precipitation 8, even with physical weather.
 */
export function stageFrame(options: {
  time: number;
  aspect: number;
  eye: Point;
  target: Point;
  up?: Point;
  near?: number;
  far?: number;
  fovY?: number;
  zoom?: number;
  focus?: number;
  blur?: number;
  /** High camera shot, forcing the near plane to 8 m. Independent of quality tier. */
  high?: boolean;
  now?: Conditions;
  actors?: Actor[];
  signals?: Record<string, Signals>;
  tilts?: Record<string, [number, number]>;
} & ({ environment?: Environment; effects?: RenderEffects } |
  { environment: PhysicalEnvironment; effects?: PhysicalEffects })): Frame;
/** Replaces weather while preserving sun, moon, seasons and retained water. */
export function physicalEnvironment(environment: Environment | Omit<PhysicalEnvironment, 'medium'>, medium: Medium): PhysicalEnvironment;
/** From-bearing clockwise from north, in radians. Returns velocity in m/s. */
export function windVelocity(speedMps: number, fromRadians: number): [number, number];
/** Representative wind speeds in m/s indexed by Beaufort force 0..12. */
export const BEAUFORT_MPS: readonly number[];
/** Ocean wind comes from the bearing in radians clockwise from north. */
export function oceanState(options: {
  kind: 'sea' | 'lake';
  /** Speed at 10 m in m/s, capped at 35 for sea and 12 for lake. */
  speedMps: number;
  fromRadians: number;
  /** Defaults to the open-water bearing. */
  shelteredFromRadians?: number;
}): { open: SeaState; sheltered: SeaState };
/** Trapezoidal velocity integration between two samples. */
export function advanceOffset(offsetEN: [number, number], beforeEN: [number, number], afterEN: [number, number], seconds: number): [number, number];
export function extinctionPerM(visibilityM: number, transmission: number): number;
export function precipitationRate(depthM: number, seconds: number): number;

/** Street or park lamp grounded at `z = 0`. */
export function streetLamp(options: {
  style?: 'road' | 'park' | 'wall';
  pole: string; housing?: string; bulb: string; height?: number; arm?: number;
}): Model;
/** Traffic signal mast with optional cantilever arm along `+X`. */
export function trafficSignal(options: {
  pole: string; housing: string; trim?: string; active: string;
  height?: number; arm?: number; cantilever?: boolean;
}): Model;
/** Public transit shelter or open stop post grounded at `z = 0`. */
export function transitShelter(options: {
  frame: string; glass: string; roof: string; bench?: string; accent?: string; sign?: string;
  length?: number; depth?: number; height?: number; open?: boolean;
}): Model;
/** Neutral geometric road sign facing `+X`, grounded at `z = 0`. */
export function trafficSign(options: {
  shape?: 'circle' | 'triangle' | 'yield' | 'octagon' | 'square' | 'diamond';
  pole: string; border: string; face?: string; back?: string; height?: number; size?: number;
}): Model;
/** Park or street bench aligned along `X`, facing `-Y`. */
export function bench(options: { wood: string; frame: string; length?: number; backrest?: boolean }): Model;
/** Street bollard with optional contrast bands. */
export function bollard(options: { body: string; band?: string; height?: number; width?: number }): Model;
/** Inverted-U bicycle rack hoops along `X`, optionally covered. */
export function bicycleRack(options: { metal: string; roof?: string; hoops?: number; covered?: boolean }): Model;

/** One finish or card style for several materials, as entries for `Object.fromEntries`. */
export function finish<T>(kind: T, ids: readonly string[]): [string, T][];
/** Parts in nested lists. Empty values stand for parts that are left out. */
export type Parts = Part | false | 0 | '' | null | undefined | readonly Parts[];
/** Flattens nested part lists and skips empty entries. */
export function model(parts: Parts, options?: { distant?: Model['distant'] }): Model;
/** Local translation in metres expands repeated parts moved off axis. */
export function moved(parts: readonly Part[], offset: Point): Part[];
/** The axle runs along local X. */
export function axle(material: string, center: Point, diameter: number, width: number, extra?: Partial<Part>): Part;
/** Local Y is the length axis. Size gives width, length and height. */
export function barrel(material: string, center: Point, size: Point, extra?: Partial<Part>): Part;
/** A bird faces +Y. Scaling Z moves its wings. */
export function bird(options: { body: string; wing?: string; tip?: string; span?: number; length?: number }): Model;
/** Base at z = 0. Optional arms extend `arm` metres along +X. */
export function mast(options: {
  pole: string; brace?: string; lamp?: string; height?: number; width?: number; arm?: number; arms?: number;
}): Model;
/** A round tower grounded at `z = 0`. `lamp` adds a lantern room below the roof. */
export function tower(options: {
  /** Wall materials that repeat from the bottom up over `rows`. */
  bands: string[];
  roof: string; gallery?: string; lamp?: string;
  /** Height with the roof and width at the ground in metres. */
  height?: number; width?: number;
  rows?: number;
  /** Width at the top as a share of the width at the ground. */
  taper?: number;
}): Model;
/** A small house with a hipped roof, grounded at `z = 0`, with its door facing `-Y`. */
export function hut(options: {
  wall: string; roof: string; door?: string; window?: string; chimney?: string;
  /** Size of the walls, and the height with the roof, in metres. */
  width?: number; depth?: number; height?: number;
  /** Share of the height that is roof, 0..1. */
  pitch?: number;
}): Model;

/** Overall size in metres. */
export interface VehicleSize { length?: number; width?: number; height?: number }
/** Omitted materials disable the corresponding lamps. Emitters use matching trigger names. */
export interface VehicleLamps { headlight?: string; taillight?: string; left?: string; right?: string }
/** Vehicles head along `+Y` and stand on `z = 0`. Only `body` takes the tint of an actor. */
export interface RoadVehicle extends VehicleSize, VehicleLamps { body: string; glass: string; tyre: string; trim?: string }
export function car(options: RoadVehicle & { style?: 'hatchback' | 'sedan' | 'estate' | 'suv' }): Model;
/** Windows select the passenger configuration. */
export function van(options: RoadVehicle & { windows?: boolean }): Model;
interface TransitDoors {
  door?: string;
  /** Doors face the kerb. Default right. */
  drivingSide?: 'right' | 'left';
  /** Physical platform side, 1 right or -1 left. Overrides drivingSide. */
  side?: 1 | -1;
}
export function bus(options: RoadVehicle & TransitDoors & { roof?: string; sign?: string; accent?: string }): Model;
export interface RailVehicle extends VehicleSize {
  body: string; glass: string; frame: string; roof?: string; accent?: string; headlight?: string; taillight?: string;
  /** Height of the contact wire. Adds a pantograph when it is above the roof. */
  wire?: number;
}
export interface TramStyle extends RailVehicle, TransitDoors { sign?: string }
/** `ends` selects the cab positions. Lamps are white at the front and red at the rear. */
export function tram(options: TramStyle & { ends?: 'both' | 'front' | 'rear' | 'none' }): Model;
/** Returns sections in front-to-rear order, each sized by the supplied options. */
export function tramSections(count: number, options: TramStyle): Model[];
/** An electric locomotive, or a diesel one without a `wire` height. */
export function locomotive(options: RailVehicle): Model;
export function wagon(options: VehicleSize & {
  body: string; frame: string; roof?: string; accent?: string; taillight?: string;
  /** Material for a tank or flat wagon cargo. */
  load?: string;
} & ({ style?: 'passenger'; glass: string } | { style: 'box' | 'flat' | 'tank'; glass?: string })): Model;
/** A boat that heads along `+Y` and floats with its waterline at `z = 0`. `height` is the freeboard. */
export function boat(options: VehicleSize & {
  style?: 'sailboat' | 'motorboat' | 'rowboat' | 'kayak';
  hull: string; deck?: string; trim?: string; sail?: string; glass?: string;
  /** Adds a seated occupant. */
  clothes?: string; skin?: string;
  /** Adds a light at the highest point. */
  lamp?: string;
}): Model;
/** Separate roof actor with two lenses controlled by `strobeSignals`. */
export function lightbar(options: {
  base: string;
  /** Material whose emitter has the trigger `brake`. */
  left: string;
  /** Material whose emitter has the trigger `reverse`. */
  right?: string;
  width?: number; depth?: number; height?: number;
}): Model;

export type TravelMode = 'clamp' | 'loop' | 'pingpong';
/** A place on a line. `at` and `yaw` fit an actor, and `[pitch, 0]` fits its tilt. */
export interface LinePlace {
  at: Point;
  /** Unit vector in the direction of travel. */
  tangent: Point;
  yaw: number;
  /** Rise over the ground in radians, positive uphill. */
  pitch: number;
  /** Metres from the start of the line. */
  distance: number;
  /** True on the return leg. */
  reversed: boolean;
}
export interface Polyline {
  readonly points: Point[];
  readonly length: number;
  readonly closed: boolean;
  /** Distance and axle spacing are in metres. Closed lines default to looping and open lines to clamping. */
  at(distance: number, options?: { mode?: TravelMode; base?: number }): LinePlace;
  /** The same for a share of the length, 0..1. */
  share(u: number, options?: { mode?: TravelMode; base?: number }): LinePlace;
}
/** A line that is read by the metres along it. Doubled points are left out. */
export function polyline(points: readonly (Ground | Point)[], options?: {
  closed?: boolean;
  /** At an interior vertex, use the preceding segment's direction. Default false. */
  incoming?: boolean;
}): Polyline;
/** Evenly spaced places on a line that all move at `speed` metres per second. */
export function fleet(line: Polyline, time: number, options: {
  count: number; speed: number;
  /** Metres that the first one is ahead at time zero. */
  phase?: number;
  mode?: 'loop' | 'pingpong'; base?: number;
}): LinePlace[];
/**
 * Distance starts with the tail at the origin.
 * Ping-pong travel changes the leading end without turning. `reversed` identifies the return leg.
 */
export function convoy(line: Polyline, distance: number, vehicles: readonly (number | { length: number; base?: number })[], options?: {
  /** Metres between two vehicles. Default 0.4. */
  gap?: number;
  mode?: TravelMode;
}): LinePlace[];
/** The frame's tilt entry overrides pitch. */
export interface ActorPose { at: Point; yaw?: number; pitch?: number; tilt?: [number, number]; scale?: Point }
/** Converts a local actor direction to world coordinates using the actor's rotation. */
export function aim(pose: Omit<ActorPose, 'at' | 'scale'>, direction: Point): Point;
/** A place on an actor in local metres, such as its roof, as a place in the world. */
export function attach(pose: ActorPose, offset: Point): Point;
/** Lift is in metres. Tilt uses the frame's rotation convention. */
export function sway(time: number, options?: {
  lift?: number; pitch?: number; roll?: number;
  /** Steady lean to one side in radians, such as from the wind. */
  heel?: number;
  /** Seconds per wave. */
  period?: number; phase?: number;
}): { lift: number; tilt: [number, number] };
export function flock(time: number, options?: {
  count?: number; at?: Point; radius?: number;
  /** Metres per second. */
  speed?: number;
  /** Metres between birds. */
  spacing?: number;
  /** Wing beats per second. */
  beat?: number;
  model?: string;
  /** Start of the actor IDs. Defaults to `model`. */
  id?: string;
  scale?: number; tint?: Point;
}): Actor[];

export interface StrobePattern {
  /** Seconds until the pattern starts over. */
  period: number;
  /** Fade duration in seconds at each end of a flash, default 0. */
  ramp?: number;
  /** For every channel its flashes as `[start, end]` in seconds. */
  channels: [start: number, end: number][][];
}
export type StrobeName = 'double' | 'triple' | 'warning' | 'work' | 'crossing' | 'beacon';
export const STROBES: Record<StrobeName, StrobePattern>;
export interface StrobeTiming {
  /** Seconds that the pattern is ahead. */
  phase?: number;
  /** Speed of the pattern. Default 1. */
  rate?: number;
}
/** Channel brightness from 0 to 1 at a time in seconds. Channel indices wrap. */
export function strobe(pattern: StrobeName | StrobePattern, time: number, options?: StrobeTiming & { channel?: number }): number;
/** Omits unlit lamps. Positions and directions are local to the optional pose. */
export function strobeLights(
  pattern: StrobeName | StrobePattern, time: number, lamps: readonly (LocalLight & { channel?: number })[], options?: StrobeTiming & { pose?: ActorPose },
): LocalLight[];
/** Signals that switch the two lenses of a `lightbar` actor with channels 0 and 1. */
export function strobeSignals(pattern: StrobeName | StrobePattern, time: number, options?: StrobeTiming): Signals;
/** Headings of evenly spread beams that turn once in `period` seconds. */
export function sweep(time: number, options?: { period?: number; beams?: number; phase?: number }): number[];
/** Dip measures the downward beam angle in radians. */
export function sweepLights(time: number, options: {
  at: Point; radiance: Point; reach: number; dip?: number; period?: number; beams?: number; phase?: number;
}): LocalLight[];

/** Size of a full 35 mm film frame in millimetres. */
export const FILM: Readonly<{ width: number; height: number }>;
/**
 * Field of view in radians for film dimensions in millimetres.
 * Use 24 for vertical (default) or 36 for horizontal.
 */
export function focalToFov(focal: number, size?: number): number;
/** Focal length in millimetres that sees an angle across `size` millimetres of film. Default 24. */
export function fovToFocal(fov: number, size?: number): number;
/** Horizontal angle of view for a vertical one. `aspect` is width divided by height. */
export function horizontalFov(fovY: number, aspect: number): number;
/** Vertical angle of view for a horizontal one. `aspect` is width divided by height. */
export function verticalFov(fovX: number, aspect: number): number;
/** Field of view in radians for a zoom factor at a fixed position. */
export function zoomFov(fov: number, zoom: number): number;
/** Distance in metres at which the subject fills the image vertically. */
export function framingDistance(fovY: number, height: number): number;
export interface ZoomStop {
  /** Metres from the target, > 0. */
  distance: number;
  pitch: number;
  fovY: number;
}
/** One zoom control for distance, pitch and lens together, from `close` at 0 to `wide` at 1. */
export function zoomRange(close: ZoomStop, wide: ZoomStop, t: number): ZoomStop;

export interface Pose {
  eye: Point;
  target: Point;
  /** Default +Z. */
  up?: Point;
}
export interface View extends Pose {
  fovY: number;
  near?: number;
  far?: number;
}
/** Use the same pixel units for the viewport and image points. */
export interface Viewport { width: number; height: number }
export interface Ray {
  origin: Point;
  /** Unit length. */
  direction: Point;
}
/** Returns orthonormal camera axes. A missing view direction raises RangeError. */
export function cameraAxes(pose: Pose): { forward: Point; right: Point; up: Point };
/** Ray through a point of the image, in pixels from its top left corner. */
export function screenRay(camera: View, viewport: Viewport, at: [number, number]): Ray;
/** Defaults to the z = 0 plane. Returns undefined for parallel rays or intersections behind the origin. */
export function rayPlane(ray: Ray, point?: Point, normal?: Point): Point | undefined;
/** Place on level ground at `height` under a point of the image, or undefined above the horizon. */
export function screenToGround(camera: View, viewport: Viewport, at: [number, number], height?: number): Point | undefined;
/** Depth is metres along the view. Returns undefined for points at or behind the eye. */
export function worldToScreen(camera: View, viewport: Viewport, point: Point): { x: number; y: number; depth: number; visible: boolean } | undefined;

/** The same angle in [-π, π). */
export function wrapAngle(angle: number): number;
export function mixPoint<P extends number[]>(a: P, b: P, t: number): P;
/** Blend of two angles along the shorter way round. */
export function mixAngle(a: number, b: number, t: number): number;
/** Slow start and end for `t` from 0 to 1, with no jump in speed or acceleration. */
export function ease(t: number): number;
/** Rate is per second and `dt` is in seconds. Equal elapsed time gives equal damping. */
export function damp(value: number, goal: number, rate: number, dt: number): number;
/** `damp` for angles, along the shorter way round. */
export function dampAngle(value: number, goal: number, rate: number, dt: number): number;
/** Critically damped spring that starts and stops smoothly. `time` is roughly the delay in seconds. */
export function smoothDamp(state: { value: number; velocity?: number }, goal: number, time: number, dt: number): { value: number; velocity: number };

export interface Lens {
  /** Vertical angle of view. Default 0.75. */
  fovY?: number;
  /** Default 0.5. */
  near?: number;
  /** Default 9000. */
  far?: number;
  /** Defaults to the target distance. */
  focus?: number;
  /** Default 0. */
  blur?: number;
}
export function cameraFrom(pose: Pose, lens?: Lens): Camera;
export interface Orbit {
  target: Point;
  /** Direction from the target to the eye, from +X toward +Y. */
  yaw: number;
  /** Angle of the eye above the ground. */
  pitch: number;
  distance: number;
}
export interface OrbitLimits {
  /** Default 0.02. */
  minPitch?: number;
  /** Default π/2, straight down. */
  maxPitch?: number;
  /** Default 1. */
  minDistance?: number;
  /** Default 5000. */
  maxDistance?: number;
  /** Ground that the target may not leave. */
  area?: { minX: number; minY: number; maxX: number; maxY: number };
}
export function orbitPose(orbit: Orbit): Required<Pose>;
export function orbitFrom(pose: Pose): Orbit;
export function limitOrbit(orbit: Orbit, limits?: OrbitLimits): Orbit;
/** Move the target over the ground in metres, to the right and away as seen in the image. */
export function panOrbit(orbit: Orbit, right: number, away: number): Orbit;

export interface Subject {
  at: Point;
  /** Zero faces +X and turns toward +Y. */
  heading: number;
}
export interface ChaseOffsets {
  /** Metres from the subject back to the eye. Default 8. */
  back?: number;
  /** Metres from the subject up to the eye. Default 3. */
  height?: number;
  /** Metres that the eye moves to the right. Default 0. */
  side?: number;
  /** Metres from the subject forward to the target. Default 4. */
  ahead?: number;
  /** Metres from the subject up to the target. Default 1. */
  lift?: number;
}
export interface ChaseState extends Subject {
  goal: Subject;
  pose: Required<Pose>;
}
/** Pose behind a subject, without damping. */
export function chasePose(subject: Subject, offsets?: ChaseOffsets): Required<Pose>;
/**
 * Reuse the returned state or omit it after a jump. Time steps are in seconds.
 * Follow and turn rates default to 10 and 5 per second.
 */
export function chaseStep(state: ChaseState | undefined, subject: Subject, dt: number, options?: ChaseOffsets & { follow?: number; turn?: number }): ChaseState;
/** Clearance defaults to 1.5 m. A radius adds eight surrounding samples. Nonfinite heights are ignored. */
export function clearTerrain<P extends Pose>(pose: P, height: (x: number, y: number) => number | undefined, options?: { clearance?: number; radius?: number }): P;

interface PointerControls {
  /** Ignore input while the application is busy. */
  enabled?: () => boolean;
  /** Override the conversion of wheel lines and pages to pixels. */
  wheelDelta?: (event: WheelEvent) => number;
  /** A single pointer released within five pixels of its starting place. */
  onTap?: (event: PointerEvent) => void;
}
export interface OrbitControls extends PointerControls {
  /** Returns the current orbit, which the application owns. */
  read: () => Orbit;
  /** Receives the changed orbit, already within `limits`. */
  write: (orbit: Orbit) => void;
  limits?: OrbitLimits;
  /** Radians per pixel. Default 0.006. */
  turnSpeed?: number;
  /** Radians per pixel. Default 0.004. */
  pitchSpeed?: number;
  /** Change of the distance per pixel of the wheel. Default 0.001. */
  zoomSpeed?: number;
  /** Move the target with two fingers, the right button or Shift. Default true. */
  pan?: boolean;
  /** Fixed fraction of the distance per pixel on both ground axes, independent of lens and pitch. */
  panSpeed?: number;
  /** Vertical field of view in radians for pointer tracking. Defaults to 0.75. */
  fovY?: number;
}
/** Returns a function that removes all input listeners. */
export function attachOrbit(element: HTMLElement, controls: OrbitControls): () => void;

/** Clockwise heading, upward pitch and vertical field of view, in radians. */
export interface Look {
  heading: number;
  pitch: number;
  fovY: number;
}
export interface LookLimits {
  /** Heading wraps into one turn when both bounds are omitted. */
  minHeading?: number;
  maxHeading?: number;
  minPitch?: number;
  maxPitch?: number;
  minFovY?: number;
  maxFovY?: number;
}
export interface LookControls extends PointerControls {
  read: () => Look;
  write: (view: Look) => void;
  limits?: LookLimits | (() => LookLimits);
  /** Radians per CSS pixel. Defaults to the perspective scale at the centre of the image. */
  anglePerPixel?: (fovY: number, height: number) => number;
  /** Exponential change of the vertical field of view per wheel pixel. Default 0.0014. */
  zoomSpeed?: number;
}
/** Drag to look around a fixed eye. Pinch or scroll to zoom. Returns a detach function. */
export function attachLook(element: HTMLElement, controls: LookControls): () => void;

/** Label coordinates are pixels right and down from the top left. */
export interface LabelViewport { width: number; height: number }
export interface ScreenPoint {
  x: number; y: number;
  /** 0 at the near plane to 1 at the far plane. */
  depth: number;
  /** Clip-space divisor. For a perspective camera this is the distance along the view direction. */
  w: number;
}
/** `at` is a fractional input index. A value of 2.25 lies a quarter of the way from point 2 to 3. */
export interface PathPoint extends ScreenPoint { at: number }
export interface LabelPlace {
  x: number; y: number;
  /** Clockwise on the screen in radians, as in a CSS `rotate`. Default 0. */
  angle?: number;
}
export interface LabelBox extends LabelPlace { width: number; height: number }
export interface LabelSegment extends LabelBox {
  /** Text orientation in (−π/2, π/2] radians. */
  angle: number;
  /** Place of the middle of the text on the input line. */
  at: number;
  /** Pixels by which the street leaves the middle line of the text. */
  bend: number;
  /** Lower is better. Compare it only between places found with the same options. */
  cost: number;
}
export interface Label {
  /** Labels that share an id are shown once. */
  id: string;
  width: number; height: number;
  /** Higher goes first. Default 0. */
  priority?: number;
  /** Centres to try, best first. */
  places: readonly LabelPlace[];
}
export interface PlacedLabel extends LabelBox {
  id: string; angle: number;
  /** Index in `places`. */
  place: number;
}
/** Column-major matrix of 16 numbers. Depth runs from 0 at the near plane to 1 at the far plane. */
export function viewProjection(camera: Pick<Camera, 'eye' | 'target' | 'fovY' | 'near' | 'far'> & { up?: Point }, aspect: number): number[];
/**
 * Returns undefined outside the depth range or more than `margin` pixels off screen. Margin defaults to zero.
 */
export function projectPoint(matrix: ArrayLike<number>, point: readonly number[], viewport: LabelViewport, margin?: number): ScreenPoint | undefined;
/** Clips visible runs to the viewport plus `margin` pixels. */
export function projectPath(matrix: ArrayLike<number>, points: readonly (readonly number[])[], viewport: LabelViewport, margin?: number): PathPoint[][];
/** Equivalent text orientation in (−π/2, π/2] radians. */
export function readableAngle(angle: number): number;
export interface LabelSegmentOptions {
  /** Size of the text in pixels, with any space wanted around it. */
  width: number; height: number;
  /** Most pixels that the street may leave the middle line of the text. Default half the height. */
  bend?: number;
  /** Steepest text in radians, 0..π/2. Default π/2. */
  slope?: number;
  /** Prefer places near this point of the screen. Default the middle of each visible part. */
  focus?: readonly [number, number];
  /** Favours the previous position if it still fits. */
  previous?: { at: number };
  /** Most places to return. Default 6. */
  limit?: number;
}
/** Ranks readable positions best first, at least half a label width apart. */
export function labelSegments(runs: readonly (readonly PathPoint[])[], options: LabelSegmentOptions): LabelSegment[];
/** The best place of `labelSegments`, or undefined when the text fits nowhere. */
export function labelSegment(runs: readonly (readonly PathPoint[])[], options: Omit<LabelSegmentOptions, 'limit'>): LabelSegment | undefined;
/** Compares rotated boxes with a pixel gap. Touching edges alone do not overlap. */
export function labelsOverlap(a: LabelBox, b: LabelBox, gap?: number): boolean;
/** Takes the first free position by descending priority. Ties favour previous labels, then input order. */
export function layoutLabels(labels: readonly Label[], options?: {
  /** Keep labels wholly on this screen. */
  viewport?: LabelViewport;
  /** Pixels between labels. Default 2. */
  gap?: number;
  /** Boxes to keep free, such as controls. */
  blocked?: readonly LabelBox[];
  /** Ids shown in the last frame. They go first among labels of equal priority. */
  previous?: Iterable<string>;
}): PlacedLabel[];
