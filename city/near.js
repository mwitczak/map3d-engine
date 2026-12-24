/** Side of a square of the grid, in metres. */
const SIZE = 32;
/** An item or a search over more squares than this looks through the plain list. */
const MOST = 256;

const squares = ([x0, y0, x1, y1]) => [x0, y0, x1, y1].map(v => Math.floor(v / SIZE));
const count = ([x0, y0, x1, y1]) => (x1 - x0 + 1) * (y1 - y0 + 1);

/** Finds items by their `box` of least x and y, then greatest x and y. */
export class Near {
  #items;
  #wide = [];
  #grid = new Map();

  constructor(items) {
    this.#items = items;
    items.forEach(({ box }, i) => {
      const range = squares(box);
      if (count(range) > MOST) this.#wide.push(i);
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

  /** The items whose box is at most `reach` from this one along X and Y, in their first order. */
  around([x0, y0, x1, y1], reach) {
    const area = [x0 - reach, y0 - reach, x1 + reach, y1 + reach];
    const touches = ({ box }) => box[0] <= area[2] && box[2] >= area[0] && box[1] <= area[3] && box[3] >= area[1];
    const range = squares(area);
    if (count(range) > MOST) return this.#items.filter(touches);
    const found = new Set(this.#wide);
    for (const square of this.#names(range)) for (const i of this.#grid.get(square) ?? []) found.add(i);
    return [...found].sort((a, b) => a - b).map(i => this.#items[i]).filter(touches);
  }
}
