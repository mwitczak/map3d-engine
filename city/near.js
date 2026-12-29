const SIZE = 32;
const MOST = 256;
const BASE = 0x2000000;
const STRIDE = 0x4000000;
const INV = 1 / SIZE;

const keyOf = (x, y) => (x >= -BASE && x < BASE && y >= -BASE && y < BASE)
  ? (x + BASE) * STRIDE + (y + BASE)
  : x + ',' + y;

export class Near {
  #items;
  #wide = [];
  #grid = new Map();
  #seen;
  #stamp = 0;

  constructor(items) {
    this.#items = items;
    this.#seen = new Uint32Array(items.length);
    for (let i = 0; i < items.length; i++) {
      const box = items[i].box;
      const x0 = Math.floor(box[0] * INV), y0 = Math.floor(box[1] * INV);
      const x1 = Math.floor(box[2] * INV), y1 = Math.floor(box[3] * INV);
      if (!Number.isSafeInteger(x0) || !Number.isSafeInteger(y0) ||
          !Number.isSafeInteger(x1) || !Number.isSafeInteger(y1) ||
          (x1 - x0 + 1) * (y1 - y0 + 1) > MOST) {
        this.#wide.push(i);
      } else {
        for (let x = x0; x <= x1; x++) {
          for (let y = y0; y <= y1; y++) {
            const k = keyOf(x, y);
            let list = this.#grid.get(k);
            if (list) list.push(i);
            else this.#grid.set(k, [i]);
          }
        }
      }
    }
  }

  at(point, contains) {
    const x = point[0], y = point[1];
    const items = this.#items;
    let first = Infinity;
    const local = this.#grid.get(keyOf(Math.floor(x * INV), Math.floor(y * INV)));
    if (local) {
      for (let m = 0; m < local.length; m++) {
        const i = local[m];
        if (i >= first) break;
        const item = items[i], b = item.box;
        if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && contains(item, point)) first = i;
      }
    }
    const wide = this.#wide;
    for (let m = 0; m < wide.length; m++) {
      const i = wide[m];
      if (i >= first) break;
      const item = items[i], b = item.box;
      if (x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && contains(item, point)) first = i;
    }
    return items[first];
  }

  around([x0, y0, x1, y1], reach) {
    const ax0 = x0 - reach, ay0 = y0 - reach, ax1 = x1 + reach, ay1 = y1 + reach;
    const items = this.#items;
    const cx0 = Math.floor(ax0 * INV), cy0 = Math.floor(ay0 * INV);
    const cx1 = Math.floor(ax1 * INV), cy1 = Math.floor(ay1 * INV);
    const found = [];
    if (!Number.isSafeInteger(cx0) || !Number.isSafeInteger(cy0) ||
        !Number.isSafeInteger(cx1) || !Number.isSafeInteger(cy1) ||
        (cx1 - cx0 + 1) * (cy1 - cy0 + 1) > MOST) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i], b = item.box;
        if (b[0] <= ax1 && b[2] >= ax0 && b[1] <= ay1 && b[3] >= ay0) found.push(item);
      }
      return found;
    }
    const seen = this.#seen;
    let stamp = ++this.#stamp;
    if (stamp === 0xffffffff) { seen.fill(0); stamp = this.#stamp = 1; }
    const wide = this.#wide;
    for (let m = 0; m < wide.length; m++) {
      const i = wide[m];
      const b = items[i].box;
      if (b[0] <= ax1 && b[2] >= ax0 && b[1] <= ay1 && b[3] >= ay0) {
        seen[i] = stamp;
        found.push(i);
      }
    }
    for (let x = cx0; x <= cx1; x++) {
      for (let y = cy0; y <= cy1; y++) {
        const list = this.#grid.get(keyOf(x, y));
        if (!list) continue;
        for (let m = 0; m < list.length; m++) {
          const i = list[m];
          if (seen[i] === stamp) continue;
          const b = items[i].box;
          if (b[0] <= ax1 && b[2] >= ax0 && b[1] <= ay1 && b[3] >= ay0) {
            seen[i] = stamp;
            found.push(i);
          }
        }
      }
    }
    const len = found.length;
    if (len > 1) found.sort((a, b) => a - b);
    for (let k = 0; k < len; k++) found[k] = items[found[k]];
    return found;
  }
}
