import type { Source, Material, Mesh, Instance, Part, Camera, Scene, TileCost, StreamingRenderer, TileLight, Point } from './index.js';

export type XY = [number, number];
export type Scalar = string | number | boolean;
export type Interval = [number, number];
export type Origin = 'mapped' | 'register' | 'measured' | 'estimated' | 'derived' | 'default';
export interface Fact<T> { value: T; origin: Origin; source?: string }
export interface Outline { outer: XY[]; holes?: XY[][] }
export interface ContextEvidence {
  complete: boolean;
  registerStatus?: 'missing' | 'empty' | 'ready';
  landStatus?: 'missing' | 'empty' | 'ready';
  coverage1000?: number;
  neighbourCount?: number;
  landKnown1000?: number;
  landFractions1000: Record<string, number>;
  district?: string;
  parcel?: string;
  groups: Record<string, string>;
  groupFacts: Record<string, Scalar>;
}
export interface FaceEvidence {
  ring: number; edge: number; lengthCm: number;
  streetDistanceCm?: number; facing1000?: number; exposedHeightCm?: number;
  sharedIntervalsCm: Interval[]; neighbours?: string[]; roleHints: string[];
}
export interface RoofEquipment {
  key: string;
  kind: 'solar' | 'window' | 'dormer' | 'stack' | 'service';
  /** Absolute centre in the evidence frame. Width along the ridge, horizontal depth, height. */
  atCm: XY; sizeCm: [number, number, number]; columns?: number; rows?: number;
}
interface BuildingFacts {
  year?: Fact<number>; levels10?: Fact<number>; roofLevels10?: Fact<number>; minLevel10?: Fact<number>;
  heightCm?: Fact<number>; wallHeightCm?: Fact<number>; roofMedianCm?: Fact<number>; minHeightCm?: Fact<number>;
  baseCm?: number; footCm?: number;
  roof: {
    form?: Fact<string>; heightCm?: Fact<number>; pitchDeg10?: Fact<number>; directionDeg10?: Fact<number>;
    orientation?: Fact<'along' | 'across'>; material?: Fact<string>; color?: Fact<string>;
  };
  wall: { material?: Fact<string>; color?: Fact<string> };
  attributes: Record<string, Scalar>;
  equipment?: RoofEquipment[];
  sourceKey?: string; parent?: string; part?: string;
}
export interface BuildingSourceEvidence extends Partial<BuildingFacts> {
  version?: 1; key?: string; parentOutline?: Outline; context?: Partial<ContextEvidence>;
}
export interface BuildingEvidence extends BuildingFacts {
  key: string; anchorCm: XY; ownerAnchorCm?: XY;
  /** Canonical complete rings in centimetres. */
  outline: Required<Outline>;
  areaDm2: number; perimeterCm: number; longCm: number; shortCm: number;
  compactness1000: number; rectangularity1000: number; axisDeg10: number;
  faces: FaceEvidence[]; context: ContextEvidence;
}
export interface BuildingPair {
  a: string; b: string; gapCm: number; axisDifferenceDeg10: number; sharedCm: number; relativeDepthCm: number;
  barriers: string[]; attributes: Record<string, Scalar>;
}
export interface BuildingSite {
  format: 1; evidenceVersion: number; release: string; frame: string; groupRevision?: string;
  buildings: BuildingEvidence[]; pairs: BuildingPair[];
}
export interface BuildingFeature extends Outline {
  key: string | number; part?: number; evidence?: BuildingSourceEvidence;
  whole?: Outline; clipped?: boolean; base?: number; foot?: number;
  facade?: string; kind?: string; levels?: number; height?: number; wallHeight?: number; minHeight?: number;
  roof?: { shape: string; assumed?: boolean; height?: number; slope?: number; direction?: number; orientation?: string; material?: string };
}
/** Input rings, streets and parcels use scene metres. The sampler receives absolute metres in the fixed frame. */
export function buildingSite(city: {
  buildings: readonly BuildingFeature[];
  streets?: readonly { line: XY[]; onGround?: boolean }[];
  tracks?: readonly { line: XY[] }[]; waterways?: readonly { line: XY[] }[];
}, options: {
  release: string; frame: string; originCm?: XY; groupRevision?: string; complete?: boolean;
  registerStatus?: ContextEvidence['registerStatus']; landStatus?: ContextEvidence['landStatus'];
  landCover?: (east: number, north: number) => string | number | undefined;
  parcels?: readonly (Outline & { key: string | number })[];
  /** Rounding uncertainty of a shared parcel boundary, 0..50 cm. Defaults to 1 cm. */
  parcelToleranceCm?: number;
  barriers?: readonly { kind: string; line: XY[] }[];
}): BuildingSite;

export interface BuildingManifest {
  format: 1; generator: 1; packId: string; packHash: string; minEngine: string;
  preset: string; profile: 'medium' | 'high'; rules: string; rulesHash: string;
}
export type Predicate =
  | { op: 'present' | 'missing'; field: string }
  | { op: 'eq'; field: string; value: Scalar }
  | { op: 'in'; field: string; values: Scalar[] }
  | { op: 'range'; field: string; value: Interval }
  | { op: 'lt' | 'le' | 'gt' | 'ge'; field: string; value: number }
  | { op: 'all' | 'any'; terms: Predicate[] }
  | { op: 'not'; term: Predicate };
export interface ScoreTerm { when: Predicate; points: number; reason?: string }
export interface WeightedChoice<T> { value: T; weight: number; randomKey: number }
export interface ClassRule {
  id: string; randomKey: number; rank: number; eligible: Predicate; base: number;
  terms: ScoreTerm[]; template: string; variants?: WeightedChoice<string>[]; tie?: Predicate; protected?: Predicate;
}
export interface GroupRule {
  id: string; randomKey: number; mode: 'components' | 'anchorAssignment' | 'patch';
  member: Predicate; anchor?: Predicate; pair?: Predicate; terms?: ScoreTerm[]; threshold?: number;
  /** Components count all members. Anchor assignments count auxiliaries,
   * excluding the anchor. The span always includes every footprint. */
  maxMembers?: number; maxSpanCm?: number; patchSizeCm?: number; shareRoof?: boolean;
  inheritance?: Record<string, number>;
}
export type RoofForm = 'flat' | 'gabled' | 'hipped' | 'pyramidal' | 'skillion' | 'dome' | 'pitched' | 'halfHipped';
export interface RoofTemplate {
  form: RoofForm; pitchDeg10?: Interval; riseCm?: Interval; maxRiseCm?: number;
  break?: { run1000: number; rise1000: number }; eavesCm: number; parapetCm: number; materialSet: string;
}
export type FaceRole = 'street' | 'rear' | 'side' | 'end' | 'court' | 'party';
export interface OpeningTemplate {
  widthCm: number; heightCm: number; sillCm: number; grid?: string; glass?: string; surroundCm?: number;
}
export interface BayTemplate {
  role: 'window' | 'entrance' | 'stair' | 'shop' | 'door' | 'blank' | 'balcony' | 'recess';
  widthCm: number; opening?: OpeningTemplate; wallRole?: string; attachment?: string;
}
export interface FacadeBand {
  faces: FaceRole[]; floors: { first: number; last?: number }; heightCm?: number; nominalBayCm: number;
  pattern: BayTemplate[]; repeat: 'fit' | 'section' | 'once'; marginCm: number;
  align: 'start' | 'center' | 'end'; materialSet?: string; when?: Predicate;
}
export type AttachmentOp = 'box' | 'band' | 'canopy' | 'balcony' | 'recess' | 'parapet' | 'dormer' | 'stack' | 'roofBox' | 'roofLight' | 'column' | 'soffit';
export type BuildingDetail = 'near' | 'middle' | 'far';
type Triple = [number, number, number];
export interface AttachmentTemplate {
  id: string; randomKey: number; op: AttachmentOp;
  anchor: 'bay' | 'floor' | 'corner' | 'edge' | 'ridge' | 'slope' | 'roof' | 'section';
  faces?: FaceRole[]; sizeCm: Triple; offsetCm?: Triple; firstFloor?: number;
  every?: number; maxCount: number; probability1000: number; material: string; secondaryMaterial?: string;
  style?: 'solid' | 'railing' | 'enclosed'; priority: number; minimumDetail: BuildingDetail;
  clearanceCm: number; model?: string; when?: Predicate; optional?: boolean;
}
export interface BuildingTemplate {
  id: string; randomKey: number; storeyHeightCm: Interval; groundHeightCm?: Interval; levelRange: Interval;
  plinthCm?: Interval; roofs: WeightedChoice<RoofTemplate>[]; walls: WeightedChoice<string>[];
  bands: FacadeBand[]; attachments: AttachmentTemplate[]; maxRows: number;
  groupInheritance?: Record<string, number>; seamMaterial?: string; accentMaterial?: string; parapetMaterial?: string;
}
export interface BuildingProgram {
  format: 1; randomKey?: number; vocabulary: string[];
  fields?: { id: string; choices: { when: Predicate; value: Scalar }[] }[];
  contexts: ClassRule[]; classes: ClassRule[]; groups: GroupRule[];
  palettes: Record<string, WeightedChoice<string>[]>; templates: Record<string, BuildingTemplate>;
  thresholds: Record<string, number>; fallback?: string;
  roofForms?: Record<string, { shape: RoofForm; break?: RoofTemplate['break'] }>;
  roofMaterials?: Record<string, string>; wallMaterials?: Record<string, string>;
  colorNames?: Record<string, Triple>; equipmentMaterials?: Record<string, string>; landGroups?: Record<string, string[]>;
  flatSet?: string; pitchedSet?: string; patchSizeCm?: number;
}
export interface ResolvedBay extends Pick<BayTemplate, 'role' | 'wallRole' | 'attachment'> {
  width: number;
  opening?: { width: number; height: number; sill: number; surround: number; grid?: string; glass?: string };
}
export interface ResolvedBand extends Pick<FacadeBand, 'align' | 'repeat' | 'floors'> {
  nominalBay: number; margin: number; height?: number; material?: string; pattern: ResolvedBay[];
}
export interface ResolvedFace {
  key: string; ring: number; edge: number; role: FaceRole; bands: ResolvedBand[]; coveredIntervals: Interval[];
  /** Ground elevations at regular intervals along this edge, including both ends. */
  grade?: number[];
  obstructions: { key: string; interval: Interval; bottom: number; top: number }[];
}
export interface ResolvedAttachment extends Omit<AttachmentTemplate, 'id' | 'randomKey' | 'sizeCm' | 'offsetCm' | 'clearanceCm' | 'when' | 'optional'> {
  key: string; size: Triple; offset: Triple; clearance: number; seed: number;
  firstFloor: number; every: number; at?: XY; columns?: number; rows?: number; modelParts?: Part[];
}
export interface BuildingLayout {
  wallMaterial: string; roofMaterial: string; storeyHeights: number[]; faces: ResolvedFace[];
  attachments: ResolvedAttachment[]; maximumProjection: number;
  panelSeed: number; maxRows: number; plinth: number; parapet: number;
  seamMaterial?: string; accentMaterial?: string; parapetMaterial?: string;
}
export interface BuildingPlan extends BuildingLayout {
  key: string; part: number; sourceKey: string; parent: string; ownerAnchorCm: XY;
  context: string; archetype: string; template: string; groups: Record<string, string>;
  levels: number; roofLevels: number; height?: number; wallHeight?: number; minHeight: number;
  base: number; foot: number; eaves: number;
  roof: {
    shape: RoofForm; height: number; slope: number; wings?: boolean; direction?: number; orientation?: 'along' | 'across';
    ridge?: { axis: XY; extent?: { along: Interval; across: Interval } }; break?: { run: number; rise: number };
  };
  provenance: {
    generator: number; programVersion: string; programDigest: string; evidenceVersion: number; sourceRelease: string;
    confidence: number; score: number; contextScore: number; contextMargin: number; reasons: string[];
    year?: Fact<number>; registerSource?: string; registerEra?: Scalar; mappedRoof?: string;
  };
}
export interface ArchitectureRevision {
  evidenceVersion: number; sourceRelease: string; frame: string; programVersion: string; programDigest: string;
  presetKey: number; packHash: string; profile: 'medium' | 'high'; worldSeed: number; groupRevision: string;
  /** All resolved source hashes and priorities, including any exact colour bank. */
  sources: Pick<Source, 'sha256' | 'priority'>[];
}
export interface CompiledBuildings {
  format: 1; generator: 1; revision: ArchitectureRevision; plans: BuildingPlan[]; colorSource?: Source;
}
export interface BuildingEntry extends Required<Outline>, Pick<BuildingPlan, 'part' | 'levels' | 'roof' | 'base' | 'foot' |
  'minHeight' | 'height' | 'wallHeight' | 'eaves'> {
  key: string;
  layout: BuildingLayout;
}
export interface BuildingProjection {
  originCm?: XY;
  /** Terrain in local metres for doorways. No effect on measured heights or elevated floors. */
  ground?(x: number, y: number): number;
}
/** Project the complete immutable release into a city. The returned layouts share immutable plan data. */
export function buildingEntries(site: BuildingSite, compiled: CompiledBuildings, options?: BuildingProjection): BuildingEntry[];
export interface ValidatedBuildingProgram {
  readonly manifest: Readonly<BuildingManifest>;
  readonly materials: Record<string, Material>;
  dispose(): void;
}
export class BuildingProgramError extends TypeError {
  readonly kind: 'Integrity' | 'Rules' | 'Resources' | 'Evidence';
}
export function readBuildingProgram(manifest: BuildingManifest, sources: readonly Source[]): Promise<ValidatedBuildingProgram>;
export function compileBuildings(site: BuildingSite, program: ValidatedBuildingProgram, seed?: number,
  options?: { colorLimit?: number }): Promise<CompiledBuildings>;

export type BuildingTier = 'medium' | 'ultra';
type BudgetLevel = BuildingDetail | 'overview';
type BuildingBox = [number, number, number, number];
type Frustum = Pick<Camera, 'eye' | 'target' | 'up' | 'fovY' | 'near' | 'far'>;
export function buildingDetail(distance: number, previous?: BuildingDetail): BuildingDetail;
export interface BuildingView {
  polygon: XY[]; bounds: BuildingBox | null; bins: XY[];
}
export function buildingOverview(camera: Frustum, aspect: number,
  options?: { originCm?: XY; ground?: number; top?: number; maxDistance?: number }): BuildingView;
export interface BuildingBounds extends Required<Outline> {
  key: string; parent: string; part: number; sourceKey: string; archetype: string;
  owner: XY; bin: XY; box: BuildingBox; bounds: BuildingBox; bottom: number; top: number; projection: number;
}
export interface BuildingPick extends BuildingBounds {
  tile: string; path: string; overview: boolean; detail: BuildingDetail; requested: BuildingDetail; reduction: number;
}
export interface BuildingSnapshotRevision extends ArchitectureRevision {
  originCm: XY; evidenceStatus: string[]; colorHash: string;
}
export interface BuildingRelease {
  readonly revision: BuildingSnapshotRevision;
  readonly items: readonly { entry: BuildingEntry; pick: BuildingBounds; extent: { owner: XY; bin: XY; bounds: BuildingBox } }[];
}
export function buildingRelease(site: BuildingSite, compiled: CompiledBuildings, options?: BuildingProjection): BuildingRelease;
export function pickBuilding(records: readonly BuildingPick[], point: XY | Point, options?: { projections?: boolean }): BuildingPick | undefined;
export interface BuildingRay { origin: Point; direction: Point }
export interface BuildingRayOptions { near?: number; far?: number; projections?: boolean }
export interface BuildingHit { building: BuildingPick; point: Point; distance: number }
export function pickBuildingRay(records: readonly BuildingPick[], ray: BuildingRay, options?: BuildingRayOptions): BuildingHit | undefined;
export function buildingCutaway(records: readonly BuildingPick[], camera: Pick<Camera, 'eye' | 'cutaway'>): BuildingPick[];

interface BuildingCharge { corners: number; bytes: number; contacts: number; poses: number }
export interface BuildingBudget {
  bins: Record<BudgetLevel, BuildingCharge>; corners: number; bytes: number; peakBytes: number; radius: number;
}
export function buildingBudget(tier?: BuildingTier): BuildingBudget;
export class BuildingBudgetError extends RangeError {
  constructor(resource: string, required: number, limit: number, id: string);
  readonly resource: string; readonly required: number; readonly limit: number; readonly id: string;
}
interface BuildingBin {
  id: string; detail: BudgetLevel; capacity: number; promoted: boolean;
}
interface BuildingMember { key: string; detail: BuildingDetail }
interface BuildingTaskRevision extends BuildingSnapshotRevision { detailPlanRevision: string }
export interface BuildingTask {
  /** One render owner may use several independently packed buffers, committed together. */
  id: string; owner: string; generation: number; revision: BuildingTaskRevision; namespace: string;
  entries: BuildingEntry[]; neighbours: BuildingEntry[]; overview: boolean; lightBounds?: BuildingBox;
  bins: (BuildingBin & { limit: number; poseLimit: number; members: (BuildingMember & { rank: number })[] })[];
}
export interface BuildingOwner {
  /** Buffer ID and its canonical render owner. */
  id: string; owner: string; generation: number; revision: BuildingTaskRevision; cost: TileCost;
  accounting: (BuildingBin & BuildingCharge & { limit: number; mandatory: number;
    selection: (BuildingMember & { reduction: number })[] })[];
  /** CPU milliseconds for this generation, including all attempts to fit the budget. */
  timings: { geometry: number; lighting: number; packing: number };
  lightCached?: boolean;
}
export interface BuildingResult extends BuildingOwner { packed: ArrayBuffer }
export interface BuildingBuilder {
  readonly lightCacheBytes: number;
  /** Conservative charge for complete geometry selections kept for reuse, up to 240000 corners. */
  readonly cachedCorners: number;
  readonly sharedModelBytes: number;
  build(task: BuildingTask): BuildingResult;
  dispose(): void;
}
/** Structural interface so the engine has no runtime dependency on a geometry package. */
export interface BuildingGeometryConstructor {
  new (city: { buildings: BuildingEntry[]; neighbours: BuildingEntry[] }, style: undefined,
    options: { seed: number; profile: 'medium' | 'high' }): {
    geometry(name: string, options: { members: ReadonlyMap<string, { detail: BuildingDetail; reduction: number }>;
      overview: boolean; limit: number; poseLimit: number; reuse?: boolean;
      /** Maximum survey simplification in metres, 0..6 for overview shells. */
      overviewTolerance?: number;
      /** Keep skyline landmarks on a full-resolution overview footprint. */
      landmarks?: boolean }): { meshes: Mesh[]; instances: Instance[]; corners: number };
    light(bounds: BuildingBox, options: { materials: Record<string, Material> }): TileLight | undefined;
  };
}
export function createBuildingBuilder(options: { scene: Scene; Buildings: BuildingGeometryConstructor }): Promise<BuildingBuilder>;

export interface BuildingStreamOptions {
  scene: Scene;
  /** Supply a constructor for local generation or an asynchronous builder for transferred tasks. */
  Buildings?: BuildingGeometryConstructor;
  build?: (job: BuildingTask, signal: AbortSignal) => BuildingResult | Promise<BuildingResult>;
  tier?: BuildingTier;
  /** 600 m centred owners by default. 256 uses the SDK's half-open grid. */
  grid?: 600 | 256;
  namespace?: string; instancing?: boolean; concurrency?: number;
  limits?: { binCorners?: number; corners?: number; bytes?: number; peakBytes?: number; sceneCorners?: number; sceneBytes?: number };
  /** Only grant this if the rest of the scene has verified headroom. Capped at 10%. */
  overflow?: { corners: number; bytes: number };
}
export interface BuildingRequest {
  focus?: XY | Point; owners?: readonly XY[]; radius?: number; lighting?: boolean;
  /** Without 'owners' or 'radius', selects only the distant stream. */
  overview?: { camera: Frustum; aspect: number; ground?: number; maxDistance?: number };
  /** Minimum reservation for other layers. Live renderer totals are checked again after generation. */
  reserved?: { corners?: number; bytes?: number; pendingBytes?: number };
  signal?: AbortSignal;
}
export interface BuildingPresentation {
  readonly generation: number; readonly revision?: BuildingSnapshotRevision; readonly cover?: BuildingView;
  readonly owners: readonly (BuildingOwner & { changed: boolean })[];
  readonly picks: readonly BuildingPick[];
  readonly bins: readonly (BuildingBin & BuildingCharge & { fragments: number; mandatory: number; borrowed: number })[];
  readonly corners: number; readonly bytes: number; readonly peak: number; readonly staged: number; readonly borrowed: number;
  readonly other?: { corners: number; bytes: number; pendingBytes: number };
}
export interface BuildingStream {
  /** Cumulative calling-thread milliseconds for planning, dispatch, replies and admission.
   * Includes synchronous builders. Excludes waiting for workers and renderer uploads. */
  readonly preparationMs: number;
  readonly presented: BuildingPresentation;
  update(release: BuildingRelease, request?: BuildingRequest): Promise<BuildingPresentation>;
  pick(point: XY | Point, options?: { projections?: boolean }): BuildingPick | undefined;
  pickRay(ray: BuildingRay, options?: BuildingRayOptions): BuildingHit | undefined;
  feature(meshOrInstanceId: string): BuildingPick | undefined;
  cutaway(camera: Pick<Camera, 'eye' | 'cutaway'>): BuildingPick[];
  clear(): Promise<void>;
  dispose(): Promise<void>;
}
export function createBuildingStream(renderer: Pick<StreamingRenderer, 'replaceTiles' | 'removeTile'> & Partial<Pick<StreamingRenderer, 'tileMemory' | 'tileCorners'>>,
  options: BuildingStreamOptions): Promise<BuildingStream>;
