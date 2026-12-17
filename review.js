// Review workspace (Ball 1): video player + games/clips editor.
// Uses the helpers defined in index.html: $, api, esc, go, app.
(() => {
  const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2];
  const HOTKEYS = [
    ['Space / K', 'Play / pause'], ['← / →', 'Back / forward 5 s'], ['Shift + ← / →', 'Back / forward 1 s'],
    [', / .', 'Previous / next frame'], ['- / =', 'Slower / faster'], ['I / O', 'Mark in / mark out'],
    ['G / C', 'Save marked range as a game / clip'], ['Shift + I / O', 'Move selected start / end to the playhead'],
    ['P', 'Play the selected game or clip'], ['H', 'Star the selected clip as a highlight'],
    ['Delete', 'Delete the selected game or clip'], ['Ctrl + Z / Ctrl + Y', 'Undo / redo'],
    ['Esc', 'Clear marks and selection'], ['?', 'Show this help'],
  ];
  const TAG_KEYS = [
    ['A', 'Add a shot at this moment'], ['1 – 4', 'Who hit it'], ['Q W C R', 'Drive, drop, dink, volley'], ['Z X Y G H', 'Reset, speed-up, lob, overhead, ATP / Erne'],
    ['Shift + shot key', 'Same shot, backhand'], ['F / B', 'Forehand / backhand'], ['Click the video', 'Where the ball bounced (playing or paused)'], ['V', 'No bounce'],
    ['↑ / ↓', 'Previous / next shot'], ['Enter', 'Confirm and go to the next shot'], ['T', 'Move the contact to this frame'], ['Shift + , / .', 'Nudge the contact one frame'],
    ['L', 'Loop this shot'], ['- / =', 'Slower / faster'], [', / .', 'Previous / next frame'], ['Space', 'Play / pause'], ['M', 'Magnifier on / off'],
    ['E', 'How the rally ended'], ['S', 'Add a missed rally here'], ['D', 'Not a rally'], ['[ / ]', 'Previous / next rally'], ['Del', 'Delete the shot'], ['Ctrl + Z', 'Undo'], ['Esc', 'Back to the game'],
  ];
  let S = null;

  const fmt = t => { t = Math.max(0, t || 0); return `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`; };
  const fmtS = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const newId = () => [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, '0')).join('');
  const clamp = (t) => Math.min(Math.max(0, t), S.dur);
  const vid = () => $('#rvv');

  function toast(msg) {
    document.querySelector('.rv-toast')?.remove();
    const el = document.createElement('div');
    el.className = 'rv-toast'; el.textContent = msg; document.body.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }

  window.rvCleanup = () => {
    if (!S) return;
    document.removeEventListener('keydown', S.onKey);
    cancelAnimationFrame(S.raf);
    clearInterval(S.jobPoll);
    window.skCleanup?.();
    S = null;
  };

  window.reviewView = async function (id) {
    window.rvCleanup();
    const [v, ed] = await Promise.all([api(`/api/videos/${id}`), api(`/api/videos/${id}/edits`)]);
    const title = v.meta.title || v.meta.original_name;
    S = { id, title, fps: ed.fps, dur: ed.duration, segs: ed.segments, sel: null, markIn: null, markOut: null,
          undo: [], redo: [], playUntil: null, checked: new Set(), saveTimer: null, trim: v.meta.trim || null };
    $('#crumb').textContent = '/ ' + title;
    app.innerHTML = `
    <div class="rv">
      <div class="tag-bar" id="tag-bar"></div>
      <section class="rv-stage">
        <video id="rvv" preload="auto" src="${pb.url(id)}" playsinline aria-label="Game video"></video>
        <div class="rv-tl" id="tl" title="Click or drag to seek">
          <div class="lane games"></div><div class="lane clips"></div><div class="lane rallies"></div>
          <div class="mark" hidden></div><div class="hover"></div><div class="head"></div>
        </div>
        <div class="rv-tl-labels"><span>0:00 · <span style="color:var(--series-1)">■</span> games <span style="color:var(--series-2)">■</span> clips <span style="color:var(--series-3)">■</span> rallies</span><span id="tlhover"></span><span>${fmtS(S.dur)}</span></div>
        <div class="tag-strip" id="tag-strip"></div>
        <div class="rv-transport">
          <button data-act="back5" title="Back 5 s (←)">−5s</button>
          <button data-act="back1" title="Back 1 s (Shift+←)">−1s</button>
          <button data-act="prevf" title="Previous frame (,)">‹ frame</button>
          <button data-act="play" id="playbtn" class="primary" title="Play / pause (Space)">Play</button>
          <button data-act="nextf" title="Next frame (.)">frame ›</button>
          <button data-act="fwd1" title="Forward 1 s (Shift+→)">+1s</button>
          <button data-act="fwd5" title="Forward 5 s (→)">+5s</button>
          <select id="speed" title="Playback speed (- / =)">${SPEEDS.map(s => `<option value="${s}" ${s === 1 ? 'selected' : ''}>${s}×</option>`).join('')}</select>
          <span class="rv-time" id="time">0:00.00</span>
          <button id="tag-loop" class="tag-only" title="Repeat the selected shot (L)">Loop shot <kbd>L</kbd></button>
          <span class="grow"></span>
          <span class="rv-sep"></span>
          <button data-act="in" title="Mark the start of a game or clip">In<kbd>I</kbd></button>
          <button data-act="out" title="Mark the end">Out<kbd>O</kbd></button>
          <button data-act="game" title="Save the marked range as a game">Save game<kbd>G</kbd></button>
          <button data-act="clip" title="Save the marked range as a clip">Save clip<kbd>C</kbd></button>
          <button data-act="help" title="Keyboard shortcuts (?)">?</button>
        </div>
        <div class="muted" id="markinfo" style="font-size:13px;margin-top:6px"></div>
      </section>
      <div class="tag-split" id="tag-split" role="separator" aria-orientation="vertical" title="Drag to resize the video. Double-click to reset."></div>
      <aside class="rv-side">
        <div class="rv-tabs" role="tablist">
          <button role="tab" data-tab="edit" class="on">Games &amp; clips</button>
          <button role="tab" data-tab="score">Scorekeeper</button>
        </div>
        <div id="sk-root" hidden></div>
        <div id="edit-root">
        <div class="rv-tools">
          <button data-act="undo" title="Undo (Ctrl+Z)">Undo</button>
          <button data-act="redo" title="Redo (Ctrl+Y)">Redo</button>
          <span class="rv-save" id="save">Saved</span>
        </div>
        ${S.trim ? `<div class="rv-trimmed muted">Trimmed ${esc(S.trim.when || '')} (${fmtS(S.trim.offset_total)} cut from the start).
          ${S.trim.backup ? `<button data-act="untrim">Undo trim</button><button data-act="delbackup" title="Moves the untrimmed original to the Windows Recycle Bin; Undo trim won't be possible">Delete backup</button>` : '<span>Backup deleted.</span>'}</div>` : ''}
        <div id="trimjob" class="muted" style="font-size:13px"></div>
        <h3>Games <span class="muted" id="ngames"></span></h3><div id="games"></div>
        <h3>Clips <span class="muted" id="nclips"></span></h3><div id="clips"></div>
        <h3>Export</h3>
        <div class="rv-tools">
          <button data-act="exp-checked" title="Export each checked game/clip as its own MP4">Export checked</button>
          <button data-act="exp-reel" title="Join all starred clips into one MP4">Highlight reel ★</button>
          <button data-act="open-folder" title="Open the exports folder in File Explorer">Open folder</button>
        </div>
        <label class="muted" style="font-size:13px;display:flex;gap:6px;align-items:center;margin-top:8px">
          <input type="checkbox" id="fast"> Fast export (no re-encode; cuts may start up to ~2 s early)</label>
        <div class="rv-job" id="job"></div>
        <h3>Edit list</h3>
        <div class="rv-tools">
          <button data-act="json-out" title="Save the games and clips list as a file">Export list (JSON)</button>
          <button data-act="json-in" title="Load a games and clips list from a file">Import list</button>
          <input type="file" id="jsonfile" accept=".json,application/json" hidden>
        </div>
        <p class="muted" style="font-size:13px;margin:14px 0 0">The original video is never changed; games and clips are saved as time ranges.
          <a href="#setup/${id}">Court setup &amp; AI analysis</a>${v.analysis ? ` · <a href="#report/${id}">Analysis report</a>` : ''}</p>
        </div>
      </aside>
    </div>`;

    const v_ = vid();
    v_.addEventListener('click', e => { if (!(S.tab === 'score' && window.skOnVideoClick?.(e))) togglePlay(); });
    v_.addEventListener('play', () => $('#playbtn').textContent = 'Pause');
    v_.addEventListener('pause', () => $('#playbtn').textContent = 'Play');
    // give the keyboard back to tagging after picking a speed
    $('#speed').onchange = e => { v_.playbackRate = +e.target.value; e.target.blur(); };
    $('#tag-loop').onclick = () => window.skOnKey?.(new KeyboardEvent('keydown', { key: 'l' }));
    bindSplit(); bindLens();
    document.querySelectorAll('.rv [data-act]').forEach(b => b.addEventListener('click', () => act(b.dataset.act)));
    $('#jsonfile').onchange = importJson;
    document.querySelectorAll('.rv-tabs [data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
    S.tab = 'edit';
    api(`/api/videos/${id}/scorebook`).then(b => {   // rally lane on the timeline, even before the Scorekeeper tab opens
      if (!S || S.id !== id) return;
      S.rallies = Object.values(b.games).flatMap(g => g.rallies.map((r, i) => ({ start: r.start, end: r.end, label: `Rally ${i + 1}` })));
      render();
    }).catch(() => {});
    bindTimeline();
    S.onKey = onKey;
    document.addEventListener('keydown', S.onKey);
    render();
    tick();
  };

  function setTab(tab) {
    S.tab = tab;
    document.querySelectorAll('.rv-tabs [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
    $('#edit-root').hidden = tab !== 'edit';
    $('#sk-root').hidden = tab !== 'score';
    if (tab === 'score') window.skMount?.($('#sk-root'));
  }

  // Hooks for the scorekeeper (scorekeeper.js) so it never reaches into this file's state.
  window.rv = {
    id: () => S?.id,
    fps: () => S?.fps,
    time: () => vid()?.currentTime ?? 0,
    seek: t => seek(t),
    play: () => vid()?.play(),
    pause: () => vid()?.pause(),
    playRange: (a, b) => playSeg({ start: a, end: b }),
    video: () => vid(),
    toast: m => toast(m),
    fmt: t => fmt(t),
    games: () => (S?.segs || []).filter(s => s.kind === 'game').sort((a, b) => a.start - b.start),
    selected: () => S?.segs.find(s => s.id === S.sel) || null,
    addClip(start, end, title) {
      snapshot();
      const seg = { id: newId(), kind: 'clip', start: +Math.max(0, start).toFixed(3), end: +Math.min(S.dur, end).toFixed(3), title, highlight: true, note: '' };
      S.segs.push(seg); commit(); return seg.id;
    },
    removeSeg(id) { if (S.segs.some(s => s.id === id)) { snapshot(); S.segs = S.segs.filter(s => s.id !== id); commit(); } },
    removeSegs(ids) { const set = new Set(ids); if (S.segs.some(s => set.has(s.id))) { snapshot(); S.segs = S.segs.filter(s => !set.has(s.id)); commit(); } },
    clips: () => (S?.segs || []).filter(s => s.kind === 'clip').sort((a, b) => a.start - b.start),
    setRallies(list) { if (S) { S.rallies = list; render(); } },
    exportRanges: (ranges, mode, box, reelTitle) => exportSegs([], mode, { ranges, box, reelTitle }),
    renderTimeline: () => render(),
    help: () => showHelp(),
    loop(a, b) { if (!S) return; S.loop = a == null ? null : [a, b]; if (S.loop) { S.playUntil = null; seek(a); vid().play(); } },
    tagMode(on) { document.querySelector('.rv')?.classList.toggle('tagging', on); document.body.classList.toggle('tagging', on); if (!on && S) S.loop = null; },
  };

  // ------------------------------------------------------------ playback
  function togglePlay() { const v = vid(); if (v.paused) { S.playUntil = null; v.play(); } else v.pause(); }
  function seek(t) { vid().currentTime = clamp(t); }
  function step(frames) {
    const v = vid(); v.pause();
    // land on the middle of the target frame so rounding never leaves us on the same frame
    const f = Math.floor(v.currentTime * S.fps + 1e-6) + frames;
    v.currentTime = clamp((f + 0.5) / S.fps);
  }
  function setSpeed(dir) {
    const v = vid(), i = Math.max(0, Math.min(SPEEDS.length - 1, SPEEDS.indexOf(v.playbackRate) + dir));
    v.playbackRate = SPEEDS[i]; $('#speed').value = SPEEDS[i]; toast(`Speed ${SPEEDS[i]}×`);
  }
  function playSeg(s) { S.loop = null; seek(s.start); S.playUntil = s.end; vid().play(); }

  function tick() {
    if (!S) return;
    const v = vid();
    if (v) {
      if (S.loop && !v.paused && (v.currentTime >= S.loop[1] || v.currentTime < S.loop[0] - 0.3)) v.currentTime = S.loop[0];
      if (S.playUntil != null && v.currentTime >= S.playUntil) { v.pause(); v.currentTime = S.playUntil; S.playUntil = null; }
      $('#time').textContent = `${fmt(v.currentTime)} / ${fmtS(S.dur)}`;
      $('#tl .head').style.left = (100 * v.currentTime / S.dur) + '%';
      window.skTick?.(v.currentTime); drawLens();
    }
    S.raf = requestAnimationFrame(tick);
  }

  function bindTimeline() {
    const tl = $('#tl'), hover = $('#tl .hover');
    const tAt = e => { const r = tl.getBoundingClientRect(); return clamp((e.clientX - r.left) / r.width * S.dur); };
    let drag = false;
    tl.addEventListener('mousedown', e => {
      const seg = e.target.closest('.seg');
      // rally marks (tagged or AI proposals): jump there and play just that rally
      if (seg && seg.dataset.start) {
        S.activeRally = +seg.dataset.start; playSeg({ start: Math.max(0, +seg.dataset.start - 1), end: +seg.dataset.end + 0.5 }); render(); return;
      }
      // a game bar can span the whole timeline (always, after a trim): select it, but go where the click was
      if (seg?.classList.contains('game')) select(seg.dataset.id, false);
      else if (seg) { select(seg.dataset.id, true); return; }
      drag = true; S.playUntil = null; S.loop = null; seek(tAt(e));
    });
    window.addEventListener('mouseup', () => drag = false);
    tl.addEventListener('mousemove', e => {
      const t = tAt(e);
      hover.style.display = 'block'; hover.style.left = (100 * t / S.dur) + '%';
      $('#tlhover').textContent = fmt(t);
      if (drag) seek(t);
    });
    tl.addEventListener('mouseleave', () => { hover.style.display = 'none'; $('#tlhover').textContent = ''; });
  }

  // ------------------------------------------------------------ tagging screen: divider and magnifier
  const SPLIT = 0.63;                                    // video's share of the width; 1,600 px on a 2,560 px screen
  function setSplit(f) { document.querySelector('.rv').style.setProperty('--split', (100 * Math.min(0.76, Math.max(0.4, f))).toFixed(2) + '%'); }
  function bindSplit() {
    const el = $('#tag-split'); let f = SPLIT;
    try { f = +localStorage.getItem('pbcs-tag-split') || SPLIT; } catch { }
    setSplit(f);
    const keep = v => { try { v ? localStorage.setItem('pbcs-tag-split', v) : localStorage.removeItem('pbcs-tag-split'); } catch { } };
    el.onpointerdown = e => { el.setPointerCapture(e.pointerId); el.classList.add('on'); e.preventDefault(); };
    el.onpointermove = e => { if (el.classList.contains('on')) { f = e.clientX / innerWidth; setSplit(f); } };
    el.onpointerup = el.onpointercancel = () => { if (el.classList.contains('on')) { el.classList.remove('on'); keep(f); } };
    el.ondblclick = () => { setSplit(SPLIT); keep(null); };
  }
  let lens = null;                                       // { x, y } over the video, in page pixels
  const lensOn = () => { try { return localStorage.getItem('pbcs-lens') !== '0'; } catch { return true; } };
  function bindLens() {
    const v = vid(); lens = null;
    v.addEventListener('mousemove', e => { lens = { x: e.clientX, y: e.clientY }; });
    v.addEventListener('mouseleave', () => { lens = null; });
  }
  function drawLens() {
    const v = vid(), show = lens && v.paused && v.videoWidth && window.skShotOpen?.() && lensOn();
    let c = $('#tag-lens');
    v.classList.toggle('lensed', !!show);
    if (!show) { if (c) c.hidden = true; return; }
    if (!c) { c = document.createElement('canvas'); c.id = 'tag-lens'; c.width = c.height = 220; $('.rv').appendChild(c); }
    const r = v.getBoundingClientRect(), k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    const x = (lens.x - r.left - (r.width - v.videoWidth * k) / 2) / k, y = (lens.y - r.top - (r.height - v.videoHeight * k) / 2) / k;
    c.hidden = x < 0 || y < 0 || x > v.videoWidth || y > v.videoHeight; if (c.hidden) { v.classList.remove('lensed'); return; }
    c.style.left = lens.x - 110 + 'px'; c.style.top = lens.y - 110 + 'px';
    const g = c.getContext('2d'), n = 220 / (k * 2.5);    // 2.5 times the size on screen
    g.fillStyle = '#000'; g.fillRect(0, 0, 220, 220); g.drawImage(v, x - n / 2, y - n / 2, n, n, 0, 0, 220, 220);
    g.lineWidth = 1.5; g.strokeStyle = '#fff'; g.beginPath();
    for (const [a, b, d, e] of [[110, 84, 110, 102], [110, 118, 110, 136], [84, 110, 102, 110], [118, 110, 136, 110]]) { g.moveTo(a, b); g.lineTo(d, e); }
    g.stroke();
  }

  // ------------------------------------------------------------ editing
  function snapshot() { S.undo.push(JSON.stringify(S.segs)); if (S.undo.length > 200) S.undo.shift(); S.redo = []; }
  function undo() { if (!S.undo.length) return toast('Nothing to undo'); S.redo.push(JSON.stringify(S.segs)); S.segs = JSON.parse(S.undo.pop()); commit(); toast('Undone'); }
  function redo() { if (!S.redo.length) return toast('Nothing to redo'); S.undo.push(JSON.stringify(S.segs)); S.segs = JSON.parse(S.redo.pop()); commit(); toast('Redone'); }

  function commit() {
    render();
    $('#save').textContent = 'Saving…';
    clearTimeout(S.saveTimer);
    const id = S.id, segs = S.segs;
    S.saveTimer = setTimeout(async () => {
      try {
        await api(`/api/videos/${id}/edits`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segments: segs }) });
        if (S && S.id === id) $('#save').textContent = 'Saved';
      } catch (e) { if (S) { $('#save').innerHTML = `<span class="err">Not saved: ${esc(e.message)}</span>`; } }
    }, 350);
  }

  const selSeg = () => S.segs.find(s => s.id === S.sel);
  function select(id, seekTo) {
    S.sel = id; const s = selSeg();
    if (s && seekTo) { S.playUntil = null; seek(s.start); }
    render();
    document.querySelector(`.rv-row[data-id="${id}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function saveRange(kind) {
    const now = vid().currentTime;
    if (S.markIn == null) return toast('Press I at the start first');
    let a = S.markIn, b = S.markOut ?? now;
    if (b < a) [a, b] = [b, a];
    if (b - a < 0.2) return toast('That range is too short. Move forward and press O to mark the end.');
    snapshot();
    const n = S.segs.filter(s => s.kind === kind).length + 1;
    const seg = { id: newId(), kind, start: +a.toFixed(3), end: +b.toFixed(3), title: `${kind === 'game' ? 'Game' : 'Clip'} ${n}`, highlight: false, note: '' };
    S.segs.push(seg);
    S.markIn = S.markOut = null; S.sel = seg.id;
    commit(); toast(`Saved ${seg.title} (${fmtS(b - a)})`);
  }

  function setEdge(edge) {
    const s = selSeg(); if (!s) return toast('Select a game or clip first');
    const t = +vid().currentTime.toFixed(3);
    if ((edge === 'start' && t >= s.end) || (edge === 'end' && t <= s.start)) return toast('The start must come before the end');
    snapshot(); s[edge] = t; commit();
  }

  function del(id) {
    const s = S.segs.find(x => x.id === id); if (!s) return;
    snapshot(); S.segs = S.segs.filter(x => x.id !== id); S.checked.delete(id);
    if (S.sel === id) S.sel = null;
    commit(); toast(`Deleted ${s.title}. Press Ctrl+Z to undo.`);
  }

  function act(a) {
    const v = vid();
    switch (a) {
      case 'play': return togglePlay();
      case 'back5': return seek(v.currentTime - 5);
      case 'back1': return seek(v.currentTime - 1);
      case 'fwd1': return seek(v.currentTime + 1);
      case 'fwd5': return seek(v.currentTime + 5);
      case 'prevf': return step(-1);
      case 'nextf': return step(1);
      case 'in': S.markIn = v.currentTime; if (S.markOut != null && S.markOut <= S.markIn) S.markOut = null; return render();
      case 'out': if (S.markIn == null) return toast('Press I at the start first'); S.markOut = v.currentTime; return render();
      case 'game': return saveRange('game');
      case 'clip': return saveRange('clip');
      case 'undo': return undo();
      case 'redo': return redo();
      case 'help': return showHelp();
      case 'exp-checked': return exportSegs([...S.checked], 'each');
      case 'exp-reel': {
        const ids = S.segs.filter(s => s.highlight).sort((x, y) => x.start - y.start).map(s => s.id);
        if (!ids.length) return toast('Star some clips first (H or the ☆ on a clip)');
        return exportSegs(ids, 'reel');
      }
      case 'open-folder': return api('/api/exports/open', { method: 'POST' }).catch(e => toast(e.message));
      case 'json-out': return exportJson();
      case 'json-in': return $('#jsonfile').click();
      case 'untrim': return runTrimJob(`/api/videos/${S.id}/untrim`, 'Restoring the untrimmed video');
      case 'delbackup': {
        const btn = document.querySelector('[data-act="delbackup"]');
        if (btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = 'Click again (no undo after)'; btn.classList.add('danger');
          setTimeout(() => { if (btn.isConnected) { btn.dataset.armed = ''; btn.textContent = 'Delete backup'; btn.classList.remove('danger'); } }, 4000); return; }
        return api(`/api/videos/${S.id}/trim/backup/delete`, { method: 'POST' })
          .then(r => { toast(`Backup moved to the Recycle Bin (${(r.freed_bytes / 1e6).toFixed(0)} MB)`); reviewView(S.id); })
          .catch(e => toast(e.message));
      }
    }
  }

  // ------------------------------------------------------------ rendering
  function render() {
    if (!S) return;
    const games = S.segs.filter(s => s.kind === 'game').sort((a, b) => a.start - b.start);
    const clips = S.segs.filter(s => s.kind === 'clip').sort((a, b) => a.start - b.start);
    $('#ngames').textContent = games.length || '';
    $('#nclips').textContent = clips.length || '';
    $('#games').innerHTML = games.map(rowHTML).join('') || '<div class="rv-empty">No games yet. Mark the start (I) and end (O), then press G.</div>';
    $('#clips').innerHTML = clips.map(rowHTML).join('') || '<div class="rv-empty">No clips yet. Mark a range, then press C. Star a clip to add it to the highlight reel.</div>';
    bindRows();

    const pct = t => (100 * t / S.dur) + '%';
    const bar = s => `<div class="seg ${s.kind} ${s.id === S.sel ? 'sel' : ''}" data-id="${s.id}" title="${esc(s.title)} · ${fmt(s.start)}–${fmt(s.end)}" style="left:${pct(s.start)};width:${(100 * (s.end - s.start) / S.dur)}%"></div>`;
    $('#tl .lane.games').innerHTML = games.map(bar).join('');
    $('#tl .lane.clips').innerHTML = clips.map(bar).join('');
    $('#tl .lane.rallies').innerHTML = (S.rallies || []).map(r => `<div class="seg rly${r.ai ? ' ai' : ''}${S.activeRally === r.start ? ' on' : ''}" data-start="${r.start}" data-end="${r.end}" title="${esc(r.label)} · ${fmt(r.start)} (click to play)" style="left:${pct(r.start)};width:${(100 * (r.end - r.start) / S.dur)}%"></div>`).join('');
    const mk = $('#tl .mark');
    if (S.markIn != null) {
      const b = S.markOut ?? S.markIn;
      mk.hidden = false; mk.style.left = pct(Math.min(S.markIn, b)); mk.style.width = (100 * Math.abs(b - S.markIn) / S.dur) + '%';
    } else mk.hidden = true;
    $('#markinfo').innerHTML = S.markIn == null ? 'Tip: press <kbd>I</kbd> at a game or rally start, <kbd>O</kbd> at the end, then <kbd>G</kbd> or <kbd>C</kbd>. Press <kbd>?</kbd> for all shortcuts.'
      : `Marked in at <b>${fmt(S.markIn)}</b>${S.markOut != null ? ` · out at <b>${fmt(S.markOut)}</b> (${fmtS(S.markOut - S.markIn)})` : ' · press O at the end (or save now to end at the playhead)'}`;
  }

  function rowHTML(s) {
    const color = s.kind === 'game' ? 'var(--series-1)' : 'var(--series-2)';
    return `<div class="rv-row ${s.id === S.sel ? 'sel' : ''}" data-id="${s.id}">
      <div class="top">
        <input type="checkbox" class="check" title="Include in Export checked" ${S.checked.has(s.id) ? 'checked' : ''}>
        <span class="chip-c" style="background:${color}"></span>
        <input class="title" value="${esc(s.title)}" aria-label="Name" maxlength="120">
        ${s.kind === 'clip' ? `<button class="star ${s.highlight ? 'on' : ''}" title="Highlight (H)" aria-label="Highlight">${s.highlight ? '★' : '☆'}</button>` : ''}
      </div>
      <div class="times">${fmt(s.start)} → ${fmt(s.end)} <span class="muted">(${fmtS(s.end - s.start)})</span></div>
      <div class="acts">
        <button data-r="play" title="Play just this range (P)">▶ Play</button>
        <button data-r="start" title="Move the start to the playhead (Shift+I)">Start ⟵ here</button>
        <button data-r="end" title="Move the end to the playhead (Shift+O)">End ⟵ here</button>
        <button data-r="export" title="Export this as an MP4">Export</button>
        ${s.kind === 'game' ? '<button data-r="trim" title="Keep only this game in the video file (the original is kept as a backup; you can undo)">✂ Trim video to this</button>' : ''}
        <button data-r="del" title="Delete (Del)">Delete</button>
      </div></div>`;
  }

  function bindRows() {
    document.querySelectorAll('.rv-row').forEach(row => {
      const id = row.dataset.id, s = () => S.segs.find(x => x.id === id);
      row.addEventListener('click', e => { if (!e.target.closest('button, input')) select(id, true); });
      row.querySelector('.check').addEventListener('change', e => { e.target.checked ? S.checked.add(id) : S.checked.delete(id); });
      const ti = row.querySelector('input.title');
      ti.addEventListener('focus', () => { S.sel = id; document.querySelectorAll('.rv-row').forEach(r => r.classList.toggle('sel', r.dataset.id === id)); });
      ti.addEventListener('change', () => { snapshot(); s().title = ti.value.trim() || s().title; commit(); });
      ti.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === 'Escape') ti.blur(); });
      row.querySelector('.star')?.addEventListener('click', () => { snapshot(); s().highlight = !s().highlight; commit(); });
      row.querySelectorAll('[data-r]').forEach(b => b.addEventListener('click', () => {
        S.sel = id;
        ({ play: () => playSeg(s()), start: () => setEdge('start'), end: () => setEdge('end'),
           export: () => exportSegs([id], 'each'), del: () => del(id), trim: () => trimTo(s(), b) })[b.dataset.r]();
      }));
    });
  }

  // ------------------------------------------------------------ keyboard
  function onKey(e) {
    if (e.target.closest?.('input, textarea, select')) { if (e.key === 'Escape') e.target.blur(); return; }
    if (S.tab === 'score' && !document.querySelector('.rv-help') && window.skOnKey?.(e)) { e.preventDefault(); return; }
    if (document.querySelector('.rv-help')) { if (e.key === 'Escape' || e.key === '?') document.querySelector('.rv-help').remove(); return; }
    const k = e.key, v = vid(), ctrl = e.ctrlKey || e.metaKey;
    const handled = () => e.preventDefault();
    if (ctrl && (k === 'z' || k === 'Z')) { handled(); return e.shiftKey ? redo() : undo(); }
    if (ctrl && (k === 'y' || k === 'Y')) { handled(); return redo(); }
    if (ctrl || e.altKey) return;
    // These act on games and clips. On the Scorekeeper tab nothing shows what's selected there, and
    // Backspace deleted a whole game; while tagging, I/O/G/C would make stray ones.
    if (/^[mM]$/.test(k) && window.skShotOpen?.()) {
      const on = !lensOn(); try { localStorage.setItem('pbcs-lens', on ? '1' : '0'); } catch { }
      handled(); return toast(`Magnifier ${on ? 'on' : 'off'}`);
    }
    if (S.tab === 'score' && (k === 'Delete' || k === 'Backspace' || (window.skTagging?.() && /^[iogchp]$/i.test(k)))) return handled();
    switch (k) {
      case ' ': case 'k': case 'K': handled(); return togglePlay();
      case 'ArrowLeft': handled(); S.playUntil = S.loop = null; return seek(v.currentTime - (e.shiftKey ? 1 : 5));
      case 'ArrowRight': handled(); S.playUntil = S.loop = null; return seek(v.currentTime + (e.shiftKey ? 1 : 5));
      case ',': case '<': handled(); return step(-1);
      case '.': case '>': handled(); return step(1);
      case '-': case '_': handled(); return setSpeed(-1);
      case '=': case '+': handled(); return setSpeed(1);
      case 'i': handled(); return act('in');
      case 'o': handled(); return act('out');
      case 'I': handled(); return setEdge('start');
      case 'O': handled(); return setEdge('end');
      case 'g': case 'G': handled(); return saveRange('game');
      case 'c': case 'C': handled(); return saveRange('clip');
      case 'p': case 'P': { handled(); const s = selSeg(); return s ? playSeg(s) : toast('Select a game or clip first'); }
      case 'h': case 'H': {
        handled(); const s = selSeg();
        if (!s || s.kind !== 'clip') return toast('Select a clip to star it');
        snapshot(); s.highlight = !s.highlight; commit(); return toast(s.highlight ? 'Starred as a highlight' : 'Unstarred');
      }
      case 'Delete': case 'Backspace': { handled(); return S.sel ? del(S.sel) : null; }
      case 'Home': handled(); return seek(0);
      case 'End': handled(); return seek(S.dur);
      case 'Escape': S.markIn = S.markOut = null; S.sel = null; return render();
      case '?': handled(); return showHelp();
    }
  }

  function showHelp() {
    const el = document.createElement('div');
    el.className = 'rv-help';
    el.innerHTML = `<div class="card" role="dialog" aria-label="Keyboard shortcuts"><h2>Keyboard shortcuts</h2>
      <table>${(window.skShotOpen?.() ? TAG_KEYS : HOTKEYS).map(([k, d]) => `<tr><td><kbd>${esc(k)}</kbd></td><td>${esc(d)}</td></tr>`).join('')}</table>
      <p style="margin-bottom:0"><button class="primary">Close</button></p></div>`;
    el.addEventListener('click', e => { if (e.target === el || e.target.closest('button')) el.remove(); });
    document.body.appendChild(el);
  }

  // ------------------------------------------------------------ trim the video file to a game
  function trimTo(seg, btn) {
    if (btn.dataset.armed !== '1') {   // two clicks: the video file is replaced (backup kept)
      btn.dataset.armed = '1'; btn.textContent = 'Click again to trim';
      setTimeout(() => { if (btn.isConnected) { btn.dataset.armed = ''; btn.textContent = '✂ Trim video to this'; } }, 4000);
      return;
    }
    vid().pause();
    runTrimJob(`/api/videos/${S.id}/trim`, `Trimming to ${fmtS(seg.start)}–${fmtS(seg.end)}`, { start: seg.start, end: seg.end });
  }
  async function runTrimJob(url, label, body) {
    const id = S.id;
    clearTimeout(S.saveTimer);
    await api(`/api/videos/${id}/edits`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segments: S.segs }) });
    let job;
    try { job = (await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })).job; }
    catch (e) { return toast(e.message); }
    vid().removeAttribute('src'); vid().load();          // release the file so it can be replaced
    const box = $('#trimjob');
    const poll = setInterval(async () => {
      const j = await api(`/api/trim/jobs/${job}`);
      if (box) box.textContent = `${label}: ${j.msg}`;
      if (j.state === 'done') { clearInterval(poll); window.skCleanup?.(); toast('Done'); reviewView(id); }
      if (j.state === 'error') { clearInterval(poll); if (box) box.innerHTML = `<span class="err">${esc(j.msg)}</span>`; reviewView(id); }
    }, 800);
  }

  // ------------------------------------------------------------ export / import
  async function exportSegs(ids, mode, { ranges = [], box = null, reelTitle = `${S.title} highlights` } = {}) {
    if (!ids.length && !ranges.length) return toast('Tick the checkbox on the games or clips to export');
    clearTimeout(S.saveTimer);
    await api(`/api/videos/${S.id}/edits`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segments: S.segs }) });
    $('#save').textContent = 'Saved';
    let job;
    try {
      job = (await api(`/api/videos/${S.id}/export`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ segment_ids: ids, ranges, mode, accurate: !$('#fast').checked, reel_title: reelTitle }) })).job;
    } catch (e) { return toast(e.message); }
    box = box || $('#job');
    clearInterval(S.jobPoll);
    S.jobPoll = setInterval(async () => {
      if (!S) return;
      const j = await api(`/api/exports/jobs/${job}`);
      box.innerHTML = `<div class="bar"><div style="width:${j.pct}%"></div></div><div style="margin-top:4px" class="${j.state === 'error' ? 'err' : 'muted'}">${esc(j.msg)}</div>`
        + (j.files.length ? `<ul style="margin:6px 0 0;padding-left:18px">${j.files.map(f => `<li><a href="/api/exports/file?path=${encodeURIComponent(f)}">${esc(f.split(/[\\/]/).pop())}</a></li>`).join('')}</ul>` : '');
      if (j.state === 'done' || j.state === 'error') clearInterval(S.jobPoll);
    }, 700);
  }

  function exportJson() {
    const data = { pickleVisionEdits: 1, video: S.title, duration: S.dur, segments: S.segs };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }));
    a.download = `${S.title.replace(/[^\w .-]+/g, '').trim() || 'edits'}.edits.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function importJson(e) {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!Array.isArray(data.segments)) throw new Error('Not a PBCourtSight edit list');
      const segs = data.segments.filter(s => (s.kind === 'game' || s.kind === 'clip') && s.end > s.start && s.start < S.dur)
        .map(s => ({ id: /^[0-9a-f]{8}$/.test(s.id) && !S.segs.some(x => x.id === s.id) ? s.id : newId(), kind: s.kind,
                     start: +s.start, end: Math.min(+s.end, S.dur), title: String(s.title || '').slice(0, 120),
                     highlight: !!s.highlight, note: String(s.note || '').slice(0, 1000) }));
      snapshot(); S.segs = S.segs.concat(segs); commit();
      toast(`Imported ${segs.length} games/clips${data.video && data.video !== S.title ? ` (from "${data.video}")` : ''}`);
    } catch (err) { toast(`Couldn't import: ${err.message}`); }
  }
})();
