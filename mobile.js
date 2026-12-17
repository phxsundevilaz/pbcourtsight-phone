// Phone layer over the tagging screen. It adds touch controls that press the same keys the desktop
// uses, so every save, undo and unfinished-rally protection in scorekeeper.js applies here too.
// Loaded after review.js and scorekeeper.js. Does nothing on a computer.
(() => {
  const touch = matchMedia('(pointer: coarse)');
  const setMode = () => { document.body.classList.toggle('mb', true); mount(); };
  const on = () => document.body.classList.contains('mb');
  const q = s => document.querySelector(s);
  const press = (key, more = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));

  // ------------------------------------------------------------ messages: say "tap", not "press"
  const WORDS = [[/press A at the contact first, then click the bounce/i, 'tap + Hit at the contact first, then mark the bounce'],
    [/press A at the contact first/i, 'tap + Hit at the contact first'], [/\(A at the contact\)/, '(+ Hit at the contact)'], [/ \(1-4\)/, ''],
    [/Press T again/, 'Tap Move hit again'], [/Press A again/, 'Tap + Hit again'], [/Press D again/, 'Tap Not a rally again'],
    [/Press S to add a missed rally here, or A again/, 'Use Add missed rally here, or tap + Hit again'],
    [/Press S to add a missed rally here, or T again/, 'Use Add missed rally here, or tap Move hit again'],
    [/then press S\b/, 'then tap Add missed rally'], [/Ctrl\+Z to undo/, 'Undo brings it back'], [/Now click/, 'Now tap'], [/\bClick\b/g, 'Tap'], [/\bclick\b/g, 'tap']];
  const toast = window.rv.toast;
  window.rv.toast = m => toast(on() ? WORDS.reduce((s, [a, b]) => s.replace(a, b), String(m)) : m);

  // ------------------------------------------------------------ control bar
  const SPEEDS = ['0.25', '0.5', '0.75', '1'];
  const ACTS = {
    prev: () => press('ArrowUp'), next: () => press('ArrowDown'), b1: () => press('ArrowLeft', { shiftKey: true }), f1: () => press('ArrowRight', { shiftKey: true }),
    bf: () => press(','), ff: () => press('.'), play: () => press(' '), hit: () => press('a'), move: () => press('t'), end: () => press('e'),
    undo: () => press('z', { ctrlKey: true }),
    speed: () => { const s = q('#speed'); s.value = SPEEDS[(SPEEDS.indexOf(s.value) + 1) % SPEEDS.length]; s.dispatchEvent(new Event('change')); drawBar(); },
    cancel: () => stopAim(), mark: () => markBounce(),
  };
  const BAR = `<div class="mb-row"><button data-mb="prev" aria-label="Previous shot">◀ Shot</button><button data-mb="b1">−1s</button><button data-mb="bf" aria-label="Back one frame">‹</button>
      <button data-mb="play" id="mb-play" aria-label="Play or pause">▶</button><button data-mb="ff" aria-label="Forward one frame">›</button><button data-mb="f1">+1s</button><button data-mb="next" aria-label="Next shot">Shot ▶</button></div>
    <div class="mb-row mb-main"><button data-mb="speed" id="mb-speed" aria-label="Playback speed">1×</button><button data-mb="undo">Undo</button><button data-mb="hit" class="mb-hit">+ Hit</button>
      <button data-mb="move">Move hit</button><button data-mb="end">Ending</button></div>
    <div class="mb-row mb-aim"><button data-mb="cancel">Cancel</button><button data-mb="mark" class="mb-hit" id="mb-mark">Mark bounce</button></div>`;
  function drawBar() {
    const s = q('#mb-speed'); if (s) s.textContent = `${q('#speed').value}×`;
    const v = q('#rvv'), p = q('#mb-play'); if (v && p) p.textContent = v.paused ? '▶' : '❚❚';
  }

  // Each time a game opens: controls in, straight to the tagging tab.
  function mount() {
    const rvEl = q('.rv'); if (!rvEl || rvEl.dataset.mb || !on()) return;
    rvEl.dataset.mb = '1'; aim = null;
    const bar = document.createElement('div'); bar.id = 'mb-bar'; bar.innerHTML = BAR; rvEl.appendChild(bar);
    const ring = document.createElement('div'); ring.id = 'mb-ring'; ring.hidden = true; rvEl.appendChild(ring);
    const lens = document.createElement('canvas'); lens.id = 'mb-lens'; lens.hidden = true; rvEl.appendChild(lens);
    const v = q('#rvv');
    v.setAttribute('playsinline', '');
    for (const e of ['play', 'pause', 'ratechange']) v.addEventListener(e, drawBar);
    v.addEventListener('play', stopAim);
    bindAim(v); drawBar();
    // keep the open rally's number in view as the strip is redrawn
    new MutationObserver(() => {
      const all = q('.tag-all'), b = all?.querySelector('.on');
      if (b) all.scrollLeft = b.offsetLeft - all.offsetLeft - (all.clientWidth - b.offsetWidth) / 2;
    }).observe(q('#tag-strip'), { childList: true });
    q('.rv-tabs [data-tab="score"]').click();
  }
  document.addEventListener('click', e => {
    if (!on()) return;
    const b = e.target.closest('button[data-mb]'); if (b) { ACTS[b.dataset.mb](); return; }
    if (e.target.closest('.rv-side button, .tag-bar button, .tag-strip button')) stopAim();
    // Quick re-tag lists its choices as key hints: make each one a button.
    const hint = e.target.closest('.sk-pending .sk-key, .sk-pending kbd'); if (!hint) return;
    const k = (hint.matches('kbd') ? hint : hint.querySelector('kbd')).textContent;
    press(k.length === 1 ? k.toLowerCase() : { Esc: 'Escape' }[k] || k);
  });

  // ------------------------------------------------------------ marking a bounce with a finger
  // A fingertip covers about 2 ft of court. So: the first touch drops a ring, dragging moves it at a
  // third of the finger's speed, a magnifier shows what's under it, and a button confirms.
  let aim = null, drag = null;                           // aim: position as fractions of the picture
  function pic(v) {
    const r = v.getBoundingClientRect(), k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    return { w: v.videoWidth * k, h: v.videoHeight * k, x: r.left + (r.width - v.videoWidth * k) / 2, y: r.top + (r.height - v.videoHeight * k) / 2, r };
  }
  const tagging = () => on() && window.skShotOpen?.();
  function bindAim(v) {
    v.addEventListener('pointerdown', e => {
      if (!tagging() || !v.videoWidth) return;
      if (!v.paused) { v.pause(); drag = null; return; }
      if (q('.tag-end')) return;                         // answering "how did it end?"
      const p = pic(v), x = (e.clientX - p.x) / p.w, y = (e.clientY - p.y) / p.h;
      if (x < 0 || x > 1 || y < 0 || y > 1) return;
      if (!q('.sk-shot.on')) return window.rv.toast('Press A at the contact first, then click the bounce');
      if (!aim || Math.hypot((aim.x - x) * p.w, (aim.y - y) * p.h) > 70) aim = { x, y };
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; v.setPointerCapture(e.pointerId);
      startAim();
    });
    v.addEventListener('pointermove', e => {
      if (!drag || !aim || e.pointerId !== drag.id) return;
      const p = pic(v), c = n => Math.max(0, Math.min(1, n));
      aim = { x: c(aim.x + (e.clientX - drag.x) * 0.35 / p.w), y: c(aim.y + (e.clientY - drag.y) * 0.35 / p.h) };
      drag.x = e.clientX; drag.y = e.clientY;
    });
    const up = () => { drag = null; }; v.addEventListener('pointerup', up); v.addEventListener('pointercancel', up);
  }
  // The tap's own click must not reach the desktop handler, which would mark the bounce right there.
  document.addEventListener('click', e => { if (e.isTrusted && e.target.id === 'rvv' && tagging()) { e.stopPropagation(); e.preventDefault(); } }, true);

  function startAim() {
    q('.rv').classList.add('aiming');
    q('#mb-mark').textContent = `Mark bounce for shot ${q('.sk-shot.on .n')?.textContent || ''}`;
    if (!startAim.raf) startAim.raf = requestAnimationFrame(drawAim);
  }
  function stopAim() {
    aim = drag = null; cancelAnimationFrame(startAim.raf); startAim.raf = 0;
    q('.rv')?.classList.remove('aiming');
    for (const s of ['#mb-ring', '#mb-lens']) { const el = q(s); if (el) el.hidden = true; }
  }
  function drawAim() {
    startAim.raf = 0;
    const v = q('#rvv'); if (!aim || !v || !tagging() || q('.tag-end')) return stopAim();
    const p = pic(v), x = p.x + aim.x * p.w, y = p.y + aim.y * p.h, ring = q('#mb-ring'), lens = q('#mb-lens');
    ring.hidden = lens.hidden = false; ring.style.left = x + 'px'; ring.style.top = y + 'px';
    const size = Math.round(Math.min(150, p.r.height * 0.72)), dpr = Math.min(3, devicePixelRatio || 1);
    if (lens.dataset.size !== `${size}x${dpr}`) { lens.dataset.size = `${size}x${dpr}`; lens.width = lens.height = size * dpr; lens.style.width = lens.style.height = size + 'px'; }
    lens.style.top = p.r.top + 6 + 'px';                 // in the corner away from the ring
    lens.style.left = (aim.x < 0.5 ? p.r.right - size - 6 : p.r.left + 6) + 'px';
    const g = lens.getContext('2d'), L = size * dpr, n = 110;   // 110 video pixels across
    g.fillStyle = '#000'; g.fillRect(0, 0, L, L);
    g.drawImage(v, aim.x * v.videoWidth - n / 2, aim.y * v.videoHeight - n / 2, n, n, 0, 0, L, L);
    g.strokeStyle = '#fff'; g.lineWidth = 1.5 * dpr; g.beginPath();
    for (const [a, b, c, d] of [[.5, .3, .5, .44], [.5, .56, .5, .7], [.3, .5, .44, .5], [.56, .5, .7, .5]]) { g.moveTo(a * L, b * L); g.lineTo(c * L, d * L); }
    g.stroke();
    startAim.raf = requestAnimationFrame(drawAim);
  }
  function markBounce() {
    const v = q('#rvv'); if (!aim || !v) return;
    const p = pic(v), at = { clientX: p.x + aim.x * p.w, clientY: p.y + aim.y * p.h };
    stopAim();
    v.dispatchEvent(new MouseEvent('click', { ...at, bubbles: true, cancelable: true }));
  }

  new MutationObserver(setMode).observe(q('#app'), { childList: true });
  addEventListener('resize', setMode); touch.addEventListener('change', setMode);
  setMode();
})();
