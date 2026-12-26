import type { Actor, Camera, CardStyle, Environment, Medium, PhysicalEnvironment, PhysicalEffects, Frame, LocalLight, Mesh, Model, Part, Point, RenderEffects, Seasonal, Signals, Tile } from '@map3d/engine';

type Ground = [number, number];
/** Reads a value, such as a height, at a place on the ground. */
export type Field = (x: number, y: number) => number;

/** Seeded numbers in [0,1). The same seed always gives the same row. */
export function random(seed: number): () => number;
/** A value moved into [0, length). The default length is one turn in radians. */
export function wrap(value: number, length?: number): number;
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
  /** Points may fade into a second material, with a weight from 0 to 1 for each of them. */
  polygon(material: string, points: number[][], blend?: [material: string, weights: number[]]): void;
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
  /** Round like a pine instead of pointed like a spruce. */
  round?: boolean;
}): Model;
/** Undergrowth without a trunk, about 4 m wide and 3 m high. */
export function shrub(seed: number, leaves: string): Model;
/** Several distant trees in one model, within `spread` metres. `light` leaves out a third of the cards. */
export function grove(seed: number, options: { leaves: string; count: number; spread: number; height?: number; light?: boolean }): Model;
/** Crossed upright cards for reeds, tall grass or crops. Sizes in metres. */
export function clump(material: string, wide: number, tall: number, count?: number): Model;
/** Sizes in metres. `reach` is how far from the camera the plant stands, 1 to 255, 35 by default. */
export interface Herb {
  tall?: number;
  wide?: number;
  reach?: number;
}
/**
 * A round patch of grass for the ground near the camera. Give it the material of the ground with the finish `grass`,
 * so that it grows out of it in the same colour.
 */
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
/** A clump of uncut grass. `ears` is the material of the ears that stand above it. */
export function tallGrass(seed: number, material: string, options?: Herb & { ears?: string; stems?: number; blades?: number }): Model;
/**
 * A patch of an uncut meadow, about 2.7 m wide. `material` is that of the ground. The others colour dry stalks with their ears, herbs,
 * flat flower heads and upright seed spikes, of which there are as many as you say. All are blades, so they need no other model for the distance.
 */
export function meadow(seed: number, material: string, options?: {
  straw?: string; leaves?: string; flowers?: string; seeds?: string;
  /** Default 1.35. */
  radius?: number;
  /** Height of the stalks. Default 0.7. */
  tall?: number;
  /** Defaults: 120 blades, 24 stalks, 5 herbs, no heads and no spikes. */
  blades?: number; stalks?: number; herbs?: number; heads?: number; spikes?: number;
  reach?: number;
}): Model;
/** Broad leaves around a few stalks, as they grow by the roadside. */
export function weeds(seed: number, material: string, options?: Herb & { stalks?: number; leaves?: number }): Model;
export function fern(seed: number, material: string, options?: Herb & { fronds?: number; leaflets?: number }): Model;
/** A low tangle of leaves for the foot of trees and hedges. */
export function bramble(seed: number, material: string, options?: Herb & { leaves?: number }): Model;
/** The `tilt` of an instance with this yaw that lies on the slope of `ground`, measured `step` metres to each side. Default 0.5. */
export function leaning(ground: Field, x: number, y: number, yaw: number, step?: number): [number, number];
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
/** Flatten vertices within `diagonal` of lakes and smoothstep back to terrain height `z` over `blend` metres. */
export function bankHeight(banks: LakeBank[], x: number, y: number, z: number, diagonal: number, blend: number): number;
/** Wrap a terrain `height` field so standing-water lakes are flat and shores blend smoothly. */
export function flattenLakes(height: Field, lakes: Lake[], options?: { cell?: number; diagonal?: number; blend?: number }): Field;
/** Separate triangles whose slope is at least `minGrade` into `<mesh.id>/rock`. */
export function slopeMeshes(mesh: Mesh, rock: string, minGrade?: number): Mesh[];
/**
 * Lay one cell of ground whose material `kindAt(x, y)` names. It takes the kind at its middle and fades towards
 * corners of another kind, the one at most corners if there are several, so a small step stays where three
 * kinds meet. Kinds in `solid`, such as water, keep a sharp edge.
 */
export function layCell(out: Shapes, points: number[][], kindAt: (x: number, y: number) => string, solid?: string[]): void;
/** Traverse `[minX, maxX) × [minY, maxY)` in cells of `step`, subdividing while `split` returns true. */
export function refine(area: { minX: number; minY: number; maxX: number; maxY: number; step: number }, split: (x: number, y: number, size: number) => boolean, emit: (x: number, y: number, size: number) => void): void;
/**
 * Cut a convex polygon across ordered `[material, field, map?, edge?]` layers and return the uncovered remainder.
 * `edge` is `[material, width]`: where the field falls from `width` to zero, the layer fades into that material.
 */
export function cutLayers<P extends number[]>(out: Shapes, polygon: P[], layers: [material: string, field: (point: P) => number, map?: (point: P) => number[], edge?: [material: string, width: number]][]): P[];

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
  actors?: Actor[];
  signals?: Record<string, Signals>;
  tilts?: Record<string, [number, number]>;
} & ({ environment?: Environment; effects?: RenderEffects } |
  { environment: PhysicalEnvironment; effects?: PhysicalEffects })): Frame;
/** Keep sun, moon, seasons and retained water. Replace all legacy weather. */
export function physicalEnvironment(environment: Environment | Omit<PhysicalEnvironment, 'medium'>, medium: Medium): PhysicalEnvironment;
/** From-bearing clockwise from north, in radians. Returns velocity in m/s. */
export function windVelocity(speedMps: number, fromRadians: number): [number, number];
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
/** A model from parts and nested lists of parts. */
export function model(parts: Parts, options?: { distant?: Model['distant'] }): Model;
/** The same parts moved by local metres. Rings of repeated parts are written out when they leave the axis. */
export function moved(parts: readonly Part[], offset: Point): Part[];
/** A round part that lies across the model, along X, such as a wheel. */
export function axle(material: string, center: Point, diameter: number, width: number, extra?: Partial<Part>): Part;
/** A round part that lies along the model, along Y, such as a boiler. `size` is width, length and height. */
export function barrel(material: string, center: Point, size: Point, extra?: Partial<Part>): Part;
/** A bird with spread wings that flies along `+Y`. Scale the actor in Z to flap them. */
export function bird(options: { body: string; wing?: string; tip?: string; span?: number; length?: number }): Model;
/** A slim mast grounded at `z = 0`, with optional `arms` of `arm` metres along `+X` and a lamp on top. */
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
/** Materials of lamps. Leave one out to leave out its lamps. Emitters with the trigger of the same name light them. */
export interface VehicleLamps { headlight?: string; taillight?: string; left?: string; right?: string }
/** Vehicles head along `+Y` and stand on `z = 0`. Only `body` takes the tint of an actor. */
export interface RoadVehicle extends VehicleSize, VehicleLamps { body: string; glass: string; tyre: string; trim?: string }
/** A passenger car. */
export function car(options: RoadVehicle & { style?: 'hatchback' | 'sedan' | 'estate' | 'suv' }): Model;
/** A delivery van. With `windows` it carries people instead of goods. */
export function van(options: RoadVehicle & { windows?: boolean }): Model;
/** A city bus. `side` is where its doors are, 1 on the right and -1 on the left. */
export function bus(options: RoadVehicle & { roof?: string; door?: string; sign?: string; accent?: string; side?: 1 | -1 }): Model;
export interface RailVehicle extends VehicleSize {
  body: string; glass: string; frame: string; roof?: string; accent?: string; headlight?: string; taillight?: string;
  /** Height of the contact wire. Adds a pantograph when it is above the roof. */
  wire?: number;
}
export interface TramStyle extends RailVehicle { door?: string; sign?: string; side?: 1 | -1 }
/** One section of a tram. `ends` says where it has a cab. White lamps are in front and red ones at the rear. */
export function tram(options: TramStyle & { ends?: 'both' | 'front' | 'rear' | 'none' }): Model;
/** The sections of a tram from the front to the rear, each with the size in `options`. Place them with `convoy`. */
export function tramSections(count: number, options: TramStyle): Model[];
/** An electric locomotive, or a diesel one without a `wire` height. */
export function locomotive(options: RailVehicle): Model;
/** A railway wagon for passengers or goods. */
export function wagon(options: VehicleSize & {
  body: string; frame: string; roof?: string; accent?: string; taillight?: string;
  /** Material of a tank or of what lies on a flat wagon. */
  load?: string;
} & ({ style?: 'passenger'; glass: string } | { style: 'box' | 'flat' | 'tank'; glass?: string })): Model;
/** A boat that heads along `+Y` and floats with its waterline at `z = 0`. `height` is the freeboard. */
export function boat(options: VehicleSize & {
  style?: 'sailboat' | 'motorboat' | 'rowboat' | 'kayak';
  hull: string; deck?: string; trim?: string; sail?: string; glass?: string;
  /** Seats someone in the boat. */
  clothes?: string; skin?: string;
  /** Adds a light at the highest point. */
  lamp?: string;
}): Model;
/** A bar with a lens on each side for the roof of a vehicle, as an actor of its own. Switch it with `strobeSignals`. */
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
  /** Whether the way leads back to the start. */
  reversed: boolean;
}
export interface Polyline {
  readonly points: Point[];
  readonly length: number;
  readonly closed: boolean;
  /**
   * The place at a distance in metres. `base` is the distance between two axles
   * that both stand on the line, which turns a long vehicle smoothly through
   * corners. The default mode is `loop` for a closed line and `clamp` for others.
   */
  at(distance: number, options?: { mode?: TravelMode; base?: number }): LinePlace;
  /** The same for a share of the length, 0..1. */
  share(u: number, options?: { mode?: TravelMode; base?: number }): LinePlace;
}
/** A line that is read by the metres along it. Doubled points are left out. */
export function polyline(points: readonly (Ground | Point)[], options?: { closed?: boolean }): Polyline;
/** Evenly spaced places on a line that all move at `speed` metres per second. */
export function fleet(line: Polyline, time: number, options: {
  count: number; speed: number;
  /** Metres that the first one is ahead at time zero. */
  phase?: number;
  mode?: 'loop' | 'pingpong'; base?: number;
}): LinePlace[];
/**
 * Places of coupled vehicles from the first to the last. `distance` is how far
 * the set has moved since its tail stood at the start of the line. With
 * `pingpong` the set never turns round and `reversed` tells which end leads.
 */
export function convoy(line: Polyline, distance: number, vehicles: readonly (number | { length: number; base?: number })[], options?: {
  /** Metres between two vehicles. Default 0.4. */
  gap?: number;
  mode?: TravelMode;
}): LinePlace[];
/** The pose of an actor. `tilt` is its entry in the tilts of a frame and replaces `pitch`. */
export interface ActorPose { at: Point; yaw?: number; pitch?: number; tilt?: [number, number]; scale?: Point }
/** A direction in the frame of an actor, turned into the world as the engine turns the actor. */
export function aim(pose: Omit<ActorPose, 'at' | 'scale'>, direction: Point): Point;
/** A place on an actor in local metres, such as its roof, as a place in the world. */
export function attach(pose: ActorPose, offset: Point): Point;
/** How a floating thing moves on the waves. `lift` is in metres, and `tilt` goes into the tilts of a frame. */
export function sway(time: number, options?: {
  lift?: number; pitch?: number; roll?: number;
  /** Steady lean to one side in radians, such as from the wind. */
  heel?: number;
  /** Seconds per wave. */
  period?: number; phase?: number;
}): { lift: number; tilt: [number, number] };
/** Actors for birds that circle a place in a wedge and beat their wings. */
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
  /** Seconds in which a flash fades in and out. Default 0. */
  ramp?: number;
  /** For every channel its flashes as `[start, end]` in seconds. */
  channels: [start: number, end: number][][];
}
export type StrobeName = 'double' | 'triple' | 'warning' | 'work' | 'crossing' | 'beacon';
/** Two and three quick flashes per side, two lamps in turn, a swelling lamp, a level crossing and a slow beacon. */
export const STROBES: Record<StrobeName, StrobePattern>;
export interface StrobeTiming {
  /** Seconds that the pattern is ahead. */
  phase?: number;
  /** Speed of the pattern. Default 1. */
  rate?: number;
}
/** Brightness of one channel at a time in seconds, 0 to 1. A channel past the last one starts over. */
export function strobe(pattern: StrobeName | StrobePattern, time: number, options?: StrobeTiming & { channel?: number }): number;
/** Lights for the `lights` of a frame, with the dark ones left out. The lamps are local to `pose` when there is one. */
export function strobeLights(
  pattern: StrobeName | StrobePattern, time: number, lamps: readonly (LocalLight & { channel?: number })[], options?: StrobeTiming & { pose?: ActorPose },
): LocalLight[];
/** Signals that switch the two lenses of a `lightbar` actor with channels 0 and 1. */
export function strobeSignals(pattern: StrobeName | StrobePattern, time: number, options?: StrobeTiming): Signals;
/** Headings of evenly spread beams that turn once in `period` seconds. */
export function sweep(time: number, options?: { period?: number; beams?: number; phase?: number }): number[];
/** Turning spot lights for the `lights` of a frame. `dip` is how far the beams point down in radians. */
export function sweepLights(time: number, options: {
  at: Point; radiance: Point; reach: number; dip?: number; period?: number; beams?: number; phase?: number;
}): LocalLight[];

/** Size of a full 35 mm film frame in millimetres. */
export const FILM: Readonly<{ width: number; height: number }>;
/** Angle of view in radians across `size` millimetres of film. The default 24 gives the vertical angle, 36 the horizontal one. */
export function focalToFov(focal: number, size?: number): number;
/** Focal length in millimetres that sees an angle across `size` millimetres of film. Default 24. */
export function fovToFocal(fov: number, size?: number): number;
/** Horizontal angle of view for a vertical one. `aspect` is width divided by height. */
export function horizontalFov(fovY: number, aspect: number): number;
/** Vertical angle of view for a horizontal one. `aspect` is width divided by height. */
export function verticalFov(fovX: number, aspect: number): number;
/** Angle of view after enlarging the image `zoom` times from the same place. */
export function zoomFov(fov: number, zoom: number): number;
/** Distance at which `height` metres fill the image. Use it to keep a subject's size when the lens changes. */
export function framingDistance(fovY: number, height: number): number;
export interface ZoomStop {
  /** Metres from the target, > 0. */
  distance: number;
  pitch: number;
  fovY: number;
}
/** One zoom control for distance, pitch and lens together, from `close` at 0 to `wide` at 1. */
export function zoomRange(close: ZoomStop, wide: ZoomStop, t: number): ZoomStop;

/** The parts of a camera that place it. Spread it into `stageFrame` or pass it to `cameraFrom`. */
export interface Pose {
  eye: Point;
  target: Point;
  /** Default +Z. */
  up?: Point;
}
/** The parts of a camera that projection needs. An engine `Camera` fits. */
export interface View extends Pose {
  fovY: number;
  near?: number;
  far?: number;
}
/** Size of the image in the same pixels as the points in it. */
export interface Viewport { width: number; height: number }
export interface Ray {
  origin: Point;
  /** Unit length. */
  direction: Point;
}
/** Unit vectors of a camera, matching the image that the engine draws. Throws a RangeError for a view without a direction. */
export function cameraAxes(pose: Pose): { forward: Point; right: Point; up: Point };
/** Ray through a point of the image, in pixels from its top left corner. */
export function screenRay(camera: View, viewport: Viewport, at: [number, number]): Ray;
/** Where a ray meets a plane, or undefined if it runs along the plane or away from it. Default plane: `z = 0`. */
export function rayPlane(ray: Ray, point?: Point, normal?: Point): Point | undefined;
/** Place on level ground at `height` under a point of the image, or undefined above the horizon. */
export function screenToGround(camera: View, viewport: Viewport, at: [number, number], height?: number): Point | undefined;
/** Place of a world point in the image, or undefined if it is not in front of the eye. `depth` is metres along the view. */
export function worldToScreen(camera: View, viewport: Viewport, point: Point): { x: number; y: number; depth: number; visible: boolean } | undefined;

/** The same angle in [-π, π). */
export function wrapAngle(angle: number): number;
export function mixPoint<P extends number[]>(a: P, b: P, t: number): P;
/** Blend of two angles along the shorter way round. */
export function mixAngle(a: number, b: number, t: number): number;
/** Slow start and end for `t` from 0 to 1, with no jump in speed or acceleration. */
export function ease(t: number): number;
/** Move a value toward a goal. `rate` is per second and `dt` in seconds. Two short steps equal one long step. */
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
  /** Default: the distance to the target. */
  focus?: number;
  /** Default 0. */
  blur?: number;
}
/** Complete engine camera from a pose and lens. */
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
/** Orbit that gives an existing pose. */
export function orbitFrom(pose: Pose): Orbit;
/** Keep an orbit within its limits. */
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
 * Advance a damped chase by `dt` seconds. Pass the returned state to the next
 * call, and undefined to start or after a jump. The rates are per second:
 * `follow` for the place, default 10, and `turn` for the heading, default 5.
 * At a constant speed the camera trails by the speed divided by `follow`.
 */
export function chaseStep(state: ChaseState | undefined, subject: Subject, dt: number, options?: ChaseOffsets & { follow?: number; turn?: number }): ChaseState;
/**
 * Raise the eye to at least `clearance` metres above the ground, default 1.5.
 * `radius` also checks eight places around the eye. Places without a finite
 * height are ignored.
 */
export function clearTerrain<P extends Pose>(pose: P, height: (x: number, y: number) => number | undefined, options?: { clearance?: number; radius?: number }): P;

export interface OrbitControls {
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
  /** Vertical angle of view, so that the ground follows the pointer. Default 0.75. */
  fovY?: number;
}
/** Drive an orbit with a pointer, wheel or two fingers. Returns a function that removes every listener. */
export function attachOrbit(element: HTMLElement, controls: OrbitControls): () => void;

/** Size of the screen in the pixels that all label functions use. X runs right and Y runs down from the top left. */
export interface LabelViewport { width: number; height: number }
export interface ScreenPoint {
  x: number; y: number;
  /** 0 at the near plane to 1 at the far plane. */
  depth: number;
  /** Clip-space divisor. For a perspective camera this is the distance along the view direction. */
  w: number;
}
/** A point of a projected line. `at` is its place on the input: 2.25 is a quarter of the way from point 2 to 3. */
export interface PathPoint extends ScreenPoint { at: number }
export interface LabelPlace {
  x: number; y: number;
  /** Clockwise on the screen in radians, as in a CSS `rotate`. Default 0. */
  angle?: number;
}
export interface LabelBox extends LabelPlace { width: number; height: number }
export interface LabelSegment extends LabelBox {
  /** Above -90 and up to 90 degrees, in radians. */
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
/** The matrix that the engine draws a camera with: 16 numbers, column by column, with depth from 0 to 1. */
export function viewProjection(camera: Pick<Camera, 'eye' | 'target' | 'fovY' | 'near' | 'far'> & { up?: Point }, aspect: number): number[];
/** Where a point lies on the screen. Undefined when it is outside the near or far plane or more than `margin` pixels off the screen. Default margin 0. */
export function projectPoint(matrix: ArrayLike<number>, point: readonly number[], viewport: LabelViewport, margin?: number): ScreenPoint | undefined;
/** The visible parts of a line in the world, cut at the sides of the view and up to `margin` pixels outside the screen. */
export function projectPath(matrix: ArrayLike<number>, points: readonly (readonly number[])[], viewport: LabelViewport, margin?: number): PathPoint[][];
/** The same slope, turned by half a circle where text would be upside down: above -90 and up to 90 degrees, in radians. */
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
  /** Place of the last frame. The label stays there in the world until another place is clearly better. */
  previous?: { at: number };
  /** Most places to return. Default 6. */
  limit?: number;
}
/** Places along a projected street where a text can be read, best first and at least half a `width` apart. */
export function labelSegments(runs: readonly (readonly PathPoint[])[], options: LabelSegmentOptions): LabelSegment[];
/** The best place of `labelSegments`, or undefined when the text fits nowhere. */
export function labelSegment(runs: readonly (readonly PathPoint[])[], options: Omit<LabelSegmentOptions, 'limit'>): LabelSegment | undefined;
/** Whether two turned boxes come closer than `gap` pixels. Boxes that only touch do not overlap. */
export function labelsOverlap(a: LabelBox, b: LabelBox, gap?: number): boolean;
/**
 * Chooses labels that do not overlap, by priority and then in input order. Each
 * takes the first of its `places` that is free, or is left out.
 */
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
