// A fence belongs to the queue configured for one page renderer. Never wait
// on it in the animation callback or attach a handler to GPUQueue.prototype.
const history = 600;
const warmTimeout = 20_000, coldTimeout = 60_000, revealTimeout = 30_000;

function series() {
  const values = [];
  let next = 0;
  return {
    add(ms) { values[next] = ms; next = (next + 1) % history; },
    clear() { next = values.length = 0; },
    sorted() { return values.slice().sort((a, b) => a - b); },
  };
}

function fps(intervals) {
  const elapsed = intervals.reduce((sum, value) => sum + value, 0);
  return elapsed > 0 ? 1000 * intervals.length / elapsed : null;
}

// Completion is not presentation. A deep queue is unhealthy even when the
// rates at its two ends match. Allow for delayed browser notifications.
export function queueBehind(inFlight, latencyMs, fps = 60) {
  return inFlight > 2 || latencyMs > Math.max(72, 2150 / fps);
}

export function frameMonitor(canvas, quality, clock, enabled, onFirstFrame) {
  const submitted = series(), finished = series(), latency = series();
  const pending = [];
  let queue, closed = false, generation = 0, probes = 0;
  let starting = true, slowStarts = 0, revealTimer;
  let lastSubmit, lastFinish, blockedSince, lastDelay = 0, skipped = false;
  let draining = false, measureAfter = -Infinity, baseline = Infinity, sum = 0, count = 0, healthy = 0;
  const period = () => 1000 / (quality.fps ?? 60);
  const behind = delay => queueBehind(pending.length, delay, quality.fps);

  // The first successful draw can finish during loading and even while its
  // timings are being discarded. A still may have no further RAF callbacks.
  function reveal(reason) {
    if (!onFirstFrame) return;
    clearTimeout(revealTimer);
    const notify = onFirstFrame;
    onFirstFrame = undefined;
    notify(reason);
  }

  function growing(delay) {
    // Constant callback latency is normal, even beyond one frame. Compare
    // groups to avoid reacting to jitter or a single delayed notification.
    sum += delay;
    if (++count < 6) return false;
    const mean = sum / count;
    count = sum = 0;
    baseline = Math.min(baseline, mean);
    return mean > Math.max(45, period() * 1.35) && mean - baseline > Math.max(16, period() / 2);
  }
  function drain(now) {
    draining = pending.length > 0;
    skipped = false;
    baseline = Infinity;
    sum = count = healthy = 0;
    // Do this once, then let Auto see a sustained throughput deficit. Repeated
    // drains and warmups would conceal a GPU that really cannot keep up.
    measureAfter = now + 4000;
    quality.reset();
  }

  // Keep old fences in the physical limit across a resize, pause or tier
  // change, but never mix their timings with the new observation window.
  function interrupt(clear = false, flush = true) {
    generation++;
    lastSubmit = lastFinish = blockedSince = undefined;
    starting = true;
    slowStarts = 0;
    skipped = false;
    lastDelay = 0;
    if (flush) {
      draining = pending.length > 0;
      baseline = Infinity;
      sum = count = healthy = 0;
      measureAfter = -Infinity;
    }
    if (clear) {
      submitted.clear();
      finished.clear();
      latency.clear();
    }
  }
  function fallback() {
    queue = null;
    pending.length = 0;
    interrupt(true);
    if (!closed) quality.reset();
    reveal('unavailable');
  }
  function complete(entry) {
    probes--;
    const index = pending.indexOf(entry);
    if (index < 0) return;
    const now = clock();
    blockedSince = undefined;
    // A later fence covers all earlier work on this queue. A lost or late
    // callback for an earlier submission must not permanently occupy a slot.
    const batch = pending.splice(0, index + 1);
    reveal('completed');
    let discard = draining;
    for (const item of batch) {
      if (item.generation !== generation || !item.eligible || item.state !== quality.state) continue;
      const delay = Math.max(0, now - item.sent);
      // A recovered queue can suffer an unrelated hitch before the
      // observation window expires. Allow a new drain after a clean run.
      if (!discard && now < measureAfter) {
        healthy = behind(delay) || item.skipped ? 0 : healthy + 1;
        if (healthy >= 6) measureAfter = -Infinity;
      }
      if (!discard && now >= measureAfter && (behind(delay) || growing(delay))) {
        drain(now);
        discard = true;
      }
      if (starting) {
        // Compilation can hold both initial fences for seconds. Start both
        // clocks at a normal completion, with no samples spanning startup.
        // A consistently slow GPU can also establish a cadence after a
        // drain, even if every notification is later than the target.
        if (discard || delay >= 1000) continue;
        if (behind(delay) && ++slowStarts < 4) continue;
        starting = false;
        lastSubmit = lastFinish = undefined;
      }
      latency.add(delay);
      lastDelay = delay;
      if (lastFinish !== undefined) {
        // WebKit can deliver two callbacks in the same task. Count both.
        const interval = Math.max(0, now - lastFinish);
        finished.add(interval);
        if (!discard) quality.sample(interval, { behind: behind(delay), skipped: item.skipped });
      }
      lastFinish = now;
    }
    if (!pending.length) draining = false;
  }
  function submit(info, eligible) {
    if (!info.drawInterval) interrupt(false, info.resized);
    const sent = clock();
    const track = enabled || info.quality.automatic;
    const first = onFirstFrame && revealTimer === undefined;
    if (!track && !pending.length) queue = undefined;
    if (queue === undefined && (track || first)) {
      try {
        const device = canvas.getContext?.('webgpu')?.getConfiguration?.()?.device;
        queue = typeof device?.queue?.onSubmittedWorkDone === 'function' ? device.queue : null;
      } catch { queue = null; }
    }
    if (first) {
      if (!queue) reveal('unavailable');
      else {
        revealTimer = setTimeout(() => reveal('timeout'), revealTimeout);
        // A fixed desktop view can ask for one readiness notification
        // without opting into ongoing queue tracking or backpressure.
        if (!track) {
          try { queue.onSubmittedWorkDone().then(() => reveal('completed'), () => reveal('unavailable')); }
          catch { reveal('unavailable'); }
          queue = undefined;
        }
      }
    }
    const measuring = eligible && (!queue || !starting);
    if (measuring && lastSubmit !== undefined) submitted.add(queue ? Math.max(0, sent - lastSubmit) : info.drawInterval);
    lastSubmit = measuring ? sent : undefined;
    if (!queue) {
      quality.sample(info.drawInterval);
      return;
    }
    const entry = { generation, sent, eligible, skipped, state: info.quality };
    skipped = false;
    try {
      const done = queue.onSubmittedWorkDone();
      pending.push(entry);
      probes++;
      done.then(() => complete(entry), () => {
        probes--;
        if (pending.includes(entry)) fallback();
      });
    } catch { fallback(); }
  }
  return {
    submit, interrupt,
    blocked() {
      if (!pending.length) return false;
      const now = clock();
      if (!draining && now >= measureAfter && behind(now - pending[0].sent)) drain(now);
      // Allow one unresolved earlier promise in addition to two live frames.
      if (!draining && pending.length < 2 && probes < 3) return false;
      if (!draining) skipped = true;
      blockedSince ??= now;
      return true;
    },
    stalled() { return blockedSince !== undefined && clock() - blockedSince >= (starting ? coldTimeout : warmTimeout); },
    stats() {
      const sent = submitted.sorted(), done = finished.sorted(), delays = latency.sorted();
      const slow = queue ? done : sent;
      const mid = delays.length >> 1;
      const medianLatencyMs = delays.length ? (delays[mid] + delays[(delays.length - 1) >> 1]) / 2 : null;
      const oldestMs = pending.length ? Math.max(0, clock() - pending[0].sent) : 0;
      return {
        supported: !!queue,
        behind: !!queue && behind(Math.max(oldestMs, lastDelay, medianLatencyMs ?? 0)),
        submittedFps: fps(sent),
        finishedFps: fps(done),
        lowFps: fps(slow.slice(-Math.ceil(slow.length / 100))),
        medianLatencyMs,
        inFlight: queue ? pending.length : null,
      };
    },
    close() {
      closed = true;
      clearTimeout(revealTimer);
      onFirstFrame = undefined;
      queue = null;
      pending.length = 0;
      interrupt(true);
    },
  };
}
