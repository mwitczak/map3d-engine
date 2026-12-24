import type { Actor, CardStyle, Environment, Frame, Mesh, Model, Part, Point, RenderEffects, Seasonal, Signals, Tile } from '@map3d/engine';

type Ground = [number, number];
/** Reads a value, such as a height, at a place on the ground. */
export type Field = (x: number, y: number) => number;

/** Seeded numbers in [0,1). The same seed always gives the same row. */
export function random(seed: number): () => number;
/** Smooth value noise around zero, about -1 to 1. */
export function noise(seed: number): (x: number, y: number, octaves?: number) => number;
export function clamp(value: number, low?: number, high?: number): number;
export function mix(a: number, b: number, t: number): number;
/** Smooth step from 0 at `low` to 1 at `high`. */
export function step(low: number, high: number, value: number): number;
/** Distance from a point to a segment on the ground. */
export function toSegment(x: number, y: number, a: Ground, b: Ground): number;
/** Whether a point lies in a closed ring, by the even-odd rule. */
export function inside(ring: Ground[], x: number, y: number): boolean;
/** Cut a convex polygon along field zero. Returns the parts above and below it. */
export function cut<P extends number[]>(polygon: P[], field: (point: P) => number): [P[], P[]];
/** Local X and Y turned by yaw and moved to a place in the world. */
export function frame(at: Point, yaw: number): (x: number, y: number, z: number) => Point;
/** One solid or card of a model, with the usual values filled in. */
export function part(shape: Part['shape'], material: string, center: Point, size: Point, extra?: Partial<Part>): Part;
/** Collects triangles by material and turns them into engine meshes. */
export class Shapes {
  polygon(material: string, points: number[][]): void;
  /** Turns a flat polygon so that its front looks away from a point behind it. */
  facing(material: string, points: Point[], behind: Point): void;
  box(material: string, frame: (x: number, y: number, z: number) => Point, center: Point, size: Point): void;
  meshes(name: string): Mesh[];
}

/** An upright box on the ground: `[minX, minY, maxX, maxY]`. */
export type Bounds = [number, number, number, number];
/** A turned box on the ground. `size` runs along its own X and Y. */
export interface TurnedBox {
  at: Ground;
  size: [number, number];
  yaw: number;
}
/** Smallest upright box around points. */
export function bounds(points: Iterable<readonly number[]>): Bounds;
/** Distance from a point to a line of several points, `Infinity` without points. */
export function toLine(x: number, y: number, line: Ground[]): number;
/** Whether a point lies in an area of rings: the outline first, then its holes. */
export function insideArea(rings: Ground[][], x: number, y: number): boolean;
/** Box around a ring, turned along the longest edge of the ring. */
export function orientedBox(ring: Ground[]): TurnedBox;
/** The four corners of a turned box, counterclockwise. */
export function boxRing(box: TurnedBox): Ground[];
/** Finds items by their upright boxes, through a grid of square cells. */
export class SpatialIndex<T> {
  /** Cell size in metres, near the size of a usual item. Default 16. */
  constructor(cell?: number);
  readonly cell: number;
  readonly size: number;
  add(item: T, box: Bounds): void;
  /** Items whose boxes touch the given one, in the order in which they were added. */
  query(box: Bounds): T[];
  /** Items whose boxes touch a square of `reach` metres around a point. Default 0. */
  near(x: number, y: number, reach?: number): T[];
}
/** Places that are taken, such as roads, water, buildings and trunks. More can be added at any time. */
export class Obstacles {
  /** Cell size of the index in metres. Default 16. */
  constructor(cell?: number);
  circle(at: Ground, radius: number): this;
  /** A line of the given full width, with round ends. Default 0. */
  line(points: Ground[], width?: number): this;
  /** An area of rings: the outline first, then its holes. */
  area(rings: Ground[][]): this;
  /** Distance to the nearest obstacle: 0 in one, and `Infinity` if none is within `reach` metres. */
  distance(x: number, y: number, reach?: number): number;
  /** Whether a circle of `radius` metres touches no obstacle. Default 0. */
  free(x: number, y: number, radius?: number): boolean;
}

export type TypedArray = Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array
  | Float32Array | Float64Array | BigInt64Array | BigUint64Array;
/** Base64 text of the bytes of a typed array, a `DataView` or an `ArrayBuffer`. */
export function toBase64(data: ArrayBufferView | ArrayBuffer): string;
/** Typed array of Base64 text, `Uint8Array` by default. Numbers keep the byte order of the machine, which is little-endian on all common ones. */
export function fromBase64(text: string): Uint8Array;
export function fromBase64<T extends TypedArray>(text: string, Type: new (buffer: ArrayBuffer) => T): T;

/** One value per season. */
export function year<T>(spring: T, summer: T, autumn: T, winter: T): Seasonal<T>;
/** Card style of a tree that takes on the `turned` colours in autumn and is bare in winter. */
export function deciduous(turned: Point[], options?: { turning?: number; shed?: number; spring?: Point; twigs?: Point }): CardStyle;
/** Card style that keeps its needles and only looks colder in winter. */
export function evergreen(winter?: Point): CardStyle;
/** Card style of upright blades that dry to `straw` and stay so until the new ones grow. */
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
  /** Large branches. Default 4. */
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
  /** Round like a pine instead of pointed like a spruce. */
  round?: boolean;
}): Model;
/** Undergrowth without a trunk, about 4 m wide and 3 m high. */
export function shrub(seed: number, leaves: string): Model;
/** Several distant trees in one model, within `spread` metres. `light` leaves out a third of the cards. */
export function grove(seed: number, options: { leaves: string; count: number; spread: number; height?: number; light?: boolean }): Model;
/** Crossed upright cards for reeds, tall grass or crops. Sizes in metres. */
export function clump(material: string, wide: number, tall: number, count?: number): Model;
export interface Thinning {
  /** Keep every nth card. */
  every: number;
  /** Enlarge the cards that stay by this factor. */
  grow: number;
  /** Keep a solid trunk instead of two crossed cards. */
  trunk?: boolean;
}
/** The same plant with fewer and larger cards, for the distance. */
export function lighter(model: Model, options: Thinning): Model;
/** Add stand-ins to plants. Each step is used from its distance in metres. They are named `id/1`, `id/2` and so on. */
export function withDistance(plants: Record<string, Model>, steps: (Thinning & { from: number })[]): Record<string, Model>;

/** One kind of plant in a mix. */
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
/** A plant with the fields of an engine instance, apart from its ID. */
export interface Plant {
  model: string;
  at: Point;
  yaw: number;
  scale: Point;
  /** In [0,1). */
  variation: number;
}
export interface Planting {
  /** The mix of plants, or the mix at a place. */
  kinds: PlantKind[] | ((x: number, y: number) => PlantKind[]);
  /** Share of the places that get a plant, 0..1. Default 1. */
  density?: number | Field;
  /** Whether a plant may stand at a place, with `room` metres around it. */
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
/**
 * Plants over an area, a box or the part of an area in a box. Boxes side by side
 * give the same plants as one large box. `free` and the fields may therefore be
 * asked about places up to `apart` metres and one cell outside the box.
 */
export function scatter(options: Planting & {
  /** Rings of the area: the outline first, then its holes. */
  area?: Ground[][];
  /** Its high sides belong to the next box. */
  box?: Bounds;
  /** Cell size of the grid in metres. A cell has one plant at most. */
  spacing: number;
  /** Share of its cell over which a plant can move, 0..1. Default 0.8. */
  jitter?: number;
  /** Least distance between two plants. Of plants that are too close, some are left out. Default 0. */
  apart?: number;
}): Plant[];
/** Plants in rows along a line, at equal distances measured on the line. */
export function alley(options: Planting & {
  line: Ground[];
  /** Distance between the plants of a row in metres. */
  spacing: number;
  /** Full width of what the rows stand beside. Default 0. */
  width?: number;
  /** Metres from the edge to a row. Default 0. */
  offset?: number;
  /** Further metres outwards over which plants vary. Default 0. */
  spread?: number;
  /** Seen along the line. Default `both`. */
  sides?: 'left' | 'right' | 'both';
  /** Share of the spacing over which a plant can move along the line, 0..1. Default 0. */
  jitter?: number;
}): Plant[];

/** A gabled building with its ridge along local X. Leave out a material to leave out what it is for. */
export function house(out: Shapes, place: (x: number, y: number, z: number) => Point, options: {
  /** Length, depth and wall height in metres. */
  w: number; d: number; tall: number;
  /** Rise of the roof per metre. */
  pitch: number;
  wall: string; roof: string; trim?: string; plinth?: string; window?: string; chimney?: string; canopy?: boolean | string;
}): void;

/** A grid of values that is read between its points. `values` run along X first, from `-half`. */
export function field(grid: { half: Ground; cell: number; columns: number; rows: number; values: ArrayLike<number> }): Field;
/** Ground that is straight between the points of a square grid, so that cells of different sizes meet without gaps. No cell may be larger than `size` or cross a grid line. */
export function levelled(height: Field, size: number): Field;
/** Distance to the nearest shore in metres, positive on land and cut off at `reach`. Water lies in a ring of `lake` and in no ring of `land`. */
export function shoreField(options: { land: Ground[][]; lake: Ground[][]; half: Ground; cell: number; reach: number }): Field;
/** Splits shapes and plants over square tiles, so that the engine can skip what is out of view. */
export class Tiles {
  constructor(size: number);
  at(x: number, y: number): Shapes;
  plant(model: string, at: Point, yaw: number, scale: Point, variation?: number): void;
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
/** Flatten vertices within `diagonal` of lakes and smoothstep back to terrain height `z` over `blend` metres. */
export function bankHeight(banks: LakeBank[], x: number, y: number, z: number, diagonal: number, blend: number): number;
/** Wrap a terrain `height` field so standing-water lakes are flat and shores blend smoothly. */
export function flattenLakes(height: Field, lakes: Lake[], options?: { cell?: number; diagonal?: number; blend?: number }): Field;
/** Separate triangles whose slope is at least `minGrade` into `<mesh.id>/rock`. */
export function slopeMeshes(mesh: Mesh, rock: string, minGrade?: number): Mesh[];
/** Traverse `[minX, maxX) × [minY, maxY)` in cells of `step`, subdividing while `split` returns true. */
export function refine(area: { minX: number; minY: number; maxX: number; maxY: number; step: number }, split: (x: number, y: number, size: number) => boolean, emit: (x: number, y: number, size: number) => void): void;
/** Cut a convex polygon across ordered `[material, field, map?]` layers and return the uncovered remainder. */
export function cutLayers<P extends number[]>(out: Shapes, polygon: P[], layers: [material: string, field: (point: P) => number, map?: (point: P) => number[]][]): P[];

/** Tilt of the sun over the equator in radians on a day of the year, 1 to 365. */
export function declination(day: number): number;
/** Azimuth and elevation of the sun in radians at an hour of local solar time. */
export function sunAt(options: { latitude: number; tilt: number; hour: number }): { azimuth: number; elevation: number };
/** Days since J2000.0 for a UTC timestamp in milliseconds, ISO string, or Date. */
export function ephemerisDays(time: number | string | Date): number;
/** Low-order solar ephemeris returning `azimuth` and `elevation` in radians for UTC time and radian coordinates. */
export function sunPosition(options: { latitude: number; longitude?: number; time: number | string | Date }): { azimuth: number; elevation: number };
/** Lunar sky angles and brightness, either from an opposite-sun shorthand or full ephemeris in radians. */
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
/** Light, weather and atmosphere settings for a season, hour and weather preset. */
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
/** Build a complete engine `Frame` from camera, environment or `Conditions`, actors and effects. */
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
  high?: boolean;
  now?: Conditions;
  environment?: Environment;
  actors?: Actor[];
  signals?: Record<string, Signals>;
  tilts?: Record<string, [number, number]>;
  effects?: RenderEffects;
}): Frame;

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
