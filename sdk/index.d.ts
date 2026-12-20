/* global HTMLCanvasElement */
export type Point = [number, number, number];
export interface Material {
  color: Point;
  roughness: number;
  metallic: number;
}
export interface Part {
  shape: 'box' | 'frustum' | 'crown';
  material: string;
  center: Point;
  size: Point;
  yaw: number;
  tilt: number;
  repeat: number;
  taper: number;
}
export interface Model {
  parts: Part[];
}
export interface Pack {
  format: 1;
  id: string;
  version: string;
  materials: Record<string, Material>;
  models: Record<string, Model>;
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
export interface Frame {
  tick: number;
  seconds: number;
  camera: Camera;
  actors: Actor[];
}
export interface Renderer {
  load(scene: Scene): void;
  addTile(tile: Tile): Promise<void>;
  replaceTile(tile: Tile): Promise<void>;
  removeTile(id: string): boolean;
  /** False means the canvas is suspended or this presentation was skipped. */
  draw(frame: Frame): boolean;
  dispose(): void;
}
export function createRenderer(
  canvas: HTMLCanvasElement,
  options?: { onDeviceLost?: (error: Error) => void }
): Promise<Renderer>;
export function packSource(text: string, priority?: number): Promise<Source>;
export function bake(scene: Scene): Promise<Float32Array>;
export function decision(
  seed: number,
  feature: string,
  domain: string,
  draw?: number
): Promise<number>;
export function initialize(bytes?: Uint8Array): Promise<void>;
