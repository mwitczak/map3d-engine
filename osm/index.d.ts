/** A place in scene metres, X east and Y north. */
export type Place = [x: number, y: number];
/** WGS 84 in degrees. */
export interface LatLon {
  lat: number;
  lon: number;
}
/** Southwest corner followed by northeast corner. */
export type Bounds = [Place, Place];
/** Height in metres or NaN if unknown. */
export type Height = (x: number, y: number) => number;

/** Latitude first. Local transverse Mercator gives metres east and north with true north at the origin. */
export function latLonToMeters(lat: number, lon: number, origin: LatLon): Place;
export function metersToLatLon(x: number, y: number, origin: LatLon): LatLon;
/** Longitude first. Returns easting and northing in the Polish national grid (EPSG:2180). */
export function lonLatToEpsg2180(lon: number, lat: number): [easting: number, northing: number];
export function epsg2180ToLonLat(easting: number, northing: number): [lon: number, lat: number];
export const wgs84ToEpsg2180: typeof lonLatToEpsg2180;
export const toGrid: typeof lonLatToEpsg2180;
export const epsg2180ToWgs84: typeof epsg2180ToLonLat;

export interface Projection {
  system: 'local' | 'epsg2180';
  /** WGS 84 point at scene zero. */
  origin: LatLon;
  /** Easting and northing of the origin. Only with the system `epsg2180`. */
  gridOrigin?: [easting: number, northing: number];
  toMeters(point: LatLon): Place;
  toLatLon(place: Place): LatLon;
}

/** Defaults to local transverse Mercator. EPSG:2180 preserves grid axes and subtracts `gridOrigin`. */
export function createProjection(options: LatLon & { system?: 'local' | 'epsg2180' }): Projection;

/** Ground or surface heights on a regular grid. */
export interface HeightGrid {
  columns: number;
  rows: number;
  /** Side of a cell, in the units of the grid. */
  cell: number;
  /** Outer edges of the western column and of the southern row. */
  west: number;
  south: number;
  /** Cell-centre heights run east in rows from the northwest. NaN marks missing data. */
  values: Float32Array;
}

/**
 * Esri ASCII headers accept any order and case. Centre origins become edges.
 * Missing data defaults to −9999. Invalid input raises TypeError.
 */
export function parseAsciiGrid(input: string | ArrayBuffer | ArrayBufferView): HeightGrid;

/** Returns the containing cell's height or NaN outside the grid or for missing data. */
export function sampleNearest(grid: HeightGrid, x: number, y: number): number;
/**
 * Interpolates valid cell centres and holds edge values constant. Returns NaN wherever `sampleNearest` does.
 */
export function sampleBilinear(grid: HeightGrid, x: number, y: number): number;

/** Returns scene metres from the first grid with data at each position. */
export function createHeights(grids: HeightGrid | HeightGrid[], options?: {
  /** The projection of the scene. Needed unless the grids are in scene metres. */
  projection?: Projection;
  /**
   * Defaults to EPSG:2180 with a projection or local metres without one.
   * WGS 84 uses longitude for X. Specify the grid outside Poland.
   */
  crs?: 'epsg2180' | 'wgs84' | 'local';
  /** Default `bilinear`. */
  method?: 'bilinear' | 'nearest';
  /** Elevation subtracted from all samples, default 0. */
  level?: number;
}): Height;

export interface Ground {
  columns: number;
  rows: number;
  /** Cell corners in rows from the northwest. */
  points: [x: number, y: number, z: number][];
}

/** Fits whole cells to the bounds with a target cell size in metres. */
export function groundFromHeights(height: Height, bounds: Bounds, cell: number, options?: {
  /** Fallback height for missing data. Omit to raise RangeError on a missing sample. */
  missing?: number;
}): Ground;

export type Tags = Readonly<Record<string, string | undefined>>;

/** Returns the first listed measure in metres or undefined if invalid. */
export function parseMeasure(value: string | number | undefined): number | undefined;

/** Building passages and avalanche shelters count as ground unless tagged underground. */
export function structureOf(tags: Tags): {
  kind: 'ground' | 'bridge' | 'tunnel';
  /** Default 0, 1 for bridges and -1 for tunnels. */
  layer: number;
};

export type ParkingKind = 'parallel' | 'diagonal' | 'perpendicular';
export type DrivingSide = 'right' | 'left';
export type TurnArrow = 'straight' | 'left' | 'right' | 'straight-left' | 'straight-right' | 'merge-left' | 'merge-right';

/** Left and right follow the way direction. */
export interface StreetTags {
  /** Kerb-to-kerb metres from the width tag, then 3.2 m per lane, then the road class default. */
  width: number;
  walks?: { left?: number; right?: number };
  /** Only given for streets without a paved surface. */
  paved?: false;
  lanes?: { forward: number; backward: number };
  bikes?: { left?: number; right?: number };
  turns?: { forward?: (TurnArrow | null)[]; backward?: (TurnArrow | null)[] };
  parking?: { left?: ParkingKind; right?: ParkingKind };
  lit?: boolean;
  lamp?: 'major';
}

/** Handles linear highways including tracks and pedestrian streets. Ignores areas and unsupported classes. */
export function mapStreet(tags: Tags, options?: {
  /** Inferred roundabout walks and unsided cycle lanes. Default right. */
  drivingSide?: DrivingSide;
  /**
   * Default width is 2.2 m. Untagged urban streets get both sides
   * and roundabouts the outside. False disables inferred sidewalks.
   */
  sidewalk?: number | false;
}): StreetTags | undefined;

export interface PathTags {
  width: number;
  kind: 'path' | 'cycleway' | 'sidewalk' | 'steps';
  tread?: number;
  handrail?: false | 'left' | 'right' | 'both';
}

/** Handles footways, paths, bridleways, cycleways and steps. Excludes areas and crossings. */
export function mapPath(tags: Tags): PathTags | undefined;

export interface CrossingTags {
  /** Width and cycle designation apply only to ways. */
  width?: number;
  cycle?: true;
  /** Only given for crossings without paint. */
  marked?: false;
}

/** Accepts `highway=crossing` nodes and crossing ways tagged as footways or cycleways. */
export function mapCrossing(tags: Tags): CrossingTags | undefined;

export interface CalmingTags {
  kind: 'hump' | 'table' | 'cushion' | 'rumble';
}

export function mapCalming(tags: Tags): CalmingTags | undefined;

export interface TrackTags {
  /** Metres. Only given if tagged. */
  gauge?: number;
  /** Trams and light rail default to wired. Trains require electrification. */
  wire: boolean;
}

/** Reads `tram`, `light_rail`, `rail`, `subway`, `narrow_gauge`, `funicular` and `preserved`. */
export function mapTrack(tags: Tags): TrackTags | undefined;

export interface Roof {
  shape: 'flat' | 'gabled' | 'hipped' | 'pyramidal' | 'dome' | 'skillion' | 'pitched';
  /** True for an inferred pitched roof on a low building. */
  assumed?: true;
  height?: number;
  slope?: number;
  /** Radians clockwise from north. */
  direction?: number;
  orientation?: 'along' | 'across';
  /** Uses `roof:material` with a fallback from `roof:colour`. The city style ignores unknown materials. */
  material?: string;
}

export interface BuildingTags {
  /** Clearance below an elevated part in metres. */
  base?: number;
  /** Storeys above `base`. Defaults by building use when both levels and height are missing. */
  levels?: number;
  /** Metres from `base` to the top of the roof. */
  height?: number;
  /**
   * Recognises apartments, house, retail, office, hotel, church, university and civic. Other uses are omitted.
   */
  kind?: string;
  /** Only given for sheds, garages and the like. */
  windows?: false;
  /** Derived from facade material or colour tags. */
  facade?: string;
  /** An inferred flat roof leaves this field unset. */
  roof?: Roof;
}

/** Accepts buildings and parts. Skips ruins, construction sites and roofs without walls. */
export function mapBuilding(tags: Tags): BuildingTags | undefined;

/** Centimetres except for the median (decimetres). Source must identify the dataset and release. */
export interface BuildingRegister {
  source: string;
  medianDm?: number;
  wallHeightCm?: number;
  floors?: number;
  use?: string | number;
  era?: string | number;
  year?: number;
}
export interface RegisterColumns {
  deltas: readonly number[];
  h?: readonly number[];
  f?: readonly number[];
  u?: readonly number[];
  e?: readonly number[];
}
/** Zero denotes a missing observation in decoded way and relation columns. Unknown era codes are omitted. */
export function buildingRegister(blocks: readonly { source: string; way?: RegisterColumns; relation?: RegisterColumns }[],
  options: { source: string; eras?: Record<number, string> }): Record<string, BuildingRegister>;
interface Observation<T> { value: T; origin: 'mapped' | 'register' | 'estimated'; source?: string }
/** Independent, structurally compatible input for the SDK's buildingSite. */
export interface BuildingSourceEvidence {
  version: 1;
  key?: string; sourceKey?: string; parent?: string; part?: string; parentOutline?: { outer: Place[]; holes: Place[][] };
  baseCm?: number; footCm?: number; year?: Observation<number>;
  attributes: Record<string, string | number | boolean>;
  heightCm?: Observation<number>; wallHeightCm?: Observation<number>; roofMedianCm?: Observation<number>;
  minHeightCm?: Observation<number>; levels10?: Observation<number>; minLevel10?: Observation<number>; roofLevels10?: Observation<number>;
  wall: { color?: Observation<string>; material?: Observation<string> };
  roof: {
    form?: Observation<string>; heightCm?: Observation<number>; pitchDeg10?: Observation<number>;
    directionDeg10?: Observation<number>; orientation?: Observation<'along' | 'across'>;
    color?: Observation<string>; material?: Observation<string>;
  };
}
export function mapBuildingEvidence(tags: Tags, register?: BuildingRegister): BuildingSourceEvidence;

/** Returns a land cover key for `LandArea.kind`. Excludes underground and multi-storey car parks. */
export function areaKind(tags: Tags): string | undefined;
/** Reads `river`, `canal`, `stream`, `tidal_channel`, `drain` and `ditch`. */
export function mapWaterway(tags: Tags): { width: number } | undefined;

export interface BarrierTags {
  kind: 'fence' | 'hedge' | 'wall' | 'retaining_wall' | 'city_wall' | 'guard_rail';
  width?: number;
  height?: number;
}

/** Maps cable barriers, handrails, railings and Jersey barriers to the closest supported kind. */
export function mapBarrier(tags: Tags): BarrierTags | undefined;

export interface TreeTags {
  height?: number;
  /** Crown diameter in metres. */
  crown?: number;
  /** In lower case, such as `tilia`. */
  genus?: string;
  leaf?: 'broadleaved' | 'needleleaved';
}

/** Reads `tree` and `tree_row`. */
export function mapTree(tags: Tags): TreeTags | undefined;

interface Element {
  id: number;
  /** In evidence mode a clipped building needs its pre-clip polygons. */
  clipped?: boolean;
  wholePolygons?: LatLon[][][];
  tags?: Tags;
}
export interface OsmNode extends Element, LatLon {
  type: 'node';
}
/** Uses supplied geometry or resolves nodes from the same input. */
export interface OsmWay extends Element {
  type: 'way';
  nodes?: number[];
  /** As Overpass gives it with `out geom`. */
  geometry?: (LatLon | null)[];
  /** Each assembled polygon lists its outline before its holes. */
  polygons?: LatLon[][][];
}
export interface OsmRelation extends Element {
  type: 'relation';
  members?: { type: 'node' | 'way' | 'relation'; ref: number; role?: string; geometry?: (LatLon | null)[] }[];
  polygons?: LatLon[][][];
}
export type OsmElement = OsmNode | OsmWay | OsmRelation;

export interface Street extends StreetTags {
  key: string;
  line: Place[];
}
export interface Path extends PathTags {
  key: string;
  line: Place[];
}
export interface Track extends TrackTags {
  key: string;
  line: Place[];
}
/** Has `at` or `line`. */
export interface Crossing extends CrossingTags {
  at?: Place;
  line?: Place[];
}
export interface Calming extends CalmingTags {
  key: string;
  at: Place;
}
export interface Building extends BuildingTags {
  evidence?: BuildingSourceEvidence;
  key: string;
  part?: number;
  outer: Place[];
  holes?: Place[][];
  foot?: number;
}

export interface OsmCity {
  /** Omitted for right-hand traffic. */
  drivingSide?: DrivingSide;
  buildings: Building[];
  streets: Street[];
  paths: Path[];
  crossings: Crossing[];
  /** Islands of closed roundabouts, inside the carriageway. */
  roundabouts: { key: string; island: Place[] }[];
  calming: Calming[];
  /** Where streets on the ground or on bridges enter a tunnel. */
  tunnels: { key: string; at: Place; direction: Place; width: number }[];
  tracks: Track[];
  areas: { key: string; kind: string; outer: Place[]; holes?: Place[][] }[];
  waterways: { key: string; line: Place[]; width: number }[];
  barriers: (BarrierTags & { key: string; line: Place[] })[];
}

/** Connected ways on one layer form one bridge or tunnel. */
export interface Structure {
  key: string;
  layer: number;
  /** Input for `Streets` and `Tracks`, such as for `bridge`. */
  city: Pick<OsmCity, 'drivingSide' | 'streets' | 'paths' | 'crossings' | 'calming' | 'tracks'>;
  /** Places where a street or path goes on outside, for the option `joints` of `Streets`. */
  joints: string[];
}

/** A mapped tree, or one tree of a row. */
export interface Tree extends TreeTags {
  key: string;
  at: Place;
}

export interface OsmResult {
  city: OsmCity;
  bridges: Structure[];
  tunnels: Structure[];
  trees: Tree[];
}

/**
 * Keys combine n, w or r with the element ID and optional piece suffix.
 * Last duplicate wins. Gaps split lines and exclude incomplete areas.
 */
export function osmToCity(data: { elements: readonly OsmElement[] } | readonly OsmElement[], options: {
  projection: Projection;
  /** Default right. Also applies to bridges and tunnels. */
  drivingSide?: DrivingSide;
  /**
   * Key facts by `way/123` or `relation/123`.
   * Ground parts replace parents at `partCoverage` of net area, default 0.6 in (0, 1].
   */
  evidence?: boolean | { register?: Record<string, BuildingRegister>; partCoverage?: number };
  /** Leaves out what lies outside. What reaches in stays whole. */
  bounds?: Bounds;
  /** Scene ground height supplies building `base` and `foot`. */
  ground?: Height;
  /** As for `mapStreet`. */
  sidewalk?: number | false;
  /** Follows the sidewalk rules of `mapStreet`. */
  covers?: Readonly<Record<string, string | null>>;
  /** Metres between the trees of a row. Default 8. */
  treeSpacing?: number;
}): OsmResult;

/**
 * Decodes 256 × 256 Terrarium PNGs via DecompressionStream.
 * Heights run east from the northwest. Transparent pixels lack height.
 */
export function decodeTerrarium(blob: Blob): Promise<Float32Array>;
/** Bilinear metres above sea level. Keys are z/x/y. Missing samples throw. */
export function sampleTerrarium(tiles: ReadonlyMap<string, Float32Array>, zoom: number, place: LatLon): number;

/** Nodes in metres, starting in the south-west and advancing east first. */
export interface TerrainField {
  west: number;
  south: number;
  cell: number;
  columns: number;
  rows: number;
  /** Absolute height at the projection origin, subtracted from all nodes. */
  level: number;
  values: Float32Array;
}
/**
 * Defaults to bilinear sampling. Triangles match the mesh.
 * Heights clamp beyond the margin. A missing field gives flat ground.
 */
export function terrainHeight(field?: TerrainField | null, options?: { triangles?: boolean }): Height;
/** Reuse across windows. Templates require {z}, {x} and {y}. Omitting the template disables requests. */
export class TerrainSource {
  constructor(template?: string);
  /** Use windowBounds for the padded extent. A failed window returns null. */
  load(projection: Projection, bounds: Bounds, refresh?: boolean): Promise<TerrainField | null>;
  cancel(): void;
}

export const SIZE: 400;
export const MARGIN: 100;
export const DENSE: string;
export interface MapTile { id: string; bounds: Bounds }
export interface LiveProjection extends Projection { poleY?: number }
/** A shared local frame, including a polar fallback above 89.5 degrees. */
export function projectionAt(origin: LatLon, project?: typeof createProjection): LiveProjection;
export function tileAt(point: Place | [number, number, number]): MapTile;
/** One to four tiles, nearest first. */
export function tilesAround(target: Place | [number, number, number], distance: number): (MapTile & { distance: number })[];
export function padded(bounds: Bounds, margin?: number): Bounds;
export function windowBounds(tiles: readonly MapTile[]): Bounds;
export function owns(bounds: Bounds, point: Place): boolean;
export function anchor(building: Pick<Building, 'outer' | 'evidence'>): Place;
export function runsIn<T extends { key: string; line: Place[] }>(ways: readonly T[], bounds: Bounds): T[];
/** Complete geometry plus an optional ISO 3166-1 alpha-2 area lookup. */
export function queryFor(tile: MapTile, projection: LiveProjection, country?: string): string;
export function mergeElements(sources: readonly {
  id: string; stamp: number; data: { elements: readonly (OsmElement | { type: 'area'; id: number })[] };
}[]): Map<string, OsmElement>;

export interface TileAnswer { saved: number; blob: Blob; cached: boolean }
export const TTL: number;
export function endpoint(value: string | URL | undefined, fallback?: string | URL): URL;
export function cached(url: string | URL, name?: string): Promise<TileAnswer | undefined>;
export function remember(url: string | URL, answer: Pick<TileAnswer, 'saved' | 'blob'>, name?: string): Promise<boolean>;
export function download(url: string | URL, signal: AbortSignal, terrain?: boolean): Promise<TileAnswer>;
export function fresh(saved: number, now?: number): boolean;
export function age(stamp: number, now?: number): string;
export function retryDelay(value: string | null, failures: number, now?: number): number;
export interface TileJob<T> {
  tile: T;
  refresh: boolean;
  waiting: boolean;
  done?: boolean;
  error?: string;
  controller?: AbortController;
}
/**
 * Reserve immediately before a network request. Return on false.
 * Cache hits need no slot. Only one Overpass job runs at a time.
 */
export class TileQueue<T extends { id: string } = MapTile> {
  constructor(run: (tile: T, signal: AbortSignal, refresh: boolean, reserve: () => boolean) => void | Promise<void>,
    changed: () => void);
  readonly jobs: ReadonlyMap<string, TileJob<T>>;
  readonly active?: TileJob<T>;
  readonly paused?: boolean;
  readonly busy?: number;
  readonly available: number;
  readonly failures: number;
  update(tiles: readonly T[], refresh?: boolean): void;
  refresh(tiles: readonly T[]): void;
}

export interface SurveyTile extends MapTile {
  stamp: number;
  /** True when a requested country area contained the centre. */
  inside: boolean;
  signature?: string;
}
export interface TileWindow {
  drivingSide?: DrivingSide;
  origin: LatLon;
  tiles: SurveyTile[];
  elements: Map<string, OsmElement>;
  field: TerrainField | null;
}
export function readTileWindow(input: {
  drivingSide?: DrivingSide;
  origin: LatLon;
  tiles: readonly (MapTile & Pick<TileAnswer, 'saved' | 'blob'> & { signature?: string })[];
  field?: TerrainField | null;
}): Promise<TileWindow>;
export interface OsmWindow extends OsmResult {
  origin: LatLon;
  tiles: (SurveyTile & { ground: Ground })[];
  field: TerrainField | null;
}
export function surveyWindow(input: TileWindow): OsmWindow;
export interface OsmStreamStatus {
  loading: boolean;
  info: string;
  message?: string;
  oldest: number;
  count: number;
}
export interface OsmStream {
  /** Supply a projection on the first move and to reset the origin. */
  move(view: { target: Place | [number, number, number]; distance: number }, projection?: LiveProjection): void;
  refresh(): void;
  status(): OsmStreamStatus;
  close(): void;
}
export interface OsmWindowResult<T> {
  value: T;
  /** Returned as tile.signature after a successful presentation. */
  signatures?: Map<string, string>;
  transfer?: Transferable[];
}
export type OsmWindowBuilder<T> = (input: TileWindow) => OsmWindowResult<T> | Promise<OsmWindowResult<T>>;
export interface OsmStreamOptions<T = OsmWindow> {
  /** Passed to the worker in TileWindow. Default right. */
  drivingSide?: DrivingSide;
  /** Caller-provided Overpass interpreter. Remote services must allow CORS. */
  api: string | URL;
  /** Terrarium XYZ URL template. Omit for level ground. */
  heights?: string;
  country?: string;
  /** Worker module exporting `createBuilder(setup)`. It may return a builder or a promise. */
  builder?: URL | string;
  setup?: unknown;
  /** Replace the window together. Honour cancellation before committing. */
  present(value: T, signal: AbortSignal): void | Promise<void>;
  remove?(id: string): void;
  changed?(): void;
}
export function createOsmStream(options: OsmStreamOptions<OsmWindow> & { builder?: undefined }): OsmStream;
export function createOsmStream<T>(options: OsmStreamOptions<T> & { builder: URL | string }): OsmStream;
