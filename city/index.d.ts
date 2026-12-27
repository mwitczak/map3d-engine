import type { Pack, ArchitectureStyle, BridgeStyle, Instance, Material, Mesh, RailStyle, Point, StreetStyle, Tile, TileLight } from '@map3d/engine';

/** A place in scene metres, X east and Y north. */
export type Place = [x: number, y: number];
/** A stable name from the source data. Use either text or a number for one thing. The key of a building also seeds the
 * choice of its colours and lit windows. */
export type Key = string | number;

/** What stands in one piece of a city. Plain JSON data. Fields without a value can be left out. */
export interface City {
  /** Buildings to draw, in this order. */
  buildings: Building[];
  /** Buildings around them that something else draws. They hide windows and block entrances. */
  neighbours?: Building[];
  /** Streets on the ground, to draw and for entrances and balconies to face. Leave out tunnels, and bridges, which are
   * a `Streets` of their own. */
  streets?: Street[];
  /** Ways for walking and cycling away from a street. */
  paths?: Path[];
  /** Places where people cross a street. */
  crossings?: Crossing[];
  /** Outlines of painted traffic islands on this level. */
  hatches?: Hatch[];
  /** Raised central islands for roundabouts on top of street surfaces. */
  roundabouts?: Roundabout[];
  /** Speed humps, raised tables, cushions and rumble strips placed on paved streets. */
  calming?: TrafficCalming[];
  /** Portal frames placed where surface streets enter a tunnel. */
  tunnels?: TunnelPortal[];
  /** Tracks of trams and trains, one for each pair of rails. */
  tracks?: Track[];
  /** Landcover and standing water polygons, clipped cleanly against each other. */
  areas?: LandArea[];
  /** Linear rivers, canals and streams to drape onto the ground. */
  waterways?: Waterway[];
  /** Draped 3D fences, hedges, walls and guard rails. */
  barriers?: Barrier[];
  /** Raised masonry planter beds, optionally topped with shrubs. */
  planters?: Planter[];
  /** Mapped street or park lamps. */
  lamps?: Lamp[];
  /** Mapped traffic signals. */
  signals?: Signal[];
  /** Public transit stops and shelters. */
  stops?: TransitStop[];
  /** Street and park benches. */
  benches?: Bench[];
  /** Bollards and safety posts. */
  bollards?: Bollard[];
  /** Bicycle racks. */
  racks?: BicycleRack[];
  /** Neutral geometric traffic signs. */
  signs?: TrafficSign[];
}

export interface LandArea {
  key?: Key;
  /** Cover role such as `park`, `forest`, `meadow`, `farmland`, `orchard`, `water`, `pavement`, `parking` or `urban`. */
  kind: string;
  /** Outer boundary ring, X east and Y north. */
  outer: Place[];
  /** Inner exclusion rings. */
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

/** A pattern reference. Derived positions or patterns are distinguished from observations. */
export interface Mark {
  code: string;
  derived: boolean;
}

export interface MarkingStyle {
  /** Parallel strokes with offsets measured to the right of a line. A dash and its gap form one period. */
  /** Phase is the start of the dash and glyphPhase the centre of its symbol, in metres within a repeat. */
  lines: Record<string, { offset?: number; width: number; dash?: number; gap?: number;
    phase?: number; glyph?: string; glyphPhase?: number }[]>;
  /** Across an approach, solid by default. A triangle points towards the arriving driver. */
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

/** Instructions in the original direction of the way. Positive offsets lie to its right.
 * Patterns come from the style, with dimensions in metres. Only the host interprets the codes. */
export interface WayPaint {
  /** Distance travelled before the first point. If absent, straight runs use projected world position. */
  station?: number;
  /** A one-way approach even without counted lanes. */
  flow?: 1 | -1;
  /** Offset of the opposing traffic boundary when individual lanes have different widths. */
  divider?: number;
  /** An interval limits a stroke to these distances from the original start of the way. */
  lines?: (Mark & { offset: number; mirror?: boolean; edge?: boolean; interval?: [number, number];
    /** Substitute a guide through a side street only if the matching line continues straight ahead. */
    guide?: string;
    /** A verified lane layout in travel order. Only identical continuations can guide through a bend. */
    connection?: string;
  })[];
  symbols?: (Mark & {
    /** Supply a surveyed position along this way or a repetition interval. */
    at?: Place; repeat?: number;
    offset: number; direction: 1 | -1; phase?: number; scale?: number;
    /** Symbols in one group only appear if all of them fit in the same repeat. */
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
  /** Optional cycle lane material for each side. */
  materials?: { left?: string; right?: string };
}

/** The carriageway of a street with what lies along it. Left and right are as seen along the line. Traffic keeps right. */
export interface Street {
  /** Replaces default separators and arrows, leaving the same lane geometry. */
  paint?: WayPaint;
  /** Centre line of two or more places. Streets join where their lines share a place, not where they only cross. */
  line: Place[];
  /** Name of the street, needed to draw it. Several streets can share one if no piece of the line is there twice. */
  key?: Key;
  /** Names of the places of the line, without a slash. Lines meet where the names agree, so places that share a name
   * must lie together. Without a name, or with null, it is the place itself, rounded to a centimetre. Give names where
   * two tiles can round a place differently. */
  nodes?: (string | null)[];
  /** Metres from kerb to kerb, needed to draw the street. It reaches up to 0.9 m past an end that meets no other street. */
  width?: number;
  /** Widths of the sidewalks behind the kerb. Default 0 for none. */
  walks?: { left?: number; right?: number };
  /** False for gravel or dirt, which has no paint and no crossings. A paved street has kerbs if it is wider than 4 m or
   * has a sidewalk, any other only if it has a sidewalk. Default true. */
  paved?: boolean;
  /** Stays on the ground where `raised` lifts other streets, as a street below a bridge between two ramps. Where the
   * two cross without a common place, the raised one hides it. */
  onGround?: boolean;
  /** Lanes along the line and against it. Without them there are no lane lines. */
  lanes?: { forward?: number; backward?: number };
  /** Widths of cycle lanes inside `width`. They need a `cycleway` in the style. */
  bikes?: { left?: number; right?: number };
  /** Arrows of the lanes, from left to right for their drivers, null for none. Each straight piece of the line that
   * is long enough shows them once. */
  turns?: { forward?: (TurnArrow | null)[]; backward?: (TurnArrow | null)[] };
  /** Marked parking bays drawn along the sides of the carriageway. */
  parking?: { left?: ParkingKind; right?: ParkingKind };
  /** Draw yield triangle rows at the start or end of the street line. */
  yield?: { start?: boolean; end?: boolean };
  /** Draw stop bars at the start or end of the street line. */
  stop?: { start?: boolean; end?: boolean };
  /** Set false to omit manholes and kerb drains along this street. Default true. */
  manholes?: boolean;
  /** False to skip procedural road-side lamps along this street. Default true when paved. */
  lit?: boolean;
  /** Fixture role for procedural lamps along this street. */
  lamp?: 'road' | 'major' | 'park';
}

export type ParkingKind = 'parallel' | 'diagonal' | 'perpendicular';
export type TurnArrow = 'straight' | 'left' | 'right' | 'straight-left' | 'straight-right' | 'merge-left' | 'merge-right';

export interface Path {
  /** Setting paint makes the caller responsible for specifying any crossings. */
  paint?: WayPaint;
  material?: string;
  line: Place[];
  /** Name of the path, needed to draw it. */
  key?: Key;
  /** As for streets. */
  nodes?: (string | null)[];
  /** Metres, needed to draw the path. */
  width?: number;
  /** `path` and `cycleway` lie on the ground. `sidewalk` has the height and finish of the sidewalks of streets.
   * `steps` draws step treads and optional 3D handrails. Default `path`. */
  kind?: 'path' | 'cycleway' | 'sidewalk' | 'steps';
  /** Tread spacing in metres for `steps`. Default 0.4. */
  tread?: number;
  /** Handrail placement along `steps`, or `false` for none. Default `both`. */
  handrail?: false | 'left' | 'right' | 'both';
}

/** Give `at` or `line`. */
export interface Crossing {
  /** Where a crossing follows from mapped paths rather than a surveyed marking. */
  derived?: boolean;
  /** A pedestrian and cycle crossing on one alignment. */
  combined?: boolean;
  /** A place on the centre line of a street, or up to 4 m beside it on the carriageway. Where two streets of one width meet it follows a gentle bend, and
   * where a street splits it stays on the wide side. It is left out if it could belong to several streets. */
  at?: Place;
  /** The way of the people. It is a crossing on each street whose centre line it cuts, if there is room for one. */
  line?: Place[];
  /** Metres along the street, capped by crossingWidth. For a point this requires a markings style. */
  width?: number;
  /** A coloured cycleway with patterned edges when markings are supplied. Without them it needs a line. */
  cycle?: boolean;
  /** False for a crossing without paint, which also keeps other crossings within 2 m from being painted. Default true. */
  marked?: boolean;
  /** True to paint a stop bar ahead of the crossing. */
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

/** One outline with walls and a roof. A building of several parts has one entry for each part, all with the same key. */
export interface Building {
  /** Resolved storeys, exterior faces, openings, materials, attachments and stable panel keys. */
  layout?: import('@map3d/engine').BuildingLayout;
  /** Source facts carried through the adapter. They never affect the legacy style. */
  evidence?: import('@map3d/engine').BuildingSourceEvidence;
  key: Key;
  /** Whole number that tells the parts of a building apart. Default 0. */
  part?: number;
  /** Outer wall line in any direction, open or closed. One that encloses no area draws nothing. */
  outer: Place[];
  /** Courtyards. */
  holes?: Place[][];
  /** Height of the ground floor above scene zero, usually the highest ground along the outline. Default 0. */
  base?: number;
  /** Where the walls start, usually a metre below the lowest ground along the outline. Default `base` - 1.
   * It is not compared with the height of the building. */
  foot?: number;
  /** Offset in metres above `base` where an upper overhanging building part starts, adding a `-Z` soffit underside. */
  minHeight?: number;
  /** Open-ground colonnade with perimeter columns and recessed core below the upper floors. */
  openGround?: boolean | BuildingOpenGround;
  /** 3D projecting crown cornice, inter-floor belt courses, and optional flat-roof parapet. */
  cornice?: boolean | BuildingCornice;
  /** Sloped roof eaves overhang past exterior walls in metres (or `true` for 0.36 m). */
  eaves?: boolean | number;
  /** Explicit balcony configuration overriding `ArchitectureStyle.balconyKinds`. */
  balconies?: boolean | BuildingBalconies;
  /** Ground-floor shopfront fascia, fabric awnings, and optional night glow strip on street walls. */
  shopfront?: boolean | BuildingShopfront;
  /** Entrance canopy and front doorstep placed on the building's street entrance bay. */
  entrance?: boolean | BuildingEntrance;
  /** Roof superstructures (chimneys, dormers, penthouses, HVAC units, skylights). */
  roofDetails?: boolean | BuildingRoofDetails;
  /** Render this outline as an open transit platform and column-supported canopy instead of an enclosed building. */
  canopy?: boolean | BuildingCanopy;
  /** Suppress openings and trim along party walls buried against neighbouring buildings. */
  blindWalls?: boolean | 'auto';
  /** Storeys above ground. Give this, `height` or `wallHeight`. By default it follows from the height.
   * A wall has at most `maxWindowRows` of the style rows of windows, 12 by default, so storeys are drawn taller
   * on higher buildings. */
  levels?: number;
  /** Metres from `base` to the top of the roof, without chimneys. Not together with `wallHeight`. */
  height?: number;
  /** Metres from `base` to the eaves, with the roof on top. By default it follows from `levels`. Walls are at least 2 m high. */
  wallHeight?: number;
  /** Use of the building. `generic`, `house`, `apartments` and `retail` have rules of their own. Any other word
   * gets trim, and balconies if the style lists it in `balconyKinds`. Default `generic`. */
  kind?: string;
  /** False for plain walls, as on sheds and garages. Default true. */
  windows?: boolean;
  /** Entry of `facades` in the style. `glass` also gives wide windows. By default, and
   * for a name that the style does not have, the key picks from `wallPalette`. */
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
  /** `skillion` has a single slope. `pitched` is hipped over a compact outline and gabled over a long one. */
  shape: 'flat' | 'gabled' | 'hipped' | 'pyramidal' | 'dome' | 'skillion' | 'pitched' | 'halfHipped';
  /** Broken slope on a gable or hip. Normalized distance and height satisfy 0 < run < rise < 1. */
  break?: { run: number; rise: number };
  /** Combine simple orthogonal wings. Enabled for resolved layouts without a fixed ridge extent. */
  wings?: boolean;
  /** The shape is a guess. Without `height`, `slope`, `direction` and `orientation` the style's `inferredRoof` then
   * limits the rise, flattens tall buildings and picks the finish. Default false. */
  assumed?: boolean;
  /** Metres from the eaves to the top. By default it follows from the slope, up to 8 m. */
  height?: number;
  /** Rise divided by horizontal run. Default `roofSlope` of the style. */
  slope?: number;
  /** Downhill direction in radians clockwise from north. The ridge lies across it. */
  direction?: number;
  /** Whether the ridge runs along the longest wall or across it. `direction` comes first. Default `along`. */
  orientation?: 'along' | 'across';
  /** One roof over several adjoining houses. Not together with `direction` or `orientation`. */
  ridge?: Ridge;
  /** Entry of `roofMaterials` in the style. Without it, or for a name that the style does not have, an assumed roof
   * with slopes takes a finish from `inferredRoof.palette`, and any other `pitchedRoof` or `flatRoof`. */
  material?: string;
  /** Assumed roofs of the same group get the same finish. Default is the key of the building. */
  group?: Key;
}

/** The ridge that adjoining houses share. Give each house the same one. */
export interface Ridge {
  /** Unit vector along the ridge. */
  axis: Place;
  /** Least and greatest x*axis[0] + y*axis[1] (`along`) and y*axis[0] - x*axis[1] (`across`) over the outlines of
   * all these houses. An extent that does not hold the outline gives a roof far from the walls. Without it each house spans its own outline and `pitched` is gabled. */
  extent?: { along: [number, number]; across: [number, number] };
}

/** Checks and measures the buildings of a city. Bad data fails here with the key of the building. */
export class Buildings {
  /** Style can be omitted when every building and neighbour has a resolved layout. */
  constructor(city: City, style?: ArchitectureStyle, options?: {
    /** Extra rail uprights and window reveals at near detail. Default medium. */
    profile?: 'medium' | 'high';
    /** Whole number for another choice of colours and lit windows. Default 0. */
    seed?: number;
  });
  /** Meshes named `name/key/part/walls`, `/roof`, `/windows` and so on, for a tile. The same data gives the same meshes.
   * With `windowGrid` in the style, windows are panels in `/window-grid` and `/arched/window-grid`, with a material
   * `<grid>/<wall material>`. A panel has six vertices, of which its indices use the first four.
   * Throws a RangeError for a building so far from the scene centre that its windows have no width. */
  meshes(name: string, options?: {
    /** Draw only the building with this key, for example to pick it. */
    only?: Key;
    /** True is the detail `near` and false is `far`. Not together with `detail`. Default true. */
    facades?: boolean;
    /** Resolved layouts retain simplified projections at middle distance and broad panels at far.
     * Legacy facades keep their original three levels. Default `near`. */
    detail?: 'near' | 'middle' | 'far';
    /** Remove optional detail in order, from trim (1) through mandatory shells only (10). Default 0. */
    reduction?: number;
    /** Distant far shells without ground contacts. */
    overview?: boolean;
    /** Maximum plan simplification in metres for distant shells, 0 to 6. Default 0. */
    overviewTolerance?: number;
    /** Keep major stacks and lift housings on exact overview roofs. Default false. */
    landmarks?: boolean;
    /** Most indices to make before a GeometryLimitError. Default 6000000. */
    limit?: number;
  }): Mesh[];
  /** Same as meshes, optionally substituting shared service boxes. The limit includes the expanded corners
   * of every pose. Batches that would add a draw stay expanded. Default poseLimit is zero. */
  geometry(name: string, options?: { only?: Key; facades?: boolean; detail?: 'near' | 'middle' | 'far';
    limit?: number; poseLimit?: number; reduction?: number; overview?: boolean;
    overviewTolerance?: number;
    landmarks?: boolean;
    /** Retain the last requested detail per planned part. With this enabled the city inputs and returned
     * meshes must stay immutable. Default false. */
    reuse?: boolean;
    /** Select named parent keys within one measured neighbourhood. Includes every part of each parent. */
    members?: ReadonlyMap<string, { detail?: 'near' | 'middle' | 'far'; reduction?: number }>;
  }): { meshes: Mesh[]; instances: Instance[]; corners: number };
  /** What these buildings and their neighbours do to the light on a tile, for its `light`: how much of the sky they hide,
   * and the colour of the walls around each place. `bounds` are the least x and y of the tile, then the greatest x and y.
   * Give every building within 56 m of the tile, as one of its own or as a neighbour, so that both sides of a border
   * agree. Nothing if there is none. A tile spans at most 2560 m. */
  light(bounds: [x0: number, y0: number, x1: number, y1: number], options?: {
    /** Colours of the walls by material, such as the `materials` of a pack. Other walls count as light plaster. */
    materials?: Record<string, Pick<Material, 'color'>>;
    /** What else hides the sky, such as bridges and stands. */
    solids?: Solid[];
  }): TileLight | undefined;
}

/** A closed upright body between two heights. The light treats it as solid down to the ground, which lies at `base`.
 * Places more than 5 m inside a wide one get what comes in below `top` from its sides, as under a bridge. */
export interface Solid {
  outer: Place[];
  holes?: Place[][];
  base: number;
  top: number;
  color?: Point;
}

/** The meshes would need more indices than `limit`. */
export class GeometryLimitError extends RangeError {
  readonly code: 'MAP3D_GEOMETRY_LIMIT';
}

/** A sheet of ground of equal cells. Each cell folds from its north-western to its south-eastern corner, so ground drawn
 * with the triangles north-west, south-west, south-east and north-west, south-east, north-east lies just below the streets. */
export interface Ground {
  columns: number;
  rows: number;
  /** Corners of the cells, row by row from the north-western one: `columns` + 1 in a row and `rows` + 1 rows. All cells
   * have one size. A place can be off by a hundredth of a cell. */
  points: Point[];
}

/** Level ground between two opposite corners, as a single cell. */
export function flatGround(from: Place, to: Place, height?: number): Ground;

/** One pair of rails. */
export interface Track {
  /** Name of the track. Each needs its own. */
  key: Key;
  /** Line in the middle between the rails, of two or more places. Tracks join where an end of a piece lies at the same
   * place, rounded to a centimetre. Give all pieces that come near the ground, not cut at its border. */
  line: Place[];
  /** Metres between the middles of the two rails. Default `gauge` of the style. */
  gauge?: number;
  /** Whether a wire hangs above it. Default false: `tramWire` of the style is for the application that fills this in. */
  wire?: boolean;
  /** Strips in which this track is not drawn, such as below a road that lies on top of a cutting. */
  hidden?: { line: Place[]; width: number }[];
}

/** A shape on the map: the outline and then its holes. Its last place is not the first one again. */
export type Area = Place[][];

/** The height of streets or tracks that do not lie on the ground. */
export interface Rise {
  /** Height of the surface below the street at a place where the ground has the height `ground`. It must be the same
   * function for all tiles, without jumps, and `ground` itself where nothing is raised. The surfaces are flat between
   * the folds and the cells of the ground, so it must be straight there: give a curve as short straight parts with
   * folds between them. A height that does not start from `ground` can make tiles differ at their border, because
   * a tile does not know the ground beyond it. */
  height(x: number, y: number, ground: number): number;
  /** Lines, each through two places, along which the height bends. */
  folds?: [Place, Place][];
}

interface Parapets {
  /** Whether the edge at this place has a parapet, asked for each metre. By default all edges have one but the ends of
   * streets. Leave it out beside raised ground, for example. */
  parapet?(place: Place): boolean;
}

/** Where piers can stand. */
export interface Piers {
  /** Whether a pier can stand at a place, with this many metres around its centre. By default it can stand everywhere,
   * also on a street below, which the package does not know. */
  free?(place: Place, radius: number): boolean;
  /** The north-western and the south-eastern corner of the ground in metres of a map, X east and Y north. Piers are
   * counted from its zero, so that they stay in place when the scene has another origin. Default is the scene. */
  map?: [Place, Place];
}

interface StreetOptions {
  ground: Ground;
  /** Metres around the ground up to which the data is complete, for tiles that must meet at their border. A RangeError
   * says if a junction or crossing of this data reaches further. What is missing from the data cannot be checked.
   * Default without this check. */
  margin?: number;
  /** Names of places, as in `nodes`, where a street goes on in a surface that is drawn separately, such as from a ramp
   * to a bridge. A name that this data does not have changes nothing. There it has no kerb across its end. A ramp still ends in a wall, on which the bridge rests. */
  joints?: string[];
  /** Most indices to make before a GeometryLimitError. Default 6000000. */
  limit?: number;
}

/** A planned crossing in metres, after overlap rejection and before clipping. */
export interface PaintedCrossing {
  key: Key;
  at: Place;
  /** Unit vector along the street. Offset to the right by d moves the crossing
   * d * skew along this axis. HalfLength measures along the axis at a fixed offset. */
  axis: Place;
  halfWidth: number;
  halfLength: number;
  skew: number;
  pedestrians: boolean;
  bikes: boolean;
  derived: boolean;
}

/** Streets, sidewalks, paths and what is painted on them, as surfaces that do not overlap. */
export class Streets {
  /** Checks the streets, paths, crossings and details. Bad data fails here with the key of the element. */
  constructor(city: Pick<City, 'streets' | 'paths' | 'crossings' | 'hatches' | 'roundabouts' | 'calming' | 'tunnels'>, style: StreetStyle & StreetDetailStyle);
  /** Meshes for a tile, cut at the border of the ground. Their names, such as `name/road/key/node/node/asphalt`, only
   * tell them apart. The surfaces of streets lie 0.12 m above the ground, sidewalks also `kerbHeight` higher and paths
   * 0.02 m. The same data gives the same meshes. */
  meshes(name: string, options: StreetOptions & {
    /** Also reports nearby crossings outside the tile so a host can place furniture consistently. */
    onCrossing?: (crossing: PaintedCrossing) => void;
    /** `near` draws a kerb as two walls, one above the other. `middle` and `far` save the lower one. Default `near`. */
    detail?: 'near' | 'middle' | 'far';
    /** Lifts streets above the ground, as on a ramp or a bank. Walls close the sides down to the ground, and edges more
     * than 0.8 m above it get a parapet that has its full height from 1.8 m. A path follows the raised
     * surface if it is more than 0.1 m from the ground anywhere along a piece. */
    raised?: Rise & Parapets & { style: BridgeStyle };
  }): Mesh[];
  /** All streets and paths of this data as one bridge: the surfaces with a slab below them, parapets along the edges
   * and, with `pierSpacing` in the style, piers. Use one `Streets` for each bridge. Paths lie as high as sidewalks
   * here, 0.12 m and `kerbHeight` above the surface. */
  bridge(name: string, options: StreetOptions & Rise & Parapets & {
    style: BridgeStyle;
    /** False for none. */
    piers?: false | Piers;
  }): Mesh[];
  /** The ground that the streets, sidewalks and paths cover around a tile, for example to lay tracks in a bridge or to
   * end wires below it. It is not cut at the border. */
  outline(options: Omit<StreetOptions, 'limit'>): Area[];
}

interface TrackOptions {
  ground: Ground;
  /** Areas where these tracks are not drawn, because something else draws them or covers them. */
  off?: Area[];
  /** Areas of bridges above the tracks. No wire is drawn under them. */
  bridgesAbove?: Area[];
  /** Most indices to make before a GeometryLimitError. Default 6000000. */
  limit?: number;
}

interface TrackDetail {
  /** `near` draws the sides of rails and wires. `middle` and `far` draw only their upper faces. Default `near`. */
  detail?: 'near' | 'middle' | 'far';
}

/** Rails with their bed and the wires above them. Use one `Tracks` for the tracks on the ground and one for each bridge
 * or ramp. */
export class Tracks {
  /** Checks the tracks. Bad data fails here with the key of the track. */
  constructor(city: Pick<City, 'tracks'>, style: RailStyle);
  /** Meshes `name/bed`, `name/heads` and `name/wires` for a tile, cut at the border of the ground. The top of the bed
   * lies 0.09 m above the ground and that of the rails 0.12 m and `railHeight`, so rails stand out of a street. */
  meshes(name: string, options: TrackOptions & TrackDetail & {
    /** Lifts the tracks above the ground, as on a bank. The bed gets walls down to the ground. */
    raised?: Rise;
    /** Draws only what lies in these areas and leaves out the sides of the bed, for tracks in a street or on its bridge. */
    on?: Area[];
  }): Mesh[];
  /** All tracks of this data as one bridge of their own, with a slab `name/slab` below the bed and, with `pierSpacing`
   * in the style, `name/piers`. It has no parapets. */
  bridge(name: string, options: TrackOptions & TrackDetail & Rise & {
    style: BridgeStyle;
    /** False for none. */
    piers?: false | Piers;
  }): Mesh[];
  /** Masts that hold the wires of a tile, one at every `mastSpacing` metres, counted along the east-west or the
   * north-south axis, so on a curve they can be up to twice as far apart. The model `mast` of the style stands beside the track and is scaled to `mastOffset` in X and to
   * the height of the wire in Z. It must be one unit in size, with its arm along X. No mast stands on another
   * track of this data, so `mastOffset` must reach over the bed. For a bridge give its height and folds as `raised`: the masts
   * then stand on the ground below. A mast beyond the border of the ground stands as high as the border. */
  masts(name: string, options: Omit<TrackOptions, 'limit'> & {
    /** The same as for `meshes`. */
    raised?: Rise;
    /** Whether a mast can stand at a place and hold the wire at another. If not, it stands on the other side of the
     * track or is left out. By default it can stand everywhere, also in a street, which the package does not know. */
    free?(foot: Place, wire: Place): boolean;
    /** As for piers. */
    map?: [Place, Place];
  }): Instance[];
  /** The ground that the bed covers around a tile. It is not cut at the border. */
  outline(options: Omit<TrackOptions, 'limit' | 'bridgesAbove'>): Area[];
}

/** Landcover areas, linear waterways, crop-row bands and steep slope separation draped over Ground. */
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

/** Draped 3D barriers, planters, transit platforms and street furniture placement. */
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

/** Where the surroundings of a scene lie and what they look like. All sizes are in metres. */
export interface HorizonShape {
  /** Area of the detailed tiles, which stays empty: a radius around `center`, or the north-western and the
   * south-eastern corner. Give this or `edge`. */
  inner?: number | [Place, Place];
  /** Border of the detailed tiles as a closed line in any direction, with the height of each point. The ring starts at
   * exactly these points. Pieces longer than two cells get more points in between. All of it must be visible from
   * `center`. */
  edge?: Point[];
  /** Default is the middle of the inner area, and [0, 0] for a radius. */
  center?: Place;
  /** Radius of the outer border around `center`. */
  outer: number;
  /** Size of the cells at the inner edge. They grow with the distance. Default is 1/160 of the length of the edge, at
   * least 20. */
  cell?: number;
  /** Distance of the points on the edge of a rectangular `inner`. Give the cell size of the detailed ground, so that
   * both have the same points. Default `cell`. */
  step?: number;
  /** Height of the ground around the detailed tiles, and on the edge if there is no `edge`. Default is level ground: the
   * mean height of `edge`, or 0. */
  height?(x: number, y: number): number;
  /** Distance over which a difference between `edge` and `height` fades out. Default a third of the width of the ring. */
  blend?: number;
  /** Hills on top of that, which start flat at the inner edge. `height` is that of the highest ones: by default 0 with a
   * `height` function and else 1/50 of the width of the ring. `size` is the distance between hills. */
  hills?: { height?: number; size?: number };
  /** Kind of land in the cell around a place. `urban` gets buildings, `forest` gets trees, and any kind takes its finish
   * from `cover` of the style. By default the seed makes a town that thins out, woods and open land. */
  cover?(x: number, y: number): string | undefined;
  /** `reach` is where a town made by the seed ends, by default half of the width of the ring, and `share` how much of
   * the land it takes at the inner edge, from 0 to 1, by default about 0.6. `height` is that of the lowest and the
   * highest buildings, also with `cover`. Default [6, 18]. */
  town?: { reach?: number; share?: number; height?: [number, number] };
  /** Rough share of the open land that woods made by the seed take, from 0 to 1. Default 0.3. */
  woods?: number;
  /** Depth of a wall below the inner edge, which hides small gaps between the two grounds. Default 2, and 0 for none. */
  skirt?: number;
}

/** Materials of the surroundings. */
export interface HorizonStyle {
  terrain: string;
  /** Finish of the ground by kind. Without one it is `terrain`. The seed uses `urban`, `forest`, `meadow`,
   * `farmland` and `grass`. */
  cover?: Record<string, string>;
  /** Walls of buildings. Without them there are none. */
  walls?: string[];
  /** Pitched roofs of low buildings. Without them all are flat. */
  roofs?: string[];
  /** Default is the first of `roofs`, or else the wall. */
  flatRoof?: string;
  /** Tree crowns. Without it there are none. */
  canopy?: string;
}

/** Simple surroundings from the border of the detailed tiles to the horizon, as one sheet of ground without gaps. */
export class Horizon {
  /** Lays the ground. Bad data fails here. The seed is a whole number, by default 0. */
  constructor(shape: HorizonShape, style: HorizonStyle, options?: { seed?: number });
  /** Height of the drawn ground at a place, or null outside of the ring. */
  height(x: number, y: number): number | null;
  /** Complete tiles `name/0`, `name/1` and so on, one for each sector counterclockwise. The same data gives the same
   * tiles. */
  tiles(name: string, options?: {
    /** Number of tiles, so that the renderer can skip those out of view. Default 8. */
    sectors?: number;
    /** Most indices of all tiles together before a GeometryLimitError. Default 6000000. */
    limit?: number;
  }): Tile[];
}

/** Meshes on which vehicles stand, as `Streets` or `Tracks` made them. */
export interface DeckLayer {
  /** What one call of `meshes` or `bridge` returned, for any `detail`. Walls, parapets, handrails, piers, tunnel
   * portals and wires in it do not count. Without other meshes, such as buildings: their roofs would count. */
  meshes: Mesh[];
  /** Whole number that a `DeckProbe` tells, such as 1 for a bridge. It does not change which height is found.
   * Default 0. */
  level?: number;
}

/** One vehicle between two queries. Start with an empty object, or one with `on`, and give the same one each time. */
export interface DeckProbe {
  /** Only streets or only tracks count, besides the ground. By default both do, and where a track lies in a street the
   * street counts. Use `track` for trams and trains: they then stand on the rails and not on the street. */
  on?: 'street' | 'track';
  /** The height that was found. The next query keeps to it, so remove it when the vehicle jumps to another place. */
  height?: number;
  /** What was found there. */
  kind?: 'street' | 'track' | 'ground';
  /** `level` of the layer that was found, undefined on the ground. */
  level?: number;
  /** Unit vector away from the surface that was found, undefined on the ground. */
  normal?: Point;
}

/** Height of the ground, as a number or for each place. The function also gets the height of the vehicle there, so
 * it can ask the surface of the neighbouring tile. */
export type GroundHeight = number | ((x: number, y: number, refZ: number) => number);

/** A `DeckSurface` as plain data for `postMessage` or `structuredClone`. */
export interface PackedDeckSurface {
  format: 1;
  /** South-western corner of the cells, their size in metres and how many there are to the east and to the north. */
  left: number;
  bottom: number;
  cell: number;
  columns: number;
  rows: number;
  hysteresis: number;
  layers: { kind: 'street' | 'track'; level: number }[];
  /** Three numbers for each place: X east, Y north, Z up. */
  vertices: Float32Array;
  /** Three places for each triangle. */
  triangles: Uint32Array;
  /** The layer of each triangle. */
  owners: Uint32Array;
  /** Where the triangles of each cell start in `items`, row by row from the south-west, and the end of the last one. */
  starts: Uint32Array;
  items: Uint32Array;
  /** The buffers above, for the list of things to transfer. */
  transfer: ArrayBuffer[];
}

/** Indexes the surfaces of streets, sidewalks, paths and tracks on all levels by place. It uses the meshes that are
 * drawn, so heights, ramps, folds and bridges agree with the picture. Make it where the meshes are made, for example
 * in a worker, and send it on with `pack`. */
export function buildDeckSurface(streets?: DeckLayer[], tracks?: DeckLayer[], options?: {
  /** `railHeight` of the `RailStyle`, needed with tracks. A track is as high as its rails over the whole bed. */
  railHeight?: number;
  /** A vehicle with a `DeckProbe` changes to another level only if that is nearer to it by more than this many metres.
   * Default 1. */
  hysteresis?: number;
  /** Metres of the cells of the index. They are larger if there would be more than about a million. Default 4. */
  cellSize?: number;
}): DeckSurface;

/** The height of what a vehicle stands on, where streets and tracks can lie above one another.
 *
 * Places are in scene metres, X east and Y north, and heights are Z. Surfaces within 1 m of height are one level, on
 * which a street hides a track, both hide the ground and otherwise the highest one counts. Of several levels, the
 * ground among them, the one nearest to `refZ` counts. */
export class DeckSurface {
  private constructor();
  /** The surface that `pack` gave, on the same buffers. Throws a TypeError for data of another format. */
  static fromTransfer(packed: PackedDeckSurface): DeckSurface;
  /** Plain data on the buffers of this surface, without a copy: `postMessage(packed, packed.transfer)`. After a
   * transfer this surface throws an Error for each query. */
  pack(): PackedDeckSurface;
  /** Height of the surface at a place for a vehicle at the height `refZ`, or the height of the ground where there is no
   * surface near that height. `refZ` is usually the last height of the vehicle, and a very large number finds the
   * highest surface. Without a `probe` the nearest level always counts. */
  contactHeight(x: number, y: number, refZ: number, groundHeight: GroundHeight, probe?: DeckProbe): number;
  /** How a vehicle with four wheels stands. `x` and `y` are its middle and `yaw` is that of an `Actor`: 0 looks north
   * and a positive one turns to the west. The height is that of the middle between the wheels. `[pitch, roll]` are the
   * `tilts` of a frame: a positive pitch lifts the front and a positive roll the left side. The `probe` is for the
   * middle of the vehicle. A wheel more than 1 m off the plane of the surface in the middle, as over the edge of a
   * bridge, stays in that plane. */
  wheelTilt(x: number, y: number, yaw: number, wheelbase: number, trackWidth: number, refZ: number, groundHeight: GroundHeight, probe?: DeckProbe): { height: number; pitch: number; roll: number };
}

/** A clockwise convex blank first, then ink, strokes or nested symbols.
 * Coordinates run right and down on a grid from 0 to 100. A disk has radii,
 * a rectangle has dimensions and an optional chamfer. A 'use' has a target
 * rectangle and optional clockwise rotation in degrees about its centre.
 * The first # in a word receives the variant. */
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
/** Model ids are sign-post, sign-<key> and, for variable faces, sign-<key>-<variant>.
 * A panel faces +X with scale [1,width,height] in metres. Its post scales by [1,1,height]. */
export function signModels(art: PanelArt): Required<Pick<Pack, 'materials' | 'finishes' | 'models'>>;
/** Add one caption to a mesh in scene coordinates, using the panel's position, yaw and scale. */
export function panelText(mesh: Mesh, alphabet: PanelAlphabet, panel: Instance, text: string, box: CaptionBox): void;
