import { creased, hash, quad, spend, surface } from './shape.js';
import { wallBox } from './relief.js';
import { OPENING_OFFSET } from './frontage.js';

const detailRank = { far: 0, middle: 1, near: 2 };

/** A single building owns these material batches and limits. Model references
 * can be substituted only by the caller that also owns the packed tile. */
export class Drawing {
  #batches = new Map();
  #used = new Map();
  #names = new Map();

  constructor(id, volume, budget, detail, high, context, services, reduction) {
    this.id = id;
    this.volume = volume;
    this.layout = volume.building.layout;
    this.budget = budget;
    this.detail = detail;
    this.reduction = reduction;
    this.far = detail === 'far';
    this.near = detail === 'near';
    // Float depth loses precision with distance. Separate the facade overlays
    // within the existing 15 cm allowance, leaving the built volumes intact.
    this.layerScale = this.near ? 1 : this.far ? 3 : 2;
    this.high = high;
    this.context = context;
    this.services = services;
    this.anchors = [];
    this.trim = this.layout.accentMaterial ?? this.layout.parapetMaterial ?? this.layout.wallMaterial;
    this.operations = this.layout.attachments.filter(a => {
      const projection = a.op === 'balcony' || a.op === 'recess';
      if (a.at) return detailRank[a.minimumDetail] <= detailRank[detail];
      if (reduction >= 9 && a.minimumDetail !== 'far') return false;
      if (reduction >= 7 && (a.op === 'band' || a.op === 'box')) return false;
      if (reduction >= 3 && (a.model || a.op === 'roofLight' || (a.op === 'stack' && a.size[2] < 1))) return false;
      // The distant proxy needs the same section and clearance as its detailed counterpart.
      if (this.far && projection && a.minimumDetail === 'middle') return true;
      return detailRank[a.minimumDetail] <= detailRank[detail];
    });
  }

  openingDepth(grid) {
    return Math.max(OPENING_OFFSET * this.layerScale, grid ? 0 : 0.085);
  }

  mesh(role, material) {
    const key = role + '/' + material;
    if (!this.#batches.has(key)) {
      const index = this.#names.get(role) ?? 0;
      this.#names.set(role, index + 1);
      const path = index ? index + '/' + role : role;
      this.#batches.set(key, surface(this.id + '/' + path, material));
    }
    return this.#batches.get(key);
  }

  grid(material, slot) {
    const key = 'window-grid/' + material;
    if (!this.#batches.has(key)) {
      const seed = hash(JSON.stringify([1, this.layout.panelSeed, ...slot])).toString(16).padStart(8, '0');
      // Draw the opaque glass and its infill before /walls. Early depth
      // testing can then discard the masonry directly behind a panel.
      this.#batches.set(key, creased(this.id + '/panes/~grid1-' + seed + '/window-grid', material));
    }
    return this.#batches.get(key);
  }

  quad(role, material, a, b, c, d) {
    spend(this.budget, 6);
    quad(this.mesh(role, material), a, b, c, d);
  }

  panel(role, material, at, l, r, depth, lo, hi) {
    if (r > l && hi > lo) this.quad(role, material, at(l, depth, lo), at(r, depth, lo), at(r, depth, hi), at(l, depth, hi));
  }

  box(role, material, at, l, r, back, front, lo, hi, faces) {
    if (r > l && hi > lo && front > back)
      wallBox(this.mesh(role, material), at, l, r, back, front, lo, hi, this.budget, faces);
  }

  /** Slots are structural, never names, iteration counters or mesh coordinates. */
  admit(op, slot) {
    const count = this.#used.get(op) ?? 0;
    if (count >= op.maxCount || hash(op.seed + '/' + slot) % 1000 >= op.probability1000) return false;
    this.#used.set(op, count + 1);
    return true;
  }

  finish(meshes) {
    for (const mesh of this.#batches.values()) if (mesh.indices.length) meshes.push(mesh);
  }
}
