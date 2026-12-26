import { OPENING_OFFSET, STREET_REACH, buried, coveringWalls, streetFront } from './frontage.js';
import {
  addCorniceAndBelts,
  addDetailedBalcony,
  addEntrance,
  addShopfront,
  isBlindWall,
} from './relief.js';
import { inferredRoof } from './roofs.js';
import { GeometryLimitError, MAX_INDICES, OPEN, creased, hash, hollows, quad, reach, spend, surface } from './shape.js';

/** Most windows of one panel of a window grid, across and up. */
const PANEL_SPAN = 16;

function wallFacesStreet(a, b, context) {
  if (!context?.streets?.length) return false;
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
  if (length < 0.5) return false;
  const ux = dx / length, uy = dy / length;
  const mx = (a[0] + b[0]) * 0.5, my = (a[1] + b[1]) * 0.5;
  for (const s of context.streets) {
    const sx = s.b[0] - s.a[0], sy = s.b[1] - s.a[1], l = sx * sx + sy * sy;
    if (!l) continue;
    const t = Math.max(0, Math.min(1, ((mx - s.a[0]) * sx + (my - s.a[1]) * sy) / l));
    const rx = s.a[0] + t * sx - mx, ry = s.a[1] + t * sy - my;
    const d = Math.hypot(rx, ry);
    if (d <= STREET_REACH && rx * uy - ry * ux > d * 0.35) return true;
  }
  return false;
}

/** A number in [0,1) for one window: is its light on. */
function occupancy(column, floor) {
  let h = column ^ floor;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/**
 * Windows, trim and balconies of one building. `context` holds the other
 * buildings and the streets around it. Without `near` there are only windows.
 * `wallMaterial` is what shows between the windows of a panel.
 */
export function facades(meshes, rings, id, building, base, height, style, budget, seed, context, near, wallMaterial, roofFlat = false, around = { ground: base, over: () => Infinity }) {
  const b = building;
  const glass = surface(id + '/windows', style.glazing);
  const lit = style.occupied && surface(id + '/occupied/windows', style.occupied.glazing);
  const key = JSON.stringify([1, seed, b.key, String(b.part ?? 0), 'occupancy']);
  const facadeSeed = hash(key);
  let edge = 0;
  const trim = creased(id + '/trim', style.trim);
  const balconies = surface(id + '/balconies', style.trim);
  const inferred = inferredRoof(b, style);
  // A large block: of general use, with a guessed roof that its storeys make flat.
  const block = inferred && b.kind === 'generic' && b.levels >= inferred.flatFromLevel;
  // An older town house of a few storeys: arched windows and ledges.
  const [least, most] = style.townHouseLevels ?? [3, 5];
  const historic = inferred && !block && b.levels >= least && b.levels <= most &&
    (b.kind === 'generic' || b.kind === 'apartments' || b.kind === 'house');
  const facadeEntry = name => (Object.hasOwn(style.facades, name) ? style.facades[name] : undefined);
  const cornice = near && b.cornice ? surface(id + '/cornice', facadeEntry('cornice') ?? style.trim) : undefined;
  // A mesh of its own, since these boxes have no creases and the trim needs them for each vertex.
  const signs = near && b.shopfront && !cornice ? surface(id + '/signs', style.trim) : undefined;
  const railing = near && b.balconies && typeof b.balconies === 'object' && b.balconies.style === 'railing'
    ? surface(id + '/railing', facadeEntry('railing') ?? style.trim)
    : undefined;
  const bayWall = near && b.balconies && typeof b.balconies === 'object' && b.balconies.style === 'bay'
    ? surface(id + '/bays', wallMaterial)
    : undefined;
  const canopy = near && b.entrance ? surface(id + '/canopy', facadeEntry('canopy') ?? style.trim) : undefined;
  const steps = near && b.entrance ? surface(id + '/steps', facadeEntry('steps') ?? style.trim) : undefined;
  const awning = near && b.shopfront ? surface(id + '/awnings', facadeEntry('awning') ?? style.trim) : undefined;
  const awningAlt = near && b.shopfront ? surface(id + '/awnings/alt', facadeEntry('awningAlt') ?? facadeEntry('awning') ?? style.trim) : undefined;
  const awningTrim = near && b.shopfront ? surface(id + '/awnings/trim', facadeEntry('awningTrim') ?? style.trim) : undefined;
  const shopLit = near && b.shopfront ? surface(id + '/shopfront/lit', facadeEntry('shopLit') ?? style.occupied?.glazing ?? style.glazing) : undefined;
  const arch = historic && facadeEntry('arch') ? surface(id + '/arched/windows', style.facades.arch) : undefined;
  const litArch = arch && lit && facadeEntry('occupiedArch')
    ? surface(id + '/arched/occupied/windows', style.facades.occupiedArch)
    : undefined;
  // Panels of equal windows, one mesh for each grid of the style.
  const grid = style.windowGrid
    ? creased(id + '/window-grid', style.windowGrid + '/' + wallMaterial)
    : undefined;
  const archedGrid = grid && arch && style.archedWindowGrid
    ? creased(id + '/arched/window-grid', style.archedWindowGrid + '/' + wallMaterial)
    : undefined;
  // Panels stand where single windows do, so the trim moves out to show before them,
  // and what stays single moves out to show before the trim.
  const trimOffset = grid ? 0.065 : 0.025;
  const openingOffset = grid ? 0.085 : OPENING_OFFSET;
  const floors = Math.min(
    style.maxWindowRows ?? 12,
    Math.floor(height / (style.sillHeight + style.windowHeight + 0.1)),
    Math.max(1, Math.round(b.levels || height / style.storeyHeight))
  );
  if (floors <= 0) return;
  const storey = height / floors;
  const wideAbove = style.wideWindowsAbove ?? 10;
  const ribbon = (block && b.levels > wideAbove) || b.kind === 'retail' || b.facade === 'glass';
  const hasTrim = near && (historic || block || (b.kind && b.kind !== 'generic'));
  const residential = style.balconyKinds.includes(block && b.levels <= wideAbove ? 'block' : b.kind);
  const balconyCfg = b.balconies && typeof b.balconies === 'object' ? b.balconies : undefined;
  const balconyMode = balconyCfg?.style ?? 'solid';
  const balconyEvery = balconyCfg?.every ?? style.balconyEvery;
  const balconyDepth = balconyCfg?.depth ?? style.balconyDepth;
  const frontEdge = streetFront(
    rings[0],
    context,
    style.bayWidth,
    base,
    style.sillHeight + style.windowHeight,
    style.windowWidth,
    ribbon
  );
  const tooFine = () => new RangeError(`${budget.where}: too far from the scene centre to tell the sides of a window apart`);
  function facade(a, z, front, outerRing, left, right) {
    const face = edge++;
    if (b.blindWalls && isBlindWall(a, z, base, base + height, context)) return;
    const dx = z[0] - a[0], dy = z[1] - a[1];
    const length = Math.hypot(dx, dy);
    const bays = Math.floor(length / style.bayWidth);
    if (!bays) return;
    /** A place `u` along the wall, `d` out of it and `h` above the ground floor. */
    const at = (u, d, h) => [a[0] + (u * dx + d * dy) / length, a[1] + (u * dy - d * dx) / length, base + h];
    const panel = (m, l, r, d, lo, hi) => quad(m, at(l, d, lo), at(r, d, lo), at(r, d, hi), at(l, d, hi));
    const overhang = around.over(a, z);
    /** The same for a surface with creases. */
    const creasedPanel = (m, l, r, d, lo, hi) => {
      panel(m, l, r, d, lo, hi);
      for (const [u, h] of [[l, lo], [r, lo], [r, hi], [l, hi]]) {
        const top = base + h;
        m.creases.push([reach(top - around.ground), reach(overhang - top), left ? reach(u) : OPEN, right ? reach(length - u) : OPEN]);
      }
    };
    const bay = length / bays;
    const half = ribbon ? bay * 0.48 : style.windowWidth / 2;
    const projecting = near && b.balconies !== false && bays >= 2 &&
      (b.balconies ? (front || (block && bays >= 3)) : (residential && (front || (block && bays >= 3))));
    const bands = hasTrim ? (cornice ? 1 : 2 + (historic || block ? floors : 0)) : 0;
    // Stops the loops below before they run, whatever the limit.
    if (bays * floors * 6 > MAX_INDICES) throw new GeometryLimitError(`${budget.where}: too many windows on one wall`);
    spend(budget, 6 * bands);
    if (hasTrim) {
      creasedPanel(trim, 0, length, trimOffset, 0, Math.min(0.52, style.sillHeight));
      if (!cornice) {
        creasedPanel(trim, 0, length, trimOffset, height - 0.2, height);
        if (historic || block) {
          const ledge = height - 0.14;
          quad(trim, at(0, 0.19, ledge), at(length, 0.19, ledge), at(length, 0, ledge), at(0, 0, ledge));
          trim.creases.push(...Array(4).fill([OPEN, OPEN, OPEN, OPEN]));
          for (let k = 1; k < floors; k++) creasedPanel(trim, 0, length, trimOffset, k * storey - 0.12, k * storey + 0.09);
        }
      }
    }
    if (cornice) {
      addCorniceAndBelts({ cornice }, at, length, height + (face % 2) * 0.002, floors, storey, b.cornice, roofFlat, budget);
    }
    /** For each storey, the bays whose window is in a panel. */
    const open = grid && Array.from({ length: floors }, () => Array(bays).fill(false));
    for (let j = 0; j < bays; j++) {
      const u = (j + 0.5) * bay;
      const column = hash(key + '/' + face + '/' + j);
      const left = at(u - half, OPENING_OFFSET, 0);
      const right = at(u + half, OPENING_OFFSET, 0);
      const walls = context.buildings.length
        ? coveringWalls(context.buildings, [left[0], left[1]], [right[0], right[1]])
        : undefined;
      if (Math.fround(left[0]) === Math.fround(right[0]) && Math.fround(left[1]) === Math.fround(right[1]))
        throw tooFine();
      for (let k = 0; k < floors; k++) {
        const floor = k * storey;
        const balcony = projecting && k > 0 && j % balconyEvery === 0;
        const entry = near && front && !b.openGround && !(b.minHeight > 0) && k === 0 && j === Math.floor(bays / 2);
        const sill = floor + style.sillHeight;
        const low = (balcony && balconyMode !== 'bay') || entry ? floor + 0.04 : sill;
        const high = sill + style.windowHeight;
        if (walls && buried(walls, base + low, base + high)) continue;
        const arched = k === 0 || k === floors - 1;
        const joined = arched && arch ? archedGrid : grid;
        const isBayWindow = balcony && balconyMode === 'bay';
        if (joined && !isBayWindow) open[k][j] = true;
        // Doors stay single and cover the window of the panel behind them.
        const single = !isBayWindow && (!joined || balcony || entry);
        spend(budget, (single ? 6 : 0) + (balcony && !b.balconies ? 24 : 0));
        if (Math.fround(base + low) >= Math.fround(base + high)) throw tooFine();
        const occupied = style.occupied && occupancy(column, k) < style.occupied.fraction;
        const pane = occupied && lit
          ? arched && litArch ? litArch : lit
          : arched && arch ? arch : glass;
        if (single) panel(pane, u - half, u + half, openingOffset, low, high);
        if (entry && b.entrance) {
          addEntrance({ canopy, steps }, at, u, bay, high, storey, b.entrance, budget);
        }
        if (!balcony) continue;
        const reach = balconyDepth;
        const span = Math.min(0.39 * bay, 1.6 * half);
        if (b.balconies) {
          addDetailedBalcony(
            { balconies, railing, bayWall: bayWall ?? balconies, cornice: cornice ?? bayWall, glass: pane },
            at, u, half, span, floor, storey, reach, balconyMode, budget
          );
          continue;
        }
        const l = u - span, r = u + span;
        const top = floor + Math.min(0.98, storey * 0.4);
        quad(balconies, at(l, reach, floor), at(r, reach, floor), at(r, 0, floor), at(l, 0, floor));
        panel(balconies, l, r, reach, floor, top);
        for (const side of [l, r]) {
          const d0 = side === l ? 0 : reach;
          const d1 = reach - d0;
          quad(balconies, at(side, d0, floor), at(side, d1, floor), at(side, d1, top), at(side, d0, top));
        }
      }
    }
    if (b.shopfront && near && !b.openGround && !(b.minHeight > 0) && outerRing && (front || wallFacesStreet(a, z, context))) {
      addShopfront(
        { cornice: cornice ?? signs, awning, awningAlt, awningTrim, shopLit },
        at, length, bays, storey, b.shopfront, facadeSeed + face, budget
      );
    }
    if (!grid) return;
    const gridOf = k => (arch && (k === 0 || k === floors - 1) ? archedGrid : grid);
    const alike = (k, n) => gridOf(k) === gridOf(n) && open[k].every((window, j) => window === open[n][j]);
    // Windows that overlap cannot share a panel.
    const span = 2 * half <= bay ? PANEL_SPAN : 1;
    for (let k = 0, above; k < floors; k = above) {
      for (above = k + 1; above < floors && above - k < PANEL_SPAN && alike(k, above);) above++;
      for (let j = 0, next; j < bays; j = next) {
        next = j + 1;
        if (!open[k][j]) continue;
        while (next < bays && next - j < span && open[k][next]) next++;
        spend(budget, 6);
        const mesh = gridOf(k);
        const l = (j + 0.5) * bay - half, r = (next - 0.5) * bay + half;
        const low = k * storey + style.sillHeight;
        const high = (above - 1) * storey + style.sillHeight + style.windowHeight;
        creasedPanel(mesh, l, r, OPENING_OFFSET, low, high);
        // Two places that no triangle uses: the far corner of the first window
        // and the near corner of the one a column and a row further.
        mesh.vertices.push(
          at(l + 2 * half, OPENING_OFFSET, low + style.windowHeight),
          at(next - j > 1 ? l + bay : l + 2 * half, OPENING_OFFSET,
            low + (above - k > 1 ? storey : style.windowHeight))
        );
        mesh.creases.push([OPEN, OPEN, OPEN, OPEN], [OPEN, OPEN, OPEN, OPEN]);
      }
    }
  }
  for (const ring of rings) {
    const inner = hollows(ring);
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      facade(ring[i], ring[j], ring === rings[0] && i === frontEdge, ring === rings[0], inner[i], inner[j]);
    }
  }
  for (const m of [glass, lit, arch, litArch, grid, archedGrid, trim, signs, cornice, balconies, railing, bayWall, canopy, steps, awning, awningAlt, awningTrim, shopLit]) {
    if (m?.indices.length) meshes.push(m);
  }
}
