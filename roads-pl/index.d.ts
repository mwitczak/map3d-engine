/** All dimensions are metres, except the speed threshold in km/h. */
interface Regime {
  line: string;
  arrowPitch: number;
  suffix: string;
  hatch: string;
  busLength: number;
}

interface PaintMaterial {
  color: [number, number, number];
  roughness: number;
  finish: 'asphalt' | 'wornAsphalt';
}

export interface Markings {
  signs: Signs;
  version: 1;
  palette: Record<'lane' | 'crossing' | 'cycleway', PaintMaterial>;
  rules: {
    fastAbove: number;
    fastClasses: string[];
    throughClasses: string[];
    plainClasses: string[];
    minTwoWay: number;
    minUncounted: number;
    minMotorLane: number;
    minBikeLane: number;
    bikeLane: number;
    trackOneWay: number;
    trackTwoWay: number;
    shared: number;
    segregated: number;
    cycleShare: number;
    cycleMini: number;
    arrowMini: number;
    oneWayCrossing: number;
    twoWayCrossing: number;
    walkCrossing: number;
    edgeInset: number;
    short: Regime;
    long: Regime;
    arrowRows: number;
    divider: string;
    closed: string;
    special: string;
    entry: string;
    guide: string;
    wideGuide: string;
    asymmetric: string;
    fastEdge: string;
    openEdge: string;
    cycleDivider: string;
    arrows: Record<string, string>;
    controls: Record<string, string>;
    aliases: Record<string, string>;
    edges: Record<string, string>;
    pedestrian: string;
    cycleCrossing: string;
    bus: string;
    busPitch: number;
    busGap: number;
    busEnds: { inset: number; spacing: number; reach: number };
    bicycle: string;
    pedestrians: string;
    cyclePitch: number;
    cycleStagger: number;
    symbolGap: number;
    islandSlope: number;
  };
  patterns: {
    lines: Record<string, { offset?: number; width: number; dash?: number; gap?: number;
      phase?: number; glyph?: string; glyphPhase?: number }[]>;
    rows: Record<string, { depth: number; width?: number; gap?: number; triangle?: boolean }>;
    glyphs: Record<string, { width: number; length: number; polygons: [number, number][][][] }>;
    hatches: Record<string, { width: number; gap: number; border: number; slope: number }>;
    crossing: {
      stripe: number; gap: number; block: number; blockGap: number;
      before: string; setback: number; cycleSetback: number; minWalk: number; maxSkew: number;
    };
  };
}

/** Choose once for the view. Both versions use the same positions and dimensions. */
export function manifest(detail?: 'full' | 'compact'): Markings;

type Drawing = (
  | [shape: 'rect' | 'disk' | 'poly' | 'line' | 'use', key: string, ...args: number[]]
  | ['word', color: string, text: string, x: number, y: number, width: number, height: number, weight: number, tracking: number]
)[];
/** W, D, S, M, MI in descending order. Dimensions in metres. */
export interface Signs {
  resolution: Record<'compact' | 'full', number>;
  segments: number;
  colors: Record<string, { color: [number, number, number]; roughness: number; metallic: number; reflective?: boolean }>;
  back: string;
  codes: Record<'give_way' | 'stop' | 'circle' | 'priority' | 'limit' | 'oneWay' | 'noEntry' | 'bus_stop' |
    'walk' | 'cycle' | 'combined' | 'bicycles' | 'pedestrians' | 'except' | 'distance' | 'children', string>;
  groups: Record<string, number>;
  diameter: number;
  alphabet: Record<string, [number, ...number[][]]>;
  symbols: Record<string, Drawing>;
  panels: Record<string, { face: Drawing; size: string; ratio: number; variants?: string[] }>;
  widths: Record<string, number[]>;
  mounting: {
    clearance: number; shoulder: number; gap: number; yaw: number; inset: number;
    crossing: number; approach: number; entry: number; setback: number;
    spacing: [number, number, number];
  };
  street: { minWidth: number; maxWidth: number; height: number; caption: string };
}
