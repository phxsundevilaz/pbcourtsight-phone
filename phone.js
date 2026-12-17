// The phone app's own screens: games, add a video, mark the court, players, backup.
(() => {
  const { DB } = pb;
  const when = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const say = m => window.rv.toast(m);
  const size = n => n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`;
  const localDay = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
  const metas = async () => Promise.all((await DB.keys()).filter(k => k.startsWith('meta/')).map(k => DB.get(k)));
  // Two taps for anything that can't be undone.
  function twice(b, text, f) {
    b.onclick = () => {
      if (b.dataset.armed) return f();
      const old = b.textContent; b.dataset.armed = '1'; b.textContent = text; b.classList.add('danger');
      setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = old; b.classList.remove('danger'); } }, 4000);
    };
  }

  // ------------------------------------------------------------ games
  async function games() {
    const list = (await metas()).sort((a, b) => (b.game_date + b.added).localeCompare(a.game_date + a.added)), books = {}, here = {};
    for (const m of list) {
      books[m.id] = Object.values((await api(`/api/videos/${m.id}/scorebook`)).games)[0];
      here[m.id] = !!await pb.videoUrl(m.id);
    }
    const est = await navigator.storage.estimate().catch(() => ({})), last = await DB.get('last-backup'), tagged = list.some(m => books[m.id]?.rallies.length);
    app.innerHTML = `<div class="grid">
      <button class="primary pb-big" id="pb-add">+ Add a game</button>
      ${tagged && (!last || Date.now() - last > 7 * 864e5) ? `<div class="card pb-warn">${last ? `Last backup: ${when(last)}.` : 'Your tags are only on this phone.'} <a class="btn" href="#backup">Back up</a></div>` : ''}
      ${list.map(m => {
        const g = books[m.id], r = g?.replay;
        return `<div class="card pb-game" data-id="${m.id}"><b>${esc(m.title)}</b>
          <div class="muted">${esc(m.game_date)} · ${fmtT(m.duration)}${g ? ` · ${g.rallies.length} ${g.rallies.length === 1 ? 'rally' : 'rallies'} · ${r.score.A}–${r.score.B}${r.finished ? ' final' : ''}` : ' · not started'}${m.corners ? '' : ' · court not marked'}</div>
          <div class="rv-tools"><button class="primary" data-do="open">${!here[m.id] ? 'Pick the video again' : g ? (r.finished ? 'Open' : 'Keep tagging') : 'Start'}</button><button data-do="court">Court</button><button data-do="more">More</button></div>
          <div class="pb-more" hidden><label>Title <input type="text" value="${esc(m.title)}" maxlength="120"></label>
            <div class="rv-tools">${here[m.id] ? '<button data-do="dropvideo">Remove video, keep tags</button>' : ''}<button data-do="delete">Delete game</button></div></div></div>`;
      }).join('') || '<div class="card"><b>No games yet.</b><p class="muted">Save a game video to this phone, then tap Add a game. It works best with the camera behind the court and all four corners in view.</p></div>'}
      ${list.length && est.usage ? `<p class="muted" style="margin:0;font-size:13px">Using ${size(est.usage)} on this phone.</p>` : ''}</div>`;
    $('#pb-add').onclick = () => go('add');
    app.querySelectorAll('.pb-game').forEach(el => {
      const id = el.dataset.id, btn = k => el.querySelector(`[data-do="${k}"]`);
      btn('open').onclick = () => go(here[id] ? `review/${id}` : `add/${id}`);
      btn('court').onclick = () => go(here[id] ? `court/${id}` : `add/${id}`);
      btn('more').onclick = () => { const d = el.querySelector('.pb-more'); d.hidden = !d.hidden; };
      el.querySelector('input').onchange = async e => { const t = e.target.value.trim(); if (t) { await DB.set(`meta/${id}`, { ...await DB.get(`meta/${id}`), title: t }); games(); } };
      if (btn('dropvideo')) twice(btn('dropvideo'), 'Tap again to remove', async () => { try { await makePrint(id); } catch { /* the backup page says so */ } await pb.dropVideo(id); say('Video removed. Your tags are still here.'); games(); });
      twice(btn('delete'), 'Tap again: deletes tags and video', async () => {
        await pb.dropVideo(id);
        for (const k of ['meta', 'edits', 'book', 'print']) await DB.del(`${k}/${id}`);
        Object.keys(localStorage).filter(k => k.startsWith(`pbcs-drafts:${id}:`)).forEach(k => localStorage.removeItem(k));
        say('Game deleted'); games();
      });
    });
  }

  // ------------------------------------------------------------ add a video
  // Length, picture size and frame rate, read by the phone's own player.
  async function probe(file) {
    const v = document.createElement('video'), url = URL.createObjectURL(file);
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
    try {
      await new Promise((ok, no) => {
        v.onloadeddata = ok; v.onerror = () => no(new Error('This phone can\'t play that video. MP4 files work best.'));
        setTimeout(() => no(new Error('That video didn\'t open. Try again.')), 20000);
      });
      const out = { duration: +v.duration.toFixed(3), frame_size: [v.videoWidth, v.videoHeight], fps: 30 };
      if (!out.frame_size[0] || !Number.isFinite(v.duration)) throw new Error('That file has no picture in it.');
      if (v.requestVideoFrameCallback) {
        const times = [], tick = (_, m) => { times.push(m.mediaTime); if (times.length < 25) v.requestVideoFrameCallback(tick); };
        v.requestVideoFrameCallback(tick); await v.play().catch(() => {});
        for (let i = 0; i < 25 && times.length < 25; i++) await new Promise(r => setTimeout(r, 100));
        v.pause();
        // a busy phone skips frames, so trust the shorter gaps
        const gaps = times.slice(1).map((t, i) => t - times[i]).filter(g => g > 0.003).sort((a, b) => a - b), g = gaps[gaps.length >> 2];
        if (g) out.fps = [24, 25, 30, 50, 60, 120].reduce((a, b) => Math.abs(b - 1 / g) < Math.abs(a - 1 / g) ? b : a);
      }
      return out;
    } finally { v.onerror = null; v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); }
  }
  async function add(again) {
    const old = again && await DB.get(`meta/${again}`), courts = await DB.get('courts') || {}, today = localDay();
    const names = Object.keys(courts).sort();
    app.innerHTML = `<div class="card grid"><h2 style="margin:0">${old ? `Video for ${esc(old.title)}` : 'Add a game'}</h2>
      ${old ? '<p class="muted" style="margin:0">Pick the same video file as before, so your tags line up with it.</p>' : ''}
      <label class="pb-file btn"><input type="file" accept="video/*" id="pb-file"><span id="pb-fname">Choose the video</span></label>
      ${old ? '' : `<label>Title <input type="text" id="pb-title" maxlength="120" placeholder="Like: Dec 16, Court 5"></label><label>Date played <input type="date" id="pb-date" value="${today}"></label>
        <label ${names.length ? '' : 'hidden'}>Court <span class="muted">(reuse one if its camera hasn't moved)</span> <select id="pb-court"><option value="">I'll mark it next</option>${names.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>`}
      <button class="primary pb-big" id="pb-save" disabled>${old ? 'Use this video' : 'Add'}</button><div class="bar" hidden><div></div></div><p id="pb-msg" class="muted" style="margin:0">The video is copied into this app and never leaves your phone.</p></div>`;
    const input = $('#pb-file'), b = $('#pb-save'), msg = $('#pb-msg');
    input.onchange = () => { const f = input.files[0]; b.disabled = !f; if (f) $('#pb-fname').textContent = `${f.name} (${size(f.size)})`; };
    b.onclick = async () => {
      const f = input.files[0], bar = app.querySelector('.bar');
      b.disabled = input.disabled = true; msg.className = 'muted'; msg.textContent = 'Checking the video…';
      try {
        const info = await probe(f);
        if (old && Math.abs(info.duration - old.duration) > 0.5) throw new Error(`That video is ${fmtT(info.duration)} long, but this game's was ${fmtT(old.duration)}. Pick the original file.`);
        navigator.storage.persist?.();                   // ask Android not to clear it when space runs low
        const id = old ? old.id : newHex(6);
        bar.hidden = false; msg.textContent = 'Copying. Keep this screen open.';
        await pb.saveVideo(id, f, p => { bar.firstElementChild.style.width = `${100 * p}%`; });
        if (old) return go(old.corners ? `review/${id}` : `court/${id}`);
        const name = $('#pb-court').value, c = courts[name], title = $('#pb-title').value.trim() || f.name.replace(/\.[^.]+$/, '').slice(0, 120);
        const same = c && c.frame_size.join() === info.frame_size.join();
        await DB.set(`edits/${id}`, [{ id: newHex(4), kind: 'game', start: 0, end: info.duration, title, highlight: false, note: '' }]);
        await DB.set(`meta/${id}`, { id, file: 'video', original_name: f.name.slice(0, 200), title, game_date: $('#pb-date').value || today, added: new Date().toISOString(), ...info, ...(same ? { ...c, court: name } : {}) });
        if (c && !same) say('That court was saved from a different video size, so mark it again');
        go(same ? `review/${id}` : `court/${id}`);
      } catch (e) { bar.hidden = true; msg.className = 'err'; msg.textContent = e.message; b.disabled = input.disabled = false; }
    };
  }

  // ------------------------------------------------------------ touching a spot on the video
  // A frame from the video with a ring, a magnifier and a slider to choose the moment.
  // o: t (start time), zoom (share of the picture's width in the magnifier), can() (touches count), overlay() (svg), moved()
  function picker(m, src, o) {
    const [W, H] = m.frame_size, cv = $('#pb-cv'), g = cv.getContext('2d'), svg = $('.pb-pic svg'), lens = $('#pb-lens'), v = document.createElement('video'), range = $('#pb-t');
    let drag = null, ready = false;
    const P = { aim: null, time: () => v.currentTime, redraw() {
      const a = P.aim; svg.innerHTML = o.overlay() + (a ? `<circle cx="${a[0]}" cy="${a[1]}" r="${W / 50}" class="aim"/>` : '');
      lens.hidden = !a; if (!a) return;
      const L = lens.getContext('2d'), w = W * o.zoom;
      L.fillStyle = '#000'; L.fillRect(0, 0, 300, 300); L.drawImage(cv, a[0] - w / 2, a[1] - w / 2, w, w, 0, 0, 300, 300);
      L.strokeStyle = '#ff3'; L.lineWidth = 2; L.beginPath();
      for (const [x, y, c, d] of [[150, 85, 150, 140], [150, 160, 150, 215], [85, 150, 140, 150], [160, 150, 215, 150]]) { L.moveTo(x, y); L.lineTo(c, d); }
      L.stroke();
      lens.style.left = a[0] < W / 2 ? 'auto' : '6px'; lens.style.right = a[0] < W / 2 ? '6px' : 'auto';
    } };
    const seek = t => { ready = false; v.currentTime = Math.min(m.duration - 0.05, t + 0.01); };
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = src;
    v.onseeked = () => { if (!cv.isConnected) return; g.drawImage(v, 0, 0, W, H); ready = true; o.moved(); };
    v.onloadeddata = () => seek(o.t); range.value = o.t;
    range.oninput = () => seek(+range.value);
    const at = e => { const r = svg.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * W, (e.clientY - r.top) / r.height * H, W / r.width]; };
    svg.onpointerdown = e => {
      if (!ready || !o.can()) return;
      const [x, y, k] = at(e);
      if (!P.aim || Math.hypot(P.aim[0] - x, P.aim[1] - y) > 70 * k) P.aim = [x, y];
      drag = [e.clientX, e.clientY, k]; svg.setPointerCapture(e.pointerId); o.moved();
    };
    svg.onpointermove = e => {
      if (!drag || !P.aim) return;
      const c = (q, hi) => Math.max(0, Math.min(hi, q));
      P.aim = [c(P.aim[0] + (e.clientX - drag[0]) * 0.35 * drag[2], W), c(P.aim[1] + (e.clientY - drag[1]) * 0.35 * drag[2], H)];
      drag[0] = e.clientX; drag[1] = e.clientY; o.moved();
    };
    svg.onpointerup = svg.onpointercancel = () => { drag = null; };
    return P;
  }
  const pictureHTML = m => `<div class="pb-pic"><canvas id="pb-cv" width="${m.frame_size[0]}" height="${m.frame_size[1]}"></canvas><svg viewBox="0 0 ${m.frame_size.join(' ')}"></svg><canvas id="pb-lens" width="300" height="300" hidden></canvas></div>
      <input type="range" id="pb-t" min="0" max="${Math.floor(m.duration)}" step="0.5" aria-label="Choose a moment">`;

  // ------------------------------------------------------------ mark the court
  const MARKS = [['far_left', 'Far baseline, left corner'], ['far_right', 'Far baseline, right corner'], ['near_right', 'Near baseline, right corner'], ['near_left', 'Near baseline, left corner'],
    ['far_kitchen_left', 'Far kitchen line, left end'], ['far_kitchen_center', 'Far kitchen line, middle'], ['far_kitchen_right', 'Far kitchen line, right end'],
    ['near_kitchen_left', 'Near kitchen line, left end'], ['near_kitchen_center', 'Near kitchen line, middle'], ['near_kitchen_right', 'Near kitchen line, right end'],
    ['far_baseline_center', 'Far baseline, middle'], ['near_baseline_center', 'Near baseline, middle']];
  const LINES = [[0, 0, 20, 0], [0, 44, 20, 44], [0, 0, 0, 44], [20, 0, 20, 44], [0, 22, 20, 22], [0, 15, 20, 15], [0, 29, 20, 29], [10, 0, 10, 15], [10, 29, 10, 44]];
  async function court(id) {
    const m = await DB.get(`meta/${id}`), src = m && await pb.videoUrl(id);
    if (!src) return go('');
    const pts = { ...m.court_points }, [W] = m.frame_size, skipped = new Set();
    let cur = null, fit = null;
    app.innerHTML = `<div class="pb-court">${pictureHTML(m)}
      <div id="pb-prompt"></div>
      <div class="pb-acts"><button id="pb-skip">Can't see it</button><button id="pb-place" class="primary" disabled>Place point</button></div>
      <div class="card grid" id="pb-done" hidden><label>Save this court as <input type="text" id="pb-name" maxlength="40" value="${esc(m.court || '')}" placeholder="Court 5 (optional, to reuse it)"></label><button class="primary pb-big" id="pb-use">Use this court</button></div>
      <div id="pb-list"></div></div>`;
    const next = () => cur || (MARKS.find(([n]) => !pts[n] && !skipped.has(n)) || [])[0] || null, label = n => MARKS.find(x => x[0] === n)[1];
    const p = picker(m, src, { t: Math.min(5, Math.floor(m.duration / 2)), zoom: 0.06, can: () => !!next(), moved: () => draw(), overlay() {
      const s = W / 400, errs = fit?.errors || {}; let lines = '';
      if (fit) {
        const c = pb.court({ ...fit, frame_size: m.frame_size });
        lines = LINES.map(([a, b, x, y]) => `<polyline points="${Array.from({ length: 16 }, (_, i) => c.toImage([a + (x - a) * i / 15, b + (y - b) * i / 15]).map(q => q.toFixed(1)).join()).join(' ')}"/>`).join('');
      }
      return lines + Object.entries(pts).map(([k, q]) => `<circle cx="${q[0]}" cy="${q[1]}" r="${4 * s}" class="${errs[k] > 15 ? 'bad' : ''}"/>`).join('');
    } });
    function draw() {
      if (!$('#pb-place')) return;
      const n = next(), count = Object.keys(pts).length, errs = fit?.errors || {};
      p.redraw();
      $('#pb-prompt').innerHTML = n ? `Touch: <b>${label(n)}</b> <span class="muted">${count < 6 ? `${count} of at least 6` : 'or stop here if the yellow lines fit'}</span>`
        : count < 6 ? '<span class="err">At least 6 points are needed. Tap one below to place it.</span>' : 'Check that the yellow lines sit on the court lines.';
      $('#pb-place').disabled = !p.aim || !n; $('#pb-skip').disabled = !n; $('#pb-done').hidden = !fit;
      $('#pb-list').innerHTML = MARKS.map(([k, l]) => `<button data-n="${k}" class="${k === n ? 'on' : pts[k] ? 'ok' : ''}">${pts[k] ? (errs[k] > 15 ? '⚠ ' : '✓ ') : ''}${l}</button>`).join('');
      $('#pb-list').querySelectorAll('button').forEach(b => { b.onclick = () => { cur = b.dataset.n; p.aim = pts[cur] ? [...pts[cur]] : null; draw(); }; });
    }
    const refit = () => { fit = null; if (Object.keys(pts).length >= 6) try { fit = pb.fitPoints(pts, m.frame_size); } catch (e) { say(e.message); } draw(); };
    $('#pb-place').onclick = () => { const n = next(); if (!n || !p.aim) return; pts[n] = p.aim.map(q => +q.toFixed(1)); skipped.delete(n); cur = p.aim = null; refit(); };
    $('#pb-skip').onclick = () => { const n = next(); skipped.add(n); delete pts[n]; cur = p.aim = null; refit(); };
    $('#pb-use').onclick = async () => {
      const name = $('#pb-name').value.trim(), c = { court_points: { ...pts }, corners: fit.corners, lens: fit.lens, frame_size: m.frame_size };
      await DB.set(`meta/${id}`, { ...await DB.get(`meta/${id}`), ...c, court: name || null });
      if (name) await DB.set('courts', { ...await DB.get('courts'), [name]: c });
      say('Court saved'); go(`review/${id}`);
    };
    refit();
  }

  // ------------------------------------------------------------ who's who
  // Each player touched once on the video. The PC's AI learns hits by player, so it skips games without this.
  const untapped = g => ['A1', 'A2', 'B1', 'B2'].filter(s => !(g.setup.anchors || []).some(a => a.slot === s));
  async function who(id) {
    const m = await DB.get(`meta/${id}`), src = m && await pb.videoUrl(id), [seg, g] = Object.entries((await DB.get(`book/${id}`))?.games || {})[0] || [];
    if (!src || !g) return go(src ? `review/${id}` : '');
    const done = [], names = g.setup.players, all = ['A1', 'A2', 'B1', 'B2'];
    app.innerHTML = `<div class="pb-court">${pictureHTML(m)}<div id="pb-prompt"></div>
      <div class="pb-acts"><button id="pb-back">Back a player</button><button id="pb-place" class="primary" disabled></button></div>
      <p class="muted" style="margin:0">Slide to a moment when all four are on court and apart, like just before a serve. This teaches the AI on your PC who's who.</p></div>`;
    const p = picker(m, src, { t: Math.floor(g.rallies[0]?.start ?? Math.min(5, m.duration / 2)), zoom: 0.12, can: () => done.length < 4, moved: () => draw(),
      overlay: () => done.filter(a => Math.abs(a.t - p.time()) < 0.3).map(a => `<circle cx="${a.x * m.frame_size[0]}" cy="${a.y * m.frame_size[1]}" r="${m.frame_size[0] / 100}"/>`).join('') });
    function draw() {
      const b = $('#pb-place'); if (!b) return; p.redraw();
      const s = all[done.length], n = s && esc(names[s].name);
      $('#pb-prompt').innerHTML = s ? `Touch: <b>${n}</b> <span class="muted">${done.length + 1} of 4</span>` : 'Saving…';
      b.textContent = s ? `This is ${names[s].name}` : 'Saved'; b.disabled = !p.aim || !s; $('#pb-back').disabled = !done.length || !s;
    }
    $('#pb-back').onclick = () => { done.pop(); p.aim = null; draw(); };
    $('#pb-place').onclick = async () => {
      if (!p.aim || done.length > 3) return;
      done.push({ slot: all[done.length], t: +p.time().toFixed(3), x: +(p.aim[0] / m.frame_size[0]).toFixed(4), y: +(p.aim[1] / m.frame_size[1]).toFixed(4) }); p.aim = null; draw();
      if (done.length < 4) return;
      try {
        const now = (await DB.get(`book/${id}`)).games[seg];
        await api(`/api/videos/${id}/scorebook/${seg}`, { method: 'PUT', body: JSON.stringify({ setup: { ...now.setup, anchors: done }, rallies: now.rallies, rev: now.rev }) });
        say('All four players saved'); go(`review/${id}`);
      } catch (e) { done.pop(); draw(); say(e.message); }
    };
  }

  // ------------------------------------------------------------ matching a game to the PC's copy of the video
  // The PC's copy is usually cut from a longer recording, so its clock differs. Up to 24 tiny gray frames (96 x 54),
  // taken at tagged hits, let the PC find the same game and the exact time difference by itself.
  const PW = 96, PH = 54;
  async function makePrint(id) {
    const g = Object.values((await DB.get(`book/${id}`))?.games || {})[0], ts = g ? g.rallies.flatMap(r => r.shots.map(s => s.t)).sort((a, b) => a - b) : [];
    const fps = (await DB.get(`meta/${id}`)).fps || 30, old = await DB.get(`print/${id}`), key = `${ts.length}:${ts[0]}:${ts[ts.length - 1]}`;
    if (!ts.length || old?.key === key) return old || null;
    const src = await pb.videoUrl(id); if (!src) return old || null;
    const v = document.createElement('video'), big = new OffscreenCanvas(PW * 5, PH * 5), small = new OffscreenCanvas(PW, PH), b = big.getContext('2d'), c = small.getContext('2d', { willReadFrequently: true });
    b.imageSmoothingQuality = c.imageSmoothingQuality = 'high'; v.muted = true; v.playsInline = true; v.preload = 'auto';
    const wait = (ev, ms) => new Promise((ok, no) => { v.addEventListener(ev, ok, { once: true }); setTimeout(() => no(new Error('The video took too long to read. Try again.')), ms); });
    const frames = [], n = Math.min(24, ts.length);
    try {
      const open = wait('loadeddata', 20000); v.src = src; await open;
      for (const t of new Set(Array.from({ length: n }, (_, i) => ts[Math.round(i * (ts.length - 1) / Math.max(1, n - 1))]))) {
        const shown = new Promise(ok => { v.requestVideoFrameCallback?.((_, f) => ok(f.mediaTime)); }), sought = wait('seeked', 15000);
        v.currentTime = t + 0.001; await sought;
        const at = await Promise.race([shown, new Promise(ok => setTimeout(() => ok(v.currentTime - 0.5 / fps), 400))]);   // no frame time given: it's the frame at or just before
        b.drawImage(v, 0, 0, PW * 5, PH * 5); c.drawImage(big, 0, 0, PW, PH);
        const d = c.getImageData(0, 0, PW, PH).data, y = new Uint8Array(PW * PH);
        for (let i = 0; i < y.length; i++) y[i] = Math.round(0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]);
        frames.push({ t: +at.toFixed(3), y: btoa(String.fromCharCode(...y)) });
      }
    } finally { v.removeAttribute('src'); v.load(); }
    const out = { key, w: PW, h: PH, frames }; await DB.set(`print/${id}`, out); return out;
  }

  // ------------------------------------------------------------ players across every game
  async function players() {
    const P = {};
    for (const k of (await DB.keys()).filter(x => x.startsWith('book/'))) for (const g of Object.values((await DB.get(k)).games)) {
      const rp = pb.play(g.setup, g.rallies);
      for (const [slot, who] of Object.entries(g.setup.players)) {
        const p = P[who.id] ||= { name: who.name, games: 0, won: 0, lost: 0, winners: 0, errors: 0, forced: 0, t: pb.tally() };
        p.games++; if (rp.finished) rp.finished === slot[0] ? p.won++ : p.lost++;
      }
      const of = s => P[g.setup.players[s].id];
      for (const r of g.rallies) {
        const p = of(r.hitter);
        pb.WON.includes(r.outcome) ? p.winners++ : r.outcome === 'forced' ? p.forced++ : p.errors++;
        pb.count(r, s => of(s).t);
      }
    }
    const list = Object.values(P).sort((a, b) => b.games - a.games || a.name.localeCompare(b.name)), val = (x, u = '') => x == null ? '–' : x + u;
    const top = o => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} (${n})`).join(', ') || '–';
    app.innerHTML = `<div class="grid"><h2 style="margin:0">Players</h2>${list.map(p => {
      const s = pb.finish(p.t);
      const rows = [['Winners', p.winners], ['Unforced errors', p.errors], ['Forced errors', p.forced], ['Errors mostly on', esc(top(s.errors_by_type))],
        ['Forehand / backhand errors', `${s.errors_by_stroke.FH} / ${s.errors_by_stroke.BH}`], ['Serves in', val(s.serve_in_pct, '%')],
        ['Serve depth from baseline', val(s.avg_serve_depth_ft, ' ft')], ['Return depth from baseline', val(s.avg_return_depth_ft, ' ft')],
        ['Third shot: drop / drive / lob', s.third_shots ? `${s.third_drop_pct} / ${s.third_drive_pct} / ${s.third_lob_pct}%` : '–'], ['Third-shot errors', val(s.third_error_pct, '%')],
        ['Third-shot drops landing in kitchen', val(s.drops_in_kitchen_pct, '%')], ['Dinks (missed)', s.dinks ? `${s.dinks} (${s.dink_error_pct}%)` : '–'],
        ['Favorite shots', esc(top(s.types))], ['Shots tagged', s.shots]];
      return `<details class="card"><summary><b>${esc(p.name)}</b> <span class="muted">${p.games} game${p.games > 1 ? 's' : ''}, ${p.won}–${p.lost}</span></summary>
        <table><tbody>${rows.map(([a, b]) => `<tr><td>${a}</td><td class="n">${b}</td></tr>`).join('')}</tbody></table></details>`;
    }).join('') || '<div class="card muted">Players show up here once you\'ve set up a game.</div>'}</div>`;
  }

  // ------------------------------------------------------------ backup, and training the PC's AI (tags only, not videos)
  async function backup() {
    const last = await DB.get('last-backup');
    app.innerHTML = `<div class="card grid"><h2 style="margin:0">Backup and PC training</h2><p style="margin:0">One file does both jobs. It keeps your tags safe, and PBCourtSight on your PC can learn from it.</p>
      <div id="pb-status" class="muted">Getting your games ready…</div><div class="bar"><div></div></div>
      <button class="primary pb-big" id="pb-share" hidden disabled>Send it (Google Drive, email…)</button><button class="pb-big" id="pb-out" disabled>Save it to this phone</button>
      <p class="muted" style="margin:0">${last ? `Last saved: ${when(last)}. ` : ''}The file holds tags, players, courts and tiny still pictures used to find the same game on the PC. Videos aren't included.</p></div>
      <div class="card grid" style="margin-top:12px"><b>On your PC</b><p style="margin:0">Open PBCourtSight, and under <b>Tags from your phone</b> choose this file.</p></div>
      <div class="card grid" style="margin-top:12px"><b>Put a backup onto this phone</b><label class="pb-file btn"><input type="file" id="pb-in" accept=".txt,.json,text/plain,application/json"><span>Choose the file</span></label></div>`;
    $('#pb-in').onchange = restore;
    // Pictures first: the share sheet only opens straight after a tap, so the file must be ready by then.
    const list = await metas(), todo = [], bar = app.querySelector('.bar > div'), status = $('#pb-status'); let ready = 0;
    for (const [i, m] of list.entries()) {
      const g = Object.values((await DB.get(`book/${m.id}`))?.games || {})[0];
      if (g?.rallies.length) {
        let print = null; try { print = await makePrint(m.id); } catch { /* listed below */ }
        if (!status.isConnected) return;
        const why = !print ? 'its video isn\'t on this phone, so the PC can\'t find the matching game' : untapped(g).length ? `<a href="#who/${m.id}">show who's who</a> first, or the AI can't learn the shots` : '';
        why ? todo.push(`<li><b>${esc(m.title)}</b>: ${why}</li>`) : ready++;
      }
      bar.style.width = `${100 * (i + 1) / list.length}%`;
    }
    const data = {};
    for (const k of await DB.keys()) if (/^(meta|edits|book|print)\/|^courts$/.test(k)) data[k] = await DB.get(k);
    const drafts = Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('pbcs-drafts:')).map(k => [k, localStorage[k]]));
    const file = new File([JSON.stringify({ pbcourtsightPhone: 1, made: new Date().toISOString(), data, drafts })], `pbcourtsight-tags-${localDay()}.txt`, { type: 'text/plain' });
    if (!status.isConnected) return;
    app.querySelector('.bar').hidden = true;
    status.innerHTML = `${ready} game${ready === 1 ? '' : 's'} ready to train the AI.${todo.length ? `<ul class="pb-todo">${todo.join('')}</ul>` : ''}`;
    const saved = async m => { await DB.set('last-backup', Date.now()); say(m); };
    const share = $('#pb-share'), out = $('#pb-out'); out.disabled = share.disabled = false;
    if (navigator.canShare?.({ files: [file] })) { share.hidden = false; share.onclick = () => navigator.share({ files: [file] }).then(() => saved('Sent'), e => { if (e.name !== 'AbortError') say('Sharing didn\'t work. Save it to the phone instead.'); }); }
    out.onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); saved('Saved to Downloads. Keep a copy off the phone.'); };
  }
  async function restore(e) {
    let b;
    try {                                              // read and check all of it before changing anything
      b = JSON.parse(await e.target.files[0].text());
      if (b.pbcourtsightPhone !== 1 || !b.data) throw 0;
      for (const [k, v] of Object.entries(b.data)) if (k.startsWith('book/')) Object.values(v.games).forEach(pb.computed);
    } catch { return say('That isn\'t a PBCourtSight phone backup, or it\'s damaged. Nothing was changed.'); }
    const have = new Set(await DB.keys()); let n = 0, kept = 0;
    for (const id of Object.keys(b.data).map(k => /^meta\/([0-9a-f]{12})$/.exec(k)?.[1]).filter(Boolean)) {
      if (have.has(`meta/${id}`)) { kept++; continue; }   // a game already here is never replaced
      for (const k of ['edits', 'book', 'print', 'meta']) if (b.data[`${k}/${id}`]) await DB.set(`${k}/${id}`, b.data[`${k}/${id}`]);
      for (const [k, v] of Object.entries(b.drafts || {})) if (k.startsWith(`pbcs-drafts:${id}:`)) localStorage.setItem(k, v);
      n++;
    }
    await DB.set('courts', { ...b.data.courts, ...await DB.get('courts') });
    go(''); say(`${n} game${n === 1 ? '' : 's'} restored${kept ? `, ${kept} already here left alone` : ''}`);
  }

  // ------------------------------------------------------------ pages
  async function route() {
    window.rvCleanup(); document.body.classList.remove('tagging'); scrollTo(0, 0);
    const [view, id] = location.hash.slice(1).split('/');
    const pages = { review: async () => await pb.videoUrl(id) ? reviewView(id) : go(`add/${id}`), court: () => court(id), who: () => who(id), add: () => add(id), players, backup, guide: async () => guideView() };
    try { await (pages[view] || games)(); }
    catch (e) { app.innerHTML = `<div class="card"><p class="err">${esc(e.message)}</p><a class="btn" href="#">Back to games</a></div>`; }
  }
  addEventListener('hashchange', route);
  route();
  if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
