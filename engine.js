// Everything the PC's server does for tagging, done on the phone: storage, side-out scoring, stats and
// court geometry. The tagging screens call api('/api/...') exactly as before and this answers them.
// Ports of scoring.py, shotstats.py and analyze.py (Geometry, fit_points); tests/ checks they agree.
(() => {
  const SLOTS = ['A1', 'A2', 'B1', 'B2'];
  const team = s => s[0], other = t => (t === 'A' ? 'B' : 'A'), partner = s => s[0] + (s[1] === '1' ? '2' : '1');
  const WON = ['winner', 'bag'];
  const round = (x, d = 0) => {                          // same rounding as the PC (ties go to even)
    const m = 10 ** d, f = Math.floor(x * m);
    return x * m - f === 0.5 && Number.isInteger(x * m * 2) ? (f % 2 ? f + 1 : f) / m : +x.toFixed(d);
  };
  const avg = xs => xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length, 1) : null;
  const pct = (n, d) => d ? round(100 * n / d) : null;

  // ------------------------------------------------------------ scoring
  function play(setup, rallies) {
    const target = setup.target ?? 11, winBy = setup.win_by ?? 2, first = setup.first_server;
    const right = { [team(first)]: first, [other(team(first))]: setup.receiver_right };
    let serving = team(first), num = 2, server = first, finished = null;
    const score = { A: 0, B: 0 }, out = [];
    const rightPlayer = t => score[t] % 2 === 0 ? right[t] : partner(right[t]);
    const call = () => `${score[serving]}-${score[other(serving)]}-${num}`;
    for (const r of rallies) {
      let note = null;
      if (r.server_override) team(r.server_override) === serving ? server = r.server_override : note = 'Server override ignored: that player\'s team isn\'t serving.';
      const before = { call: call(), serving_team: serving, server, server_num: num, score: { ...score } };
      const wonBy = WON.includes(r.outcome) ? team(r.hitter) : other(team(r.hitter));
      const point = wonBy === serving && finished === null; let sideOut = false;
      if (finished !== null) note = 'Recorded after the game ended.';
      else if (point) { score[serving]++; if (score[serving] >= target && score[serving] - score[other(serving)] >= winBy) finished = serving; }
      else if (num === 1) { num = 2; server = partner(server); }
      else { sideOut = true; serving = other(serving); num = 1; server = rightPlayer(serving); }
      out.push({ ...before, id: r.id, rally_winner: wonBy, point, side_out: sideOut, score_after: { ...score }, note });
    }
    return { rallies: out, score, finished, next: finished ? null : { call: call(), serving_team: serving, server, server_num: num } };
  }
  function summarize(setup, rallies, replay) {
    const players = Object.fromEntries(SLOTS.map(s => [s, { rallies_ended: 0, winners: 0, bag: 0, net: 0, out: 0, forced: 0, by_stroke: { FH: {}, BH: {} }, by_shot: {} }]));
    for (const r of rallies) {
      const p = players[r.hitter], oc = r.outcome, inc = d => { d[oc] = (d[oc] || 0) + 1; };
      p.rallies_ended++; p[oc === 'winner' ? 'winners' : oc]++;
      if (r.stroke) inc(p.by_stroke[r.stroke]);
      if (r.shot) inc(p.by_shot[r.shot] ||= {});
    }
    const teams = Object.fromEntries(['A', 'B'].map(t => { const rs = replay.rallies.filter(x => x.rally_winner === t);
      return [t, { points: replay.score[t], rallies_won: rs.length, side_outs_won: rs.filter(x => x.side_out).length }]; }));
    const durs = rallies.map(r => r.end - r.start);
    return { players, teams, rallies: rallies.length, avg_rally_secs: avg(durs), longest_rally_secs: durs.length ? round(Math.max(...durs), 1) : null,
      highlights: rallies.filter(r => r.highlight).length };
  }

  // ------------------------------------------------------------ stats
  const inCourt = l => l.x >= 0 && l.x <= 20 && l.y >= 0 && l.y <= 44;
  const depth = l => l.y < 22 ? l.y : 44 - l.y;
  const tally = () => ({ shots: 0, types: {}, serves: 0, serves_in: 0, serve_depth: [], returns: 0, return_depth: [],
    third: { drop: 0, drive: 0, lob: 0, other: 0, errors: 0, drops_in_kitchen: 0 }, dinks: 0, dink_errors: 0, errors_by_type: {}, errors_by_stroke: { FH: 0, BH: 0 } });
  // One rally's shots added to each hitter's tally. who(slot) says whose tally (or none).
  function count(r, who, seen = () => {}) {
    const shots = (r.shots || []).slice().sort((a, b) => a.t - b.t);
    shots.forEach((s, i) => {
      const error = i === shots.length - 1 && !WON.includes(r.outcome), l = s.landing;
      if (l) seen(s, l, error);
      const p = s.hitter && who(s.hitter); if (!p) return;
      p.shots++;
      const t = s.type || (i === 0 ? 'serve' : i === 1 ? 'return' : null);
      if (t) p.types[t] = (p.types[t] || 0) + 1;
      if (i === 0) {
        p.serves++;
        if (!error && (!l || (inCourt(l) && Math.abs(l.y - 22) > 7))) p.serves_in++;
        if (l && inCourt(l)) p.serve_depth.push(depth(l));
      } else if (i === 1) { p.returns++; if (l && inCourt(l)) p.return_depth.push(depth(l)); }
      else if (i === 2) {
        const kind = ['drop', 'drive', 'lob'].includes(t) ? t : 'other';
        p.third[kind]++; if (error) p.third.errors++;
        if (kind === 'drop' && l && Math.abs(l.y - 22) <= 7 && l.x >= 0 && l.x <= 20) p.third.drops_in_kitchen++;
      }
      if (t === 'dink') { p.dinks++; if (error) p.dink_errors++; }
      if (error) { const k = t || 'unknown'; p.errors_by_type[k] = (p.errors_by_type[k] || 0) + 1; if (s.stroke) p.errors_by_stroke[s.stroke]++; }
    });
    return shots;
  }
  function finish(p) {
    const th = p.third, n3 = th.drop + th.drive + th.lob + th.other;
    return { shots: p.shots, types: p.types, serve_in_pct: pct(p.serves_in, p.serves), serves: p.serves,
      avg_serve_depth_ft: avg(p.serve_depth), deep_serve_pct: pct(p.serve_depth.filter(d => d <= 7).length, p.serve_depth.length),
      returns: p.returns, avg_return_depth_ft: avg(p.return_depth), deep_return_pct: pct(p.return_depth.filter(d => d <= 7).length, p.return_depth.length),
      third_shots: n3, third_drop_pct: pct(th.drop, n3), third_drive_pct: pct(th.drive, n3), third_lob_pct: pct(th.lob, n3), third_error_pct: pct(th.errors, n3),
      drops_in_kitchen_pct: pct(th.drops_in_kitchen, th.drop), dinks: p.dinks, dink_error_pct: pct(p.dink_errors, p.dinks), errors_by_type: p.errors_by_type, errors_by_stroke: p.errors_by_stroke };
  }
  function gameStats(setup, rallies) {
    const tagged = rallies.filter(r => r.shots?.length), per = Object.fromEntries(SLOTS.map(s => [s, tally()])), n = [], dinks = [], landings = [];
    for (const r of tagged) {
      const shots = count(r, s => per[s], (s, l, error) => landings.push({ x: l.x, y: l.y, hitter: s.hitter ?? null, type: s.type ?? null, rally: r.id, error }));
      n.push(shots.length); dinks.push(shots.filter(s => s.type === 'dink').length);
    }
    return { rallies_with_shots: tagged.length, rallies_total: rallies.length, avg_shots_per_rally: avg(n), avg_dinks_per_rally: avg(dinks),
      players: Object.fromEntries(SLOTS.map(s => [s, { name: setup.players[s].name, ...finish(per[s]) }])), landings };
  }
  const computed = g => { const replay = play(g.setup, g.rallies); return { ...g, replay, summary: summarize(g.setup, g.rallies, replay), shot_stats: gameStats(g.setup, g.rallies) }; };

  // ------------------------------------------------------------ court geometry
  const POINTS = { far_left: [0, 0], far_right: [20, 0], near_right: [20, 44], near_left: [0, 44], far_kitchen_left: [0, 15], far_kitchen_right: [20, 15],
    near_kitchen_left: [0, 29], near_kitchen_right: [20, 29], far_kitchen_center: [10, 15], near_kitchen_center: [10, 29], far_baseline_center: [10, 0], near_baseline_center: [10, 44] };
  const CORNERS = ['far_left', 'far_right', 'near_right', 'near_left'];
  function solveLinear(A, b) {                           // Gaussian elimination with pivoting
    const n = b.length; A = A.map((r, i) => [...r, b[i]]);
    for (let i = 0; i < n; i++) {
      let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      if (Math.abs(A[p][i]) < 1e-12) return null;
      [A[i], A[p]] = [A[p], A[i]];
      for (let r = 0; r < n; r++) if (r !== i) { const f = A[r][i] / A[i][i]; if (f) for (let c = i; c <= n; c++) A[r][c] -= f * A[i][c]; }
    }
    return A.map((r, i) => r[n] / r[i]);
  }
  const project = (h, [x, y]) => { const w = h[6] * x + h[7] * y + 1; return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]; };
  // Best homography from -> to: linear start, then Gauss-Newton on the distance in "to" units. Both sides are scaled to about 1 first.
  function homography(from, to) {
    const norm = ps => { const cx = ps.reduce((a, p) => a + p[0], 0) / ps.length, cy = ps.reduce((a, p) => a + p[1], 0) / ps.length;
      const s = ps.reduce((a, p) => a + Math.hypot(p[0] - cx, p[1] - cy), 0) / ps.length || 1; return { cx, cy, s, ps: ps.map(p => [(p[0] - cx) / s, (p[1] - cy) / s]) }; };
    const F = norm(from), T = norm(to), n = from.length;
    const normal = (rows, rhs) => { const A = Array.from({ length: 8 }, () => Array(8).fill(0)), b = Array(8).fill(0);
      rows.forEach((r, k) => { for (let i = 0; i < 8; i++) { b[i] += r[i] * rhs[k]; for (let j = 0; j < 8; j++) A[i][j] += r[i] * r[j]; } }); return solveLinear(A, b); };
    let rows = [], rhs = [];
    for (let i = 0; i < n; i++) { const [x, y] = F.ps[i], [u, v] = T.ps[i]; rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]); rhs.push(u, v); }
    let h = normal(rows, rhs); if (!h) return null;
    for (let it = 0; n > 4 && it < 10; it++) {
      rows = []; rhs = [];
      for (let i = 0; i < n; i++) { const [x, y] = F.ps[i], [u, v] = T.ps[i], w = h[6] * x + h[7] * y + 1, [a, b] = project(h, [x, y]);
        rows.push([x / w, y / w, 1 / w, 0, 0, 0, -a * x / w, -a * y / w], [0, 0, 0, x / w, y / w, 1 / w, -b * x / w, -b * y / w]); rhs.push(u - a, v - b); }
      const d = normal(rows, rhs); if (!d) break;
      h = h.map((x, i) => x + d[i]); if (Math.max(...d.map(Math.abs)) < 1e-12) break;
    }
    return p => { const q = project(h, [(p[0] - F.cx) / F.s, (p[1] - F.cy) / F.s]); return [q[0] * T.s + T.cx, q[1] * T.s + T.cy]; };
  }
  function undistort([px, py], [w, h], k1, k2) {
    if (!k1 && !k2) return [px, py];
    const x0 = (px - w / 2) / w, y0 = (py - h / 2) / w; let x = x0, y = y0;
    for (let i = 0; i < 30; i++) {
      const r2 = x * x + y * y, ic = 1 / (1 + (k2 * r2 + k1) * r2);
      if (ic < 0) { x = x0; y = y0; break; }
      x = x0 * ic; y = y0 * ic;
      const q = x * x + y * y, d = 1 + (k2 * q + k1) * q;
      if (Math.hypot(x * d - x0, y * d - y0) * w < 1e-6) break;
    }
    return [x * w + w / 2, y * w + h / 2];
  }
  const distort = ([px, py], [w, h], k1, k2) => { const x = (px - w / 2) / w, y = (py - h / 2) / w, r2 = x * x + y * y, d = 1 + k1 * r2 + k2 * r2 * r2; return [x * d * w + w / 2, y * d * w + h / 2]; };
  function fitPoints(points, size) {
    const names = Object.keys(points).filter(n => POINTS[n]);
    if (names.length < 6) throw new Error('Mark at least 6 points');
    const court = names.map(n => POINTS[n]), img = names.map(n => points[n]);
    const solve = (k1, k2) => {
      const H = homography(court, img.map(p => undistort(p, size, k1, k2))); if (!H) return { e: 1e9 };
      const errs = court.map((c, i) => { const q = distort(H(c), size, k1, k2); return Math.hypot(q[0] - img[i][0], q[1] - img[i][1]); });
      const e = Math.sqrt(errs.reduce((a, x) => a + x * x, 0) / errs.length); return { e: Number.isFinite(e) ? e : 1e9, H, errs };
    };
    let best = [1e10, 0, 0];
    const scan = (as, bs) => { for (const a of as) for (const b of bs) { const { e } = solve(a, b); if (e < best[0]) best = [e, a, b]; } };
    const range = (a, b, s) => { const o = []; for (let i = 0; a + i * s < b; i++) o.push(a + i * s); return o; };
    scan(range(-1.2, 0.31, 0.05), range(-0.6, 0.61, 0.15));
    const [, c1, c2] = best; best = [1e10, 0, 0];
    scan(range(c1 - 0.05, c1 + 0.051, 0.01), range(c2 - 0.15, c2 + 0.151, 0.03));
    const k1 = round(best[1], 3), k2 = round(best[2], 3), { H, errs } = solve(k1, k2);
    if (!H) throw new Error('Those points can\'t all be on one line');
    const at = c => distort(H(c), size, k1, k2);
    return { corners: CORNERS.map(n => at(POINTS[n]).map(v => round(v, 1))), lens: { k1, k2 }, errors: Object.fromEntries(names.map((n, i) => [n, round(errs[i], 1)])) };
  }
  // Works both ways for a saved court: picture -> court feet, and court feet -> picture.
  function court({ corners, lens, frame_size: size }) {
    const { k1 = 0, k2 = 0 } = lens || {}, flat = corners.map(c => undistort(c, size, k1, k2)), feet = CORNERS.map(n => POINTS[n]);
    const toC = homography(flat, feet), toI = homography(feet, flat);
    return { toCourt: p => toC(undistort(p, size, k1, k2)), toImage: c => distort(toI(c), size, k1, k2) };
  }

  // ------------------------------------------------------------ storage (this phone only)
  const open = new Promise((ok, no) => { const r = indexedDB.open('pbcourtsight', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  async function tx(mode, f) {                           // f gets the store; resolves once it's safely written
    const t = (await open).transaction('kv', mode, { durability: 'strict' }); let out;
    const done = new Promise((ok, no) => { t.oncomplete = () => ok(out); t.onabort = t.onerror = () => no(t.error || new Error('This phone refused to save. Is its storage full?')); });
    const r = f(t.objectStore('kv')); if (r) r.onsuccess = () => { out = r.result; };
    return done;
  }
  const DB = { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => s.put(v, k)), del: k => tx('readwrite', s => s.delete(k)),
    keys: () => tx('readonly', s => s.getAllKeys()) };
  const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('videos', { create: true });
  const urls = {};
  async function videoUrl(id) {
    if (urls[id]) return urls[id];
    try { return urls[id] = URL.createObjectURL(await (await (await folder()).getFileHandle(id)).getFile()); } catch { return null; }
  }
  async function saveVideo(id, file, progress) {
    const out = await (await (await folder()).getFileHandle(id, { create: true })).createWritable(); let n = 0;
    try {
      await file.stream().pipeThrough(new TransformStream({ transform(c, ctl) { n += c.byteLength; progress?.(n / file.size); ctl.enqueue(c); } })).pipeTo(out);
    } catch (e) { await dropVideo(id); throw new Error(e?.name === 'QuotaExceededError' ? 'There isn\'t enough free space on this phone for that video.' : 'The video couldn\'t be copied. Try again.'); }
    if (urls[id]) { URL.revokeObjectURL(urls[id]); delete urls[id]; }
  }
  async function dropVideo(id) { if (urls[id]) { URL.revokeObjectURL(urls[id]); delete urls[id]; } try { await (await folder()).removeEntry(id); } catch { /* already gone */ } }

  const personId = name => 'p-' + name.trim().toLowerCase().replace(/\s+/g, '-').slice(0, 38);
  async function people() {
    const seen = {};
    for (const k of await DB.keys()) if (k.startsWith('book/')) for (const g of Object.values((await DB.get(k)).games)) for (const p of Object.values(g.setup.players)) seen[p.id] = { ...p, guest: false };
    return Object.values(seen).sort((a, b) => a.name.localeCompare(b.name));
  }
  function checkGame(b) {
    if (new Set(SLOTS.map(s => b.setup.players[s]?.id)).size !== 4) throw new Error('Each player can only be in the game once. If two people share a name, add a last initial.');
    if (team(b.setup.first_server) === team(b.setup.receiver_right)) throw new Error('The receiving player must be on the other team');
    if (b.rallies.some(r => !(r.end > r.start) || !r.hitter)) throw new Error('A rally ends before it starts');
  }

  // ------------------------------------------------------------ the same addresses the PC answers
  async function api(url, opts = {}) {
    const u = new URL(url, location.origin), [, , , id, what, seg] = u.pathname.split('/'), body = opts.body ? JSON.parse(opts.body) : null;
    if (u.pathname === '/api/roster') return { synced: null, players: await people() };
    const meta = id && await DB.get(`meta/${id}`);
    if (!meta) throw new Error('That game isn\'t on this phone');
    if (!what) { await videoUrl(id); return { id, meta, status: { state: 'new' }, analysis: null, coaching: null }; }
    if (what === 'edits') {
      if (opts.method === 'PUT') { await DB.set(`edits/${id}`, body.segments); return { ok: true }; }
      return { segments: await DB.get(`edits/${id}`) || [], fps: meta.fps || 30, duration: meta.duration };
    }
    if (what === 'scorebook') {
      if (opts.method !== 'PUT') { const b = await DB.get(`book/${id}`) || { games: {} }; return { games: Object.fromEntries(Object.entries(b.games).map(([k, g]) => [k, computed(g)])) }; }
      checkGame(body);
      let saved, stale = false;                          // read, compare and write in one step, so two open pages can't overwrite each other
      await tx('readwrite', s => { const r = s.get(`book/${id}`);
        r.addEventListener('success', () => { const b = r.result || { games: {} }, cur = b.games[seg];
          if (cur && body.rev !== cur.rev) { stale = true; return; }
          saved = { setup: body.setup, rallies: body.rallies.slice().sort((a, c) => a.start - c.start), rev: (cur?.rev || 0) + 1 };
          b.games[seg] = saved; s.put(b, `book/${id}`); }); });
      if (stale) throw new Error('This game was changed somewhere else (another window, or an update). Loading the latest copy; redo your last change.');
      return computed(saved);
    }
    if (what === 'court-point') {
      if (!meta.corners) throw new Error('Mark the court first (Court button), so bounces can be placed on it.');
      const p = [+u.searchParams.get('x'), +u.searchParams.get('y')], c = court(meta), [x, y] = c.toCourt(p), back = c.toImage([x, y]);
      if (!(Math.hypot(back[0] - p[0], back[1] - p[1]) < 3)) throw new Error('That spot is too close to the edge of the picture to measure.');   // the lens model ends before the corners
      return { x: round(x, 2), y: round(y, 2), in: x >= 0 && x <= 20 && y >= 0 && y <= 44 };
    }
    if (what === 'suggestions') return { rallies: [] };
    if (what === 'setup-guess') return {};
    throw new Error('Not available on the phone');
  }
  window.pb = { api, DB, play, summarize, gameStats, computed, count, tally, finish, fitPoints, court, saveVideo, dropVideo, videoUrl, personId, people, POINTS, WON,
    url: id => urls[id] || '', person: v => v.trim() ? { id: personId(v), duprId: null, name: v.trim().slice(0, 80) } : null };
})();
