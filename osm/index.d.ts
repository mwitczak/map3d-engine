/** Tools that turn OpenStreetMap elements and height grids into the plain data that `@map3d/city` reads. They work on
 * data in memory, in browsers and in Node, and depend on no other package. The shapes below match the types of
 * `@map3d/city`, so results can be passed on as they are. */

/** A place in scene metres, X east and Y north. */
export type Place = [x: number, y: number];
/** WGS 84 in degrees. */
export interface LatLon {
  lat: number;
  lon: number;
}
/** The south-western and the north-eastern corner. */
export type Bounds = [Place, Place];
/** A height in metres at a place, or NaN where it is not known. */
export type Height = (x: number, y: number) => number;

// Projection

/** Metres east and north of `origin`, by a transverse Mercator projection around it. True north is up at the origin.
 * Distances are right to 1 in 100 000 up to 28 km east or west of it. Mind the order: latitude first. */
export function latLonToMeters(lat: number, lon: number, origin: LatLon): Place;
/** The inverse of `latLonToMeters`. */
export function metersToLatLon(x: number, y: number, origin: LatLon): LatLon;
/** Easting and northing in the Polish national grid EPSG:2180 (PL-1992). Mind the order: longitude first, and easting
 * first in the result. For places in and near Poland. */
export function wgs84ToEpsg2180(lon: number, lat: number): [easting: number, northing: number];
/** Another name for `wgs84ToEpsg2180`. */
export const toGrid: typeof wgs84ToEpsg2180;
/** The inverse of `wgs84ToEpsg2180`. */
export function epsg2180ToWgs84(easting: number, northing: number): [lon: number, lat: number];

/** Turns places on the map into places in the scene. */
export interface Projection {
  system: 'local' | 'epsg2180';
  /** What lies at scene zero. */
  origin: LatLon;
  /** Easting and northing of the origin. Only with the system `epsg2180`. */
  gridOrigin?: [easting: number, northing: number];
  toMeters(point: LatLon): Place;
  toLatLon(place: Place): LatLon;
}

/** `local`, the default, is `latLonToMeters` and works everywhere. `epsg2180` keeps the axes of the Polish grid, so that
 * its height grids need no resampling: a scene place is the grid place minus `gridOrigin`. */
export function createProjection(options: LatLon & { system?: 'local' | 'epsg2180' }): Projection;

// Heights

/** Heights of equal cells, such as ground (NMT) or surface (NMPT) models. */
export interface HeightGrid {
  columns: number;
  rows: number;
  /** Side of a cell, in the units of the grid. */
  cell: number;
  /** Outer edges of the western column and of the southern row. */
  west: number;
  south: number;
  /** Heights at the centres of the cells, row by row from the north-western one. NaN where there is no data. */
  values: Float32Array;
}

/** Reads an Esri ASCII grid (`.asc`). Names in the header can have any case and order. `xllcenter` and `yllcenter` are
 * turned into edges. Without `NODATA_value` it is -9999. Throws a TypeError that says what is wrong with bad data. */
export function parseAsciiGrid(input: string | ArrayBuffer | ArrayBufferView): HeightGrid;

/** The height of the cell that holds a place, in the coordinates of the grid. NaN outside and without data. */
export function sampleNearest(grid: HeightGrid, x: number, y: number): number;
/** The height between the four nearest centres. Those without data are left out. It is NaN in the same places as
 * `sampleNearest`, and level between the outermost centres and the edge of the grid. */
export function sampleBilinear(grid: HeightGrid, x: number, y: number): number;

/** One height function in scene metres over one or more grids. Where grids overlap, the first one with data counts. */
export function createHeights(grids: HeightGrid | HeightGrid[], options?: {
  /** The projection of the scene. Needed unless the grids are in scene metres. */
  projection?: Projection;
  /** The coordinates of the grids: `epsg2180`, `wgs84` for degrees with X as longitude, or `local` for scene metres.
   * Default `epsg2180` with a projection, else `local`. */
  crs?: 'epsg2180' | 'wgs84' | 'local';
  /** Default `bilinear`. */
  method?: 'bilinear' | 'nearest';
  /** Height of scene zero, which is subtracted. Default 0. */
  level?: number;
}): Height;

/** A sheet of ground as in `@map3d/city`. */
export interface Ground {
  columns: number;
  rows: number;
  /** Corners of the cells, row by row from the north-western one. */
  points: [x: number, y: number, z: number][];
}

/** Ground over `bounds` with cells of about `cell` metres, as many as fit best. */
export function groundFromHeights(height: Height, bounds: Bounds, cell: number, options?: {
  /** Height for places without data. Without it they throw a RangeError. */
  missing?: number;
}): Ground;

// Tags

/** Tags of an element, as in OpenStreetMap. */
export type Tags = Readonly<Record<string, string | undefined>>;

/** Metres of a value such as `3.5`, `3,5 m`, `350 cm` or `12'6"`, the first one of a list. Nothing if it is not a measure. */
export function parseMeasure(value: string | number | undefined): number | undefined;

/** Whether a way lies on the ground, on a bridge or in a tunnel. Passages through buildings lie on the ground. */
export function structureOf(tags: Tags): {
  kind: 'ground' | 'bridge' | 'tunnel';
  /** Default 0, 1 for bridges and -1 for tunnels. */
  layer: number;
};

export type ParkingKind = 'parallel' | 'diagonal' | 'perpendicular';
export type TurnArrow = 'straight' | 'left' | 'right' | 'straight-left' | 'straight-right' | 'merge-left' | 'merge-right';

/** What tags tell about a street. Left and right are as seen along the way. */
export interface StreetTags {
  /** Metres from kerb to kerb: as tagged, or else 3.2 m for each lane, or else what is usual for the class. */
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

/** Reads `highway` from `motorway` to `service`, `track` and `pedestrian`. Nothing for other tags and for areas. */
export function mapStreet(tags: Tags, options?: {
  /** Metres of a sidewalk without a width. City streets that do not say if they have sidewalks get them on both sides,
   * and roundabouts on the outer side. False leaves those without. Default 2.2. */
  sidewalk?: number | false;
}): StreetTags | undefined;

export interface PathTags {
  width: number;
  kind: 'path' | 'cycleway' | 'sidewalk' | 'steps';
  tread?: number;
  handrail?: false | 'left' | 'right' | 'both';
}

/** Reads `footway`, `path`, `bridleway`, `cycleway` and `steps`. Nothing for other tags, areas and crossings. */
export function mapPath(tags: Tags): PathTags | undefined;

export interface CrossingTags {
  /** Only for ways, as `cycle`. */
  width?: number;
  cycle?: true;
  /** Only given for crossings without paint. */
  marked?: false;
}

/** Reads crossings that are nodes (`highway=crossing`) or ways (`footway=crossing`, `cycleway=crossing`). */
export function mapCrossing(tags: Tags): CrossingTags | undefined;

export interface CalmingTags {
  kind: 'hump' | 'table' | 'cushion' | 'rumble';
}

export function mapCalming(tags: Tags): CalmingTags | undefined;

export interface TrackTags {
  /** Metres. Only given if tagged. */
  gauge?: number;
  /** Trams and light rail have a wire unless the tags say otherwise, trains only if they are electrified. */
  wire: boolean;
}

/** Reads `tram`, `light_rail`, `rail`, `subway`, `narrow_gauge`, `funicular` and `preserved`. */
export function mapTrack(tags: Tags): TrackTags | undefined;

export interface Roof {
  shape: 'flat' | 'gabled' | 'hipped' | 'pyramidal' | 'dome' | 'skillion' | 'pitched';
  /** Given if the tags have no shape and a low building gets `pitched`. */
  assumed?: true;
  height?: number;
  slope?: number;
  /** Radians clockwise from north. */
  direction?: number;
  orientation?: 'along' | 'across';
  /** `clay`, `copper`, `slate`, `metal` or the value of `roof:material`. Without a material `roof:colour` picks one.
   * `@map3d/city` ignores names that the style does not have. */
  material?: string;
}

export interface BuildingTags {
  /** Metres from the ground to the bottom of a part that does not reach it. */
  base?: number;
  /** Storeys from `base` up. If neither these nor the height are tagged, what is usual for the use. */
  levels?: number;
  /** Metres from `base` to the top of the roof. */
  height?: number;
  /** `apartments`, `house`, `retail`, `office`, `hotel`, `church`, `university` or `civic`. Nothing for others. */
  kind?: string;
  /** Only given for sheds, garages and the like. */
  windows?: false;
  /** From the material `glass`, `brick`, `sandstone`, `stone` or `plaster`, or from the colour `cream`, `ochre`,
   * `terracotta`, `stone` or `sage`. */
  facade?: string;
  /** Left out for a flat roof that is a guess. */
  roof?: Roof;
}

/** Reads `building` and `building:part`. Nothing for ruins, building sites and roofs without walls. */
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
/** Decoded delta columns for ways and relations. Zero means absent. Unrecognized era codes stay unknown. */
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

/** The land cover of an area, such as `water`, `forest`, `park`, `meadow`, `farmland`, `pavement`, `parking` or `urban`. */
export function areaKind(tags: Tags): string | undefined;
/** Reads `river`, `canal`, `stream`, `tidal_channel`, `drain` and `ditch`. */
export function mapWaterway(tags: Tags): { width: number } | undefined;

export interface BarrierTags {
  kind: 'fence' | 'hedge' | 'wall' | 'retaining_wall' | 'city_wall' | 'guard_rail';
  width?: number;
  height?: number;
}

/** Reads the kinds above, and `cable_barrier`, `handrail`, `railing` and `jersey_barrier` as the one that is most alike. */
export function mapBarrier(tags: Tags): BarrierTags | undefined;

export interface TreeTags {
  height?: number;
  /** Diameter of the crown. */
  crown?: number;
  /** In lower case, such as `tilia`. */
  genus?: string;
  leaf?: 'broadleaved' | 'needleleaved';
}

/** Reads `tree` and `tree_row`. */
export function mapTree(tags: Tags): TreeTags | undefined;

// Elements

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
/** Geometry comes from `geometry`, or else from the nodes in the same data. */
export interface OsmWay extends Element {
  type: 'way';
  nodes?: number[];
  /** As Overpass gives it with `out geom`. */
  geometry?: (LatLon | null)[];
  /** Areas that are already put together: for each one the outer ring and then its holes. */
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

/** Everything that lies on the ground, for all classes of `@map3d/city`. */
export interface OsmCity {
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

/** One bridge or tunnel: ways of one layer that meet. */
export interface Structure {
  key: string;
  layer: number;
  /** Input for `Streets` and `Tracks`, such as for `bridge`. */
  city: Pick<OsmCity, 'streets' | 'paths' | 'crossings' | 'calming' | 'tracks'>;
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

/** Converts elements, such as an answer of Overpass. Keys are `n`, `w` or `r` with the number of the element, and then
 * `_1` and so on for its further pieces. Of elements that are there twice the last one counts. Lines with gaps in the data
 * are divided there, and areas with gaps are left out. */
export function osmToCity(data: { elements: readonly OsmElement[] } | readonly OsmElement[], options: {
  projection: Projection;
  /** Index register facts by way/123 or relation/123. Retain whole geographic
   * facts and parent/part identities. Ground-floor parts replace a parent when
   * their union covers partCoverage of its net outline. Default 0.6, range (0, 1]. */
  evidence?: boolean | { register?: Record<string, BuildingRegister>; partCoverage?: number };
  /** Leaves out what lies outside. What reaches in stays whole. */
  bounds?: Bounds;
  /** Height of the ground in the scene, such as from `createHeights`. Gives buildings a `base` and a `foot`. */
  ground?: Height;
  /** As for `mapStreet`. */
  sidewalk?: number | false;
  /** Other names for land cover, for example `{ garden: 'park', urban: null }`. Null leaves areas out. */
  covers?: Readonly<Record<string, string | null>>;
  /** Metres between the trees of a row. Default 8. */
  treeSpacing?: number;
}): OsmResult;
