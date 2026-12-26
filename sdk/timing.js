function summary() {
  return { last: 0, mean: 0, p95: 0, max: 0 };
}

/**
 * Rolling CPU times for named phases of a frame. Every phase keeps one number
 * per frame in a buffer of fixed size, created at the first use of its name.
 */
export function createFrameTimer({ budgetMs = 1000 / 60, window = 240, now = () => performance.now() } = {}) {
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new RangeError('Expected a positive budgetMs');
  if (!Number.isInteger(window) || window < 1 || window > 100_000)
    throw new RangeError('Expected window in 1..100000');
  if (typeof now !== 'function') throw new TypeError('Expected a now function');

  const byName = new Map();
  // Indexed loops over this list avoid an iterator in every frame.
  const phases = [];
  const cpu = new Float64Array(window);
  const interval = new Float64Array(window);
  const sorted = new Float64Array(window);
  let cursor = 0, samples = 0, frames = 0, overTotal = 0;
  let open = 0, busySince = 0, busy = 0;
  let marked = NaN;

  function phase(name) {
    let entry = byName.get(name);
    if (!entry) {
      if (typeof name !== 'string' || !name) throw new TypeError('Expected a phase name');
      // Zeros are the correct times for frames before the first use.
      entry = { name, since: 0, open: false, spent: 0, times: new Float64Array(window) };
      byName.set(name, entry);
      phases.push(entry);
    }
    return entry;
  }

  function close(entry) {
    const time = now();
    entry.open = false;
    entry.spent += time - entry.since;
    if (--open === 0) busy += time - busySince;
  }

  function summarize(times, out) {
    let sum = 0, count = 0, max = 0;
    for (let i = 0; i < window; i++) {
      const value = i < samples ? times[i] : NaN;
      sorted[i] = value;
      if (value === value) {
        sum += value;
        count++;
        if (value > max) max = value;
      }
    }
    // Typed arrays sort numerically and put NaN last.
    sorted.sort();
    const last = samples ? times[(cursor + window - 1) % window] : 0;
    out.last = last === last ? last : 0;
    out.mean = count ? sum / count : 0;
    out.p95 = count ? sorted[Math.ceil(count * 0.95) - 1] : 0;
    out.max = max;
    return out;
  }

  const timer = {
    begin(name) {
      const entry = phase(name);
      if (entry.open) throw new Error(`Phase already open: ${name}`);
      entry.open = true;
      entry.since = now();
      if (open++ === 0) busySince = entry.since;
    },
    end(name) {
      const entry = byName.get(name);
      if (!entry?.open) throw new Error(`Phase not open: ${name}`);
      close(entry);
    },
    measure(name, work) {
      timer.begin(name);
      const entry = byName.get(name);
      try { return work(); }
      // The work may have called reset.
      finally { if (entry.open) close(entry); }
    },
    add(name, ms) {
      if (!Number.isFinite(ms) || ms < 0) throw new RangeError('Expected nonnegative milliseconds');
      phase(name).spent += ms;
      // An open phase already covers this time.
      if (open === 0) busy += ms;
    },
    frame() {
      const time = now();
      if (open > 0) {
        busy += time - busySince;
        busySince = time;
      }
      for (let i = 0; i < phases.length; i++) {
        const entry = phases[i];
        if (entry.open) {
          entry.spent += time - entry.since;
          entry.since = time;
        }
        entry.times[cursor] = entry.spent;
        entry.spent = 0;
      }
      cpu[cursor] = busy;
      interval[cursor] = time - marked;
      if (busy > budgetMs) overTotal++;
      busy = 0;
      marked = time;
      cursor = (cursor + 1) % window;
      if (samples < window) samples++;
      frames++;
    },
    stats(out = {}) {
      let over = 0;
      for (let i = 0; i < samples; i++) if (cpu[i] > budgetMs) over++;
      out.frames = frames;
      out.samples = samples;
      out.budgetMs = budgetMs;
      out.overBudget = over;
      out.overBudgetShare = samples ? over / samples : 0;
      out.overBudgetTotal = overTotal;
      out.cpu = summarize(cpu, out.cpu ?? summary());
      out.interval = summarize(interval, out.interval ?? summary());
      out.phases ??= Object.create(null);
      for (let i = 0; i < phases.length; i++) {
        const { name, times } = phases[i];
        out.phases[name] = summarize(times, out.phases[name] ?? summary());
      }
      return out;
    },
    reset() {
      for (const entry of phases) {
        entry.open = false;
        entry.spent = 0;
        entry.times.fill(0);
      }
      cursor = samples = frames = overTotal = open = busy = 0;
      marked = NaN;
    },
  };
  return timer;
}

/**
 * What a renderer did for each of its last frames. GPU times arrive a few frames
 * late and join the record of the frame that they belong to.
 */
export function createFrameLog(parts, { window = 600, span = false, now = () => performance.now() } = {}) {
  const records = [];
  let frame = 0, began = NaN;
  let upload = 0, tiles = [];
  return {
    /** Note a drawn frame that began at `at` and spent `engine` milliseconds in WASM. */
    frame(at, engine) {
      records.push({
        frame: ++frame, at, interval: at - began || 0,
        cpu: { draw: now() - at, engine, upload }, tiles, gpu: null, gpuSpanMs: null,
      });
      if (records.length > window) records.shift();
      began = at;
      upload = 0;
      tiles = [];
    },
    /** Add time that a tile edit took since the last frame. */
    upload(ms) { upload += ms; },
    /** Note a change of the resident tiles that began at `at`. */
    tiles(type, ids, at) { tiles.push({ type, ids: [...ids], at, ms: now() - at }); },
    /** Take GPU results: for each frame its number, then the time of every part. */
    measured(values) {
      const header = span ? 2 : 1;
      const stride = header + parts.length;
      if (values.length % stride) throw new Error('Incompatible renderer timing data');
      for (let i = 0; i < values.length; i += stride) {
        const record = records[values[i] - records[0]?.frame];
        if (!record) continue;
        if (span) record.gpuSpanMs = values[i + 1];
        record.gpu = Object.fromEntries(parts.map((part, j) => [part, values[i + header + j]]));
      }
    },
    records: () => records.slice(),
  };
}
