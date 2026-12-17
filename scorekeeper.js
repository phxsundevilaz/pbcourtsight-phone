// Scorekeeper (Ball 2, Quick mode): per-game setup, side-out scoring, final-shot tagging.
// Talks to the review workspace only through window.rv (see review.js) and to the
// server through /api/videos/<id>/scorebook. The server replays the score.
(() => {
  const SLOTS = ['A1', 'A2', 'B1', 'B2'];
  const OUTCOMES = [['w', 'winner', 'Winner'], ['g', 'bag', 'Bag (hit a player)'], ['n', 'net', 'Into the net'], ['o', 'out', 'Out'], ['x', 'forced', 'Forced error']];
  const STROKES = [['f', 'FH', 'Forehand'], ['b', 'BH', 'Backhand']];
  const SHOTS = [['1', 'serve', 'Serve'], ['2', 'return', 'Return'], ['3', 'drive', 'Drive'], ['4', 'drop', 'Drop'],
    ['5', 'dink', 'Dink'], ['6', 'volley', 'Volley'], ['7', 'speed-up', 'Speed-up'], ['8', 'lob', 'Lob'],
    ['9', 'overhead', 'Overhead'], ['0', 'reset', 'Reset'], ['a', 'atp-erne', 'ATP / Erne']];
  // Shot-type keys on the tagging screen (with Shift: backhand). A, B, D, E, F, L, M, S, T and V are taken there.
  const TYPE_KEYS = { q: 'drive', w: 'drop', c: 'dink', r: 'volley', z: 'reset', x: 'speed-up', y: 'lob', g: 'overhead', h: 'atp-erne' };
  const TYPE_ORDER = ['serve', 'return', 'drive', 'drop', 'dink', 'volley', 'reset', 'speed-up', 'lob', 'overhead', 'atp-erne'];
  const label = (list, v) => (list.find(x => x[1] === v) || [])[2] || '';
  const newId = () => [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, '0')).join('');
  let K = null;
  const prefillAI = () => { try { return localStorage.getItem('pbcs-prefill-ai') === '1'; } catch { return false; } };

  window.skCleanup = () => { K = null; window.rv?.tagMode(false); };

  window.skMount = async function (root) {
    const vid = rv.id();
    if (!K || K.vid !== vid) {
      let book, roster, video, setupGuess;
      try {
        [book, roster, video] = await Promise.all([api(`/api/videos/${vid}/scorebook`), api('/api/roster'), api(`/api/videos/${vid}`)]);
        setupGuess = await api(`/api/videos/${vid}/setup-guess`).catch(() => ({}));
      } catch (e) {
        root.innerHTML = `<p class="err">${/not found/i.test(e.message)
          ? 'PBCourtSight needs a restart for the Scorekeeper: reopen it from its desktop shortcut.' : esc(e.message)}</p>`;
        return;
      }
      K = { vid, file: video.meta.file, saveError: null, root, games: book.games, roster: roster.players, rosterSynced: roster.synced, gameId: null,
            pending: null, undo: {}, identify: null, saving: 0, epoch: 0, confirmed: {}, loop: false, sugg: { rallies: [] }, aiJob: null,
            guess: video.meta.roster_guess || null, setupGuess, setupJob: null, prepJob: null, prepared: {}, full: null, draft: null };
      await loadSuggestions();
    }
    K.root = root;
    pushRallies();
    const games = rv.games();
    const sel = rv.selected();
    if (!K.gameId || !games.some(g => g.id === K.gameId)) {
      K.gameId = (sel && sel.kind === 'game' ? sel.id : null) || (games.find(g => K.games[g.id]) || games[0] || {}).id || null;
    }
    render();
  };

  const game = () => K.games[K.gameId];
  const name = slot => game()?.setup.players[slot]?.name || slot;
  const teamNames = t => `${name(t + '1')} & ${name(t + '2')}`;

  // ------------------------------------------------------------ persistence
  // Saves go one at a time and carry the version they're based on; the server refuses a save
  // made on top of an older copy (another window, or an update), and then this page reloads.
  // Edits to existing rallies show at once, so a fast next key builds on them instead of on the
  // last copy the server sent back. Added or removed rallies wait for the server's new score.
  const sameRallies = (a, b) => a.length === b.length && a.every((r, i) => r.id === b[i].id);
  function save(next, { record = true } = {}) {
    const gid = K.gameId, g = K.games[gid], job = { gid, next, epoch: K.epoch, undo: null };
    if (record && g) { job.undo = JSON.stringify({ setup: g.setup, rallies: g.rallies }); (K.undo[gid] ||= []).push(job.undo); }
    if (g && sameRallies(g.rallies, next.rallies)) {
      K.confirmed[gid] ||= g;
      K.games[gid] = { ...g, setup: next.setup, rallies: next.rallies };
    }
    K.saving++; saveState();
    K.saveQ = (K.saveQ || Promise.resolve()).then(() => doSave(job));
    return K.saveQ;
  }
  async function doSave({ gid, next, epoch, undo }) {
    const k = K; let ok = false;
    if (!k) return false;
    if (epoch !== k.epoch) { k.saving--; saveState(); return false; }   // built on a copy that has since been replaced
    const base = k.confirmed[gid] || k.games[gid];
    try {
      const res = await api(`/api/videos/${k.vid}/scorebook/${gid}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ setup: next.setup, rallies: next.rallies, rev: base?.rev ?? 0 }) });
      const now = k.games[gid], more = k.saving > 1 && now && sameRallies(now.rallies, res.rallies);
      k.confirmed[gid] = res;
      k.games[gid] = more ? { ...res, setup: now.setup, rallies: now.rallies } : res;
      k.saveError = null; ok = true;
    } catch (e) {
      const u = k.undo[gid] || [], at = u.lastIndexOf(undo);
      if (undo && at >= 0) u.splice(at, 1);              // nothing changed, so nothing to undo
      k.saveError = e.message;
      if (/changed somewhere else/.test(e.message)) {
        k.epoch++; k.undo[gid] = [];
        try { k.games = (await api(`/api/videos/${k.vid}/scorebook`)).games; k.confirmed = {}; } catch { /* keep what we have */ }
      } else if (k.saving <= 1 && k.confirmed[gid]) k.games[gid] = k.confirmed[gid];
      if (K === k) rv.toast(`Not saved: ${e.message}`);
    }
    k.saving--;
    if (K !== k) return ok;
    pushRallies();
    render();
    return ok;                                           // callers must not move on from work that didn't save
  }
  function saveState() {
    const el = $('#tag-save'); if (!el || !K) return;
    const [cls, text] = K.saveError ? ['bad', 'Not saved'] : K.saving ? ['', 'Saving…']
      : shotRally()?.isDraft ? ['warn', shotRally().shots.length ? 'Unfinished: kept until you finish' : 'New rally'] : ['good', '✓ Saved'];
    el.className = `tag-save ${cls}`; el.textContent = text;
  }

  // Unfinished new rallies are kept in this browser until they're finished or discarded, so moving
  // away, stopping or a reload can't lose them. Keyed by video file: a trim shifts every time.
  const draftStore = () => `pbcs-drafts:${K.vid}:${K.file}:${K.gameId}`;
  function storedDrafts() { try { return JSON.parse(localStorage.getItem(draftStore())) || {}; } catch { return {}; } }
  function putDrafts(all) {
    try { Object.keys(all).length ? localStorage.setItem(draftStore(), JSON.stringify(all)) : localStorage.removeItem(draftStore()); }
    catch { rv.toast('This unfinished rally can\'t be kept if you leave it: browser storage is full or off'); }
  }
  function keepDraft(d) {
    const all = storedDrafts();
    if (d.shots.length) all[d.key] = d; else delete all[d.key];
    putDrafts(all);
  }
  function dropDraft(key) { const all = storedDrafts(); if (key in all) { delete all[key]; putDrafts(all); } }

  function pushRallies() {
    const tagged = Object.values(K.games).flatMap(g => g.rallies.map((r, i) => ({ start: r.start, end: r.end, label: `Rally ${i + 1}: ${g.replay.rallies[i]?.call || ''}` })));
    const ai = openSuggestions(false).map(r => ({ start: r.start, end: r.end, label: `AI proposal (${Math.round(r.confidence * 100)}%)`, ai: true }));
    rv.setRallies([...tagged, ...ai]);
  }

  // ------------------------------------------------------------ AI proposals (Ball 3)
  async function loadSuggestions() {
    try { K.sugg = await api(`/api/videos/${K.vid}/suggestions`); } catch { K.sugg = { rallies: [] }; }
  }
  // Open proposals not already covered by a tagged rally (optionally only inside this game).
  function openSuggestions(thisGameOnly = true) {
    const seg = rv.games().find(x => x.id === K.gameId);
    const tagged = Object.values(K.games).flatMap(g => g.rallies);
    return (K.sugg.rallies || []).filter(r => r.status === 'open'
      && (!thisGameOnly || (seg && overlap(r, seg) > 0))
      && !tagged.some(t => overlap(r, t) > 0.3 * Math.min(r.end - r.start, t.end - t.start)))
      .sort((a, b) => a.start - b.start);
  }
  async function markSuggestion(id, status) {
    const r = K.sugg.rallies.find(x => x.id === id); if (r) r.status = status;
    try { await api(`/api/videos/${K.vid}/suggestions/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) }); } catch {}
  }
  function nextAI() {
    const r = (K.aiQueue || []).shift();
    if (!r) { K.aiQueue = null; K.pending = null; rv.toast('All AI proposals reviewed'); pushRallies(); render(); return; }
    K.pending = { start: r.start, end: r.end, highlight: false, fromAI: r.id, aiConf: r.confidence };
    rv.playRange(r.start, r.end);
    render();
  }
  async function findRallies() {
    try {
      const { job } = await api(`/api/videos/${K.vid}/find-rallies`, { method: 'POST' });
      K.aiJob = { pct: 0, msg: 'Starting' }; render();
      const poll = setInterval(async () => {
        if (!K) return clearInterval(poll);
        const j = await api(`/api/ai/jobs/${job}`);
        K.aiJob = j; render();
        if (j.state === 'done' || j.state === 'error') {
          clearInterval(poll); K.aiJob = j.state === 'error' ? j : null;
          await loadSuggestions(); pushRallies(); render();
          if (j.state === 'done') rv.toast(j.msg);
        }
      }, 1000);
    } catch (e) { rv.toast(e.message); }
  }

  // Track every rally of the game ahead of time, so each one opens with the AI's shots ready.
  async function loadPrepared() {
    if (!K.gameId) return;
    try { K.prepared[K.gameId] = await api(`/api/videos/${K.vid}/prepared/${K.gameId}`); } catch { /* not set up yet */ }
  }
  async function prepare() {
    try {
      const { job } = await api(`/api/videos/${K.vid}/prepare/${K.gameId}`, { method: 'POST' });
      K.prepJob = { pct: 0, msg: 'Starting' }; render();
      const poll = setInterval(async () => {
        if (!K) return clearInterval(poll);
        const j = await api(`/api/ai/jobs/${job}`);
        K.prepJob = j;
        if (j.state === 'done' || j.state === 'error') {
          clearInterval(poll); K.prepJob = j.state === 'error' ? j : null;
          await loadPrepared();
          if (j.state === 'done') rv.toast(j.msg);
        }
        if (!K.shotRally) render();
      }, 1500);
    } catch (e) { rv.toast(e.message); }
  }

  // Clips inside this game that no scored rally covers yet (for "Score my clips").
  function overlap(a, b) { return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)); }
  function unscoredClips() {
    const seg = rv.games().find(x => x.id === K.gameId), rallies = game()?.rallies || [];
    if (!seg) return [];
    // Any overlap (or a rally within 1 s) counts as covered, so a point can never be scored twice.
    return rv.clips().filter(c => overlap(c, seg) > 0 && !rallies.some(r => r.start < c.end + 1 && r.end > c.start - 1));
  }
  // Plain clips (not starred) that duplicate a scored rally: safe to tidy away, undoable.
  function duplicateClips() {
    const rallies = game()?.rallies || [];
    const linked = new Set(rallies.map(r => r.clip_id).filter(Boolean));
    return rv.clips().filter(c => !c.highlight && !linked.has(c.id) &&
      rallies.some(r => overlap(c, r) >= 0.7 * Math.min(c.end - c.start, r.end - r.start)));
  }
  // A rally under 1.5 s is almost always a mis-mark (S and E pressed together). If a clip
  // sits right there, offer its times instead.
  const SHORT_RALLY = 1.5;
  function clipFor(r) {
    if (r.end - r.start >= SHORT_RALLY) return null;
    const near = rv.clips().filter(c => c.start < r.end + 2 && c.end > r.start - 2 && c.end - c.start >= SHORT_RALLY);
    return near.sort((a, b) => Math.abs((a.start + a.end) / 2 - (r.start + r.end) / 2) - Math.abs((b.start + b.end) / 2 - (r.start + r.end) / 2))[0] || null;
  }
  function nextClip() {
    const c = (K.clipQueue || []).shift();
    if (!c) { K.clipQueue = null; rv.toast('All clips scored'); render(); return; }
    K.pending = { start: +c.start.toFixed(3), end: +c.end.toFixed(3), highlight: !!c.highlight, fromClip: c.title };
    rv.playRange(c.start, c.end);
    render();
  }
  const rallyRange = (r, i) => ({ start: Math.max(0, r.start - 1), end: r.end + 1, title: `Rally ${i + 1}` });

  function undo() {
    // In an unfinished rally, undo belongs to that rally, never to the one saved before it.
    if (K.shotRally && shotRally()?.isDraft) {
      const prev = (K.draft.undo || []).pop(); K.outcomeStep = false;
      if (!prev) return rv.toast('Nothing to undo in this rally');
      K.draft.shots = JSON.parse(prev); K.shotSel = Math.max(0, Math.min(K.shotSel, K.draft.shots.length - 1));
      keepDraft(K.draft); render(); return rv.toast('Undone');
    }
    const stack = K.undo[K.gameId];
    if (!stack?.length) return rv.toast('Nothing to undo in the scorebook');
    save(JSON.parse(stack.pop()), { record: false }).then(() => rv.toast('Undone'));
  }

  // ------------------------------------------------------------ tagging flow
  const STEPS = ['end', 'hitter', 'outcome', 'stroke', 'shot'];
  function step() {
    const p = K.pending; if (!p) return null;
    if (p.end == null) return 'end';
    if (!p.hitter) return 'hitter';
    if (!p.outcome) return 'outcome';
    if (p.stroke === undefined) return 'stroke';
    if (p.shot === undefined) return 'shot';
    return 'done';
  }

  function startRally() {
    K.pending = { start: +rv.time().toFixed(3), highlight: false };
    render();
  }

  async function finishRally() {
    const p = K.pending, g = game();
    const rallies = g.rallies.filter(r => r.id !== p.editId);
    const old = g.rallies.find(r => r.id === p.editId);
    const r = { id: p.editId || newId(), start: p.start, end: p.end, hitter: p.hitter, outcome: p.outcome,
                stroke: p.stroke || null, shot: p.shot || null, highlight: !!p.highlight,
                clip_id: old?.clip_id || null, server_override: old?.server_override || null, note: old?.note || '' };
    if (old?.shots?.length) {                            // re-tagging the result keeps the shots; the last one follows the tag
      const sh = old.shots.slice().sort((a, b) => a.t - b.t), last = sh[sh.length - 1];
      r.stroke = r.stroke || last.stroke || null; r.shot = r.shot || last.type || null;
      sh[sh.length - 1] = { ...last, hitter: r.hitter, stroke: r.stroke, type: r.shot };
      r.shots = sh;
    }
    if (old) { r.ai_shots = old.ai_shots || []; r.reviewed = !!old.reviewed; }
    syncClip(r, rallies.length + 1);
    K.pending = null;
    if (!await save({ setup: g.setup, rallies: [...rallies, r] })) {
      if (r.clip_id && r.clip_id !== old?.clip_id) rv.removeSeg(r.clip_id);
      delete p.shot; K.pending = p; render(); return;    // still here: pick the shot type again to retry
    }
    const n = game().replay.rallies.findIndex(x => x.id === r.id) + 1;
    const x = game().replay.rallies[n - 1];
    rv.toast(`Rally ${n}: ${name(r.hitter)} ${label(OUTCOMES, r.outcome).toLowerCase()} · Team ${x.rally_winner} ${x.point ? 'scores' : x.side_out ? 'side out' : 'wins the rally'}`);
    if (p.fromAI) await markSuggestion(p.fromAI, 'accepted');
    if (K.aiQueue) nextAI();
    else if (K.clipQueue) nextClip();
    else if (!p.editId) rv.play();
  }

  // A starred rally gets a highlight clip (1 s of lead-in and follow-through) in Games & clips.
  function syncClip(r, n) {
    if (r.highlight && !r.clip_id) r.clip_id = rv.addClip(r.start - 1, r.end + 1, `Rally ${n} highlight`);
    if (!r.highlight && r.clip_id) { rv.removeSeg(r.clip_id); r.clip_id = null; }
  }

  async function toggleHighlight(id) {
    const g = game(), r = g.rallies.find(x => x.id === id); if (!r) return;
    const copy = { ...r, highlight: !r.highlight };
    syncClip(copy, g.rallies.indexOf(r) + 1);
    await save({ setup: g.setup, rallies: g.rallies.map(x => x.id === id ? copy : x) });
    rv.toast(copy.highlight ? 'Starred: added to the highlight reel' : 'Unstarred');
  }

  window.skOnKey = function (e) {
    if (!K || !game() || e.altKey) return false;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if ((e.ctrlKey || e.metaKey) && k === 'z') { undo(); return true; }
    if (e.ctrlKey || e.metaKey) return false;
    if (K.shotRally) return shotKeys(e, k);
    const st = step();
    if (k === 's' && !e.shiftKey) { startRally(); return true; }
    if (k === 'h') {
      if (K.pending) { K.pending.highlight = !K.pending.highlight; render(); }
      else if (game().rallies.length) toggleHighlight(lastRally().id);
      return true;
    }
    if (!st) return false;
    if (k === 'Escape') { K.pending = null; K.clipQueue = null; K.aiQueue = null; pushRallies(); render(); return true; }
    if (K.pending?.fromAI && k === 'd') { markSuggestion(K.pending.fromAI, 'discarded').then(() => { rv.toast('Discarded: not a rally'); nextAI(); }); return true; }
    if (K.pending && K.pending.end != null && e.key.length === 1 && '[]{}'.includes(e.key)) {
      const p = K.pending, d = { '[': ['start', -0.5], '{': ['start', 0.5], ']': ['end', 0.5], '}': ['end', -0.5] }[e.key];
      p[d[0]] = +Math.max(0, p[d[0]] + d[1]).toFixed(2);
      if (p.end - p.start < 0.5) p[d[0]] -= d[1];
      rv.playRange(Math.max(0, p.start), p.end); render(); return true;
    }
    if (k === 'Backspace') { back(); return true; }
    const p = K.pending;
    if (st === 'end' && k === 'e') {
      p.end = +rv.time().toFixed(3);
      if (p.end - p.start < 0.3) { p.end = null; rv.toast('Play the rally, then press E at the end'); return true; }
      rv.pause(); render(); return true;
    }
    if (st === 'hitter' && /^[1-4]$/.test(k)) { p.hitter = SLOTS[+k - 1]; render(); return true; }
    if (st === 'outcome') { const o = OUTCOMES.find(x => x[0] === k); if (o) { p.outcome = o[1]; render(); return true; } }
    if (st === 'stroke') {
      const s = STROKES.find(x => x[0] === k);
      if (s || k === 'Enter') { p.stroke = s ? s[1] : null; render(); return true; }
    }
    if (st === 'shot') {
      const s = SHOTS.find(x => x[0] === k);
      if (s || k === 'Enter') { p.shot = s ? s[1] : null; finishRally(); return true; }
    }
    return ['end', 'hitter', 'outcome', 'stroke', 'shot'].includes(st) && /^[a-z0-9]$/.test(k); // swallow stray keys mid-tag
  };

  function back() {
    const p = K.pending, st = step();
    const order = { end: 'start', hitter: 'end', outcome: 'hitter', stroke: 'outcome', shot: 'stroke' };
    const field = order[st];
    if (field === 'start') K.pending = null; else delete p[field];
    if (field === 'end') p.end = null;
    render();
  }

  const lastRally = () => game().rallies[game().rallies.length - 1];

  window.skTagging = () => !!(K && (K.shotRally || K.pending));
  window.skShotOpen = () => !!(K && K.shotRally);
  window.skTick = t => {                                 // called every frame by the player
    const h = $('#tag-head'); if (!h || !K.win) return;
    h.style.left = Math.max(0, Math.min(100, 100 * (t - K.win[0]) / (K.win[1] - K.win[0]))) + '%';
  };

  // Click on the video to say who a player is (stored as an anchor for later AI training).
  window.skOnVideoClick = function (e) {
    if (K?.shotRally && game()) {
      landingFromClick(e); return true;               // playing or paused: the click is the bounce
    }
    if (!K?.identify || !game()) return false;
    const v = rv.video(), r = v.getBoundingClientRect();
    const scale = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    const w = v.videoWidth * scale, h = v.videoHeight * scale;
    const x = (e.clientX - r.left - (r.width - w) / 2) / w, y = (e.clientY - r.top - (r.height - h) / 2) / h;
    if (x < 0 || x > 1 || y < 0 || y > 1) { rv.toast('Click on the player inside the picture'); return true; }
    const g = game(), slot = K.identify;
    K.identify = null;
    const anchors = [...g.setup.anchors, { slot, t: +rv.time().toFixed(3), x: +x.toFixed(4), y: +y.toFixed(4) }].slice(-100);
    save({ setup: { ...g.setup, anchors }, rallies: g.rallies }).then(() => rv.toast(`Marked ${name(slot)} at ${rv.fmt(rv.time())}`));
    return true;
  };


  // ------------------------------------------------------------ shot-by-shot review (Ball 4)
  const COURT_W = 20, COURT_L = 44;
  const team = slot => slot ? slot[0] : null;
  const other = t => (t === 'A' ? 'B' : 'A');
  const shotRally = () => (K.draft && K.draft.id === K.shotRally) ? K.draft : game()?.rallies.find(r => r.id === K.shotRally);
  // The score just before time t: the replay entry of the next scored rally, or the game's next state.
  function stateBefore(t) {
    const g = game(), i = g.rallies.filter(r => r.start < t).length;
    return g.replay.rallies[i] || g.replay.next || null;
  }

  // A starting skeleton for a rally with no shots yet: the serve (server known from the score)
  // and the final shot from the quick tag. The user fills in what happened between.
  function seedShots(r) {
    const x = r.isDraft ? stateBefore(r.start) : game().replay.rallies[game().rallies.indexOf(r)];
    if (r.isDraft) return x ? [{ id: newId(), t: +(r.start + 0.3).toFixed(2), hitter: x.server, stroke: null, type: 'serve', landing: null, source: 'user', confirmed: false }] : [];
    const serve = { id: newId(), t: +(r.start + 0.3).toFixed(2), hitter: x.server, stroke: null, type: 'serve', landing: null, source: 'user', confirmed: false };
    const last = { id: newId(), t: +Math.max(r.start + 1, r.end - 0.6).toFixed(2), hitter: r.hitter, stroke: r.stroke, type: r.shot, landing: null, source: 'user', confirmed: false };
    return r.end - r.start < 2 || r.hitter === x.server && r.shot === 'serve' ? [serve] : [serve, last];
  }

  // The AI's shots for a rally, from the score so far (instant once the game is prepared).
  async function fetchGuess(r) {
    try {
      const res = await api(`/api/videos/${K.vid}/shot-guess/${K.gameId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start: r.start, end: r.end, rally_id: r.isDraft ? null : r.id }) });
      return res.shots || [];
    } catch (e) { rv.toast(`No AI guesses: ${e.message}`); return []; }
  }
  // The final shot keeps what the quick tag already says (stroke, shot type); `ai` keeps the raw guess for the training score.
  const fromAI = (guesses, r) => guesses.map((gs, i) => {
    const last = i === guesses.length - 1 && guesses.length > 1 && !r.isDraft;
    return { id: newId(), t: gs.t, hitter: gs.hitter, stroke: (last && r.stroke) || gs.stroke, type: (last && r.shot) || gs.type,
      landing: gs.landing, source: 'ai', confirmed: false, ai: gs };
  });
  // Only an untouched skeleton may be swapped for the AI's guesses: nothing confirmed, nothing from the AI already.
  const replaceable = r => (r.shots || []).every(x => !x.confirmed && x.source === 'user');

  async function openShots(id, { play = false } = {}) {
    const r = game().rallies.find(x => x.id === id); if (!r) return;
    K.shotRally = id; K.shotSel = 0; K.pending = null; K.outcomeStep = false;
    if (play) rv.playRange(Math.max(0, r.start - 0.3), r.end);
    if ((!r.shots || !r.shots.length) && prefillAI()) {
      render();
      const guesses = await fetchGuess(r);
      if (K.shotRally !== id) return;                    // moved on while waiting
      await saveShots(r, guesses.length ? fromAI(guesses, r) : seedShots(r), { record: false }, { ai_shots: guesses });
    }
    play ? (applyLoop(), render()) : selectShot(0);
  }

  // An AI rally proposal under review: its shots live here until the outcome is chosen.
  async function openDraft(item) {
    const id = newId(), key = item.key || item.sugg, kept = storedDrafts()[key];
    K.draft = kept ? { ...kept, undo: kept.undo || [] } : { key, undo: [], id, isDraft: true, start: item.start, end: item.end, sugg: item.sugg || null, auto: !!item.auto, conf: item.confidence ?? null, shots: [], ai_shots: [], highlight: false };
    K.shotRally = K.draft.id; K.shotSel = kept ? kept.shots.length - 1 : 0; K.pending = null; K.outcomeStep = false;
    if (kept) { rv.pause(); rv.seek(kept.shots[kept.shots.length - 1].t); } else if (item.auto) { rv.loop(null); rv.seek(item.start); rv.play(); } else rv.playRange(Math.max(0, item.start - 2.5), item.end);
    render();
    if (kept) return rv.toast(`Unfinished rally: your ${kept.shots.length} shot${kept.shots.length > 1 ? 's are' : ' is'} still here`);
    if (!prefillAI()) return;                            // tagging every shot yourself: start empty
    const guesses = await fetchGuess(K.draft);
    if (K.shotRally !== id) return;
    K.draft.ai_shots = guesses;
    K.draft.shots = guesses.length ? fromAI(guesses, K.draft) : seedShots(K.draft);
    render();
  }

  function sortedShots() { return (shotRally()?.shots || []).slice().sort((a, b) => a.t - b.t); }

  function selectShot(i) {
    const sh = sortedShots(); if (!sh.length) { render(); return; }
    if (K.full && i >= sh.length) { K.outcomeStep = true; rv.pause(); render(); return; }   // past the last shot: how did it end?
    K.shotSel = Math.max(0, Math.min(sh.length - 1, i));
    const t = sh[K.shotSel].t;
    if (K.loop) applyLoop(); else { rv.pause(); rv.seek(t); }      // on the contact itself, ready to nudge
    render();
  }

  // Loop the selected shot: half a second before the contact to just after it.
  function applyLoop() {
    const cur = K.loop && sortedShots()[K.shotSel];
    cur ? rv.loop(Math.max(0, cur.t - 0.5), cur.t + 0.6) : rv.loop(null);
  }
  function toggleLoop() {
    if (!K.loop && !sortedShots()[K.shotSel]) return rv.toast('Pick a shot to loop');
    K.loop = !K.loop; applyLoop(); if (!K.loop) rv.pause(); render();
  }

  // True once the same warning has been shown for the same thing within 4 seconds.
  function sure(what, msg) {
    if (K.sure === what) { K.sure = null; return true; }
    K.sure = what; setTimeout(() => { if (K?.sure === what) K.sure = null; }, 4000);
    rv.toast(msg); return false;
  }
  // A time that can't belong to the open rally: the usual sign of tagging a missed rally into its neighbour.
  function strayOk(r, t, key) {
    const n = x => `rally ${game().rallies.indexOf(x) + 1}`;
    const inside = game().rallies.find(x => x.id !== r.id && t >= x.start && t <= x.end);
    if (inside) return sure(`in${r.id}${key}`, `That moment is in ${n(inside)}, not this one. Press ${key} again to use it anyway.`);
    if (!r.isDraft && (t < r.start - 3 || t > r.end + 3))
      return sure(`out${r.id}${key}`, `That's outside ${n(r)}. Press S to add a missed rally here, or ${key} again to use it anyway.`);
    return true;
  }
  // Keep a saved rally's start and end around its shots.
  const spanOf = (r, shots) => r.isDraft || !shots.length ? {} : {
    start: +Math.max(0, Math.min(r.start, ...shots.map(x => x.t - 0.5))).toFixed(3), end: +Math.max(r.end, ...shots.map(x => x.t + 0.8)).toFixed(3) };

  function moveContact(t) {
    const r = shotRally(), cur = sortedShots()[K.shotSel]; if (!cur) return;
    t = +Math.max(0, t).toFixed(2);
    if (!strayOk(r, t, 'T')) return;
    const id = cur.id, next = sortedShots().map(x => x.id === id ? { ...x, t } : x);
    const done = saveShots(r, next, {}, Math.abs(t - cur.t) > 1 ? spanOf(r, next) : {});
    K.shotSel = sortedShots().findIndex(x => x.id === id); applyLoop(); render();
    return done;
  }
  function nudge(frames) {
    const cur = sortedShots()[K.shotSel]; if (!cur) return;
    const t = cur.t + frames / (rv.fps() || 30);
    moveContact(t); if (!K.loop) { rv.pause(); rv.seek(t); }
  }

  async function saveShots(r, shots, opts, extra = {}) {
    const g = game();
    shots = shots.slice().sort((a, b) => a.t - b.t);
    if (r.isDraft) { r.undo = [...(r.undo || []), JSON.stringify(r.shots)].slice(-50); Object.assign(r, { shots }, extra); keepDraft(r); render(); return; }
    const last = shots[shots.length - 1];
    // the last shot is the rally's final shot: keep the quick-mode fields in step
    const upd = { ...r, shots, ...extra, ...(last && last.hitter ? { hitter: last.hitter, stroke: last.stroke || null, shot: last.type || null } : {}) };
    await save({ setup: g.setup, rallies: g.rallies.map(x => x.id === r.id ? upd : x) }, opts);
  }

  function editShot(patch, { advance = false } = {}) {
    const r = shotRally(); const sh = sortedShots(); const cur = sh[K.shotSel]; if (!cur) return;
    const next = sh.map(x => x.id === cur.id ? { ...x, ...patch } : x);
    saveShots(r, next); if (advance) selectShot(K.shotSel + 1); else render();
  }

  // "It never landed" (volleyed): clears any landing, from you or the AI, and records that it was checked.
  function toggleNoLanding() {
    const cur = sortedShots()[K.shotSel]; if (!cur) return;
    editShot(cur.no_landing ? { no_landing: false } : { no_landing: true, landing: null });
    rv.toast(cur.no_landing ? 'Landing: not set' : `Shot ${K.shotSel + 1}: no landing (volleyed)`);
  }

  function addShot() {
    const r = shotRally(); if (!r) return;
    const t = +rv.time().toFixed(2), sh = sortedShots();
    if (!strayOk(r, t, 'A')) return;
    const prev = sh.filter(x => x.t <= t).pop();
    const guessTeam = prev?.hitter ? other(team(prev.hitter)) : null;
    const first = !sh.some(x => x.t < t);
    const x = first ? (r.isDraft ? stateBefore(r.start) : game().replay.rallies[game().rallies.indexOf(r)]) : null;
    const ns = first && x
      ? { id: newId(), t, hitter: x.server, stroke: 'FH', type: 'serve', landing: null, source: 'user', confirmed: false }
      : { id: newId(), t, hitter: guessTeam ? guessTeam + '1' : null, stroke: null, type: sh.length === 1 && prev ? 'return' : null, landing: null, source: 'user', confirmed: false };
    saveShots(r, [...sh, ns], {}, r.auto && !sh.length ? { start: +Math.max(0, t - 0.5).toFixed(2), end: +(t + 6).toFixed(2), auto: false } : spanOf(r, [ns]));
    K.shotSel = sortedShots().findIndex(x => x.id === ns.id); render();
  }

  function deleteShot() {
    const r = shotRally(); const sh = sortedShots(); const cur = sh[K.shotSel]; if (!cur) return;
    saveShots(r, sh.filter(x => x.id !== cur.id));
    K.shotSel = Math.max(0, K.shotSel - 1); applyLoop(); render(); rv.toast('Shot deleted (Ctrl+Z to undo)');
  }

  function moveRally(dir) {
    if (K.full) return moveFull(dir);
    const rs = game().rallies, i = rs.findIndex(x => x.id === K.shotRally), j = i + dir;
    if (j < 0 || j >= rs.length) return rv.toast(dir > 0 ? 'Last rally' : 'First rally');
    openShots(rs[j].id);
  }

  // ------------------------------------------------------------ full review (one pass per rally)
  // Every rally of the game in order: scored ones still missing confirmed shots, and the AI's
  // rally proposals. For each: watch it, fix the AI's shots, then say how it ended (W/N/O/X).
  function fullQueue() {
    const g = game();
    const scored = g.rallies.filter(r => !r.reviewed)
      .map(r => ({ kind: 'scored', id: r.id, start: r.start, end: r.end }));
    const props = openSuggestions().map(r => ({ kind: 'proposal', sugg: r.id, start: r.start, end: r.end, confidence: r.confidence }));
    // Unfinished rallies you added yourself (no AI proposal to bring them back), unless since tagged.
    const own = Object.values(storedDrafts()).filter(d => !d.sugg && !g.rallies.some(r => {
      const a = d.shots[0].t, b = d.shots[d.shots.length - 1].t;
      return Math.min(b, r.end) - Math.max(a, r.start) > 0.5 * Math.max(b - a, 0.1);
    })).map(d => ({ kind: 'proposal', sugg: null, key: d.key, start: d.start, end: d.end, confidence: null }));
    return [...scored, ...props, ...own].sort((a, b) => a.start - b.start);
  }
  function startFull(at = null) {
    const q = fullQueue();
    if (!q.length) return rv.toast('Nothing left to review in this game');
    K.full = { queue: q, i: -1 };
    const i = at ? q.findIndex(x => (x.sugg || x.key || x.id) === at) : 0;
    K.full.i = Math.max(0, i) - 1;
    moveFull(1);
  }
  function moveFull(dir) {
    const f = K.full;
    // Moving on from a scored rally with its shots done finishes it (its ending was already known).
    K.outcomeStep = false;
    const cur = f.queue[f.i], r = cur?.kind === 'scored' && game().rallies.find(x => x.id === cur.id);
    if (dir > 0 && r && !r.reviewed && (r.shots || []).length && r.shots.every(x => x.hitter)) {
      const g = game();
      save({ setup: g.setup, rallies: g.rallies.map(x => x.id === r.id ? { ...x, reviewed: true } : x) }, { record: false });
    }
    f.i += dir;
    if (f.i < 0) { f.i = 0; return rv.toast('First rally'); }
    if (f.auto && f.i >= f.queue.length) return nextRallyHere();
    if (f.i >= f.queue.length) { endFull(); return rv.toast(f.single ? 'Rally added' : 'Game reviewed. Nice work.'); }
    const it = f.queue[f.i];
    K.draft = null;
    it.kind === 'scored' ? openShots(it.id, { play: true }) : openDraft(it);
  }
  function endFull() { K.full = null; K.draft = null; closeShots(); }
  function closeShots() { K.shotRally = null; K.outcomeStep = false; rv.loop(null); rv.pause(); pushRallies(); render(); }

  // Jump to any rally on the strip, tagged or not.
  function goRally(kind, id) {
    K.outcomeStep = false;
    if (kind === 'new') {
      if (!K.full) return startFull(id);
      const i = K.full.queue.findIndex(x => (x.sugg || x.key) === id);
      if (i < 0) { K.full = null; return startFull(id); }
      K.full.i = i - 1; return moveFull(1);
    }
    if (K.full) {
      let i = K.full.queue.findIndex(x => x.id === id);
      if (i < 0) {
        const r = game().rallies.find(x => x.id === id); if (!r) return;
        i = K.full.queue.findIndex(x => x.start > r.start); if (i < 0) i = K.full.queue.length;
        K.full.queue.splice(i, 0, { kind: 'scored', id, start: r.start, end: r.end });
      }
      K.full.i = i;
    }
    K.draft = null; openShots(id);
  }

  // A missed rally: press S at its serve, whichever rally is open.
  function addDraftHere() {
    const t = +rv.time().toFixed(2), g = game(), i = g.rallies.findIndex(r => t >= r.start && t <= r.end);
    if (i >= 0) return rv.toast(`The video is inside rally ${i + 1}. Go to the missed rally's serve, then press S.`);
    const item = { kind: 'proposal', sugg: null, key: newId(), start: t, end: t + 10, confidence: null };
    if (!K.full) K.full = { queue: [], i: -1, single: true };
    K.full.queue.splice(K.full.i + 1, 0, item);
    moveFull(1);
  }

  // Tag a game straight through with no AI proposals: play on from the last rally; the first + Hit starts the next.
  function nextRallyHere() {
    const g = game(), last = g.rallies[g.rallies.length - 1];
    const left = Object.values(storedDrafts()).pop();    // one you didn't finish comes first
    const start = +Math.max(last ? last.end : 0, rv.time()).toFixed(2);
    const item = left ? { kind: 'proposal', sugg: null, key: left.key, start: left.start, end: left.end } : { kind: 'proposal', sugg: null, key: newId(), start, end: start + 60, auto: true };
    const queue = [...g.rallies.map(r => ({ kind: 'scored', id: r.id, start: r.start, end: r.end })), item];
    K.full = { queue, i: queue.length - 1, auto: true, single: true };
    K.outcomeStep = false; openDraft(item);
  }

  async function finishFull(outcome) {
    if (K.finishing) return;                             // a second key press while the save is on its way
    K.finishing = true;
    try { await finishRallyReview(outcome); } finally { if (K) K.finishing = false; }
  }
  async function finishRallyReview(outcome) {
    const g = game(), r = shotRally();
    let sh = sortedShots(), last = sh[sh.length - 1];
    if (!last) return rv.toast('Add at least the serve first (A at the contact)');
    if (!last.hitter) return rv.toast('Set who hit the last shot (1-4)');
    if (outcome === 'net' && !last.landing && !last.no_landing) {      // into the net: it never landed
      last = { ...last, no_landing: true };
      sh = [...sh.slice(0, -1), last];
    }
    if (r.isDraft) {
      const x = stateBefore(r.start), serve = sh[0];
      const override = x && serve?.hitter && serve.hitter !== x.server && serve.hitter[0] === x.server[0] ? serve.hitter : null;
      if (x && serve?.hitter && serve.hitter[0] !== x.server[0]) rv.toast(`Heads up: the score says ${name(x.server)}'s team serves here. A rally may be missing before this one.`);
      const start = +Math.max(0, Math.min(r.start, sh[0].t - 0.5)).toFixed(2);
      const end = +Math.max(last.t + 0.8, Math.min(r.end, last.t + 3)).toFixed(2);
      const rally = { id: r.id, start, end, hitter: last.hitter, outcome, stroke: last.stroke || null, shot: last.type || null,
        highlight: !!r.highlight, clip_id: null, server_override: override, note: '', shots: sh, ai_shots: r.ai_shots || [], reviewed: true };
      syncClip(rally, g.rallies.length + 1);
      // On a weak phone signal a save can land and its answer get lost; trying again must not add it twice.
      if (!await save({ setup: g.setup, rallies: [...g.rallies.filter(x => x.id !== r.id), rally] })) {
        if (rally.clip_id) rv.removeSeg(rally.clip_id);
        return;                                          // stay on this rally, shots intact
      }
      dropDraft(r.key);
      // it's a scored rally now: going back must reopen it, not start it again
      if (K.full) K.full.queue[K.full.i] = { kind: 'scored', id: r.id, start, end };
      if (r.sugg) await markSuggestion(r.sugg, 'accepted');
    } else {
      if (!await save({ setup: g.setup, rallies: g.rallies.map(x => x.id === r.id ? { ...x, outcome, reviewed: true, shots: sh } : x) })) return;
    }
    const n = game().rallies.findIndex(x => x.id === r.id), x = game().replay.rallies[n];
    rv.toast(`Rally ${n + 1}: ${name(last.hitter)} ${label(OUTCOMES, outcome).toLowerCase()} · ${x?.point ? `Team ${x.rally_winner} scores` : x?.side_out ? 'side out' : 'second server'}`);
    K.outcomeStep = false;
    if (K.full?.auto) { if (game().replay.finished) { endFull(); return rv.toast('That\'s the game!'); } return nextRallyHere(); }
    K.full ? moveFull(1) : render();                     // just correcting one rally: stay on it
  }

  function fullKeys(k) {
    const r = shotRally();
    if (K.outcomeStep) {
      const o = OUTCOMES.find(x => x[0] === k);
      if (o) { finishFull(o[1]); return true; }
      if (k === 'Enter' && !r.isDraft) { finishFull(r.outcome); return true; }
      if (k === 'Backspace') { K.outcomeStep = false; render(); return true; }
      if (k === 'Escape') { K.outcomeStep = false; render(); return true; }
      return /^[a-z0-9]$|^(Delete|Enter|ArrowUp|ArrowDown)$/.test(k) && k !== 'k';   // shot keys don't act behind the question
    }
    if (k === 'e') { K.outcomeStep = true; rv.pause(); render(); return true; }
    if (k === 'd' && r?.isDraft) {
      if (r.shots.some(x => x.source === 'user') && K.discard !== r.id) {
        K.discard = r.id; setTimeout(() => { if (K?.discard === r.id) K.discard = null; }, 4000);
        rv.toast('This rally has tagged shots. Press D again to throw it away.'); return true;
      }
      dropDraft(r.key);
      if (r.sugg) markSuggestion(r.sugg, 'discarded');
      rv.toast('Cleared'); K.full?.auto ? nextRallyHere() : moveFull(1); return true;
    }
    if (k === 's') { addDraftHere(); return true; }
    if (k === 'Escape') { K.full ? endFull() : closeShots(); return true; }
    return false;
  }

  // Click on the paused video at the bounce: convert to court feet with this video's calibration.
  async function landingFromClick(e) {
    const v = rv.video(), r = v.getBoundingClientRect();
    const scale = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    const w = v.videoWidth * scale, h = v.videoHeight * scale;
    const px = (e.clientX - r.left - (r.width - w) / 2) / scale, py = (e.clientY - r.top - (r.height - h) / 2) / scale;
    if (px < 0 || py < 0 || px > v.videoWidth || py > v.videoHeight) return rv.toast('Click on the ball where it bounced');
    try {
      const t = +rv.time().toFixed(2), playing = !v.paused, all = sortedShots();
      // While it plays, the bounce belongs to the last contact before it; paused, to the selected shot.
      const target = playing ? all.filter(x => x.t <= t).pop() : all[K.shotSel];
      if (!target) return rv.toast(all.length ? 'No shot before this moment yet: press A at the contact first' : 'Press A at the contact first, then click the bounce');
      const rid = K.shotRally;
      const c = await api(`/api/videos/${K.vid}/court-point?x=${px.toFixed(1)}&y=${py.toFixed(1)}`);
      if (!(c.x >= -15 && c.x <= 35 && c.y >= -20 && c.y <= 64)) return rv.toast('That spot is too far from the court. Click where the ball bounced.');
      if (K?.shotRally !== rid) return;
      const list = sortedShots(), at = list.findIndex(x => x.id === target.id); if (at < 0) return;
      saveShots(shotRally(), list.map(x => x.id === target.id ? { ...x, landing: { x: c.x, y: c.y, t }, no_landing: false } : x));
      render(); rv.toast(`Shot ${at + 1} bounce: ${depthText({ x: c.x, y: c.y })}${c.in ? '' : ' (out)'}`);
    } catch (err) { rv.toast(err.message); }
  }

  const depthText = l => { const d = l.y < 22 ? l.y : 44 - l.y; return `${Math.abs(d).toFixed(1)} ft from the ${l.y < 22 ? 'far' : 'near'} baseline`; };
  const depthShort = l => `${Math.abs(l.y < 22 ? l.y : 44 - l.y).toFixed(1)} ft`;

  function courtSvg(shots, sel, size = 4.6) {
    const F = size, P = 10, W = COURT_W * F + 2 * P, H = COURT_L * F + 2 * P, X = x => P + x * F, Y = y => P + y * F;
    const L = (x1, y1, x2, y2, w = 1) => `<line x1="${X(x1)}" y1="${Y(y1)}" x2="${X(x2)}" y2="${Y(y2)}" stroke="#fff" stroke-width="${w}" opacity=".85"/>`;
    const dots = shots.map((s, i) => {
      if (!s.landing) return '';
      const col = team(s.hitter) === 'A' ? 'var(--series-1)' : team(s.hitter) === 'B' ? 'var(--series-2)' : '#aaa';
      const cx = X(Math.max(-2, Math.min(22, s.landing.x))), cy = Y(Math.max(-3, Math.min(47, s.landing.y)));
      const ai = s.source === 'ai' && !s.confirmed;
      return `<g><circle cx="${cx}" cy="${cy}" r="${i === sel ? 7 : 5.5}" fill="${ai ? 'none' : col}" stroke="${ai ? col : (i === sel ? '#fff' : '#000')}" stroke-width="${ai ? 2 : 1.2}" ${ai ? 'stroke-dasharray="3 2"' : ''}/>
        <text x="${cx}" y="${cy + 3}" text-anchor="middle" font-size="8" font-weight="700" fill="${ai ? col : '#fff'}">${i + 1}</text></g>`;
    }).join('');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Where each shot landed">
      <rect width="${W}" height="${H}" rx="6" fill="var(--court)"/><rect x="${X(0)}" y="${Y(15)}" width="${20 * F}" height="${14 * F}" fill="var(--kitchen)"/>
      ${L(0, 0, 20, 0)}${L(0, 44, 20, 44)}${L(0, 0, 0, 44)}${L(20, 0, 20, 44)}${L(0, 15, 20, 15)}${L(0, 29, 20, 29)}${L(10, 0, 10, 15)}${L(10, 29, 10, 44)}${L(-0.5, 22, 20.5, 22, 2.5)}
      ${dots}</svg>`;
  }

  // ---- the tagging screen: video left, shots and controls right, nothing that scrolls but the shot list
  const firstName = slot => {
    const f = name(slot).split(' ')[0], same = SLOTS.filter(x => name(x).split(' ')[0] === f).length > 1;
    return same ? name(slot) : f;
  };
  function nextField(sh, i) {                            // the first thing this shot still needs
    const s = sh[i]; if (!s) return null;
    if (!s.hitter) return 'hitter';
    if (!s.type) return 'type';
    if (!s.stroke) return 'stroke';
    if (i < 3 && !s.landing && !s.no_landing) return 'bounce';
    return null;
  }
  function tagBarHTML(r, i, x) {
    const g = game(), q = K.full && !K.full.single;
    const title = r.isDraft ? 'New rally' : `Rally ${i + 1} of ${g.rallies.length}`;
    return `<div class="tag-where"><button data-sh="prev" title="Previous rally ([)" aria-label="Previous rally">‹</button><b class="${r.isDraft ? 'new' : ''}">${title}</b><button data-sh="next" title="Next rally (])" aria-label="Next rally">›</button>
        ${q ? `<span class="muted">${K.full.i + 1} of ${K.full.queue.length} to review</span>` : ''}</div>
      <div class="tag-score">${x ? `<b>${x.call}</b> <span class="muted">${esc(firstName(x.server))} serving</span>` : ''}${r.isDraft ? (r.conf != null ? `<span class="muted">AI ${Math.round(r.conf * 100)}% sure</span>` : '') : `<span class="muted">Ended: ${esc(firstName(r.hitter))}, ${label(OUTCOMES, r.outcome).toLowerCase()}</span>`}</div>
      <div class="tag-right"><span id="tag-save" role="status"></span><button data-sh="exit" title="Back to the game. Your work is kept.">Exit <kbd>Esc</kbd></button></div>`;
  }
  function tagStripHTML(r, sh) {
    const a = Math.max(0, Math.min(r.start, sh[0]?.t ?? r.start) - 1.5), b = Math.max(r.end, sh[sh.length - 1]?.t ?? r.end) + 1.5;
    K.win = [a, b];
    const at = t => (100 * (t - a) / (b - a)).toFixed(2) + '%';
    const kept = storedDrafts(), cur = K.full?.queue[K.full.i], curKey = cur && (cur.sugg || cur.key);
    const own = [...Object.values(kept), ...(r.isDraft ? [r] : [])].filter((d, n, l) => !d.sugg && l.findIndex(o => o.key === d.key) === n);
    const clock = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    const all = [...game().rallies.map((x, n) => ({ kind: 'done', id: x.id, start: x.start, text: n + 1, on: !r.isDraft && x.id === r.id, cls: x.reviewed ? 'ok' : 'part', tip: `Rally ${n + 1}${x.reviewed ? '' : ': not reviewed yet'}` })),
      ...openSuggestions().map(x => ({ kind: 'new', id: x.id, start: x.start, text: clock(x.start), on: r.isDraft && curKey === x.id, cls: kept[x.id] ? 'part' : 'todo', tip: `${rv.fmt(x.start)}: ${kept[x.id] ? 'unfinished' : 'AI found a rally, not tagged yet'}` })),
      ...own.map(d => ({ kind: 'new', id: d.key, start: d.start, text: '+', on: r.isDraft && curKey === d.key, cls: 'part', tip: `${rv.fmt(d.start)}: unfinished, added by you` }))].sort((p, q) => p.start - q.start);
    return `<div class="tag-line" id="tag-line" title="This rally: click to go there">
        ${sh.map((s, j) => `<button class="tag-tick ${j === K.shotSel ? 'on' : ''} ${nextField(sh, j) ? 'need' : ''}" data-i="${j}" style="left:${at(s.t)}" title="Shot ${j + 1}, ${rv.fmt(s.t)}" aria-label="Shot ${j + 1}"><span>${j + 1}</span></button>`).join('')}<i id="tag-head"></i></div>
      <div class="tag-all" role="group" aria-label="All rallies">${all.map(x => `<button class="${x.cls} ${x.on ? 'on' : ''}" data-go="${x.kind}" data-id="${x.id}" title="${esc(x.tip)}">${x.text}</button>`).join('')}</div>`;
  }
  function shotsHTML() {
    const r = shotRally(), sh = sortedShots(), cur = sh[K.shotSel], need = nextField(sh, K.shotSel);
    const rows = sh.map((s, j) => {
      const ai = s.source === 'ai' && !s.confirmed;
      const lowConf = ai && s.ai && ['t', 'hitter'].some(f => (s.ai.conf?.[f] ?? 1) < (K.confThreshold ?? 0.5));
      const miss = t => `<span class="miss">${t}?</span>`;
      return `<div class="sk-shot ${j === K.shotSel ? 'on' : ''}" data-i="${j}">
        <span class="n">${j + 1}</span><span class="t">${rv.fmt(s.t)}</span>
        <span class="who ${s.hitter ? team(s.hitter) : ''}">${s.hitter ? esc(firstName(s.hitter)) : miss('who')}</span><span>${s.stroke || miss('F/B')}</span>
        <span>${s.type ? esc(label(SHOTS, s.type)) : miss('shot')}</span>
        <span class="muted">${s.landing ? depthShort(s.landing) : s.no_landing ? 'none' : j < 3 ? miss('bounce') : ''}</span>
        <span title="${s.confirmed ? 'Confirmed' : ai ? 'AI guess, not checked' : ''}">${s.confirmed ? '✓' : ai ? (lowConf ? '⚠' : 'AI') : ''}</span></div>`;
    }).join('');
    const key = Object.fromEntries(Object.entries(TYPE_KEYS).map(([k, v]) => [v, k]));
    const land = cur?.landing;
    const controls = K.outcomeStep ? `<div class="tag-end"><h3>How did it end?</h3>
        <p class="muted">${cur ? `Last shot: ${sh[sh.length - 1].hitter ? esc(firstName(sh[sh.length - 1].hitter)) : 'no hitter yet'}${sh[sh.length - 1].type ? ', ' + label(SHOTS, sh[sh.length - 1].type).toLowerCase() : ''}${sh[sh.length - 1].landing || sh[sh.length - 1].no_landing ? '' : '. No bounce marked yet.'}` : ''}</p>
        ${OUTCOMES.map(([k, v, l]) => `<button data-end="${v}" class="${!r.isDraft && r.outcome === v ? 'on' : ''}"><kbd>${k.toUpperCase()}</kbd> ${esc(l)}</button>`).join('')}
        <button data-sh="back" class="quiet"><kbd>Esc</kbd> Back to the shots</button></div>`
      : `${cur ? `<div class="tag-group ${need === 'hitter' ? 'need' : ''}"><h4>Shot ${K.shotSel + 1}: who hit it</h4><div class="tag-two">${['A', 'B'].map(t => `<div>${SLOTS.filter(x => x[0] === t).map(sl => `<button class="sk-chip ${cur.hitter === sl ? 'on' : ''} team${t}" data-hit="${sl}"><kbd>${SLOTS.indexOf(sl) + 1}</kbd> ${esc(firstName(sl))}</button>`).join('')}</div>`).join('')}</div></div>
        <div class="tag-group ${need === 'type' ? 'need' : ''}"><h4>Shot type <span>Shift + key: backhand</span></h4><div class="tag-types">${TYPE_ORDER.map(v => `<button class="sk-chip ${cur.type === v ? 'on' : ''}" data-type="${v}">${key[v] ? `<kbd>${key[v].toUpperCase()}</kbd> ` : ''}${esc(label(SHOTS, v))}</button>`).join('')}</div></div>
        <div class="tag-group ${need === 'stroke' ? 'need' : ''}"><div class="tag-pair"><button class="sk-chip ${cur.stroke === 'FH' ? 'on' : ''}" data-stroke="FH"><kbd>F</kbd> Forehand</button><button class="sk-chip ${cur.stroke === 'BH' ? 'on' : ''}" data-stroke="BH"><kbd>B</kbd> Backhand</button></div></div>
        <div class="tag-group ${need === 'bounce' ? 'need' : ''}"><h4>Bounce</h4><div class="tag-pair"><span class="tag-bounce">${land ? `<b>${depthText(land)}</b>${(land.x < 0 || land.x > 20 || land.y < 0 || land.y > 44) ? ' (out)' : ''} <button data-sh="clearland">Clear</button>` : cur.no_landing ? '' : 'Click the ball on the video'}</span>
          <button class="sk-chip ${cur.no_landing ? 'on' : ''}" data-sh="nolanding" title="Hit out of the air, or into the net"><kbd>V</kbd> No bounce</button></div></div>`
        : `<div class="tag-empty"><b>Press <kbd>A</kbd> when the serve is hit.</b><br>Press it again at every contact.</div>`}
      <div class="tag-map">${courtSvg(sh, K.shotSel)}</div>
      <div class="tag-foot"><div class="tag-acts"><button data-sh="add" title="Add a shot at this moment"><kbd>A</kbd> Add shot</button><button data-sh="insert" title="Go to the missed rally's serve first"><kbd>S</kbd> Add missed rally</button>
          ${r.isDraft ? '<button data-sh="skip"><kbd>D</kbd> Not a rally</button>' : ''}
          <details class="tag-more"><summary>More</summary><div>${!r.isDraft && sh.length && replaceable(r) ? '<button data-sh="useai" title="Replace these shots with the AI\'s guesses">Get AI guesses</button>' : ''}
            ${cur ? '<button data-sh="delshot"><kbd>Del</kbd> Delete this shot</button>' : ''}<button data-sh="star">${r.highlight ? '★ Unstar rally' : '☆ Star rally'}</button><button data-sh="keys"><kbd>?</kbd> All keys</button></div></details></div>
        <button data-sh="ending" class="tag-go"><kbd>E</kbd> ${r.isDraft ? 'How did it end?' : 'Change how it ended'}</button></div>`;
    return `<div class="sk-shots"><section class="tag-shots"><h4>Shots <span>${sh.length || ''}</span></h4>
        <div class="sk-shotlist">${rows || '<div class="rv-empty">No shots yet.</div>'}</div></section>
      <section class="tag-ctl">${controls}</section></div>`;
  }

  function bindShots() {
    const r = shotRally(), g = game(), i = g.rallies.indexOf(r);
    $('#tag-bar').innerHTML = tagBarHTML(r, i, r.isDraft ? stateBefore(r.start) : g.replay.rallies[i]);
    $('#tag-strip').innerHTML = tagStripHTML(r, sortedShots());
    $('#tag-loop').classList.toggle('on', K.loop);
    saveState();
    const on = (sel, f) => document.querySelectorAll(sel).forEach(b => b.onclick = e => f(b, e));
    on('.tag-end [data-end]', b => finishFull(b.dataset.end));
    on('.sk-shot', b => selectShot(+b.dataset.i));
    on('.tag-tick', (b, e) => { e.stopPropagation(); selectShot(+b.dataset.i); });
    on('[data-go]', b => goRally(b.dataset.go, b.dataset.id));
    on('[data-hit]', b => editShot({ hitter: b.dataset.hit }));
    on('[data-stroke]', b => editShot({ stroke: sortedShots()[K.shotSel]?.stroke === b.dataset.stroke ? null : b.dataset.stroke }));
    on('[data-type]', b => setType(b.dataset.type, false));
    $('#tag-line').onclick = e => { const b = $('#tag-line').getBoundingClientRect(); rv.loop(null); K.loop = false; rv.seek(K.win[0] + (e.clientX - b.left) / b.width * (K.win[1] - K.win[0])); };
    on('[data-sh]', b => ({
      prev: () => moveRally(-1), next: () => moveRally(1), exit: () => K.full ? endFull() : closeShots(),
      clearland: () => editShot({ landing: null }),
      nolanding: () => toggleNoLanding(),
      useai: async () => { const r = shotRally(), gs = await fetchGuess(r); if (gs.length) saveShots(r, fromAI(gs, r), {}, { ai_shots: gs }).then(() => selectShot(0)); },
      skip: () => fullKeys('d'), add: addShot, insert: addDraftHere, delshot: deleteShot, keys: () => rv.help(),
      star: () => { const r = shotRally(); if (r.isDraft) { r.highlight = !r.highlight; keepDraft(r); render(); } else toggleHighlight(r.id); },
      ending: () => { K.outcomeStep = true; rv.pause(); render(); }, back: () => { K.outcomeStep = false; render(); },
    })[b.dataset.sh]?.());
  }

  // Shift + a type key means backhand; without it, forehand unless the side is already set.
  function setType(type, back) {
    const cur = sortedShots()[K.shotSel]; if (!cur) return;
    editShot({ type, stroke: back ? 'BH' : cur.stroke || 'FH' });
  }

  function shotKeys(e, k) {
    if (fullKeys(k)) return true;
    if (K.outcomeStep) return false;
    if (e.key === '<' || e.key === '>') { nudge(e.key === '<' ? -1 : 1); return true; }
    if (k === 'l') { if (!e.repeat) toggleLoop(); return true; }
    if (TYPE_KEYS[k]) { setType(TYPE_KEYS[k], e.shiftKey); return true; }
    // ↓/↑ step through shots, so N and X only ever mean an ending (into the net, forced error)
    if (k === 'ArrowDown') { selectShot(K.shotSel + 1); return true; }
    if (k === 'ArrowUp') { selectShot(K.shotSel - 1); return true; }
    if (k === 'a') { if (!e.repeat) addShot(); return true; }
    if (k === 'v') { toggleNoLanding(); return true; }
    if (k === 't') {
      const t = rv.time();
      if (moveContact(t)) rv.toast(`Shot ${K.shotSel + 1} contact moved to ${rv.fmt(t)}`);
      return true;
    }
    if (k === 'Delete') { deleteShot(); return true; }
    if (/^[1-4]$/.test(k)) { editShot({ hitter: SLOTS[+k - 1] }); return true; }
    if (k === 'f' || k === 'b') { editShot({ stroke: k === 'f' ? 'FH' : 'BH' }); return true; }
    if (k === 'Enter') { editShot({ confirmed: true }, { advance: true }); return true; }
    if (k === ']') { moveRally(1); return true; }
    if (k === '[') { moveRally(-1); return true; }
    return false;
  }

  // ------------------------------------------------------------ rendering
  function render() {
    if (!K || !K.root) return;
    const games = rv.games();
    if (!games.length) {
      K.root.innerHTML = `<div class="rv-empty">Save a game first: in <b>Games &amp; clips</b>, press <kbd>I</kbd> at the first serve, <kbd>O</kbd> at the end, then <kbd>G</kbd>.</div>`;
      return;
    }
    const picker = `<label class="sk-pick"><span class="muted">Game</span>
      <select id="sk-game">${games.map(g => `<option value="${g.id}" ${g.id === K.gameId ? 'selected' : ''}>${esc(g.title)}${K.games[g.id] ? '' : ' (not set up)'}</option>`).join('')}</select></label>`;
    const scrollers = []; for (let el = K.root; el; el = el.parentElement) if (el.scrollTop) scrollers.push([el, el.scrollTop]);
    const listTop = K.root.querySelector('.sk-shotlist')?.scrollTop ?? 0;
    const box = K.root.querySelector('.sk-rallies'), tagging = !!(K.shotRally && game() && shotRally());
    if (box) K.ralliesAt = [K.root.dataset.ralliesGame, box.scrollTop];      // remembered while the tagging screen is up
    const [ralliesGame, ralliesTop] = K.ralliesAt || [];
    if (K.shotRally && !tagging) { K.shotRally = null; K.full = null; }      // the open rally is gone (undo, another window)
    const entering = tagging !== !!K.wasTagging; K.wasTagging = tagging;
    rv.tagMode(tagging);
    const unsaved = K.saveError ? `<p class="err" role="alert" style="margin:0 0 10px"><b>Your last change wasn't saved.</b> ${esc(K.saveError.replace(/\.?$/, '.'))} Do it again to retry.</p>` : '';
    K.root.innerHTML = tagging ? unsaved + shotsHTML() : picker + unsaved + (game() && !K.editingSetup ? scoreboardHTML() : setupHTML());
    if (!entering) scrollers.forEach(([el, top]) => { el.scrollTop = top; });
    const rallies = K.root.querySelector('.sk-rallies');      // its own scroll box: stay put when a rally is clicked
    if (rallies) {
      if (ralliesTop != null && ralliesGame === K.gameId) rallies.scrollTop = ralliesTop;
      K.root.dataset.ralliesGame = K.gameId;
    }
    const list = K.root.querySelector('.sk-shotlist');
    if (list) {
      list.scrollTop = listTop;
      const on = list.querySelector('.sk-shot.on');            // keep the selected shot visible, inside the list only
      if (on && (on.offsetTop < list.scrollTop || on.offsetTop + on.offsetHeight > list.scrollTop + list.clientHeight))
        list.scrollTop = on.offsetTop - list.clientHeight / 2 + on.offsetHeight / 2;
    }
    if (tagging) return bindShots();
    $('#sk-game').onchange = e => { K.gameId = e.target.value; K.pending = null; K.editingSetup = false; render(); };
    game() && !K.editingSetup ? bindScoreboard() : bindSetup();
  }

  function setupHTML() {
    const s = game()?.setup;
    const opts = K.roster.map(p => `<option value="${esc(p.name)}${p.guest ? ' (guest)' : ''}">`).join('');
    // Imported games carry the schedule's first names; unambiguous ones are pre-filled.
    const guess = slot => (!s && K.guess && K.guess[slot]) || null;
    const field = (slot, labelText) => {
      const gs = guess(slot);
      const val = s?.players[slot]?.name || gs?.match?.name || '';
      const hint = gs && !gs.match ? (gs.candidates.length ? `${gs.feed_name}? ${gs.candidates.join(' / ')}` : `${gs.feed_name} (not on roster)`) : 'Name';
      return `<label class="sk-field"><span class="muted">${labelText}${gs ? ` <span title="From the feed schedule">· feed: ${esc(gs.feed_name)}${gs.source ? ` (${esc(gs.source)})` : ''}</span>` : ''}</span>
      <input list="sk-roster" class="sk-player" data-slot="${slot}" value="${esc(val)}" placeholder="${esc(hint)}" autocomplete="off"></label>
      ${gs && !gs.match && gs.candidates.length ? `<div class="sk-who">${gs.feed_name ? `<span>This game was imported as ${esc(gs.feed_name)}, but feed now says ${esc(gs.feed_name)}. Who played?</span>` : ''}${gs.candidates.map(n => `<button data-who="${slot}" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}`;
    };
    return `
      <datalist id="sk-roster">${opts}</datalist>
      <h3>Game setup</h3>
      <div class="sk-teams">
        <div><b>Team A</b>${field('A1', 'Player')}${field('A2', 'Player')}</div>
        <div><b>Team B</b>${field('B1', 'Player')}${field('B2', 'Player')}</div>
      </div>
      <label class="sk-field"><span class="muted">First server (serves from the right at 0-0-2)</span><select id="sk-first"></select></label>
      <label class="sk-field"><span class="muted">Receiving team: who starts on the right?</span><select id="sk-recv"></select></label>
      <label class="sk-field"><span class="muted">Game to</span><select id="sk-target">${[11, 15, 21].map(n => `<option ${n === (s?.target || 11) ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <div class="rv-tools" style="margin-top:10px">
        <button class="primary" id="sk-save-setup">${game() ? 'Save setup' : 'Start scoring'}</button>
        ${game() ? '<button id="sk-cancel-setup">Cancel</button>' : ''}
      </div>
      <p class="muted" style="font-size:13px;margin-top:8px">Use the same name for someone every time, so their stats add up across games.</p>`;
  }

  // ------------------------------------------------------------ AI setup guess (who's who + first server)
  const curGuess = () => (K.setupGuess?.[K.gameId]?.failed ? null : K.setupGuess?.[K.gameId]) || null;
  const slotOfRole = (g, role) => SLOTS.find(sl => g.people[g.assign[sl]]?.role === role) || null;

  function guessCardHTML() {
    if (K.setupJob) return `<div class="card sk-guess"><div class="bar"><div style="width:${K.setupJob.pct || 0}%"></div></div>
      <div class="${K.setupJob.state === 'error' ? 'err' : 'muted'}" style="font-size:13px;margin-top:4px">${esc(K.setupJob.msg || '')}</div>
      ${K.setupJob.state === 'error' ? '<button id="sk-guess-run">Try again</button>' : ''}</div>`;
    const g = curGuess();
    const failed = K.setupGuess?.[K.gameId]?.failed;
    if (!g) return `<div class="rv-tools"><button id="sk-guess-run" title="Finds the four players at the first serve, matches them to the names, and works out who served">${failed ? 'Guess again' : 'Guess setup with AI'}</button>
      <span class="${failed ? 'err' : 'muted'}" style="font-size:12px">${failed ? `The AI ${esc(failed.charAt(0).toLowerCase() + failed.slice(1))} Fill in the setup below, then use Identify players.` : 'who is who on the video, and who served first'}</span></div>`;
    const nm = sl => game()?.setup.players[sl]?.name || K.guess?.[sl]?.match?.name || sl;
    const boxes = SLOTS.map(sl => { const [x1, y1, x2, y2] = g.people[g.assign[sl]].box;
      return `<div class="sk-gbox ${sl[0]}" style="left:${x1 * 100}%;top:${y1 * 100}%;width:${(x2 - x1) * 100}%;height:${(y2 - y1) * 100}%"><span data-gname="${sl}">${esc(nm(sl))}</span></div>`; }).join('');
    const srv = slotOfRole(g, 'server');
    const sure = c => c >= 0.75 ? '' : c >= 0.6 ? ' <span class="muted">(fairly sure)</span>' : ' <span class="err">(not sure: check)</span>';
    return `<div class="card sk-guess">
      <h3 style="margin-top:0">AI setup guess</h3>
      <div class="sk-gframe"><img src="/api/videos/${K.vid}/frame?t=${g.t}" alt="First serve, with each player boxed and named">${boxes}</div>
      <div style="font-size:13px;margin:6px 0">Who’s who${sure(g.conf_who)}${g.players_with_samples < 4 ? ` <span class="muted">· ${g.players_with_samples} of 4 players recognised from your earlier clicks</span>` : ''}<br>
        First server: ${srv ? `<b data-gname="${srv}">${esc(nm(srv))}</b>${sure(g.conf_server)}` : '<span class="err">not sure: pick below</span>'}</div>
      <div class="rv-tools"><button class="primary" id="sk-guess-accept">Accept</button>
        <button data-gswap="A" title="Swap the two Team A players">Swap Team A</button><button data-gswap="B">Swap Team B</button>
        <button data-gswap="ends" title="Team A and Team B are at the other ends">Swap ends</button>
        <button id="sk-guess-run" title="Look again">Guess again</button></div>
      <div class="muted" style="font-size:12px;margin-top:4px">Wrong name? Fix it in the boxes below and the picture follows. Accept saves the setup and marks every player for the AI.</div></div>`;
  }

  function swapGuess(kind) {
    const g = curGuess(), a = g.assign;
    const sw = (x, y) => { [a[x], a[y]] = [a[y], a[x]]; };
    if (kind === 'A') sw('A1', 'A2'); else if (kind === 'B') sw('B1', 'B2'); else { sw('A1', 'B1'); sw('A2', 'B2'); }
    g.conf_who = 1; render();
  }

  async function runGuess() {
    try {
      const { job } = await api(`/api/videos/${K.vid}/setup-guess/${K.gameId}`, { method: 'POST' });
      K.setupJob = { pct: 0, msg: 'Starting' }; render();
      const poll = setInterval(async () => {
        if (!K) return clearInterval(poll);
        const j = await api(`/api/ai/jobs/${job}`);
        K.setupJob = j;
        if (j.state === 'done' || j.state === 'error') {
          clearInterval(poll);
          if (j.state === 'done') { K.setupJob = null; K.setupGuess = await api(`/api/videos/${K.vid}/setup-guess`).catch(() => K.setupGuess); }
        }
        if (!game() || K.editingSetup) { keepInputs(); render(); }
      }, 1000);
    } catch (e) { rv.toast(e.message); }
  }

  // keep typed names across re-renders of the setup form
  function keepInputs() {
    if (document.querySelector('.sk-player')) K.typed = Object.fromEntries(SLOTS.map(sl => [sl, $(`.sk-player[data-slot="${sl}"]`).value || $(`.sk-player[data-slot="${sl}"]`).dataset.was || '']));
  }

  function bindSetup() {
    const s = game()?.setup;
    $('#sk-guess-run')?.addEventListener('click', runGuess);
    document.querySelectorAll('[data-gswap]').forEach(b => b.onclick = () => { keepInputs(); swapGuess(b.dataset.gswap); });
    if (K.typed) { SLOTS.forEach(sl => { const i = $(`.sk-player[data-slot="${sl}"]`); if (i && K.typed[sl] != null) i.value = K.typed[sl]; }); K.typed = null; }
    const relabel = () => document.querySelectorAll('[data-gname]').forEach(el => { el.textContent = $(`.sk-player[data-slot="${el.dataset.gname}"]`)?.value || el.dataset.gname; });
    document.querySelectorAll('.sk-player').forEach(i => i.addEventListener('input', relabel));
    relabel();
    const resolve = slot => {
      const v = $(`.sk-player[data-slot="${slot}"]`).value.replace(/ \(guest\)$/, '').trim();
      return K.roster.find(p => p.name.toLowerCase() === v.toLowerCase()) || pb.person(v);
    };
    const fill = () => {
      const chosen = SLOTS.map(sl => [sl, resolve(sl)]);
      const nm = (sl, p) => p ? p.name : `${sl} (pick a player)`;
      const first = $('#sk-first'), recv = $('#sk-recv'), keepF = first.value || s?.first_server || 'A1';
      first.innerHTML = chosen.map(([sl, p]) => `<option value="${sl}" ${sl === keepF ? 'selected' : ''}>${esc(nm(sl, p))}</option>`).join('');
      const ft = first.value[0], ot = ft === 'A' ? 'B' : 'A';
      const keepR = recv.value && recv.value[0] === ot ? recv.value : (s?.receiver_right?.[0] === ot ? s.receiver_right : ot + '1');
      recv.innerHTML = chosen.filter(([sl]) => sl[0] === ot).map(([sl, p]) => `<option value="${sl}" ${sl === keepR ? 'selected' : ''}>${esc(nm(sl, p))}</option>`).join('');
    };
    document.querySelectorAll('.sk-player').forEach(i => {
      i.addEventListener('change', fill); i.addEventListener('input', fill);
      // The browser only lists names matching what's in the box, so a filled-in name would hide everyone else.
      i.addEventListener('focus', () => { i.dataset.was = i.value; i.value = ''; if (i.dataset.was) i.placeholder = i.dataset.was; });
      i.addEventListener('blur', () => { if (!i.value) i.value = i.dataset.was || ''; i.dataset.was = ''; relabel(); fill(); });
    });
    document.querySelectorAll('[data-who]').forEach(b => b.onclick = () => {
      $(`.sk-player[data-slot="${b.dataset.who}"]`).value = b.dataset.name; relabel(); fill();
    });
    $('#sk-first').addEventListener('change', fill);
    fill();
    $('#sk-cancel-setup')?.addEventListener('click', () => { K.editingSetup = false; render(); });
    $('#sk-guess-accept')?.addEventListener('click', () => {
      const g = curGuess(), srv = slotOfRole(g, 'server'), rcv = slotOfRole(g, 'receiver');
      if (srv) { $('#sk-first').value = srv; fill(); }
      if (rcv && srv && rcv[0] !== srv[0]) $('#sk-recv').value = rcv;
      K.acceptAnchors = SLOTS.map(sl => { const [x1, y1, x2, y2] = g.people[g.assign[sl]].box;
        return { slot: sl, t: g.t, x: +((x1 + x2) / 2).toFixed(4), y: +(y1 + 0.5 * (y2 - y1)).toFixed(4) }; });
      $('#sk-save-setup').click();
    });
    $('#sk-save-setup').onclick = async () => {
      const players = {};
      for (const sl of SLOTS) {
        const p = resolve(sl);
        if (!p) { K.acceptAnchors = null; return rv.toast(`Type a name for Team ${sl[0]}, player ${sl[1]}`); }
        players[sl] = { id: p.id, duprId: p.duprId, name: p.name };
      }
      const setup = { players, first_server: $('#sk-first').value, receiver_right: $('#sk-recv').value,
                      target: +$('#sk-target').value, win_by: 2, anchors: [...(s?.anchors || []), ...(K.acceptAnchors || [])].slice(-100) };
      K.acceptAnchors = null;
      K.editingSetup = false;
      await save({ setup, rallies: game()?.rallies || [] });
    };
  }

  function scoreboardHTML() {
    const g = game(), rp = g.replay, nx = rp.next, st = step(), p = K.pending;
    const banner = rp.finished
      ? `<div class="sk-final">Game over: <b>${esc(teamNames(rp.finished))}</b> win ${rp.score[rp.finished]}-${rp.score[rp.finished === 'A' ? 'B' : 'A']}</div>`
      : `<div class="sk-call" title="Serving score - receiving score - server number">${nx.call}</div>
         <div class="muted" style="text-align:center">${esc(name(nx.server))} serving (Team ${nx.serving_team})</div>`;
    const teamCol = t => `<div class="sk-team ${!rp.finished && nx.serving_team === t ? 'serving' : ''}">
        <div class="sk-score">${rp.score[t]}</div>
        <div>${SLOTS.filter(s => s[0] === t).map(s => `<div class="${!rp.finished && nx.server === s ? 'sk-server' : ''}">${esc(name(s))}</div>`).join('')}</div></div>`;
    const keys = (list) => list.map(([k, , l]) => `<span class="sk-key"><kbd>${k.toUpperCase()}</kbd> ${esc(l)}</span>`).join('');
    const stepUI = !p
      ? `<div class="sk-help">Press <kbd>S</kbd> at the serve to start a rally.</div>`
      : `<div class="sk-pending">
          <div class="sk-steps">${STEPS.map(sx => `<span class="${sx === st ? 'on' : STEPS.indexOf(sx) < STEPS.indexOf(st) ? 'done' : ''}">${{ end: 'End', hitter: 'Hitter', outcome: 'Outcome', stroke: 'Stroke', shot: 'Shot' }[sx]}</span>`).join('')}</div>
          ${p.fromAI ? `<div style="font-size:13px"><b>AI proposal</b> (${Math.round(p.aiConf * 100)}% sure)${K.aiQueue ? ` · ${K.aiQueue.length} more after this` : ''} · <kbd>D</kbd> not a rally · <kbd>[</kbd>/<kbd>{</kbd> start −/+ · <kbd>]</kbd>/<kbd>}</kbd> end +/−</div>` : ''}
          ${p.fromClip ? `<div style="font-size:13px"><b>Scoring ${esc(p.fromClip)}</b>${K.clipQueue ? ` · ${K.clipQueue.length} more after this` : ''}</div>` : ''}
          <div class="muted" style="font-size:13px">Started ${rv.fmt(p.start)}${p.end != null ? ` · ended ${rv.fmt(p.end)}` : ''}${p.hitter ? ` · ${esc(name(p.hitter))}` : ''}${p.outcome ? ` · ${label(OUTCOMES, p.outcome)}` : ''}${p.stroke ? ` · ${label(STROKES, p.stroke)}` : ''}${p.highlight ? ' · ★' : ''}</div>
          <div class="sk-choices">${{
            end: `<span class="sk-key"><kbd>E</kbd> Rally over</span>`,
            hitter: SLOTS.map((s, i) => `<span class="sk-key"><kbd>${i + 1}</kbd> ${esc(name(s))}</span>`).join(''),
            outcome: keys(OUTCOMES),
            stroke: keys(STROKES) + `<span class="sk-key"><kbd>Enter</kbd> Skip</span>`,
            shot: keys(SHOTS) + `<span class="sk-key"><kbd>Enter</kbd> Skip</span>`,
          }[st] || ''}</div>
          <div class="muted" style="font-size:12px"><kbd>H</kbd> nice rally ★ · <kbd>Backspace</kbd> back a step · <kbd>Esc</kbd> cancel</div>
        </div>`;
    const rows = g.rallies.map((r, i) => {
      const x = rp.rallies[i];
      const short = r.end - r.start < SHORT_RALLY, fix = short ? clipFor(r) : null;
      const warn = x.note || (short ? `Only ${(r.end - r.start).toFixed(1)} s long: the start/end marks may be off.` : '');
      return `<div class="sk-rally ${warn ? 'warn' : ''}" data-id="${r.id}" title="${esc(warn)}">
        <span class="n">#${i + 1}</span><span class="call">${x.call}</span>
        <span class="what">${esc(name(r.hitter))} ${r.stroke ? r.stroke + ' ' : ''}${r.shot ? label(SHOTS, r.shot).toLowerCase() + ' ' : ''}<b>${label(OUTCOMES, r.outcome).toLowerCase()}</b></span>
        <span class="res">${x.point ? `+1 ${x.rally_winner}` : x.side_out ? 'side out' : '2nd server'}</span>
        <button class="star ${r.highlight ? 'on' : ''}" data-a="star" title="Nice rally">${r.highlight ? '★' : '☆'}</button>
        ${fix ? `<button data-a="fix" data-clip="${fix.id}" title="Use ${esc(fix.title)}'s times (${rv.fmt(fix.start)}–${rv.fmt(fix.end)})">Use ${esc(fix.title)} times</button>` : ''}
        <button data-a="shots" title="Tag every shot in this rally">Shots${r.shots?.length ? ` (${r.shots.length}${r.reviewed ? ' ✓' : ''})` : ''}</button>
        <button data-a="exp" title="Export this rally as an MP4">⤓</button><button data-a="edit" title="Re-tag">Edit</button><button data-a="del" title="Delete">✕</button></div>`;
    }).reverse().join('');
    return `
      <div class="sk-board">${teamCol('A')}<div class="sk-mid">${banner}</div>${teamCol('B')}</div>
      <div class="sk-start">${g.replay.finished ? '' : `<button id="pb-next" class="primary pb-big">${Object.keys(storedDrafts()).length ? 'Finish your last rally' : g.rallies.length ? 'Tag the next rally' : 'Tag the first rally'}</button>`}${SLOTS.some(s => !g.setup.anchors.some(a => a.slot === s)) ? `<a class="btn pb-who" href="#who/${K.vid}">Show who's who (teaches the AI on your PC)</a>` : ''}${(() => {
        if (K.prepJob) return `<div class="bar"><div style="width:${K.prepJob.pct || 0}%"></div></div><div class="${K.prepJob.state === 'error' ? 'err' : 'muted'}" style="font-size:13px;margin-top:4px">${esc(K.prepJob.msg || '')}</div>`;
        const q = fullQueue().length, pr = K.prepared[K.gameId];
        const ready = pr && pr.rallies && pr.tracked >= pr.rallies;
        return `<div class="rv-tools">
          <button id="sk-full" class="${q ? 'primary' : ''}" ${q ? '' : 'disabled'} title="Every rally in order: you tag each shot and say how it ended">${q ? `${g.rallies.length ? 'Continue' : 'Start'} tagging (${q} left)` : 'All rallies reviewed'}</button>
          <label class="muted" style="font-size:13px;display:flex;gap:6px;align-items:center" title="Off: every rally starts empty and you tag each shot yourself. On: the AI's guesses are filled in for you to fix."><input type="checkbox" id="sk-prefill" ${prefillAI() ? 'checked' : ''}> Pre-fill shots with AI guesses</label>
          ${pr && !ready ? `<button id="sk-prep" title="Track every rally now (about 7 s each) so each one opens instantly">Prepare all rallies (${pr.tracked} of ${pr.rallies} ready)</button>` : ''}
        </div>`;
      })()}</div>
      ${stepUI}
      <h3>Rallies <span class="muted">${g.rallies.length}</span></h3>
      <div class="sk-rallies">${rows || '<div class="rv-empty">No rallies yet.</div>'}</div>
      ${summaryHTML()}
      <h3>Game</h3>
      ${(() => { const u = unscoredClips().length, d = duplicateClips().length; return (u || d) ? `<div class="rv-tools" style="margin-bottom:8px">
        ${u ? `<button id="sk-score-clips" class="primary" title="Step through your clips; each becomes a rally after 4 keys">Score my clips (${u})</button>` : ''}
        ${d ? `<button id="sk-dedupe" title="Removes plain clips that match a scored rally. Starred clips are kept. Undo with Ctrl+Z in Games & clips.">Remove ${d} duplicate clip${d > 1 ? 's' : ''}</button>` : ''}
      </div>` : ''; })()}
      <div class="rv-tools">
        <button id="sk-exp-all" title="Each rally as its own MP4 (1 s before and after)">Export all rallies</button>
        <button id="sk-exp-reel" title="Starred rallies joined into one MP4">Starred reel ★</button>
        <a class="btn" href="/api/videos/${K.vid}/scorebook.csv" download>Export rallies (CSV)</a>
        <button id="sk-edit-setup">Edit setup</button>
        <button id="sk-undo" title="Ctrl+Z">Undo</button>
      </div>
      <div class="rv-job" id="sk-job"></div>`;
  }

  function summaryHTML() {
    const sm = game().summary, P = sm.players;
    const errs = p => p.net + p.out;
    const strokeErr = (p, s) => { const d = p.by_stroke[s]; return (d.net || 0) + (d.out || 0); };
    const top = p => Object.entries(p.by_shot).map(([k, d]) => [k, (d.net || 0) + (d.out || 0) + (d.forced || 0)])
      .filter(([, n]) => n).sort((a, b) => b[1] - a[1]).slice(0, 1).map(([k, n]) => `${label(SHOTS, k)} (${n})`)[0] || '–';
    return `<h3>Summary</h3>
      <table class="sk-sum"><thead><tr><th>Player</th><th class="n" title="Winners">W</th><th class="n" title="Bags: points won by hitting an opponent">Bag</th><th class="n" title="Unforced errors: net + out">UE</th>
        <th class="n" title="Forced errors">FE</th><th class="n" title="Forehand errors">FH err</th><th class="n" title="Backhand errors">BH err</th><th>Most errors on</th></tr></thead>
      <tbody>${SLOTS.map(s => `<tr><td>${esc(name(s))}</td><td class="n">${P[s].winners}</td><td class="n">${P[s].bag || 0}</td><td class="n">${errs(P[s])}</td><td class="n">${P[s].forced}</td>
        <td class="n">${strokeErr(P[s], 'FH')}</td><td class="n">${strokeErr(P[s], 'BH')}</td><td>${top(P[s])}</td></tr>`).join('')}</tbody></table>
      ${shotStatsHTML()}
      <div class="muted" style="font-size:12px;margin-top:4px">${sm.rallies} rallies${sm.avg_rally_secs ? ` · avg ${sm.avg_rally_secs}s · longest ${sm.longest_rally_secs}s` : ''} · ${sm.highlights} starred</div>`;
  }

  function shotStatsHTML() {
    const st = game().shot_stats; if (!st || !st.rallies_with_shots) return '';
    const P = st.players, v = x => x == null ? '–' : x;
    const row = (lbl, f) => `<tr><td>${lbl}</td>${SLOTS.map(sl => `<td class="n">${v(f(P[sl]))}</td>`).join('')}</tr>`;
    return `<h3>Shot stats <span class="muted">${st.rallies_with_shots} of ${st.rallies_total} rallies tagged shot-by-shot</span></h3>
      <div style="display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap">
      <table class="sk-sum" style="flex:1"><thead><tr><th></th>${SLOTS.map(sl => `<th class="n">${esc(name(sl).split(' ')[0])}</th>`).join('')}</tr></thead><tbody>
        ${row('Serves in', p => p.serve_in_pct != null ? p.serve_in_pct + '%' : null)}
        ${row('Serve depth (ft from baseline)', p => p.avg_serve_depth_ft)}
        ${row('Return depth (ft)', p => p.avg_return_depth_ft)}
        ${row('3rd shot: drop / drive / lob', p => p.third_shots ? `${v(p.third_drop_pct)}/${v(p.third_drive_pct)}/${v(p.third_lob_pct)}%` : null)}
        ${row('3rd shot errors', p => p.third_shots ? p.third_error_pct + '%' : null)}
        ${row('Drops landing in kitchen', p => p.drops_in_kitchen_pct != null ? p.drops_in_kitchen_pct + '%' : null)}
        ${row('Dinks (error %)', p => p.dinks ? `${p.dinks} (${p.dink_error_pct}%)` : null)}
      </tbody></table>
      <div title="Every landing marked so far: blue = team A, orange = team B">${courtSvg(st.landings.map(l => ({ landing: l, hitter: l.hitter, source: 'user', confirmed: true })), -1, 3.6)}</div></div>`;
  }

  // What opens sits above the rally list, often scrolled out of sight: bring it into view.
  function showEditor() {
    K?.root?.querySelector('.sk-pending')?.scrollIntoView({ block: 'start' });
  }

  // Quick re-tag of who ended the rally and how. The shot screen has to close, or it would hide this.
  function retag(r) {
    K.shotRally = null;
    K.pending = { editId: r.id, start: r.start, end: r.end, highlight: r.highlight };
    rv.seek(r.start); render(); showEditor(); rv.toast('Re-tag it: hitter, outcome, stroke, shot');
  }

  function bindScoreboard() {
    const g = game();
    document.querySelectorAll('.sk-rally').forEach(row => {
      const r = g.rallies.find(x => x.id === row.dataset.id);
      row.addEventListener('click', e => {
        const a = e.target.closest('[data-a]')?.dataset.a;
        if (a === 'star') return toggleHighlight(r.id);
        // Edit means the shot-by-shot screen once a rally has shots; before that, the quick tag.
        if (a === 'shots' || (a === 'edit' && (r.shots?.length || K.full))) return openShots(r.id).then(showEditor);
        if (a === 'fix') {
          const c = rv.clips().find(x => x.id === e.target.closest('[data-a]').dataset.clip);
          if (!c) return;
          return save({ setup: g.setup, rallies: g.rallies.map(x => x.id === r.id ? { ...x, start: +c.start.toFixed(3), end: +c.end.toFixed(3) } : x) })
            .then(() => rv.toast(`Rally now ${rv.fmt(c.start)}–${rv.fmt(c.end)}. Ctrl+Z to undo.`));
        }
        if (a === 'exp') return rv.exportRanges([rallyRange(r, g.rallies.indexOf(r))], 'each', $('#sk-job'));
        if (a === 'del') {
          if (r.clip_id) rv.removeSeg(r.clip_id);
          return save({ setup: g.setup, rallies: g.rallies.filter(x => x.id !== r.id) }).then(() => rv.toast('Rally deleted. Ctrl+Z to undo.'));
        }
        if (a === 'edit') return retag(r);
        rv.playRange(r.start, r.end);
      });
    });
    document.querySelectorAll('[data-identify]').forEach(b => b.onclick = () => {
      K.identify = K.identify === b.dataset.identify ? null : b.dataset.identify;
      rv.pause(); render();
      if (K.identify) rv.toast(`Now click ${name(K.identify)} on the video`);
    });
    $('#sk-edit-setup').onclick = () => { K.editingSetup = true; render(); };
    $('#sk-guess-open')?.addEventListener('click', e => { e.preventDefault(); K.editingSetup = true; render(); if (!curGuess()) runGuess(); });
    $('#sk-undo').onclick = undo;
    $('#sk-exp-all').onclick = () => g.rallies.length ? rv.exportRanges(g.rallies.map(rallyRange), 'each', $('#sk-job')) : rv.toast('No rallies yet');
    $('#sk-exp-reel').onclick = () => {
      const st = g.rallies.map((r, i) => [r, i]).filter(([r]) => r.highlight);
      if (!st.length) return rv.toast('Star some rallies first (H, or the ☆ in the list)');
      rv.exportRanges(st.map(([r, i]) => rallyRange(r, i)), 'reel', $('#sk-job'), `${rv.games().find(x => x.id === K.gameId)?.title || 'Game'} starred rallies`);
    };
    $('#sk-ai-find')?.addEventListener('click', findRallies);
    $('#pb-next')?.addEventListener('click', nextRallyHere);
    $('#sk-prefill')?.addEventListener('change', e => { try { localStorage.setItem('pbcs-prefill-ai', e.target.checked ? '1' : '0'); } catch { } e.target.blur(); });
    $('#sk-prep')?.addEventListener('click', prepare);
    if (K.prepared[K.gameId] === undefined) { K.prepared[K.gameId] = null; loadPrepared().then(() => { if (!K.shotRally) render(); }); }
    $('#sk-ai-review')?.addEventListener('click', () => { K.aiQueue = openSuggestions(); rv.toast('Confirm with hitter, outcome, stroke, shot; D if not a rally'); nextAI(); });
    $('#sk-score-clips')?.addEventListener('click', () => { K.clipQueue = unscoredClips(); rv.toast('Watch each clip, then: hitter, outcome, stroke, shot'); nextClip(); });
    $('#sk-dedupe')?.addEventListener('click', () => {
      const ids = duplicateClips().map(c => c.id);
      rv.removeSegs(ids); render();
      rv.toast(`Removed ${ids.length} duplicate clips. Undo in Games & clips with Ctrl+Z.`);
    });
  }
})();
