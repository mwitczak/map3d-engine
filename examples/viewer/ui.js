import { savePicture } from '@map3d/engine';
import { qualityMenu } from './quality.js';

const paths = {
  layers: 'M3 8l9-5 9 5-9 5zM3 12l9 5 9-5M3 16l9 5 9-5',
  down: 'M6 9l6 6 6-6', close: 'M6 6l12 12M6 18 18 6', back: 'M20 12H4m7-7-7 7 7 7', forward: 'M4 12h16m-7-7 7 7-7 7',
  previous: 'M15 5l-7 7 7 7', next: 'M9 5l7 7-7 7',
  reset: 'M4 5v6h6M4 11a8 8 0 1 1 1 6', more: 'M4 8h8m6 0h2M4 16h2m6 0h8M18 8a3 3 0 1 1-6 0 3 3 0 1 1 6 0M12 16a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  save: 'M3 8h5l2-3h4l2 3h5v12H3zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  play: 'M7 4v16l12-8z', pause: 'M8 5v14m8-14v14', time: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 6v6l4 2',
  season: 'M5 19C0 5 12 6 21 3c-1 8 0 19-16 16ZM3 21l12-11',
  weather: 'M7 18a4 4 0 1 1 0-8A6 6 0 0 1 19 11a3.5 3.5 0 1 1 0 7Z',
  wind: 'M3 8h9a3 3 0 1 0-3-3M3 12h15a3 3 0 1 0-3-3M3 16h9a3 3 0 1 1-3 3',
  height: 'M12 3v18m-5-5 5 5 5-5M7 8l5-5 5 5', peaks: 'M2 19l6-11 3 5 5-9 6 15ZM11 13l4 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6', north: 'M12 2l7 19-7-4-7 4zM12 2v15',
  in: 'M5 12h14M12 5v14', out: 'M5 12h14', compare: 'M3 8h17l-4-4M21 16H4l4 4',
  nadir: 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
const get = id => document.getElementById(id);
export const clock = hour => {
  const m = Math.round(hour * 60) % 1440;
  return [Math.floor(m / 60), m % 60].map(n => String(n).padStart(2, '0')).join(':');
};

export function climate(seasons, weather) {
  const menu = (name, label, values) => `<select id="${name}" aria-label="${label}" data-icon="${name}">${Object.keys(values)
    .map(v => `<option value="${v}">${v[0].toUpperCase() + v.slice(1)}</option>`).join('')}</select>`;
  return `<label data-icon="time"><input id="hour" type="range" min="0" max="23.95" step="0.05" aria-label="Solar hour"><span id="clock"></span></label>
    ${menu('weather', 'Weather', weather)}${menu('season', 'Season', seasons)}`;
}

export function viewer(title, { dock = '', help = '', keys = {}, filename, photoOnly, onPhoto } = {}) {
  const body = document.body, canvas = document.querySelector('canvas'), output = document.querySelector('output');
  const nav = document.querySelector('nav') ?? document.createElement('nav');
  const options = get('options') ?? document.createElement('dialog');
  options.id = 'options';
  canvas.tabIndex = 0;
  body.classList.toggle('bare', new URLSearchParams(location.search).has('bare'));
  body.insertAdjacentHTML('beforeend', `
    <div class="tools">
      <button id="title" class="surface">${icon('layers')}<strong></strong><span id="current"></span>${icon('down')}</button>
      <div class="actions">
        <button id="reset" title="Reset camera" aria-label="Reset camera">${icon('reset')}</button>
        <button id="save" title="Save picture" aria-label="Save picture" disabled>${icon('save')}</button>
        <button id="more" title="More" aria-label="More">${icon('more')}</button>
      </div>
      <div id="dock" class="surface" role="group" aria-label="Scene controls">${dock}</div>
    </div>
    <dialog id="destinations"></dialog>
    <div id="notice" role="status"></div>
    <div id="progress"><progress aria-label="Progress"></progress><button id="cancel" hidden>Cancel</button><button id="retry" hidden>Retry</button></div>`);
  get('title').querySelector('strong').textContent = title;
  get('progress').prepend(output);
  get('destinations').append(nav);
  nav.insertAdjacentHTML('beforeend', `<a href="/">${icon('back')}All demos</a>`);
  if (filename) options.insertAdjacentHTML('afterbegin', `
    <div class="row">
      <label>Photo samples<select id="samples"><option>16</option><option selected>32</option><option>64</option></select></label>
      <button id="photo" class="primary" data-icon="save">Save photo</button>
    </div>
    <p>1920 × 1080 PNG · Escape cancels the exposure.</p>`);
  options.insertAdjacentHTML('beforeend', `<p>${help} H hides controls. Press H, Escape or tap to return.</p><button id="hide">Hide controls</button>`);
  body.append(options);
  for (const el of body.querySelectorAll('[data-icon]:not(select)')) el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon));

  function panel(button, dialog, name) {
    dialog.className = 'surface';
    dialog.setAttribute('aria-label', name);
    dialog.insertAdjacentHTML('afterbegin', `<div class="heading"><strong></strong><button aria-label="Close">${icon('close')}</button></div>`);
    dialog.querySelector('strong').textContent = name;
    dialog.querySelector('button').onclick = () => dialog.close();
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', dialog.id);
    button.setAttribute('aria-expanded', 'false');
    button.onclick = () => {
      button.setAttribute('aria-expanded', 'true');
      dialog.showModal();
      dialog.querySelector('[autofocus], [aria-pressed=true]')?.focus();
    };
    dialog.addEventListener('close', () => button.setAttribute('aria-expanded', 'false'));
    dialog.addEventListener('click', e => {
      const r = dialog.getBoundingClientRect();
      if (e.target === dialog && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dialog.close();
    });
  }
  panel(get('title'), get('destinations'), title);
  panel(get('more'), options, 'More');
  nav.addEventListener('click', e => { if (e.target.closest('button[value]')) get('destinations').close(); });

  const menus = new Map();
  for (const select of get('dock').querySelectorAll('select')) {
    const button = document.createElement('button'), dialog = document.createElement('dialog');
    const label = select.getAttribute('aria-label');
    select.hidden = true;
    button.innerHTML = icon(select.dataset.icon) + '<span></span>';
    button.className = 'picker';
    select.after(button);
    dialog.id = select.id + '-menu';
    body.append(dialog);
    panel(button, dialog, label);
    for (const option of select.options) {
      const item = Object.assign(document.createElement('button'), { textContent: option.text, value: option.value });
      item.dataset.name = select.id;
      item.onclick = () => {
        select.value = item.value;
        dialog.close();
        select.dispatchEvent(new Event('change', { bubbles: true }));
      };
      dialog.append(item);
    }
    const sync = () => {
      const name = select.selectedOptions[0]?.text ?? label;
      button.lastElementChild.textContent = name;
      button.setAttribute('aria-label', label + ', ' + name);
      for (const b of dialog.querySelectorAll('[value]')) b.setAttribute('aria-pressed', String(b.value === select.value));
    };
    menus.set(select.id, sync);
    select.addEventListener('change', sync);
    sync();
  }
  function set(id, value) {
    const el = get(id);
    if (el.value === String(value)) return;
    el.value = value;
    menus.get(id)?.();
  }
  function hour(value) {
    const snapped = Math.round(value * 20) / 20;
    if (document.activeElement !== get('hour')) set('hour', snapped);
    const text = clock(value);
    if (get('clock').textContent !== text) {
      get('clock').textContent = text;
      get('hour').setAttribute('aria-valuetext', text);
    }
  }
  const play = get('play') ?? get('film') ?? get('drive');
  function playing(active, start = 'Play', stop = 'Pause') {
    if (play.getAttribute('aria-pressed') === String(active)) return;
    play.setAttribute('aria-pressed', String(active));
    play.innerHTML = icon(active ? 'pause' : 'play') + '<span></span>';
    play.lastElementChild.textContent = play.title = active ? stop : start;
    play.setAttribute('aria-label', play.title);
  }

  let timer;
  function wake() {
    body.classList.remove('idle');
    clearTimeout(timer);
    timer = setTimeout(() => body.classList.add('idle'), 4000);
  }
  function hide(hidden) {
    document.querySelector('dialog[open]')?.close();
    body.classList.toggle('bare', hidden);
    canvas.focus({ preventScroll: true });
    wake();
  }
  get('hide').onclick = () => hide(true);
  let down;
  canvas.addEventListener('pointerdown', e => { down = e.isPrimary && [e.clientX, e.clientY]; });
  canvas.addEventListener('click', e => {
    if (!body.classList.contains('bare') || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
    e.stopImmediatePropagation();
    hide(false);
  });
  for (const type of ['pointermove', 'pointerdown', 'wheel', 'focusin', 'keydown']) document.addEventListener(type, wake, { passive: true });
  const shortcuts = { r: 'reset', ' ': play?.id, ...keys };
  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.repeat) return;
    const k = e.key.toLowerCase();
    if (capture) {
      if (k === 'escape') cancel();
      return;
    }
    if (k === 'escape' && body.classList.contains('bare')) return hide(false);
    if (e.target.isContentEditable || e.target.matches('select, textarea, input:not([type=range])')) return;
    if ((k === 'arrowleft' || k === 'arrowright') && e.target.closest('input, [role=slider], [role=textbox]')) return;
    if (k === 'h') return hide(!body.classList.contains('bare'));
    if (document.querySelector('dialog[open]') || body.matches('.loading:not(.changing)')) return;
    if (k === ' ' && e.target.matches('button, input, a')) return;
    if (shortcuts[k]) { e.preventDefault(); get(shortcuts[k]).click(); }
  });

  const save = get('save'), photo = get('photo'), bar = get('progress').querySelector('progress');
  let pending, capture, controller, request, noticeTimer, available = true;
  function canSave(enabled) {
    available = enabled;
    save.disabled = !available || pending !== undefined || body.classList.contains('loading');
    if (photo) photo.disabled = save.disabled;
  }
  function notice(text) {
    get('notice').textContent = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { get('notice').textContent = ''; }, 2500);
  }
  function busy(message, { changing = false } = {}) {
    if (!message && body.classList.contains('starting')) return;
    if (message) document.querySelector('dialog[open]')?.close();
    body.classList.toggle('loading', !!message);
    body.classList.toggle('changing', changing);
    canSave(available);
    output.textContent = message;
    if (!message) wake();
  }
  function fail(error) {
    controller?.abort();
    busy(error?.message ?? String(error));
    body.dataset.error = output.textContent;
    get('cancel').hidden = true;
    get('retry').hidden = false;
    get('retry').onclick = () => location.reload();
  }
  const graphics = qualityMenu(options, canvas, busy);
  function queue(samples) {
    options.close();
    pending = samples;
    canSave(available);
    request?.();
  }
  function cancel() {
    output.textContent = 'Cancelling…';
    controller?.abort();
  }
  if (photo) {
    if (graphics.phone) {
      get('samples').value = '16';
      photo.closest('.row').nextElementSibling.textContent = '1920 × 1080 PNG · Uses extra memory. Use the camera button to save the current view.';
    }
    photo.onclick = () => queue(Number(get('samples').value));
    save.onclick = photoOnly && !graphics.phone ? photo.onclick : () => queue(0);
    get('cancel').onclick = cancel;
  }

  async function expose({ renderer, signal }, frame, name, samples, tiles) {
    controller = new AbortController();
    const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const retry = get('retry'), hidden = retry.hidden;
    retry.hidden = canvas.inert = true;
    busy('Preparing photograph…');
    get('cancel').hidden = false;
    try {
      await tiles;
      stop.throwIfAborted();
      const { stats } = await savePicture(name, {
        renderer, frame, samples, seed: 42, signal: stop,
        onProgress({ stage, completed, total }) {
          if (stop.aborted) return;
          bar.max = total;
          bar.value = completed;
          output.textContent = stage === 'accumulating' ? `${completed} / ${total} samples` :
            stage === 'preparing' ? 'Preparing photograph…' : 'Finishing photograph…';
        },
      });
      stop.throwIfAborted();
      onPhoto?.(stats, samples);
      notice('Saved ' + name);
    } catch (error) {
      notice(error.name === 'AbortError' ? 'Photo cancelled' : error.message);
    } finally {
      controller = capture = undefined;
      canvas.inert = false;
      bar.removeAttribute('value');
      get('cancel').hidden = true;
      if (!body.dataset.error && !signal?.aborted) {
        retry.hidden = hidden;
        busy('');
        request?.();
      }
    }
  }

  // Canvas copies must start in the presentation task before the browser releases the texture.
  function presented(info, frame, tiles, name = 'yes') {
    graphics.drawn(name);
    request = info.request;
    if (pending === undefined) return;
    const samples = pending, file = filename();
    pending = undefined;
    if (samples) return capture = expose(info, frame, file, samples, tiles);
    savePicture(file, { canvas }).catch(error => notice(error.message)).finally(() => canSave(available));
  }
  busy(output.textContent);
  return { set, hour, playing, busy, fail, notice, presented, canSave, run: graphics.run, graphics, get capture() { return capture; },
    place: text => { get('current').textContent = text; } };
}
