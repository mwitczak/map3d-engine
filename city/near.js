const SIZE = 32;
const MOST = 256;

const squares = ([x0, y0, x1, y1]) => [x0, y0, x1, y1].map(v => Math.floor(v / SIZE));
const wide = range => !range.every(Number.isSafeInteger) || (range[2] - range[0] + 1) * (range[3] - range[1] + 1) > MOST;

export class Near {
  #items;
  #wide = [];
  #grid = new Map();

  constructor(items) {
    this.#items = items;
    items.forEach(({ box }, i) => {
      const range = squares(box);
      if (wide(range)) this.#wide.push(i);
      else for (const square of this.#names(range)) {
        const list = this.#grid.get(square);
        if (list) list.push(i);
        else this.#grid.set(square, [i]);
      }
    });
  }

  *#names([x0, y0, x1, y1]) {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) yield x + ',' + y;
  }

  at(point, contains) {
    const [x, y] = point;
    const local = this.#grid.get(Math.floor(x / SIZE) + ',' + Math.floor(y / SIZE));
    let first = Infinity;
    for (const list of [local, this.#wide]) for (const i of list ?? []) {
      if (i >= first) break;
      const item = this.#items[i], [u, v, s, t] = item.box;
      if (x >= u && x <= s && y >= v && y <= t && contains(item, point)) first = i;
    }
    return this.#items[first];
  }

  around([x0, y0, x1, y1], reach) {
    const area = [x0 - reach, y0 - reach, x1 + reach, y1 + reach];
    const touches = ({ box }) => box[0] <= area[2] && box[2] >= area[0] && box[1] <= area[3] && box[3] >= area[1];
    const range = squares(area);
    if (wide(range)) return this.#items.filter(touches);
    const found = new Set(this.#wide);
    for (const square of this.#names(range)) for (const i of this.#grid.get(square) ?? []) found.add(i);
    return [...found].sort((a, b) => a - b).map(i => this.#items[i]).filter(touches);
  }
}
