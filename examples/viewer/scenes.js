export const sceneControls = `
  <div id="scene-steps">
    <button id="previous-scene" data-icon="previous" aria-label="Previous scene" aria-keyshortcuts="ArrowLeft"></button>
    <span id="scene-count" aria-hidden="true"></span>
    <span id="scene-name" role="status" aria-atomic="true"></span>
    <button id="next-scene" data-icon="next" aria-label="Next scene" aria-keyshortcuts="ArrowRight"></button>
  </div>
  <div id="film-line" role="group" aria-label="Film scenes"></div>
  <div id="scene-card" class="surface" hidden aria-hidden="true"></div>`;

export function sceneLine(scenes, select, signal) {
  const line = document.getElementById('film-line'), card = document.getElementById('scene-card');
  const count = document.getElementById('scene-count'), name = document.getElementById('scene-name');
  const wide = matchMedia('(min-width: 541px)');
  const pictures = [];
  let current, position, drag;

  function preview(i) {
    if (!wide.matches || !buttons[i]) { card.hidden = true; return; }
    if (!pictures[i]) {
      const image = pictures[i] = new Image(160, 90);
      image.alt = '';
      image.hidden = true;
      image.onload = () => { image.hidden = false; };
      if (scenes[i].thumbnail !== false) image.src = './scenes/' + i + '.jpg';
    }
    card.replaceChildren(pictures[i], scenes[i].name);
    card.style.setProperty('--at', buttons[i].offsetLeft + buttons[i].offsetWidth / 2 - line.scrollLeft + 'px');
    card.hidden = false;
  }
  const buttons = scenes.map(({ name }, i) => {
    const button = document.createElement('button');
    button.setAttribute('aria-label', `Scene ${i + 1} of ${scenes.length}, ${name}`);
    button.tabIndex = -1;
    button.onpointerenter = e => { if (!drag && e.pointerType !== 'touch') preview(i); };
    button.onfocus = () => { if (button.matches(':focus-visible')) preview(i); };
    button.onblur = () => { card.hidden = true; };
    // Keyboard and assistive activation can fire a click without a pointer release.
    button.onclick = e => { if (!e.detail) select(i); };
    line.append(button);
    return button;
  });
  function reveal() {
    const button = buttons[current];
    if (button) line.scrollLeft = button.offsetLeft + (button.offsetWidth - line.clientWidth) / 2;
  }
  window.addEventListener('resize', () => { card.hidden = true; reveal(); }, { signal });
  function step(delta) {
    select(current + delta);
    if (line.contains(document.activeElement)) buttons[current].focus({ preventScroll: true });
  }
  document.getElementById('previous-scene').onclick = () => step(-1);
  document.getElementById('next-scene').onclick = () => step(1);

  function indexAt(x) {
    const offset = x - line.getBoundingClientRect().left + line.scrollLeft;
    return Math.max(0, Math.min(buttons.length - 1, Math.floor(offset * buttons.length / line.scrollWidth)));
  }
  line.onpointerleave = () => {
    if (!drag) preview(buttons.findIndex(button => button.matches(':focus-visible')));
  };
  line.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) return;
    line.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, scroll: line.scrollLeft, current };
  };
  line.onpointermove = e => {
    if (drag?.id !== e.pointerId) return;
    if (e.pointerType === 'touch') line.scrollLeft = drag.scroll + drag.x - e.clientX;
    else preview(indexAt(e.clientX));
  };
  line.onpointerup = e => {
    if (drag?.id !== e.pointerId) return;
    const dx = drag.x - e.clientX;
    const swipe = e.pointerType === 'touch' && Math.abs(dx) >= 24;
    const target = swipe ? drag.current + Math.sign(dx) : indexAt(e.clientX);
    drag = undefined;
    select(target);
    reveal();
  };
  line.onlostpointercapture = () => {
    if (drag) { drag = undefined; reveal(); }
  };

  return value => {
    if (value === position) return;
    position = value;
    const i = Math.floor(position), button = buttons[i];
    if (i !== current) {
      if (current !== undefined) {
        buttons[current].removeAttribute('aria-current');
        buttons[current].tabIndex = -1;
      }
      current = i;
      button.setAttribute('aria-current', 'step');
      button.tabIndex = 0;
      count.textContent = `${i + 1}/${buttons.length}`;
      name.textContent = button.getAttribute('aria-label');
      if (!drag) reveal();
    }
    button.style.setProperty('--played', position - i);
  };
}
