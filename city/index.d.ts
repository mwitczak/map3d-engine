import type { Pack, ArchitectureStyle, BridgeStyle, Decal, Frame, Instance, Material, Mesh, RailStyle, Point, StreetStyle, TierName, Tile, TileLight } from '@map3d/engine';

/** A place in scene metres, X east and Y north. */
export type Place = [x: number, y: number];
/** Use one key type per source feature. Building keys seed colours and window lighting. */
export type Key = string | number;

export interface City {
  /** Traffic defaults to right-hand driving. */
  drivingSide?: 'right' | 'left';
  /** Drawn in input order. */
  buildings: Building[];
  /** Neighbours block windows and entrances without being drawn. */
  neighbours?: Building[];
  /** Use ground streets for entrances and balconies. Exclude tunnels and supply bridges separately. */
  streets?: Street[];
  paths?: Path[];
  crossings?: Crossing[];
  /** Painted island outlines apply only to this level. */
  hatches?: Hatch[];
  /** Raised central islands sit above the street surface. */
  roundabouts?: Roundabout[];
  calming?: TrafficCalming[];
  /** Frames mark tunnel mouths at ground level. */
  tunnels?: TunnelPortal[];
  /** One track per pair of rails. */
  tracks?: Track[];
  /** Land cover and standing water are clipped against each other. */
  areas?: LandArea[];
  /** Channels follow the ground. */
  waterways?: Waterway[];
  barriers?: Barrier[];
  planters?: Planter[];
  lamps?: Lamp[];
  signals?: Signal[];
  stops?: TransitStop[];
  benches?: Bench[];
  bollards?: Bollard[];
  racks?: BicycleRack[];
  signs?: TrafficSign[];
}

export interface LandArea {
  key?: Key;
  /** Land cover key used by `LandStyle.cover` and `LandStyle.order`. */
  kind: string;
  /** Outer boundary ring, X east and Y north. */
  outer: Place[];
  holes?: Place[][];
  /** Crop-row direction in radians for `farmland` and `orchard`. */
  axis?: number;
}

export interface Waterway {
  key?: Key;
  line: Place[];
  /** Water channel width in metres. */
  width: number;
  /** Bank verge width added on both sides. Default comes from `LandStyle.bankWidth`. */
  bank?: number;
}

export interface LandStyle {
  terrain: string;
  cover?: Record<string, string>;
  /** Drawing priority from highest to lowest. */
  order?: string[];
  /** Material used for steep terrain slopes (`slope >= rockGrade`). */
  rock?: string;
  rockGrade?: number;
  /** Default bank width around linear waterways in metres. */
  bankWidth?: number;
  /** Explicit crop-band spacing per role or `crop.<name>`. */
  rows?: Record<string, { pitch: number; width: number }>;
}

/** Distinguishes inferred positions and patterns from observations. */
export interface Mark {
  code: string;
  derived: boolean;
}

export interface MarkingStyle {
  /** Offsets increase to the right. One period includes a dash and its gap. */
  /** Phases are metres within a repeat, measured to the dash start or glyph centre. */
  lines: Record<string, { offset?: number; width: number; dash?: number; gap?: number;
    phase?: number; glyph?: string; glyphPhase?: number }[]>;
  /** Rows cross the approach and default to solid. Triangles point towards arriving traffic. */
  rows: Record<string, { depth: number; width?: number; gap?: number; triangle?: boolean }>;
  /** Metres right of centre and forward from the tail. Each polygon has an outline, then any holes. */
  glyphs: Record<string, { width: number; length: number; polygons: Place[][][] }>;
  hatches: Record<string, { width: number; gap: number; border: number; slope: number }>;
  crossing: {
    stripe: number; gap: number; block: number; blockGap: number;
    before: string; setback: number; cycleSetback: number; minWalk: number; maxSkew: number;
  };
}

export interface Hatch extends Mark {
  outline: Place[];
  /** A non-zero vector along traffic, in scene coordinates. */
  axis: Place;
  chevron?: boolean;
  slope?: number;
}

/**
 * Follow the original way direction. Positive offsets point right.
 * Style dimensions are in metres. Only the host interprets codes.
 */
export interface WayPaint {
  /** Distance before the first point. Straight runs default to projected world position. */
  station?: number;
  /** A one-way approach even without counted lanes. */
  flow?: 1 | -1;
  /** Offset of the opposing traffic boundary when individual lanes have different widths. */
  divider?: number;
  /** Stroke intervals use distance from the original start of the way. */
  lines?: (Mark & { offset: number; mirror?: boolean; edge?: boolean; interval?: [number, number];
    /** Substitute a guide through a side street only if the matching line continues straight ahead. */
    guide?: string;
    /** Lane layout in travel order. A guide through a bend requires an identical continuation. */
    connection?: string;
  })[];
  symbols?: (Mark & {
    /** Supply a surveyed position along this way or a repetition interval. */
    at?: Place; repeat?: number;
    offset: number; direction: 1 | -1; phase?: number; scale?: number;
    /** Grouped symbols appear only when all fit in one repeat. */
    group?: number;
    /** Limit a turn group to the final repetitions before a branching road node. */
    approach?: number;
    /** Reserve a legend near lane starts and ahead of junctions, in metres along the lane. */
    ends?: { inset: number; spacing: number; reach: number };
    stretch?: number; kind: 'turn' | 'legend' | 'cycle';
  })[];
  rows?: (Mark & { at: Place; direction: 1 | -1; setback?: number })[];
  /** On a path, outside the kerb or between motor lanes. Set direction for an interior cycle lane. */
  bands?: { offset: number; width: number; material: string; direction?: 1 | -1 }[];
  /** Override the normal direction of an outer cycle lane, in original way coordinates. */
  bikeFlow?: { left?: 1 | -1 | 0; right?: 1 | -1 | 0 };
  materials?: { left?: string; right?: string };
}

/** Left and right follow the line direction regardless of the driving side. */
export interface Street {
  /** Replaces default separators and arrows, leaving the same lane geometry. */
  paint?: WayPaint;
  /** At least two points. Streets join only at shared points. */
  line: Place[];
  /** Required for drawing. Streets may share a key if no segment repeats. */
  key?: Key;
  /**
   * Matching node names must coincide and cannot contain slashes.
   * Missing or null names use coordinates rounded to centimetres.
   */
  nodes?: (string | null)[];
  /** Required kerb-to-kerb width in metres. Dead ends may extend up to 0.9 m. */
  width?: number;
  /** Sidewalk widths behind the kerb default to zero. */
  walks?: { left?: number; right?: number };
  /**
   * Defaults to paved. Unpaved streets omit paint and crossings.
   * Kerbs require a sidewalk or paved width over 4 m.
   */
  paved?: boolean;
  /** Keeps this street at grade beneath raised streets. A raised crossing without a shared node hides it. */
  onGround?: boolean;
  /** Lane counts along and against the line. Omit to suppress lane lines. */
  lanes?: { forward?: number; backward?: number };
  /** Cycle lane widths count toward `width` and require a `cycleway` style. */
  bikes?: { left?: number; right?: number };
  /**
   * Arrows run from the driver's left to right, with null for none.
   * Each sufficiently long straight segment repeats them.
   */
  turns?: { forward?: (TurnArrow | null)[]; backward?: (TurnArrow | null)[] };
  parking?: { left?: ParkingKind; right?: ParkingKind };
  /** Yield rows at either end follow the original line direction. */
  yield?: { start?: boolean; end?: boolean };
  /** Stop bars at either end follow the original line direction. */
  stop?: { start?: boolean; end?: boolean };
  /** Defaults to true. False omits both manholes and kerb drains. */
  manholes?: boolean;
  /** Procedural roadside lamps default to enabled on paved streets. */
  lit?: boolean;
  lamp?: 'road' | 'major' | 'park';
}

export type ParkingKind = 'parallel' | 'diagonal' | 'perpendicular';
export type TurnArrow = 'straight' | 'left' | 'right' | 'straight-left' | 'straight-right' | 'merge-left' | 'merge-right';

export interface Path {
  /** Supplying paint makes the caller responsible for crossings. */
  paint?: WayPaint;
  material?: string;
  line: Place[];
  /** Required for drawing. */
  key?: Key;
  /** Uses the same node matching rules as streets. */
  nodes?: (string | null)[];
  /** Required width in metres for drawing. */
  width?: number;
  /**
   * Paths and cycleways lie at grade. Sidewalks match street sidewalks.
   * Steps support handrails. Defaults to `path`.
   */
  kind?: 'path' | 'cycleway' | 'sidewalk' | 'steps';
  /** Tread spacing in metres for `steps`. Default 0.4. */
  tread?: number;
  /** Handrail placement along `steps`, or `false` for none. Default `both`. */
  handrail?: false | 'left' | 'right' | 'both';
}

/** Give `at` or `line`. */
export interface Crossing {
  /** Indicates a crossing inferred from mapped paths. */
  derived?: boolean;
  /** A pedestrian and cycle crossing on one alignment. */
  combined?: boolean;
  /**
   * Within 4 m of the centre line on the carriageway.
   * Follows gentle bends and favours the wider branch. Ambiguous crossings are omitted.
   */
  at?: Place;
  /** Creates a crossing at each street centre line the path intersects, where space permits. */
  line?: Place[];
  /** Metres along the street, capped by crossingWidth. For a point this requires a markings style. */
  width?: number;
  /** Cycle crossings use patterned edges with markings. Without markings they require a line. */
  cycle?: boolean;
  /** Defaults to true. False also suppresses paint on crossings within 2 m. */
  marked?: boolean;
  stop?: boolean;
}

export interface Roundabout {
  key?: Key;
  /** Outer ring of the central island, X east and Y north. */
  island: Place[];
  /** Mountable inner apron ring width in metres. Default 0. */
  apron?: number;
  /** False to draw only a kerb ring around the island. Default true. */
  fill?: boolean;
}

export interface TrafficCalming {
  key?: Key;
  at: Place;
  kind?: 'hump' | 'table' | 'cushion' | 'rumble';
  length?: number;
}

export interface TunnelPortal {
  key?: Key;
  at: Place;
  /** Outward tangent pointing from the tunnel mouth toward open air, `[dx, dy]`. */
  direction: Place;
  width: number;
  height?: number;
}

export interface StreetDetailStyle {
  markings?: MarkingStyle;
  manhole?: string;
  drain?: string;
  calming?: string;
  island?: string;
  apron?: string;
  handrail?: string;
  portal?: string;
  tunnel?: string;
  stopBar?: boolean;
}

/** Give each part a separate entry with the same building key. */
export interface Building {
  /**
   * Ageing on masonry, window infill, eaves and tiled roofs requires `surfaceDetail`. Range 0 to 1, default 0.
   */
  ageing?: number;
  layout?: import('@map3d/engine').BuildingLayout;
  /** Source observations have no effect on the basic style. */
  evidence?: import('@map3d/engine').BuildingSourceEvidence;
  key: Key;
  /** Integer part identifier within a building, default 0. */
  part?: number;
  /** Either winding, open or closed. Zero-area outlines draw nothing. */
  outer: Place[];
  holes?: Place[][];
  /** Ground floor height above scene zero, default 0. */
  base?: number;
  /** Absolute wall start height. Defaults to one metre below `base`. */
  foot?: number;
  /** Height above `base` in metres where the overhang and its downward-facing soffit begin. */
  minHeight?: number;
  openGround?: boolean | BuildingOpenGround;
  cornice?: boolean | BuildingCornice;
  /** Roof overhang in metres. True selects 0.36 m. */
  eaves?: boolean | number;
  /** Explicit balcony configuration overriding `ArchitectureStyle.balconyKinds`. */
  balconies?: boolean | BuildingBalconies;
  /** On resolved layouts, join open access decks along clear faces of this role above the ground floor. */
  gallery?: { side: 'street' | 'rear' | 'side' | 'court'; depth: number; slab: string; rail: string };
  /** Ground-floor shopfront fascia, fabric awnings, and optional night glow strip on street walls. */
  shopfront?: boolean | BuildingShopfront;
  /** Entrance canopy and front doorstep placed on the building's street entrance bay. */
  entrance?: boolean | BuildingEntrance;
  roofDetails?: boolean | BuildingRoofDetails;
  /** A column-supported transit canopy leaves the ground floor open. */
  canopy?: boolean | BuildingCanopy;
  /** Suppresses openings and trim where an adjoining building covers the wall. */
  blindWalls?: boolean | 'auto';
  /**
   * Supply levels, height or wall height. Levels default to the count inferred from height.
   * Window rows are capped by `maxWindowRows` (default 12).
   */
  levels?: number;
  /** Metres from `base` to the roof top excluding chimneys. Mutually exclusive with `wallHeight`. */
  height?: number;
  /** Metres from `base` to the eaves, minimum 2 m. Defaults to a height derived from `levels`. */
  wallHeight?: number;
  /** Defaults to `generic`. Unknown kinds get trim and can opt into balconies through `balconyKinds`. */
  kind?: string;
  /** Defaults to true. False leaves walls plain. */
  windows?: boolean;
  /** A missing or unknown facade selects a wall palette entry by key. Glass uses wide windows. */
  facade?: string;
  /** Flat by default. */
  roof?: Roof;
}

export interface BuildingOpenGround {
  height?: number;
  spacing?: number;
  columnWidth?: number;
  inset?: number;
}

export interface BuildingCornice {
  depth?: number;
  height?: number;
  belts?: boolean;
  parapet?: number;
}

export interface BuildingBalconies {
  style?: 'solid' | 'railing' | 'bay';
  every?: number;
  depth?: number;
}

export interface BuildingShopfront {
  awnings?: boolean;
  depth?: number;
  lit?: boolean;
}

export interface BuildingEntrance {
  canopy?: boolean;
  steps?: boolean;
  width?: number;
  depth?: number;
}

export interface BuildingRoofDetails {
  chimneys?: boolean;
  dormers?: boolean;
  penthouses?: boolean;
  hvac?: boolean;
  skylights?: boolean;
}

export interface BuildingCanopy {
  platformHeight?: number;
  roofHeight?: number;
  postSpacing?: number;
  safetyLine?: boolean;
}

export interface Roof {
  /** Skillion has one slope. Pitched roofs are hipped on compact outlines and gabled on long ones. */
  shape: 'flat' | 'gabled' | 'hipped' | 'pyramidal' | 'dome' | 'skillion' | 'pitched' | 'halfHipped';
  /** Broken slope on a gable or hip. Normalized distance and height satisfy 0 < run < rise < 1. */
  break?: { run: number; rise: number };
  /** Combine simple orthogonal wings. Enabled for resolved layouts without a fixed ridge extent. */
  wings?: boolean;
  /**
   * Defaults to false. With no explicit height, slope, direction or
   * orientation, `inferredRoof` controls rise, flattening and finish.
   */
  assumed?: boolean;
  /** Roof rise in metres. The slope-derived default is capped at 8 m. */
  height?: number;
  /** Rise divided by horizontal run. Default `roofSlope` of the style. */
  slope?: number;
  /** Downhill direction in radians clockwise from north. The ridge lies across it. */
  direction?: number;
  /** Ridge orientation relative to the longest wall. Defaults to `along`. Direction takes precedence. */
  orientation?: 'along' | 'across';
  /** A shared ridge excludes explicit direction and orientation. */
  ridge?: Ridge;
  /**
   * For missing or unknown names, assumed sloped roofs use `inferredRoof.palette`.
   * Others use `pitchedRoof` or `flatRoof`.
   */
  material?: string;
  /** Assumed roofs in a group share a finish. Defaults to the building key. */
  group?: Key;
}

/** Supply the same ridge for adjoining houses. */
export interface Ridge {
  /** Unit vector along the ridge. */
  axis: Place;
  /**
   * Bounds along the unit axis and its left normal must enclose all outlines.
   * Omission gives each house its own span and gables for `pitched`.
   */
  extent?: { along: [number, number]; across: [number, number] };
}

/** Validation errors identify the building by key. */
export class Buildings {
  /** Style can be omitted when every building and neighbour has a resolved layout. */
  constructor(city: City, style?: ArchitectureStyle, options?: {
    /** High adds rail uprights and window reveals at near detail. Defaults to medium. */
    profile?: 'medium' | 'high';
    /** Integer seed for colours and lit windows, default 0. */
    seed?: number;
  });
  /**
   * IDs start with `name/key/part`. Grid panels use six vertices and index the first four.
   * Windows that collapse at scene precision raise RangeError.
   */
  meshes(name: string, options?: {
    only?: Key;
    /** True selects near, false selects far. Omit when specifying `detail`. Defaults to true. */
    facades?: boolean;
    /**
     * Resolved layouts use simplified projections at middle
     * distance and broad panels at far. Defaults to near.
     */
    detail?: 'near' | 'middle' | 'far';
    /** Reduction ranges from full detail (0) through trim removal (1) to mandatory shells only (10). */
    reduction?: number;
    /** Far shells without ground contacts. */
    overview?: boolean;
    /** Maximum plan simplification in metres for distant shells, 0 to 6. Default 0. */
    overviewTolerance?: number;
    /** Keep major stacks and lift housings on exact overview roofs. Default false. */
    landmarks?: boolean;
    /** Maximum index count before a GeometryLimitError. Defaults to 6,000,000. */
    limit?: number;
  }): Mesh[];
  /**
   * Shared service boxes count at their expanded size.
   * Batches that would add a draw stay expanded. `poseLimit` defaults to zero.
   */
  geometry(name: string, options?: { only?: Key; facades?: boolean; detail?: 'near' | 'middle' | 'far';
    limit?: number; poseLimit?: number; reduction?: number; overview?: boolean;
    overviewTolerance?: number;
    landmarks?: boolean;
    /**
     * Reuses the last detail per planned part.
     * Inputs and returned meshes must stay immutable. Defaults to false.
     */
    reuse?: boolean;
    /** Includes all parts of each selected parent key. */
    members?: ReadonlyMap<string, { detail?: 'near' | 'middle' | 'far'; reduction?: number }>;
  }): { meshes: Mesh[]; instances: Instance[]; corners: number };
  /**
   * Include all buildings within the 56 m lighting range.
   * Tiles span at most 2560 m. Returns undefined when no nearby solids contribute.
   */
  light(bounds: [x0: number, y0: number, x1: number, y1: number], options?: {
    /** Wall colours by material. Missing colours default to light plaster. */
    materials?: Record<string, Pick<Material, 'color'>>;
    /** Additional solids that block the sky. */
    solids?: Solid[];
  }): TileLight | undefined;
}

/** Lighting treats the body as solid down to `base`. Points over 5 m inside receive side light below `top`. */
export interface Solid {
  outer: Place[];
  holes?: Place[][];
  base: number;
  top: number;
  color?: Point;
}

/** The mesh index count would exceed `limit`. */
export class GeometryLimitError extends RangeError {
  readonly code: 'MAP3D_GEOMETRY_LIMIT';
}

/**
 * Equal cells split along the northwest to southeast diagonal. Match that split to keep terrain below streets.
 */
export interface Ground {
  columns: number;
  rows: number;
  /** Supply `rows + 1` rows of `columns + 1` corners from the northwest. Position tolerance is 0.01 cell. */
  points: Point[];
}

/** Creates one level cell from opposite corners. */
export function flatGround(from: Place, to: Place, height?: number): Ground;

/** One pair of rails. */
export interface Track {
  /** Must be unique among tracks. */
  key: Key;
  /** Supply the unclipped centre line with at least two points. Endpoints join at centimetre precision. */
  line: Place[];
  /** Rail centre spacing in metres. Defaults to the style gauge. */
  gauge?: number;
  /** Defaults to false. The caller applies the style's `tramWire` setting. */
  wire?: boolean;
  /** Omit track geometry inside these strips. */
  hidden?: { line: Place[]; width: number }[];
}

/** Outline followed by holes. Omit the repeated closing point. */
export type Area = Place[][];

export interface Rise {
  /**
   * Use the same continuous height function on every tile.
   * Return `ground` on unraised sections and interpolate linearly between folds and cell edges.
   */
  height(x: number, y: number, ground: number): number;
  /** Each line marks a change of slope. */
  folds?: [Place, Place][];
}

interface Parapets {
  /** Sampled every metre. Defaults to a parapet on all edges except street ends. */
  parapet?(place: Place): boolean;
}

export interface Piers {
  /**
   * Clearance in metres around each proposed pier.
   * Defaults to allowing piers everywhere, including over streets.
   */
  free?(place: Place, radius: number): boolean;
  /**
   * Northwest and southeast corners in map metres east and north.
   * Piers use this origin for spacing. Defaults to scene coordinates.
   */
  map?: [Place, Place];
}

/**
 * Supply all tile paint and kerbs after material resolution.
 * Soft edges apply only to `/asphalt`, `/path` and `/sidewalk`.
 */
export function streetWear(meshes: Mesh[], options?: {
  /** Stable scene seed. Defaults to 0. */
  seed?: number;
  /** Low returns the input unchanged. Defaults to medium. */
  tier?: TierName;
  /** Natural ground meshes beside the streets. */
  ground?: Mesh[];
  /** Asphalt material eligible for soft edges. Only /asphalt meshes receive repairs. */
  asphalt?: string;
  /** Paving materials eligible for soft edges only. */
  paving?: string[];
  /** Stop adding edge triangles at this total index count. */
  limit?: number;
}): { meshes: Mesh[]; decals: Decal[] };
/** Select nearby repairs for frame.dynamics.decals, fading with distance and snow. */
export function streetDecals(decals: readonly Decal[], frame: Pick<Frame, 'camera' | 'dynamics'>): Decal[];

interface StreetOptions {
  ground: Ground;
  /**
   * Optional margin in metres. A junction or crossing extending beyond the
   * supplied margin raises RangeError. Missing data cannot be detected.
   */
  margin?: number;
  /**
   * Matching node names omit end kerbs at joints between separate surfaces.
   * Ramp end walls remain. Unknown names are ignored.
   */
  joints?: string[];
  /** Maximum index count before a GeometryLimitError. Defaults to 6,000,000. */
  limit?: number;
}

/** A planned crossing in metres, after overlap rejection and before clipping. */
export interface PaintedCrossing {
  key: Key;
  at: Place;
  /**
   * Unit vector along the street. Right offset `d` shifts the crossing
   * by `d * skew` along the axis. Half length uses a fixed offset.
   */
  axis: Place;
  halfWidth: number;
  halfLength: number;
  skew: number;
  pedestrians: boolean;
  bikes: boolean;
  derived: boolean;
}

/** A key and width are required for drawing and optional for context. */
export interface StreetNetwork extends Pick<City, 'drivingSide' | 'crossings' | 'hatches' | 'roundabouts' | 'calming' | 'tunnels'> {
  streets?: (Street & { key: Key; width: number })[];
  paths?: (Path & { key: Key; width: number })[];
}
/** Street, sidewalk, path and paint surfaces do not overlap. */
export class Streets {
  /** Validation errors identify the element by key. */
  constructor(city: StreetNetwork, style: StreetStyle & StreetDetailStyle);
  /**
   * Clips to the ground boundary. Street height is 0.12 m above ground,
   * plus `kerbHeight` on sidewalks. Paths rise 0.02 m. Mesh IDs are opaque.
   */
  meshes(name: string, options: StreetOptions & {
    /** Also reports nearby crossings outside the tile. */
    onCrossing?: (crossing: PaintedCrossing) => void;
    /** Near uses two kerb walls. Middle and far omit the lower wall. Defaults to near. */
    detail?: 'near' | 'middle' | 'far';
    /**
     * Parapets start above 0.8 m and reach full height at 1.8 m.
     * A path follows the raised surface when any point of its segment exceeds 0.1 m.
     */
    raised?: Rise & Parapets & { style: BridgeStyle };
  }): Mesh[];
  /** Use one Streets instance per bridge. Paths share sidewalk height. Piers require `pierSpacing`. */
  bridge(name: string, options: StreetOptions & Rise & Parapets & {
    style: BridgeStyle;
    piers?: false | Piers;
  }): Mesh[];
  /** Returns the coverage of streets, sidewalks and paths without clipping to the tile. */
  outline(options: Omit<StreetOptions, 'limit'>): Area[];
}

interface TrackOptions {
  ground: Ground;
  /** Excludes tracks in these areas. */
  off?: Area[];
  /** Suppresses overhead wires under these bridges. */
  bridgesAbove?: Area[];
  /** Maximum index count before a GeometryLimitError. Defaults to 6,000,000. */
  limit?: number;
}

interface TrackDetail {
  /** Near includes rail and wire sides. Middle and far include only top faces. Defaults to near. */
  detail?: 'near' | 'middle' | 'far';
}

/** Use separate track sets for the ground and each bridge or ramp. */
export class Tracks {
  /** Validation errors identify the track by key. */
  constructor(city: Pick<City, 'tracks'>, style: RailStyle);
  /**
   * Clips to the ground boundary.
   * Bed height is 0.09 m above ground and rail tops are at 0.12 m plus `railHeight`.
   */
  meshes(name: string, options: TrackOptions & TrackDetail & {
    /** Raised beds include side walls down to ground level. */
    raised?: Rise;
    /** Clips to these areas and omits the bed sides. */
    on?: Area[];
  }): Mesh[];
  /** A rail bridge has one slab and no parapets. Piers require `pierSpacing`. */
  bridge(name: string, options: TrackOptions & TrackDetail & Rise & {
    style: BridgeStyle;
    piers?: false | Piers;
  }): Mesh[];
  /**
   * Mast spacing follows the map axes. Use a unit model with its arm along X and
   * enough offset to clear the bed. On bridges supply `raised` for wire height.
   */
  masts(name: string, options: Omit<TrackOptions, 'limit'> & {
    /** Supply the same rise as for the track meshes. */
    raised?: Rise;
    /** If rejected, the mast switches sides or is omitted. All positions are allowed by default. */
    free?(foot: Place, wire: Place): boolean;
    /** Uses the same map corners as pier placement. */
    map?: [Place, Place];
  }): Instance[];
  /** Bed coverage extends beyond the tile boundary. */
  outline(options: Omit<TrackOptions, 'limit' | 'bridgesAbove'>): Area[];
}

export class Land {
  constructor(city: Pick<City, 'areas' | 'waterways'>, style: LandStyle, options?: { seed?: number });
  meshes(name: string, options: {
    ground: Ground;
    limit?: number;
    frame?: { east: number; north: number; eastScale: number };
  }): Mesh[];
}

export interface Barrier {
  key?: Key;
  kind: 'fence' | 'hedge' | 'wall' | 'retaining_wall' | 'city_wall' | 'guard_rail';
  line: Place[];
  width?: number;
  height?: number;
}

export interface Planter {
  key?: Key;
  outer: Place[];
  height?: number;
  rim?: number;
  shrub?: boolean;
}

export interface Lamp {
  key?: Key;
  at: Place;
  style?: 'road' | 'major' | 'park' | 'wall';
  yaw?: number;
  height?: number;
}

export interface Signal {
  key?: Key;
  at: Place;
  yaw?: number;
  cantilever?: boolean;
}

export interface TransitStop {
  key?: Key;
  at: Place;
  yaw?: number;
  shelter?: boolean;
  platform?: boolean;
  length?: number;
}

export interface Bench {
  key?: Key;
  at: Place;
  yaw?: number;
  backrest?: boolean;
}

export interface Bollard {
  key?: Key;
  at: Place;
  yaw?: number;
}

export interface BicycleRack {
  key?: Key;
  at: Place;
  yaw?: number;
  hoops?: number;
  covered?: boolean;
}

export interface TrafficSign {
  key?: Key;
  at: Place;
  yaw?: number;
  shape?: 'circle' | 'triangle' | 'yield' | 'octagon' | 'square' | 'diamond';
  size?: number;
}

export interface FurnitureStyle {
  fence?: string;
  fencePost?: string;
  hedge?: string;
  hedgeTop?: string;
  wall?: string;
  retainingWall?: string;
  cityWall?: string;
  wallCap?: string;
  guardRail?: string;
  guardRailPost?: string;
  planterRim?: string;
  planterSoil?: string;
  platform?: string;
  platformEdge?: string;
  models?: Record<string, string>;
  lampSpacing?: number;
  lampOffset?: number;
  lampDedupe?: number;
  majorStreetWidth?: number;
  shrubScale?: number;
}

export interface FurniturePlacement {
  id: string;
  kind: 'lamp' | 'signal' | 'stop' | 'bench' | 'bollard' | 'rack' | 'sign' | 'shrub';
  model?: string;
  at: Point;
  yaw: number;
  scale: Point;
  variation: number;
}

export class Furniture {
  constructor(city: Pick<City, 'streets' | 'tracks' | 'barriers' | 'planters' | 'lamps' | 'signals' | 'stops' | 'benches' | 'bollards' | 'racks' | 'signs'>, style?: FurnitureStyle);
  meshes(name: string, options: { ground: Ground; limit?: number }): Mesh[];
  placements(name: string, options: {
    ground: Ground;
    free?(place: Place, kind: FurniturePlacement['kind']): boolean;
    map?: [Place, Place];
    bridgesAbove?: Area[];
  }): FurniturePlacement[];
  instances(name: string, options: {
    ground: Ground;
    free?(place: Place, kind: FurniturePlacement['kind']): boolean;
    map?: [Place, Place];
    bridgesAbove?: Area[];
  }): Instance[];
}

/** All horizon dimensions are in metres. */
export interface HorizonShape {
  /**
   * Specify this or `edge`. The empty inner area is a radius
   * around `center` or northwest and southeast corners.
   */
  inner?: number | [Place, Place];
  /**
   * Closed height ring in either winding. All points must be visible from `center`.
   * Segments over two cells long or spanning over 11.25 degrees are subdivided by default.
   */
  edge?: Point[];
  /** Keep each supplied edge segment whole. Sparse edges give fewer rays. */
  exactEdge?: boolean;
  /** Defaults to the inner rectangle's centre or [0, 0] for a radius. */
  center?: Place;
  /** Radius of the outer border around `center`. */
  outer: number;
  /** Inner cell size defaults to perimeter divided by 160, with a 20 m minimum. Cells grow outward. */
  cell?: number;
  /** Match the rectangular edge spacing to the detailed ground grid. Defaults to `cell`. */
  step?: number;
  /** Defaults to the mean edge height or zero without an edge. */
  height?(x: number, y: number): number;
  /**
   * Up to 65,536 crest samples in world metres. Each raises the nearest corner of
   * its cell outside the inner edge. The highest wins. No extra triangles.
   */
  crests?: Point[];
  /** Distance over which the edge blends into the height field. Defaults to one third of the ring width. */
  blend?: number;
  /**
   * Hills start flat at the inner edge. Height defaults to zero with a
   * height function, otherwise 1/50 of ring width. Size sets spacing.
   */
  hills?: { height?: number; size?: number };
  /** Urban cells add buildings and forest cells add trees. The seed determines cover when omitted. */
  cover?(x: number, y: number): string | undefined;
  /**
   * Defaults to half the ring width for reach, about 0.6 for
   * inner land share (0 to 1) and 6 to 18 m for building heights.
   */
  town?: { reach?: number; share?: number; height?: [number, number] };
  /** Fraction of open land assigned to woods, from 0 to 1. Defaults to 0.3. */
  woods?: number;
  /** Depth below the inner edge in metres. Defaults to 2. Zero disables the skirt. */
  skirt?: number;
}

export interface HorizonStyle {
  terrain: string;
  /** Ground finish by land cover. Unspecified kinds use `terrain`. */
  cover?: Record<string, string>;
  /** Omit to disable buildings. */
  walls?: string[];
  /** Omit for flat roofs only. */
  roofs?: string[];
  /** Defaults to the first roof material or the wall material. */
  flatRoof?: string;
  /** Omit to disable tree crowns. A forest cell has at most one crown of 18 triangles. */
  canopy?: string;
}

export class Horizon {
  /** Validates terrain on construction. The integer seed defaults to zero. */
  constructor(shape: HorizonShape, style: HorizonStyle, options?: { seed?: number });
  /** Ground height or null outside the ring. */
  height(x: number, y: number): number | null;
  /** One tile per sector numbered counterclockwise from `name/0`. */
  tiles(name: string, options?: {
    /** Tile count defaults to eight. */
    sectors?: number;
    /** Combined index limit for all tiles. Defaults to 6,000,000. */
    limit?: number;
  }): Tile[];
}

export interface DeckLayer {
  /** Use one street or track mesh result per layer. Unrelated surfaces such as roofs would also count. */
  meshes: Mesh[];
  /** Integer reported through the probe without affecting height selection. Defaults to zero. */
  level?: number;
}

/** Reuse one probe per vehicle. Start empty or set `on`. */
export interface DeckProbe {
  /** Streets take priority over embedded tracks. Use `track` to follow the rails. Both modes include ground. */
  on?: 'street' | 'track';
  /** Last contact height. Clear it when the vehicle jumps to a new location. */
  height?: number;
  kind?: 'street' | 'track' | 'ground';
  /** Layer number, undefined on ground. */
  level?: number;
  /** Outward unit normal, undefined on ground. */
  normal?: Point;
}

/** The ground callback also receives vehicle height for queries on neighbouring tiles. */
export type GroundHeight = number | ((x: number, y: number, refZ: number) => number);

/** Plain deck data suitable for structured cloning or transfer. */
export interface PackedDeckSurface {
  format: 1;
  /** Southwest cell origin, cell size in metres and counts east and north. */
  left: number;
  bottom: number;
  cell: number;
  columns: number;
  rows: number;
  hysteresis: number;
  layers: { kind: 'street' | 'track'; level: number }[];
  /** Coordinates in east, north, up order. */
  vertices: Float32Array;
  /** Three vertex indices per triangle. */
  triangles: Uint32Array;
  /** One layer index per triangle. */
  owners: Uint32Array;
  /** Cell offsets in `items` from the southwest in row order, followed by the final end offset. */
  starts: Uint32Array;
  items: Uint32Array;
  /** Buffer list for transfer with postMessage. */
  transfer: ArrayBuffer[];
}

/** Uses the rendered geometry at all levels. Transfer the index from a worker with `pack`. */
export function buildDeckSurface(streets?: DeckLayer[], tracks?: DeckLayer[], options?: {
  /** Required for tracks. Rail top height applies to the whole bed. */
  railHeight?: number;
  /**
   * With a probe, change levels only when the new level is
   * closer by more than this many metres. Defaults to 1.
   */
  hysteresis?: number;
  /** Cell size defaults to 4 m and increases as needed to stay within 1,048,576 cells. */
  cellSize?: number;
}): DeckSurface;

/**
 * Uses the level nearest `refZ` in scene metres. Within 1 m, streets take priority
 * over tracks and both take priority over ground. Otherwise the highest surface wins.
 */
export class DeckSurface {
  private constructor();
  /** Shares the packed buffers. A format mismatch raises TypeError. */
  static fromTransfer(packed: PackedDeckSurface): DeckSurface;
  /** Shares the surface buffers without copying. After transfer, queries on the original surface throw. */
  pack(): PackedDeckSurface;
  /**
   * Returns the nearest level to `refZ`, including ground.
   * A probe adds hysteresis. A large positive reference selects the highest level.
   */
  contactHeight(x: number, y: number, refZ: number, groundHeight: GroundHeight, probe?: DeckProbe): number;
  /**
   * Yaw starts north and turns west. Positive pitch lifts the front and positive roll lifts the left.
   * Wheels over 1 m off the centre plane use its height.
   */
  wheelTilt(x: number, y: number, yaw: number, wheelbase: number, trackWidth: number, refZ: number, groundHeight: GroundHeight, probe?: DeckProbe): { height: number; pitch: number; roll: number };
}

/**
 * Start with a clockwise convex blank. Coordinates run right and down from 0 to 100.
 * Rotate reused symbols clockwise in degrees. The first # receives the variant.
 */
export type PanelDrawing = (
  | [shape: 'rect' | 'disk' | 'poly' | 'line' | 'use', key: string, ...args: number[]]
  | ['word', color: string, text: string, ...box: CaptionBox]
)[];
export type CaptionBox = [x: number, y: number, width: number, capHeight: number, weight: number, tracking: number];
/** A glyph is its advance followed by polylines. Cap height 10. */
export type PanelAlphabet = Record<string, [number, ...number[][]]>;
export interface PanelArt {
  colors: Record<string, Material & { reflective?: boolean }>;
  back: string;
  diameter: number;
  segments: number;
  alphabet: PanelAlphabet;
  symbols: Record<string, PanelDrawing>;
  panels: Record<string, { face: PanelDrawing; variants?: string[] }>;
}
/**
 * Sign models face +X and scale by [1, width, height] in metres.
 * Posts scale by [1, 1, height]. Variable faces add a variant suffix.
 */
export function signModels(art: PanelArt): Required<Pick<Pack, 'materials' | 'finishes' | 'models'>>;
/** Add one caption to a mesh in scene coordinates, using the panel's position, yaw and scale. */
export function panelText(mesh: Mesh, alphabet: PanelAlphabet, panel: Instance, text: string, box: CaptionBox): void;
