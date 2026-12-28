function clearance(Obstacles, network, surroundings, tiles) {
  const { buildings = [], areas = [], planters = [], barriers = [], waterways = [], tracks = [], rail,
    trees = [], lamps = [], signals = [], poles = [], decks = [] } = surroundings;
  const occupied = new Obstacles();
  for (const deck of decks) occupied.area(deck);
  for (const { outer, holes = [] } of [...buildings, ...planters, ...areas.filter(a => ['water', 'garden'].includes(a.kind))])
    occupied.area([outer, ...holes]);
  for (const { line, width } of [...barriers, ...waterways]) occupied.line(line, width ?? 0.5);
  for (const { line, gauge } of tracks)
    occupied.line(line, 2 * Math.max((gauge ?? rail.gauge) / 2 + rail.bedMargin + 0.85, rail.mastOffset + 0.15));
  for (const { at } of lamps) occupied.circle(at, 0.35);
  for (const { at } of signals) occupied.circle(at, 0.85);
  for (const at of poles) occupied.circle(at, 0.35);
  for (const { at, crown, height } of trees) occupied.circle(at, Math.max(0.7, crown ? crown / 2 : (height ?? 14) * 0.3));
  for (const { tile } of tiles) for (const { at, id, model, scale } of tile.instances) {
    if (id.includes('/green/')) continue;
    const tree = id.startsWith('tree/') || id.includes('/tree/');
    const radius = tree ? Math.max(0.7, 6 * scale[0]) : model === 'shelter' ? 2.5 :
      model.startsWith('lamp') ? 0.35 : 0.85;
    occupied.circle(at, radius);
  }
  const traffic = new Obstacles();
  for (const road of network.streets) {
    traffic.line(road.line, road.width);
    for (const band of road.paint?.bands ?? []) {
      for (let i = 1; i < road.line.length; i++) {
        const [x, y] = road.line[i - 1], [u, v] = road.line[i];
        const d = band.offset / (Math.hypot(u - x, v - y) || 1);
        const dx = (v - y) * d, dy = (x - u) * d;
        traffic.line([[x + dx, y + dy], [u + dx, v + dy]], band.width);
      }
    }
  }
  for (const path of network.paths) if (path.kind === 'cycleway') traffic.line(path.line, path.width);
  return (x, y, radius) => traffic.free(x, y, radius + 0.56) && occupied.free(x, y, radius + 0.51);
}

function platesFor({ faces, name, edge }, art) {
  if (name) {
    const { minWidth, maxWidth, height } = art.street;
    const width = Math.min(maxWidth, Math.max(minWidth, 0.22 + name.length * 0.124));
    return [{ code: 'street', width, height }];
  }
  const group = edge.path ? 4 : art.groups[edge.tags.highway] ?? 3;
  const plates = [];
  for (const code of faces) {
    const panel = art.panels[code] ?? art.panels[code.slice(0, code.lastIndexOf('-'))];
    const widths = art.widths[panel.size];
    const width = code === art.codes.except ? plates[0].width : widths[group] ?? widths[0];
    plates.push({ code, width, height: width * panel.ratio });
  }
  return plates;
}

function position(site, art, free) {
  const { shoulder, setback, spacing } = art.mounting;
  const { edge, travel: [u, v], left, at, offset } = site;
  const plates = platesFor(site, art);
  const radius = Math.max(...plates.map(p => p.width)) / 2;
  let verge = edge.road.width / 2;
  const side = left ? -1 : 1;
  const along = (u * edge.v[0] + v * edge.v[1]) * (edge.d ?? 1);
  if (!edge.path) for (const band of edge.road.paint.bands ?? []) {
    if (band.offset * side * along > 0) verge = Math.max(verge, Math.abs(band.offset) + band.width / 2);
  }
  const first = verge + radius + shoulder, last = verge + radius + setback;
  for (const reach of [Math.min(last, Math.max(first, offset ?? 0)), first + 0.65, last]) {
    const x = at[0] + side * reach * v, y = at[1] - side * reach * u;
    if (!free(x, y, radius)) continue;
    const speed = Number.parseFloat(edge.tags.maxspeed);
    const gap = spacing[speed > 90 ? 2 : speed > 60 ? 1 : 0];
    return { x, y, gap, site, plates };
  }
}

function tooClose(a, b) {
  const x = a.x - b.x, y = a.y - b.y, distance = Math.hypot(x, y);
  if (distance < 2) return true;
  if (a.site.name && b.site.name) return distance < 36;
  if ((a.site.name || b.site.name) && distance < 8) return true;
  const [u, v] = a.site.travel, [s, t] = b.site.travel;
  return u * s + v * t >= 0.92 && Math.abs(x * v - y * u) <= 3 && distance < Math.max(a.gap, b.gap);
}

function caption(panelText, mesh, panel, name, { alphabet, street }) {
  const split = name.length > 13 ? name.lastIndexOf(' ') : -1;
  const line = (text, top, height, weight) => {
    const units = [...text].reduce((n, c) => n + alphabet[c][0] + 3.25, -3.25);
    const width = Math.min(87, units * height * street.height / (10 * panel.scale[1]));
    panelText(mesh, alphabet, panel, text, [6.5, top, width, height, weight, 3.25]);
  };
  line(street.caption + (split > 0 ? ' ' + name.slice(0, split) : ''), 8, 12.5, 1.52);
  line(split > 0 ? name.slice(split + 1) : name, 32, 31.5, 1.67);
}

function draw(tile, placements, profile, ground, panelText) {
  const { signs, streets } = profile;
  const { yaw: angle, clearance, gap, inset } = signs.mounting;
  const lettering = { id: tile.id + '/sign/lettering', material: 'sign-white', vertices: [], indices: [] };
  for (const { x, y, site, plates } of placements) {
    const z = ground(x, y), [u, v] = site.travel;
    const yaw = Math.atan2(-v, -u) + (site.left ? 1 : -1) * angle * Math.PI / 180;
    const key = (site.derived ? '/derived/' : '/mapped/') + Math.round(100 * x) + ',' + Math.round(100 * y);
    const add = (code, at, scale) => {
      const id = tile.id + '/sign/' + code + key;
      const item = { id, model: 'sign-' + code, at, scale, yaw, variation: 0 };
      tile.instances.push(item);
      return item;
    };
    let bottom = z + 0.12 + streets.kerbHeight + clearance;
    for (let i = plates.length - 1; i >= 0; i--) {
      const { code, width, height } = plates[i];
      const face = add(code, [x + Math.cos(yaw) * inset, y + Math.sin(yaw) * inset, bottom + height / 2], [1, width, height]);
      if (site.name) caption(panelText, lettering, face, site.name, signs);
      if (i === 0) add('post', [x, y, z - 0.05], [1, 1, bottom + height * 0.68 - z + 0.05]);
      bottom += height + gap;
    }
  }
  if (lettering.indices.length) tile.meshes.push(lettering);
}

export function placeSigns({ Obstacles, SpatialIndex }, panelText, plan, profile, surroundings, tiles, ground) {
  const sites = plan.sites();
  if (!sites.length) return;
  const free = clearance(Obstacles, plan.network, surroundings, tiles);
  const choices = sites.map(s => position(s, profile.signs, free)).filter(Boolean);
  choices.sort((a, b) => a.site.rank - b.site.rank || a.x - b.x || a.y - b.y);
  const previous = new SpatialIndex();
  const reach = Math.max(36, ...profile.signs.mounting.spacing);
  const accepted = choices.filter(p => {
    const near = previous.near(p.x, p.y, reach);
    previous.add(p, [p.x, p.y, p.x, p.y]);
    return !near.some(q => tooClose(p, q));
  });
  for (const { tile, bounds: [[x0, y0], [x1, y1]] } of tiles) {
    let names = 0;
    const local = [];
    for (const p of accepted) {
      if (p.x < x0 || p.y < y0 || p.x >= x1 || p.y >= y1) continue;
      if (p.site.name && ++names > 8) continue;
      local.push(p);
      if (local.length === 64) break;
    }
    draw(tile, local, profile, ground, panelText);
  }
}
