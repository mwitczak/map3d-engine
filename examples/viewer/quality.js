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

export function frameRates(intervals) {
  if (!intervals.length) return 'Waiting for motion';
  const sorted = [...intervals].sort((a, b) => b - a);
  const fps = times => (1000 * times.length / times.reduce((a, b) => a + b, 0)).toFixed(1);
  return fps(sorted) + ' fps mean · ' + fps(sorted.slice(0, Math.ceil(sorted.length / 100))) + ' fps 1% low';
}

function readout(canvas) {
  const panel = document.createElement('div'), intervals = [];
  const rates = document.createTextNode(''), elapsed = document.createTextNode(''), details = document.createTextNode('');
  panel.id = 'stats';
  panel.className = 'surface';
  panel.setAttribute('aria-label', 'Local rendering statistics');
  panel.append(rates, elapsed, details);
  document.body.append(panel);
  const start = performance.now(), mb = bytes => (bytes / 1e6).toFixed(1);
  let last = -Infinity, index = 0, peak = 0, previous;
  function tick() {
    if (!document.hidden) elapsed.data = ' · ' + Math.floor((performance.now() - start) / 1000) + ' s';
  }
  function draw({ renderer, quality, drawInterval, now, resized }) {
    if (!previous || previous.automatic !== quality.automatic || (!quality.automatic && previous.tier !== quality.tier)) {
      intervals.length = index = 0;
    }
    if (drawInterval > 0) {
      intervals[index] = drawInterval;
      index = (index + 1) % 600;
    }
    if (!resized && quality === previous && now - last < 500) return;
    previous = quality;
    last = now;
    const gpu = renderer.gpuInfo(), tiles = renderer.tileMemory();
    peak = Math.max(peak, gpu.knownBytes);
    const mode = quality.automatic ? 'Auto ' + quality.step + ' · ' : '';
    rates.data = frameRates(intervals);
    tick();
    details.data = [
      '',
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
    start(signal) {
      // Stills need a clock but should never draw just to refresh it.
      const timer = setInterval(tick, 1000);
      signal.addEventListener('abort', () => clearInterval(timer), { once: true });
    },
  };
}

export function qualityMenu(dialog, canvas, busy) {
  const query = new URLSearchParams(location.search), device = pageCapabilities();
  const phone = device.mobile || device.tablet;
  let saved, page;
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
        return options.setup?.({ ...info, compact: phone || info.quality.tier === 'low' });
      },
      frame(info) {
        const frame = options.frame(info);
        if (choice === 'low' && frame?.dynamics?.effects && frame.dynamics.effects.edgeAa === undefined)
          return { ...frame, dynamics: { ...frame.dynamics, effects: { ...frame.dynamics.effects, edgeAa: true } } };
        return frame;
      },
      onDraw(info, frame) {
        stats?.draw(info);
        return options.onDraw?.(info, frame);
      },
    });
    stats?.start(page.signal);
    return page;
  }
  return { run, phone, get choice() { return choice; } };
}
