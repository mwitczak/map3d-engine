import { pageCapabilities, resolveTier, runPage } from '@map3d/engine';

const key = 'map3d.viewer.tier';
const choices = ['auto', 'low', 'medium', 'high'];
const low = resolveTier('low', { effects: { wireAa: true, groundCover: 0.35 } });
const preset = choice => choice === 'low' ? low : choice;

export function qualityChoice(requested, saved, phone) {
  if (choices.includes(requested)) return requested;
  if (choices.includes(saved)) return saved;
  return phone ? 'auto' : undefined;
}

export function frameRates({ supported, behind, submittedFps, finishedFps, lowFps, medianLatencyMs, inFlight }) {
  const fps = value => value == null ? '—' : value.toFixed(1) + ' fps';
  const sent = 'Submitted ' + fps(submittedFps), low = '1% low ' + fps(lowFps);
  if (!supported) return sent + ' · ' + low + '\nGPU completions unavailable';
  const delay = medianLatencyMs === null ? '—' : Math.round(medianLatencyMs) + ' ms';
  return (behind ? 'GPU BEHIND' : 'GPU queue') + ' · ' + inFlight + ' in flight\n' +
    'Finished ' + fps(finishedFps) + ' · ' + low + '\n' +
    sent + ' · Screen rate unknown\nMedian latency ' + delay;
}

// Start only when the demo has actually drawn a picture. An empty map,
// for example, still needs its search controls before it can draw anything.
export function openingScreen(body, busy, signal) {
  let waiting = true, picture;
  signal.addEventListener('abort', () => body.classList.remove('starting'), { once: true });
  return {
    drawn(name) {
      if (!waiting) { body.dataset.drawn = name; return; }
      if (picture === undefined) {
        body.classList.add('starting');
        busy('Drawing the first frame…');
        picture = name;
      }
    },
    reveal() {
      if (signal.aborted || !waiting) return;
      waiting = false;
      if (picture === undefined) return;
      body.classList.remove('starting');
      body.dataset.drawn = picture;
      busy('');
    },
  };
}

function readout(canvas) {
  const panel = document.createElement('div');
  const rates = document.createElement('span'), details = document.createElement('span');
  panel.id = 'stats';
  panel.className = 'surface';
  panel.setAttribute('aria-label', 'Local rendering statistics');
  panel.append(rates, details);
  document.body.append(panel);
  const start = performance.now(), mb = bytes => (bytes / 1e6).toFixed(1);
  let last = -Infinity, peak = 0, previous, stats;
  function tick() {
    if (document.hidden) return;
    const snapshot = stats?.();
    if (snapshot) {
      panel.classList.toggle('behind', snapshot.behind);
      rates.textContent = frameRates(snapshot) + ' · ' + Math.floor((performance.now() - start) / 1000) + ' s';
    }
  }
  function draw({ renderer, quality, now, resized }) {
    if (!resized && quality === previous && now - last < 500) return;
    if (resized || quality !== previous) tick();
    previous = quality;
    last = now;
    const gpu = renderer.gpuInfo(), tiles = renderer.tileMemory();
    peak = Math.max(peak, gpu.knownBytes);
    const mode = quality.automatic ? 'Auto ' + quality.step + ' · ' : '';
    details.textContent = [
      canvas.width + ' × ' + canvas.height + ' · ' + mode + (quality.tier ?? 'demo') + ' · ' + renderer.samples + '×',
      'GPU known ' + mb(gpu.knownBytes) + ' MB · seen peak ' + mb(peak),
      'Tiles ' + mb(tiles.liveBytes) + ' MB · peak ' + mb(tiles.peakBytes),
      'Max texture ' + gpu.maxTextureDimension2D + ' px',
      'Buffer / storage ' + mb(gpu.maxBufferSize) + ' / ' + mb(gpu.maxStorageBufferBindingSize) + ' MB',
    ].join('\n');
  }
  return {
    draw,
    reset() { previous = undefined; },
    start({ frameStats, signal }) {
      // Include completions after the final draw of a still, without
      // requesting a new GPU frame just to refresh the panel.
      stats = frameStats;
      const timer = setInterval(tick, 500);
      signal.addEventListener('abort', () => clearInterval(timer), { once: true });
    },
  };
}

export function qualityMenu(dialog, canvas, busy) {
  const query = new URLSearchParams(location.search), device = pageCapabilities();
  const phone = device.mobile || device.tablet;
  let saved, page, opening;
  try { saved = localStorage.getItem(key); } catch { /* Storage can be blocked. */ }
  let choice = qualityChoice(query.get('tier'), saved, phone);
  const stats = query.get('stats') === '1' ? readout(canvas) : undefined;
  dialog.querySelector('.heading').insertAdjacentHTML('afterend', `
    <label>Graphics quality<select id="tier">
      <option value="" hidden disabled>Demo preset</option>
      <option value="auto">Auto</option><option value="low">Low</option>
      <option value="medium">Medium</option><option value="high">High</option>
    </select></label>
    <p>Resolution, antialiasing and effects change now. Geometry and shadow map sizes apply on the next visit.</p>`);
  const menu = dialog.querySelector('#tier');
  menu.value = choice ?? '';
  function select(tier) {
    menu.value = choice = tier;
    // The fixed 16:9 desktop presets crop a wide canvas to the viewport.
    canvas.parentElement.classList.remove('wide');
  }
  menu.onchange = () => {
    select(menu.value);
    try { localStorage.setItem(key, choice); } catch { /* Keep the choice for this visit. */ }
    const url = new URL(location.href);
    if (url.searchParams.has('tier')) {
      url.searchParams.set('tier', choice);
      history.replaceState(history.state, '', url);
    }
    page?.setTier(preset(choice));
  };

  function run({ desktop = {}, rendererOptions, ...options }) {
    const legacy = choice ? {} : desktop;
    page = runPage(canvas, {
      ...options, ...legacy, tier: choice ? preset(choice) : desktop.tier,
      size: legacy.size && (input => choice ? undefined : legacy.size(input)),
      maxFps: phone ? 30 : options.maxFps,
      trackGpu: phone || !!stats,
      rendererOptions: { ...legacy.rendererOptions, ...rendererOptions },
      loading: () => document.body.classList.contains('loading') || options.loading?.(),
      recoverDevice: true,
      onRecover() {
        delete document.body.dataset.drawn;
        stats?.reset();
        select('auto');
        busy('Restoring graphics at lower quality…');
      },
      setup(info) {
        opening = openingScreen(document.body, busy, info.signal);
        return options.setup?.({ ...info, compact: phone || info.quality.tier === 'low' });
      },
      onFirstFrame() { opening.reveal(); },
      frame(info) {
        const frame = options.frame(info);
        if (info.quality.tier === 'low' && frame?.dynamics?.effects) {
          const effects = { ...(phone && { compactShading: true }), ...(choice === 'low' && { edgeAa: true }), ...frame.dynamics.effects };
          return { ...frame, dynamics: { ...frame.dynamics, effects } };
        }
        return frame;
      },
      onDraw(info, frame) {
        stats?.draw(info);
        return options.onDraw?.(info, frame);
      },
    });
    stats?.start(page);
    return page;
  }
  return { run, phone, drawn(name) { opening.drawn(name); }, get choice() { return choice; } };
}
