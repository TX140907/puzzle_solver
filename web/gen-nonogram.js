/* gen-nonogram.js: makes a new Nonogram for a chosen level, in a Worker (or a page: self.PuzzleGenNonogram).
 *
 *   in   {id, cmd:"gen", level:"easy|medium|hard|expert|insane", seed:uint32, maxMs}
 *   out  {id, ok:true, puzzle:{p,k,d}, ms, tries} or {id, ok:false, ms, tries}
 *   in   {id, cmd:"grade", puzzle:{p}}   out  {id, ok:true, tier, level, k, d, unique, rounds, look, longest}
 *
 * How it works
 *   1. A picture family (creature, vase, castle, rosette, landscape ...) draws a shape from random parameters.
 *   2. The grade decides if the clues give exactly one solution by the logic of the level; if it is close,
 *      a few pixels on the edges of the shape are changed (one picture, several difficulties: Batenburg et al.).
 *   3. Only a puzzle that passes the full grade is returned. Same grade as training/puzzle_gen/nono_grade.cpp.
 * Human model
 *   line logic: one row or column at a time, all arrangements compared.
 *   lookahead: only when no line gives anything: assume ONE cell, follow line logic, an impossible line proves the
 *   opposite value. Never a second assumption inside the first. Always the shortest contradiction first.
 * Only + - * / and sqrt are used for shapes, so {level, seed} gives the same puzzle on every machine.
 */
(function () {
'use strict';

/* ---------- seeded random numbers (mulberry32) and exact-everywhere sine ---------- */
let S = 1;
const rnd = () => {
  S = (S + 0x6D2B79F5) | 0;
  let t = Math.imul(S ^ (S >>> 15), 1 | S);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const rf = (a, b) => a + rnd() * (b - a);
const pick = a => a[Math.floor(rnd() * a.length)];
const chance = p => rnd() < p;
const sinDeg = d => {                       // Taylor series, no Math.sin (engines may differ in the last digit)
  d = ((d % 360) + 360) % 360;
  let s = 1;
  if (d >= 180) { d -= 180; s = -1; }
  if (d > 90) d = 180 - d;
  const x = d * 0.017453292519943295, y = x * x;
  return s * x * (1 - y / 6 * (1 - y / 20 * (1 - y / 42 * (1 - y / 72 * (1 - y / 110)))));
};
const cosDeg = d => sinDeg(d + 90);

/* ---------- clues, line logic, lookahead (bit sets: bit i = cell i) ---------- */
const MX = 32;
const popc = x => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return Math.imul((x + (x >>> 4)) & 0x0F0F0F0F, 0x01010101) >>> 24; };
const rev = (x, n) => {
  x = ((x >>> 1) & 0x55555555) | ((x & 0x55555555) << 1);
  x = ((x >>> 2) & 0x33333333) | ((x & 0x33333333) << 2);
  x = ((x >>> 4) & 0x0F0F0F0F) | ((x & 0x0F0F0F0F) << 4);
  x = ((x >>> 8) & 0x00FF00FF) | ((x & 0x00FF00FF) << 8);
  return ((x >>> 16) | (x << 16)) >>> (32 - n);
};
const flood = (s, m) => (((s & m) + m) ^ m) | s;            // s spreads upward over the bits of m
const fitStarts = (ok, len) => { let h = 1; while (h < len) { const d = Math.min(h, len - h); ok &= ok >>> d; h += d; } return ok; };
const pA = new Int32Array(20), sA = new Int32Array(20), pB = new Int32Array(20), sB = new Int32Array(20);
// pre[j] bit i: the first j blocks fit in cells 0..i-1 and cover every filled cell there; st[j]: starts of block j
function prefix(n, F, E, b, k, pre, st) {
  const full = (1 << n) - 1, nF = ~F & full, nE = ~E & full;
  pre[0] = flood(1, nF);
  for (let j = 1; j <= k; j++) {
    const s = (((pre[j - 1] & nF) << 1) | (j === 1 ? 1 : 0)) & fitStarts(nE, b[j - 1]);
    st[j] = s; pre[j] = flood(s << b[j - 1], nF);
  }
}
let nf = 0, ne = 0;                                          // result of lineLogic: new filled, new empty cells
function lineLogic(n, c, cr, F, E) {
  const full = (1 << n) - 1, k = c.length;
  if (!k) { if (F) return false; nf = 0; ne = full & ~E; return true; }
  prefix(n, F, E, c, k, pA, sA);
  if (!(pA[k] >>> n & 1)) return false;
  prefix(n, rev(F, n), rev(E, n), cr, k, pB, sB);
  let canF = 0, canE = 0;
  for (let j = 0; j <= k; j++) {
    canE |= pA[j] & (rev(pB[k - j], n + 1) >>> 1);
    if (j) {
      const len = c[j - 1];
      let x = sA[j] & (rev(sB[k - j + 1], n) >>> (len - 1)), h = 1;
      while (h < len) { const d = Math.min(h, len - h); x |= x << d; h += d; }
      canF |= x;
    }
  }
  canE &= ~F & full; canF &= ~E & full;
  nf = canF & ~canE & ~F; ne = canE & ~canF & ~E;
  return true;
}
// Leftmost/rightmost place of each block only. Used to name the technique, never to decide a level.
function overlapLogic(n, c, cr, F, E) {
  const full = (1 << n) - 1, k = c.length;
  if (!k) { nf = 0; ne = full & ~E; return; }
  prefix(n, F, E, c, k, pA, sA); prefix(n, rev(F, n), rev(E, n), cr, k, pB, sB);
  let fill = 0, reach = 0;
  for (let j = 1; j <= k; j++) {
    const len = c[j - 1], st = sA[j] & (rev(sB[k - j + 1], n) >>> (len - 1));
    const L = 31 - Math.clz32(st & -st), R = 31 - Math.clz32(st);
    for (let x = R; x < L + len; x++) fill |= 1 << x;
    for (let x = L; x < R + len; x++) reach |= 1 << x;
  }
  nf = fill & ~F; ne = full & ~reach & ~E;
}
// Puzzle from row masks. Lines 0..h-1 are rows, h..h+w-1 columns. rv = clue reversed.
function makeP(g, h, w) {
  const cl = [], rv = [], len = [];
  for (let l = 0; l < h + w; l++) {
    const n = l < h ? w : h, c = []; let run = 0;
    for (let i = 0; i <= n; i++) {
      const v = i < n && (l < h ? g[l] >>> i & 1 : g[i] >>> (l - h) & 1);
      if (v) run++; else if (run) { c.push(run); run = 0; }
    }
    cl.push(c); rv.push(c.slice().reverse()); len.push(n);
  }
  return { h, w, nl: h + w, cl, rv, len };
}
const known = (P, F, E, l) => (F[l] | E[l]) === (1 << P.len[l]) - 1;
function put(P, F, E, l, a, b) {
  F[l] |= a; E[l] |= b;
  const off = l < P.h ? P.h : 0, bit = 1 << (l < P.h ? l : l - P.h);
  while (a) { const i = 31 - Math.clz32(a & -a); a &= a - 1; F[off + i] |= bit; }
  while (b) { const i = 31 - Math.clz32(b & -b); b &= b - 1; E[off + i] |= bit; }
}
const unknown = (P, F, E) => { let n = 0; for (let r = 0; r < P.h; r++) n += P.w - popc(F[r] | E[r]); return n; };
// Assume cell (r,c) = v. Lines read until one is impossible (same queue as the hint engine in app.js), 0 = none within lim.
let seenR = 0, seenC = 0;                                    // lines read by the last probe
const tF = new Int32Array(2 * MX), tE = new Int32Array(2 * MX), Q = new Int32Array(4096), inQ = new Uint8Array(2 * MX);
function probe(P, F, E, r, c, v, lim) {
  tF.set(F); tE.set(E); inQ.fill(0);
  if (v) { tF[r] |= 1 << c; tF[P.h + c] |= 1 << r; } else { tE[r] |= 1 << c; tE[P.h + c] |= 1 << r; }
  let a = 0, b = 2, st = 0;
  seenR = 1 << r; seenC = 1 << c;
  Q[0] = r; Q[1] = P.h + c; inQ[r] = inQ[P.h + c] = 1;
  while (a < b && st < lim) {
    const l = Q[a++]; inQ[l] = 0; st++;
    if (l < P.h) seenR |= 1 << l; else seenC |= 1 << (l - P.h);
    if (!lineLogic(P.len[l], P.cl[l], P.rv[l], tF[l], tE[l])) return st;
    let m = nf | ne;
    if (!m) continue;
    put(P, tF, tE, l, nf, ne);
    const off = l < P.h ? P.h : 0;
    while (m) { const i = 31 - Math.clz32(m & -m); m &= m - 1; const o = off + i; if (!inQ[o] && b < 4096) { inQ[o] = 1; Q[b++] = o; } }
  }
  return 0;
}
/* Solves like the human model. full: also the effort score, all numbers equal to nono_grade.cpp.
 * maxLook: stop after that many lookaheads; lim: longest contradiction tried (60 in the grade). */
const cS = new Int8Array(2 * MX * MX), cL = new Int8Array(2 * MX * MX), cR = new Int32Array(2 * MX * MX), cC = new Int32Array(2 * MX * MX);
const NF = new Int32Array(2 * MX), NE = new Int32Array(2 * MX), dirty = new Uint8Array(2 * MX);
function solve(P, full, maxLook, lim) {
  const F = new Int32Array(2 * MX), E = new Int32Array(2 * MX), nl = P.nl;
  const R = { ok: false, bad: false, rounds: 0, look: 0, longest: 0, left: 0, lineLeft: 0, eff: 0, F, E };
  dirty.fill(1); cL.fill(0);
  let chR = 0, chC = 0;                                      // lines changed since the last lookahead
  for (;;) {
    for (;;) {                                               // a round: read every line on the same grid, then write
      let open = 0, unf = 0;
      for (let l = 0; l < nl; l++) {
        NF[l] = NE[l] = 0;
        if (known(P, F, E, l)) {
          if (dirty[l]) { dirty[l] = 0; if (!lineLogic(P.len[l], P.cl[l], P.rv[l], F[l], E[l])) { R.bad = true; return R; } }
          continue;
        }
        unf++;
        if (!dirty[l]) continue;
        dirty[l] = 0;
        if (!lineLogic(P.len[l], P.cl[l], P.rv[l], F[l], E[l])) { R.bad = true; return R; }
        NF[l] = nf; NE[l] = ne;
        if (nf | ne) open++;
      }
      if (!unf) { R.ok = true; R.eff += P.h * P.w / 4; return R; }
      if (!open) break;
      R.rounds++;
      R.eff += open * (unf + 1) / (open + 1);                // lines read to find each open one
      for (let l = 0; l < nl; l++) if (NF[l] | NE[l]) {
        put(P, F, E, l, NF[l], NE[l]);
        if (l < P.h) { chR |= 1 << l; chC |= NF[l] | NE[l]; } else { chC |= 1 << (l - P.h); chR |= NF[l] | NE[l]; }
        let m = NF[l] | NE[l]; const off = l < P.h ? P.h : 0;
        while (m) { const i = 31 - Math.clz32(m & -m); m &= m - 1; dirty[off + i] = 1; }
      }
    }
    if (!R.look) R.lineLeft = unknown(P, F, E);
    if (R.look >= maxLook) { R.left = unknown(P, F, E); return R; }
    let best = lim + 1, br = -1, bc = 0, bv = 0, unk = 0, good = 0;
    for (let i = 0; i < 2 * MX * P.h; i++) if (cL[i] && ((cR[i] & chR) || (cC[i] & chC))) cL[i] = 0;
    chR = chC = 0;
    // A probe reads few lines. While none of them has changed since, its old answer still holds (cS steps, cL limit used).
    scan: for (let r = 0; r < P.h; r++) for (let c = 0; c < P.w; c++) {
      if ((F[r] | E[r]) >>> c & 1) continue;
      unk++;
      let any = 0;
      for (let v = 0; v < 2; v++) {
        const i = (r * MX + c) * 2 + v, want = full ? lim : best - 1;
        let s;
        if (cL[i] && (cS[i] || cL[i] >= want)) s = cS[i] <= want ? cS[i] : 0;
        else { s = probe(P, F, E, r, c, v, want); cS[i] = s; cL[i] = want; cR[i] = seenR; cC[i] = seenC; }
        if (s) { any = 1; if (s < best) { best = s; br = r; bc = c; bv = v; if (s === 3 && !full) break scan; } }   // 3 is the least possible
      }
      good += any;
    }
    if (br < 0) { R.left = unk; return R; }
    R.look++; if (best > R.longest) R.longest = best;
    if (full) {
      let unf = 0; for (let l = 0; l < nl; l++) if (!known(P, F, E, l)) unf++;
      R.eff += unf + best * Math.min(10, (unk + 1) / (good + 1));   // sees it is stuck, then tries cells until one breaks
    }
    if (bv) { E[br] |= 1 << bc; E[P.h + bc] |= 1 << br; } else { F[br] |= 1 << bc; F[P.h + bc] |= 1 << br; }
    dirty[br] = dirty[P.h + bc] = 1;
    chR |= 1 << br; chC |= 1 << bc;
  }
}
function overlapOnly(P) {
  const F = new Int32Array(2 * MX), E = new Int32Array(2 * MX);
  for (;;) {
    let ch = false, done = true;
    for (let l = 0; l < P.nl; l++) {
      overlapLogic(P.len[l], P.cl[l], P.rv[l], F[l], E[l]);
      if (nf | ne) { put(P, F, E, l, nf, ne); ch = true; }
    }
    for (let l = 0; l < P.h; l++) if (!known(P, F, E, l)) done = false;
    if (done) return true;
    if (!ch) return false;
  }
}
// Number of solutions (0, 1, 2 = more) by plain search, for grids the human model cannot finish. null: node limit reached.
function countSolutions(P, F, E, st) {
  if (--st.n < 0) return null;
  F = F.slice(); E = E.slice();
  for (let ch = true; ch;) {
    ch = false;
    for (let l = 0; l < P.nl; l++) {
      if (!lineLogic(P.len[l], P.cl[l], P.rv[l], F[l], E[l])) return 0;
      if (nf | ne) { put(P, F, E, l, nf, ne); ch = true; }
    }
  }
  let b = 1e9, br = -1, bc = 0;
  for (let r = 0; r < P.h; r++) for (let c = 0; c < P.w; c++) if (!((F[r] | E[r]) >>> c & 1)) {
    const s = P.w - popc(F[r] | E[r]) + P.h - popc(F[P.h + c] | E[P.h + c]);
    if (s < b) { b = s; br = r; bc = c; }
  }
  if (br < 0) return 1;
  let n = 0;
  for (let v = 1; v >= 0; v--) {
    const G = v ? F : E, sr = G[br], sc = G[P.h + bc];
    G[br] |= 1 << bc; G[P.h + bc] |= 1 << br;
    const q = countSolutions(P, F, E, st);
    G[br] = sr; G[P.h + bc] = sc;
    if (q === null) return n >= 2 ? 2 : null;
    n += q; if (n >= 2) return 2;
  }
  return n;
}
/* Level limits. d ranges of the packs: easy 16-81, medium 82-206, hard 229-827, expert 276-1165, insane 1285-5142. */
const EASY_D = 81, MED_D = 217, STEPS = 14;
function levelOf(R) {
  if (!R.look) return R.d <= EASY_D ? 'easy' : R.d <= MED_D ? 'medium' : 'hard';
  if (R.longest > STEPS) return null;
  return R.look <= 6 ? 'expert' : R.look >= 12 ? 'insane' : null;   // 7-11 lookaheads: between the levels, never generated
}
function gradeMask(g, h, w) {
  const P = makeP(g, h, w), R = solve(P, true, 999, 60);
  const o = { tier: 'search', level: null, k: 'Search', d: Math.round(R.eff), unique: false, rounds: R.rounds, look: R.look, longest: R.longest };
  if (R.ok) {                                                // every step was proven, so the solution is the only one
    o.unique = true; o.tier = R.look ? 'lookahead' : 'line';
    o.k = R.look ? 'Lookahead' : overlapOnly(P) ? 'Line overlap' : 'Full line logic';
    o.level = levelOf(o);
  } else {
    const n = countSolutions(P, R.F, R.E, { n: 20000 });
    o.unique = n === null ? null : n === 1;
  }
  return o;
}
function grade(z) {
  const p = z.p, w = p[0].length;
  return gradeMask(p.map(r => { let m = 0; for (let i = 0; i < w; i++) if (r[i] === '1' || r[i] === 1) m |= 1 << i; return m; }), p.length, w);
}

/* ---------- drawing on cells ---------- */
let n = 20, u = 1, cv = null, ly = null, T = null, LV = 'medium';   // size, unit (n/20), canvas, layer, target, level
const setc = (x, y, v) => { if (x >= 0 && y >= 0 && x < n && y < n) T[y * n + x] = v; };
const px = (x, y, v = 1) => setc(Math.round(x), Math.round(y), v);
const area = (x0, y0, x1, y1, f, v) => {
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(n, Math.ceil(y1)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(n, Math.ceil(x1)); x++) if (f(x + .5, y + .5)) T[y * n + x] = v;
};
const ell = (cx, cy, rx, ry, v = 1) => area(cx - rx, cy - ry, cx + rx, cy + ry, (x, y) => { const a = (x - cx) / rx, b = (y - cy) / ry; return a * a + b * b <= 1; }, v);
const box = (x0, y0, x1, y1, v = 1) => { for (let y = Math.round(y0); y < Math.round(y1); y++) for (let x = Math.round(x0); x < Math.round(x1); x++) setc(x, y, v); };
const poly = (q, v = 1) => {
  let a = 99, b = 99, c = -99, d = -99;
  for (const p of q) { a = Math.min(a, p[0]); b = Math.min(b, p[1]); c = Math.max(c, p[0]); d = Math.max(d, p[1]); }
  area(a, b, c, d, (x, y) => {
    let s = false;
    for (let i = 0, j = q.length - 1; i < q.length; j = i++) if ((q[i][1] > y) !== (q[j][1] > y) && x < (q[j][0] - q[i][0]) * (y - q[i][1]) / (q[j][1] - q[i][1]) + q[i][0]) s = !s;
    return s;
  }, v);
};
const smooth = (q, closed) => {                              // Catmull-Rom curve through points
  const o = [], m = q.length, at = i => closed ? q[(i + m) % m] : q[Math.max(0, Math.min(m - 1, i))];
  for (let i = 0; i < (closed ? m : m - 1); i++) for (let k = 0; k < 8; k++) {
    const t = k / 8, a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2), f = z => .5 * (2 * b[z] + (c[z] - a[z]) * t + (2 * a[z] - 5 * b[z] + 4 * c[z] - d[z]) * t * t + (3 * b[z] - a[z] - 3 * c[z] + d[z]) * t * t * t);
    o.push([f(0), f(1)]);
  }
  if (!closed) o.push(q[m - 1]);
  return o;
};
const blob = (q, v = 1) => poly(smooth(q, true), v);
const seg = (x0, y0, x1, y1, w, v) => {                      // cell line of width w (1, 2, ...)
  const m = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)))), steep = Math.abs(y1 - y0) > Math.abs(x1 - x0);
  for (let i = 0; i <= m; i++) {
    const x = Math.floor(x0 + (x1 - x0) * i / m), y = Math.floor(y0 + (y1 - y0) * i / m);
    for (let k = 0; k < w; k++) { const o = k - (w >> 1); if (steep) setc(x + o, y, v); else setc(x, y + o, v); }
  }
};
const line = (q, w = 1, v = 1) => { for (let i = 1; i < q.length; i++) seg(q[i - 1][0], q[i - 1][1], q[i][0], q[i][1], w, v); };
const curve = (q, w = 1, v = 1) => line(smooth(q, false), w, v);
const arc = (cx, cy, rx, ry, a0, a1, w = 1, v = 1) => { const q = []; for (let i = 0; i <= 24; i++) { const a = a0 + (a1 - a0) * i / 24; q.push([cx + rx * cosDeg(a), cy + ry * sinDeg(a)]); } line(q, w, v); };
const mir = (t = T) => { for (let y = 0; y < n; y++) for (let x = 0; x < n >> 1; x++) t[y * n + n - 1 - x] = t[y * n + x]; };
const lay = () => { ly = new Uint8Array(n * n); T = ly; };
const erode = m => {
  const o = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = y * n + x; o[i] = m[i] && x && y && x < n - 1 && y < n - 1 && m[i - 1] && m[i + 1] && m[i - n] && m[i + n] ? 1 : 0; }
  return o;
};
/* Puts the layer on the canvas. fill: 1 solid, 0 outline only, function (x,y) = pattern; w: outline width;
 * m: free cells between outline and pattern; gap: clear one cell around the shape so it stands off what is behind. */
const stamp = (fill = 1, o = {}) => {
  let inner = ly;
  for (let i = 0; i < (o.w === undefined ? 1 : o.w); i++) inner = erode(inner);
  let core = inner;
  for (let i = 0; i < (o.m || 0); i++) core = erode(core);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x;
    if (ly[i]) cv[i] = fill === 1 || !inner[i] ? 1 : fill === 0 || !core[i] ? 0 : fill(x, y) ? 1 : 0;
    else if (o.gap) for (let k = 0; k < 9 && cv[i]; k++) { const a = x + k % 3 - 1, b = y + (k / 3 | 0) - 1; if (a >= 0 && b >= 0 && a < n && b < n && ly[b * n + a]) cv[i] = 0; }
  }
  T = cv;
};
const ax = x => Math.abs(2 * x + 1 - n) >> 1;                // distance from the mirror axis
const PAT = [
  (a, b) => (x, y) => (y + a) % 3 === 0,
  (a, b) => (x, y) => (y + a) % 4 < 2,
  (a, b) => (x, y) => ax(x) % 3 === b % 3,
  (a, b) => (x, y) => ax(x) % 4 < 2,
  (a, b) => (x, y) => ((ax(x) >> 1) + ((y + a) >> 1)) & 1,
  (a, b) => (x, y) => !(ax(x) % 3 === 1 && (y + a) % 3 === 0),
  (a, b) => (x, y) => ax(x) % 3 === 1 && (y + a) % 3 === 0,
  (a, b) => (x, y) => !((ax(x) + y + a) % 4 === 0 && (ax(x) - y - a + 128) % 4 === 0),
  (a, b) => (x, y) => (ax(x) + y + a) % 4 < 2,
  (a, b) => (x, y) => (ax(x) - y - a + 128) % 4 < 2,
  (a, b) => (x, y) => (ax(x) + y + a) % 4 === 0 || (ax(x) - y - a + 128) % 4 === 0,
  (a, b) => (x, y) => (y + a) % 3 === 0 || (x + 2 * (((y + a) / 3 | 0) & 1)) % 4 === 0,
  (a, b) => (x, y) => (y + a + Math.abs(ax(x) % 6 - 3)) % 4 < 2,                                   // zigzag
  (a, b) => (x, y) => (Math.abs((ax(x) + b) % 8 - 4) + Math.abs((y + a) % 8 - 4) + a) % 4 < 2,       // nested diamonds
  (a, b) => (x, y) => ax(x) % 4 === b || (y + a) % 4 === 0,                                        // plaid
  (a, b) => (x, y) => Math.floor(Math.sqrt((2 * x + 1 - n) * (2 * x + 1 - n) + (2 * y + 1 - n) * (2 * y + 1 - n)) / 2 + a) % 4 < 2,  // rings
  (a, b) => (x, y) => (y + a) % 5 < 2 || (ax(x) % 3 === b % 3 && (y + a) % 5 !== 2 && (y + a) % 5 !== 4)   // belts
];
const pat = () => pick(PAT)(ri(0, 3), ri(0, 3));
// How a body is filled: heavy levels get more outlines and patterns (many small blocks), light levels more solid shapes.
const OUT = { easy: .1, medium: .25, hard: .4, expert: .25, insane: .6 };
const fillStyle = () => n <= 10 ? (chance(.8) ? 1 : 0) : chance(OUT[LV]) ? (chance(.55) ? 0 : pat()) : chance(.6) ? 1 : pat();
const body = (o = {}) => stamp(fillStyle(), Object.assign({ m: chance(.5) ? 1 : 0 }, o));

/* ---------- picture families (each draws one designed picture from random parameters) ---------- */
const eyes = (cx, y, d, r) => {                              // two eyes, left one drawn, caller mirrors
  T = cv;
  const k = ri(0, 3), x = Math.round(cx - d);
  if (r < 1.5) { box(x - 1, y - 1, x + 1, y + 1, 0); if (k === 1) px(x, y, 1); return; }
  const a = Math.round(r);
  box(x - a, y - a, x + a, y + a, 1); box(x - a + (a > 2 ? 1 : 0), y - a, x + a, y + a, 0); if (a > 1) box(x - 1, y - 1 + (k & 1), x + (k > 1 ? 1 : 0), y + 1 + (k & 1), 1);
};
const FAM = {
  creature() {                                               // head with ears, horns or antennae, face, sometimes a small body
    const c = n / 2, small = n >= 15 && chance(.5), ry = n * (small ? rf(.24, .3) : rf(.33, .4)), rx = n * (small ? rf(.32, .4) : rf(.38, .46)), cy = (small ? n * .42 : n - ry - .2);
    lay();
    const k = ri(0, 5), h = cy - ry;
    if (k === 0) poly([[c - rx * .95, cy - ry * .2], [c - rx * rf(.8, 1), h - n * rf(.02, .12)], [c - rx * .2, cy - ry * .85]]);
    if (k === 1) ell(c - rx * .75, h + ry * .25, n * rf(.12, .17), n * rf(.12, .17));
    if (k === 2) ell(c - rx * rf(.35, .55), h - n * .05, Math.max(1.2, n * .075), n * rf(.16, .24));
    if (k === 3) { curve([[c - rx * .55, h + ry * .5], [c - rx * 1.02, h], [c - rx * .8, h - n * .14]], n > 14 ? 2 : 1); }
    if (k === 4) { line([[c - rx * .3, h + ry * .3], [c - rx * .6, Math.max(1, h - n * .12)]], 1); const r = n > 14 ? 1 : 0; box(c - rx * .6 - 1 - r, h - n * .12 - 1, c - rx * .6 + 1, h - n * .12 + 1 + r); }
    if (k === 5) poly([[c - rx * .9, cy], [c - rx * 1.15, h + ry * .2], [c - rx * .1, h + 1]]);
    if (small) { const b = n * rf(.18, .28); blob([[c, cy + ry * .5], [c - b, cy + ry], [c - b * 1.1, n - 2], [c, n - 1.4]]); box(c - b, n - 3, c - b * rf(.2, .45), n); if (chance(.6)) curve([[c - b, cy + ry + 1], [c - b - n * .12, cy + ry + n * .08], [c - b - n * rf(.08, .16), cy + ry + n * rf(-.04, .22)]], n > 18 ? 2 : 1); }
    ell(c, cy, rx, ry); mir(ly); body();
    const ey = Math.round(cy - ry * rf(0, .3));
    eyes(c, ey, rx * rf(.38, .5), n * rf(.055, .11));
    const m = ri(0, 4), my = Math.round(cy + ry * .45), mw = rx * rf(.25, .5), dark = cv[(my) * n + (n >> 1) - 1];
    if (m === 0) box(c - mw, my, c, my + 1, !dark);
    if (m === 1) curve([[c - mw, my - 1], [c - mw * .6, my + .6], [c, my + 1]], 1, !dark);
    if (m === 2) { box(c - mw, my, c, my + 2, 0); box(c - mw, my - 1, c, my, 1); for (let x = c - 1; x > c - mw; x -= 2) px(x, my, 1); }
    if (m === 3) { ell(c, my, mw * .9, n * .08, !dark); px(c - 1, my - 1, dark); }
    if (m === 4) { box(c - 1, my - 1, c, my, !dark); line([[c - .6, my + .5], [c - mw, my + 1.5]], 1, !dark); }
    mir(cv);
  },
  beetle() {
    const c = n / 2, rx = n * rf(.26, .36), ry = n * rf(.3, .36), cy = n * .6, hr = n * rf(.13, .2);
    const legs = ri(2, 3), w = 1;
    for (let i = 0; i < legs + 1; i++) { const y = cy - ry * .55 + i * ry * 1.25 / legs, d = rf(-.12, .12) * n + (i - legs / 2) * n * .06; line([[c - rx * .7, y], [c - rx - n * .05, y + d * .5], [.5 + rf(0, .06) * n, y + d]], w); }
    curve([[c - 1, cy - ry - hr * .8], [c - hr, cy - ry - hr * 1.6], [c - hr * rf(.8, 2.2), Math.max(.5, cy - ry - hr * 2.2)]], 1);
    lay(); ell(c, cy - ry - hr * .2, hr * 1.25, hr); mir(ly); stamp(1);
    lay(); ell(c, cy, rx, ry); body();
    if (chance(.7)) box(c - (n & 1 ? .5 : 1), cy - ry + 1, c + (n & 1 ? .5 : 0), cy + ry - 1, chance(.6) ? 0 : 1);
    if (cv[Math.round(cy) * n + Math.round(c - rx * .5)] && chance(.8)) for (let i = 0, m = ri(1, 3); i < m; i++) { const y = cy - ry * .45 + i * ry * .95 / Math.max(1, m - 1) * (m > 1 ? 1 : 0) + (m === 1 ? ry * .4 : 0), r = n * rf(.05, .085); ell(c - rx * .5, y, r, r, 0); }
    mir(cv);
  },
  butterfly() {
    const c = n / 2, a = n * rf(.06, .16), b = n * rf(.5, .6), s = fillStyle(), t = chance(.6) ? s : fillStyle();
    lay(); blob([[c, n * .42], [n * rf(.2, .34), a], [n * .04, a + n * rf(0, .1)], [n * rf(.03, .12), b * .8], [c, b]]); stamp(s, { m: ri(0, 1) });
    lay(); blob([[c, b - 1], [n * rf(.1, .2), b + n * .03], [n * rf(.06, .18), n * rf(.72, .82)], [n * rf(.24, .34), n * rf(.88, .98)], [c - .5, n * .74]]); stamp(t, { m: ri(0, 1), gap: chance(.4) });
    const spot = (x, y, r) => { const d = cv[Math.floor(y) * n + Math.floor(x)]; ell(x, y, r, r, !d); if (r > 1.9) ell(x, y, r - 1.2, r - 1.2, d); };
    if (n > 10) { spot(n * .24, n * .3, n * rf(.07, .13)); if (chance(.7)) spot(n * .29, n * .73, n * rf(.05, .1)); }
    line([[c - 1, n * .22], [c - n * rf(.08, .2), .5]], 1);
    mir(cv); const w = n > 14 ? 2 - (n & 1 ? .5 : 1) : (n & 1 ? .5 : 1);
    T = cv; if (chance(.6)) box(c - w - 1, n * .3, c + w + 1, n * .78, 0);
    box(c - w, n * .18, c + w, n * .84, 1);
  },
  vase() {                                                   // turned objects: vase, urn, lamp, cup, with bands, handles, plants
    const c = n / 2, pl = chance(.65), top = pl ? n * rf(.4, .52) : n * rf(.02, .12), H = n - top, q = [[0, top]];
    const m = ri(4, 6); let r = n * rf(.12, .3);
    const pr = []; for (let i = 0; i < m; i++) { pr.push([c - r, top + H * i / (m - 1)]); r = Math.max(n * .1, Math.min(n * .42, r + n * rf(-.2, .24))); }
    pr[m - 1][0] = Math.min(pr[m - 1][0], c - n * .14);
    lay(); const o = smooth(pr, false); poly(o.concat([[c + 1, n], [c + 1, top]])); mir(ly);
    const f = fillStyle(); stamp(f, { m: ri(0, 1) });
    T = cv; const z = ri(1, 3);
    if (f === 1) for (let i = 1; i <= z; i++) { const y = Math.round(top + H * i / (z + 1) + rf(-1, 1)); for (let x = 1; x < n - 1; x++) if (ly[y * n + x] && ly[y * n + x - 1] && ly[y * n + x + 1]) { cv[y * n + x] = 0; if (n > 14 && i === 1 && ax(x) % 3 && y + 2 < n) cv[(y + 1) * n + x] = ly[(y + 1) * n + x - 1] && ly[(y + 1) * n + x + 1] ? 0 : 1; } }
    box(c - n * rf(.16, .28), top, c + 1, top + Math.max(1, n * .05), 1); box(c - n * rf(.16, .3), n - Math.max(1, n * .06), c + 1, n, 1);
    if (chance(.5)) { const y = top + H * rf(.25, .4); arc(c - n * .26, y, n * rf(.12, .2), H * rf(.12, .22), 60, 300, n > 18 ? 2 : 1); }
    if (pl) {
      const k = ri(0, 3), t = chance(.5) ? 1 : 0;
      line([[c - .5, top], [c - .5, n * .1]], 1);
      if (k === 0) { rosette(c, n * .17, n * rf(.13, .18)); for (let i = 0; i < 2; i++) blob([[c, top - i * n * .07], [n * .3, top - n * .14 - i * n * .06], [n * rf(.1, .2), top - n * .1 - i * n * .08], [n * .3, top - 1 - i * n * .05]]); }
      if (k === 1) for (const a of [250, 220, 195]) { const l = n * rf(.24, .36), x = c + l * cosDeg(a), y = top + l * sinDeg(a) * .9; curve([[c - 1, top], [(c + x) / 2, (top + y) / 2 - 1], [x, y]], 1); ell(x, y, n * .07, n * .07); if (t) px(x - .5, y - .5, 0); }
      if (k === 2) for (const a of [265, 235, 205, 185]) { const l = n * rf(.34, .42); poly([[c - 1.5, top], [c + l * cosDeg(a), top + l * sinDeg(a)], [c + .8, top + 1]]); }
      if (k === 3) { lay(); ell(c, top - n * .2, n * rf(.2, .3), n * rf(.17, .22)); stamp(chance(.5) ? pat() : 1, { gap: 1 }); }
    }
    mir(cv);
  },
  castle() {
    const c = n / 2, g = n, w = Math.round(n * rf(.18, .26)), t = Math.round(n * rf(.2, .36)), wall = Math.round(n * rf(.45, .6)), f = chance(OUT[LV]) ? (chance(.4) ? 0 : PAT[11](ri(0, 2), 0)) : 1;
    const top = (x0, x1, y, k) => { if (k) poly([[x0 - .6, y], [(x0 + x1) / 2, y - (x1 - x0) * rf(.8, 1.2)], [x1 + .6, y]]); else for (let x = x0; x < x1; x += 2) box(x, y - Math.max(1, Math.round(n * .06)), x + 1, y); };
    lay(); box(w - 1, wall, c + 1, g); for (let x = w; x < c; x += 2) box(x, wall - 1, x + 1, wall); mir(ly); stamp(f);
    const mid = chance(.6), mw = Math.round(n * rf(.12, .18)), mt = Math.round(n * rf(.18, .34)), k = chance(.5);
    if (mid) { lay(); box(c - mw, mt, c + 1, g); mir(ly); stamp(f); lay(); top(Math.round(c - mw), Math.round(c + mw), mt, k); mir(ly); stamp(1); }
    lay(); const x0 = chance(.5) ? 0 : 1; box(x0, t, x0 + w, g); stamp(f, { gap: f !== 1 }); lay(); top(x0, x0 + w, t, chance(.5) ? k : !k); stamp(1);
    const ww = n > 14 ? 1 : 1, wh = Math.max(1, Math.round(n * .09)), d = f === 1 ? 0 : 1;
    for (let y = t + 2; y < g - wh - 1; y += Math.round(n * rf(.2, .3))) box(x0 + (w >> 1), y, x0 + (w >> 1) + ww + (w % 2 ? 0 : 0), y + wh, d);
    if (mid && n > 12) box(c - 1, mt + 2, c + 1, mt + 2 + wh, d);
    const dr = n * rf(.09, .14), dh = n * rf(.16, .24); box(c - dr, n - dh, c + 1, n, 0); ell(c, n - dh, dr, dr, 0);
    if (chance(.5) && n > 12) { for (let x = Math.round(c) - 1; x > c - dr; x -= 2) box(x, n - dh - dr, x + 1, n, 1); }
    mir(cv);
    if (chance(.5)) { const x = Math.round(c), y = mid ? mt - (k ? mw * 2 : 2) - 1 : wall - 5; if (y > 2) { box(x - 1, y - 3, x, y + 3); box(x, y - 3, x + Math.round(n * .14), y - 1); } }
  },
  house() {                                                  // landscape with a house, trees, sky and ground
    const g = Math.round(n * rf(.82, .9)), x0 = Math.round(n * rf(.1, .34)), w = Math.round(n * rf(.36, .5)), t = Math.round(n * rf(.44, .54)), rh = n * rf(.2, .3), f = fillStyle();
    if (chance(.6)) { const r = n * rf(.09, .14), x = x0 > n * .22 ? n * .13 : n * .86, y = n * .14; ell(x, y, r, r); if (chance(.5)) ell(x + r * .7, y - r * .3, r * .9, r * .9, 0); }
    const tx = x0 + w / 2 < n / 2 ? x0 + w + (n - x0 - w) * .56 : x0 * .46;
    if (n > 10) { const h = n * rf(.3, .46), k = chance(.5); box(tx - .5, g - h * .5, tx + .5 + (n > 18), g); lay(); if (k) for (let i = 0; i < 3; i++) poly([[tx - n * .13, g - h * .3 - i * h * .24], [tx, g - h * .7 - i * h * .24], [tx + n * .13, g - h * .3 - i * h * .24]]); else ell(tx, g - h * .8, n * .13, h * .36); stamp(chance(.6) ? 1 : pat()); }
    if (chance(.7)) box(x0 + w * .72, t - rh * .95, x0 + w * .72 + Math.max(1, n * .08), t);
    lay(); box(x0, t, x0 + w, g); stamp(f);
    lay(); poly([[x0 - n * .07, t + .6], [x0 + w / 2, t - rh], [x0 + w + n * .07, t + .6]]); stamp(f === 1 ? (chance(.4) ? pat() : 0) : 1, { m: 0 });
    const d = f === 1 ? 0 : 1, dw = Math.max(1, Math.round(n * .09)), dx = Math.round(x0 + w * rf(.15, .55)); box(dx, g - Math.round(n * .17), dx + dw, g, d);
    const wx = Math.round(dx + dw + Math.max(1, n * .06)), ws = Math.max(1, Math.round(n * .1)); if (wx + ws < x0 + w - 0) { box(wx, t + 2, wx + ws, t + 2 + ws, d); if (ws > 2) px(wx + 1, t + 3, !d); }
    ground(g);
  },
  hills() {                                                  // mountains with snow caps, sun or moon, water or trees
    const g = Math.round(n * rf(.66, .8)), r = n * rf(.1, .15), m = ri(2, 3), pk = [], right = chance(.5), at = right ? [.36, .74, .12] : [.64, .26, .88];
    for (let i = 0; i < m; i++) pk.push([n * (at[i] + rf(-.05, .05)), n * rf(.26, .36), g * (i ? rf(.36, .55) : rf(.72, .9))]);
    const sx = right ? n * .85 : n * .15, sy = r + (n > 12 ? .6 : 0); ell(sx, sy, r, r); if (chance(.35)) ell(sx + r * .6, sy - r * .3, r * .85, r * .85, 0);
    const out = chance(OUT[LV]), z = ri(2, 3);
    for (const q of pk) {
      const x = Math.floor(q[0]) + .5, w = q[1], h = q[2], t = g - h; lay(); poly([[x - w, g], [x, t], [x + w, g]]); stamp(out ? 0 : 1, { gap: !out });
      const e = erode(ly); if (!out) for (let y = 0; y < t + h * .34; y++) for (let c = 0; c < n; c++) if (e[y * n + c] && y < t + h * .26 + (Math.abs(c - Math.floor(x)) % z === 0 ? h * .1 : 0)) cv[y * n + c] = 0;
      if (out && n > 14) { const y = Math.round(t + h * .36); for (let c = 0; c < n; c++) if (e[y * n + c]) cv[(y + ((c >> 1) & 1)) * n + c] = 1; if (chance(.6)) for (let y2 = y + 3; y2 < g - 1; y2 += 3) for (let c = 0; c < n; c++) if (e[y2 * n + c] && (c + y2) % 5 < 3) cv[y2 * n + c] = 1; }
    }
    const k = ri(0, 3); box(0, g, n, n, 0);
    if (k === 0) { box(0, g, n, g + 1); for (let y = g + 2; y < n; y += 2) for (let x = 0; x < n; x++) if ((x + y * 2) % 7 < 5) px(x, y); }
    if (k === 1) for (let y = g; y < n; y++) for (let x = 0; x < n; x++) setc(x, y, y === g || ((x + ((y - g) >> 1) * 2) % 4 < 2) ? 1 : 0);
    if (k === 2) { box(0, g, n, n, 1); if (n > 10) for (let x = ri(1, 3); x < n - 2; x += ri(4, 6)) poly([[x - 1.4, n - 1], [x + .5, g + 1], [x + 2.4, n - 1]], 0); }
    if (k === 3) { box(0, g, n, g + 1); box(0, n - 1, n, n); for (let x = 1; x < n - 1; x += 3) box(x, g + 2, x + 2, n - 2); }
  },
  rosette() {                                                // round or square ornament with four mirror axes
    const c = n / 2, R = c, k = ri(4, n > 18 ? 6 : 5); let r = R, v = 1, last = -1;
    for (let i = 0; i < k && r > 1.2; i++) {
      let s = ri(0, 5); if (s === last) s = (s + 1) % 6; last = s;
      if (i === 0 && s > 3) s = 0;
      if (s === 0) ell(c, c, r, r, v);
      if (s === 1) poly([[c, c - r], [c + r, c], [c, c + r], [c - r, c]], v);
      if (s === 2) box(c - r * .74, c - r * .74, c + r * .74, c + r * .74, v);
      if (s === 3) for (const a of [0, 45, 90, 135, 180, 225, 270, 315]) ell(c + r * .66 * cosDeg(a), c + r * .66 * sinDeg(a), r * .3, r * .3, v);
      if (s === 4) { const w = Math.max(.5, r * .2); box(c - w, c - r, c + w, c + r, v); box(c - r, c - w, c + r, c + w, v); }
      if (s === 5) for (const a of [45, 135, 225, 315]) ell(c + r * .6 * cosDeg(a), c + r * .6 * sinDeg(a), r * .3, r * .3, v);
      v = 1 - v; r *= rf(.62, .84); if (r < 3) r -= .6;
    }
    quad();
  },
  tile() {                                                   // knitted or woven ornament: frame, lattice, motif
    const a = ri(3, 5), b = ri(0, 3), c = n / 2, k = ri(0, 4), f = PAT[pick([4, 8, 9, 10, 5, 7])](ri(0, 3), ri(0, 3));
    const d = (x, y) => [ax(x), Math.abs(2 * y + 1 - n) >> 1];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const q = d(x, y), i = q[0], j = q[1], s = i + j, m = Math.max(i, j), e = Math.abs(i - j); let v;
      if (k === 0) v = (s + b) % (a + 1) < a - 1 - (a > 3);
      if (k === 1) v = (m + b) % 3 === 0 || (e <= 1 && m % 3 !== 1);
      if (k === 2) v = (s + b) % 6 < 2 || (e + b) % 6 < 1;
      if (k === 3) v = m % 4 < 2 ? s % 4 < 3 : e % 4 < 2;
      if (k === 4) v = (i % a < a - 2) !== (j % a < a - 2);
      cv[y * n + x] = v ? 1 : 0;
    }
    T = cv; const r = n * rf(.2, .34);
    if (chance(.8)) { lay(); if (chance(.5)) poly([[c, c - r], [c + r, c], [c, c + r], [c - r, c]]); else ell(c, c, r * .9, r * .9); stamp(chance(.5) ? 1 : 0, { gap: 1 }); ell(c, c, r * .35, r * .35, cv[(n >> 1) * n + (n >> 1)] ? 0 : 1); }
    if (chance(.75)) { const w = 1; for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) { const v = j < w ? 1 : 0; cv[j * n + i] = v; cv[(n - 1 - j) * n + i] = v; cv[i * n + j] = v; cv[i * n + n - 1 - j] = v; } for (let j = 0; j < 1; j++) for (let i = 0; i < n; i++) cv[i] = cv[(n - 1) * n + i] = cv[i * n] = cv[i * n + n - 1] = 1; }
    quad();
  },
  flower() {
    const c = n / 2, r = n * rf(.24, .3), y = r + .3, g = n;
    box(c - (n > 14 ? 1 : .5), y, c + (n > 14 ? 1 : .5), g);
    const lv = ri(1, n > 14 ? 2 : 1); lay();
    for (let i = 0; i < lv; i++) { const b = g - 1 - i * n * .16; blob([[c, b], [n * .3, b - n * .02], [n * rf(.05, .16), b - n * rf(.12, .2)], [n * .33, b - n * .13]]); }
    mir(ly); stamp(chance(.6) ? 1 : 0);
    box(c - (n > 14 ? 1 : .5), y, c + (n > 14 ? 1 : .5), g);
    rosette(c, y, r); if (chance(.4)) box(n * .1, n - 1, n * .9, n, 1);
    mir(cv);
  },
  fish() {
    const w = n > 14, cy = n * rf(.44, .52), b = n * rf(.66, .74), h = n * rf(.24, .32), f = fillStyle(), d = f === 1 ? 0 : 1;
    lay(); poly([[b - n * .1, cy], [n, cy - h * rf(.9, 1.25)], [n * rf(.86, .92), cy], [n, cy + h * rf(.9, 1.25)]]); stamp(f === 1 || chance(.5) ? 1 : 0);
    lay(); poly([[n * .28, cy - h * .8], [n * rf(.4, .5), cy - h * rf(1.3, 1.7)], [n * .62, cy - h * .5]]); poly([[n * .36, cy + h * .8], [n * rf(.5, .6), cy + h * rf(1.25, 1.6)], [n * .58, cy + h * .4]]); stamp(1);
    lay(); blob([[0, cy], [n * .16, cy - h * .8], [n * .38, cy - h], [b, cy - n * .06], [b, cy + n * .06], [n * .38, cy + h], [n * .16, cy + h * .8]]); stamp(f, { m: 1 });
    const ex = Math.round(n * .15), ey = Math.round(cy - h * .3); box(ex, ey, ex + (n > 18 ? 2 : 1), ey + (n > 18 ? 2 : 1), d);
    if (w) { const g = Math.round(n * .27); if (f === 1 || f === 0) box(g, cy - h * .6, g + 1, cy + h * .6, d); if (f === 1) for (let i = 0, m = ri(1, 3); i < m; i++) { const x = g + 3 + i * 2, q = h * (.5 - i * .12); if (chance(.75)) box(x, cy - q, x + 1, cy + q, 0); } }
    const t = ri(0, 2); if (w && t === 0) wave(n - 2);
    if (w && t === 1) for (const x of [ri(2, 5), ri(n - 7, n - 4)]) { box(x, n * .8, x + 1, n - 1); box(x + 2, n * .86, x + 3, n - 1); } if (w && t) box(0, n - 1, n, n);
    if (w && t === 2) { for (let i = 0; i < 2; i++) box(i, i * 4, i + 2, i * 4 + 2); }
    if (chance(.5)) for (let y = 0; y < n; y++) cv.subarray(y * n, y * n + n).reverse();
  },
  tree() {
    const c = n / 2, k = chance(.6), w = Math.max(n & 1 ? .5 : 1, n * rf(.05, .09)), g = n - ri(1, 2);
    box(c - w, n * .6, c + w, g + 1);
    lay();
    if (k) { const m = ri(2, 4), b = n * rf(.78, .86); let y = 0; for (let i = 0; i < m; i++) { const y1 = b * (i + 1) / m, x = n * (.2 + .28 * (i + 1) / m); poly([[c, y - .5], [c - x, y1], [c + x, y1]]); y = y1 - b / m * .45; } }
    else { const r = n * rf(.2, .26); for (const q of [[0, .25], [-.2, .36], [-.13, .5], [0, .45]]) ell(c + q[0] * n, q[1] * n, r, r * .92); }
    mir(ly); const f = fillStyle(); stamp(f, { m: 0 });
    if (f === 1 && n > 10) for (let y = 3; y < n * .8; y += ri(2, 3)) { const x = ri(1, Math.max(1, Math.round(n * .3 * y / n))); const a = Math.round(c) - x - 1; if (cv[y * n + a - 1] && cv[(y + 1) * n + a] && cv[y * n + a + 1]) cv[y * n + a] = 0; }
    mir(cv); if (k && chance(.5) && n > 14) { box(c - 1.4, 0, c + 1.4, 1); }
    ground(g);
  },
  robot() {
    const c = Math.round(n / 2), h0 = Math.round(n * rf(.1, .18)), hw = Math.round(n * rf(.24, .34)), hh = Math.round(n * rf(.26, .34)), bw = Math.round(n * rf(.22, .34)), bt = h0 + hh + 1, bb = Math.round(n * rf(.78, .84)), f = fillStyle();
    box(c - 1, 0, c, h0); if (chance(.5) && h0 > 1) box(c - 2, 0, c, 1);
    lay(); box(c - hw, h0, c, h0 + hh); mir(ly); stamp(f === 1 ? 1 : 0); box(c - 2, h0 + hh, c, bt);
    lay(); box(c - bw, bt, c, bb); mir(ly); stamp(f, { m: ri(0, 1) });
    const x = Math.max(0, c - bw - Math.round(n * .16)), aw = n > 14 ? 2 : 1, l = Math.round(n * rf(.2, .36)); box(x, bt + 1, c - bw, bt + 1 + (n > 18 ? 2 : 1)); box(x, bt + 1, x + aw, bt + l); if (chance(.5)) box(Math.max(0, x - 1), bt + l, x + aw + 1, bt + l + 2);
    box(c - bw + 1, bb, c - (n > 14 ? 2 : 1), n); if (chance(.6)) box(c - bw, n - Math.max(1, n * .06), c - 1, n);
    if (chance(.5) && c - hw > 1) box(c - hw - 1, h0 + 2, c - hw, h0 + hh - 2);
    eyes(c, h0 + Math.round(hh * .38), hw * .5, n * rf(.055, .1));
    const m = h0 + hh - 3, d = f === 1 ? 0 : 1; if (n > 12) { box(c - hw * .5, m, c, m + 1, d); if (chance(.5)) for (let q = c - 1; q > c - hw * .5; q -= 2) px(q, m, !d); }
    if (f === 1 && n > 12) { const y = bt + 2, k = ri(0, 2); if (k === 0) box(c - bw * .5, y, c, y + Math.max(2, n * .14), 0); if (k === 1) for (let i = 0; i < 3 && y + 2 * i < bb - 1; i++) box(c - bw * .5, y + 2 * i, c, y + 2 * i + 1, 0); if (k === 2) ell(c, (bt + bb) / 2, bw * .5, (bb - bt) * .3, 0), ell(c, (bt + bb) / 2, bw * .22, (bb - bt) * .14, 1); }
    mir(cv);
  },
  ship() {
    const g = Math.round(n * rf(.82, .9)), h = Math.round(n * rf(.12, .2)), ms = n > 13 ? ri(1, n > 18 ? 3 : 2) : 1, y0 = g - h, f = fillStyle(), hf = ri(0, 2), raked = chance(.5);
    lay(); if (raked) blob([[n * .02, y0 - n * .08], [n * .2, y0], [n * .8, y0], [n * .98, y0 - n * .05], [n * .86, g], [n * .5, g + .8], [n * .2, g]]); else poly([[n * rf(.02, .1), y0], [n * rf(.9, .98), y0], [n * .84, g + .6], [n * .16, g + .6]]);
    stamp(hf === 1 && n > 14 ? 0 : 1); if (n > 12 && hf !== 1) for (let x = Math.round(n * .24), s = ri(2, 4); x < n * .78; x += s) px(x, g - Math.round(h / 2), 0);
    const kind = ri(0, 2);
    for (let i = 0; i < ms; i++) {
      const x = Math.round(n * (ms === 1 ? rf(.4, .55) : ms === 2 ? .29 + i * .4 : .2 + i * .29)), w = n * (ms === 1 ? .4 : ms === 2 ? .19 : .13), k = ms === 1 ? kind : kind && 1, t = Math.round(n * (ms === 3 && i !== 1 ? rf(.14, .24) : rf(.02, .12)));
      box(x, t, x + 1, y0);
      if (k === 0) { const s = n > 14 ? ri(1, 3) : 1, H = (y0 - t - 2) / s; for (let j = 0; j < s; j++) { const y = t + 1 + j * H, q = w * (.7 + .3 * (j + 1) / s); lay(); if (chance(.5)) box(x - q, y, x + 1 + q, y + H - 1); else blob([[x + .5 - q, y], [x + .5 + q, y], [x + .5 + q * 1.1, y + H * .5], [x + .5 + q, y + H - 1.2], [x + .5 - q, y + H - 1.2], [x + .5 - q * .8, y + H * .5]]); stamp(f); } }
      else if (k === 1) { const r = ms > 1 ? w * 1.7 : w * 1.15; lay(); poly([[x + 1.4, t + 1], [x + 1.4 + r, y0 - 1.2], [x + 1.4, y0 - 1.2]]); stamp(f); if (ms === 1) { lay(); poly([[x - .4, t + n * .12], [x - .4 - w * .9, y0 - 1.2], [x - .4, y0 - 1.2]]); stamp(chance(.5) ? f : f === 1 ? 0 : 1); } }
      else { lay(); blob([[x + 1, t + 1], [x + w, n * .3], [x + w * 1.15, y0 - 3], [x + 1, y0 - 1.5]]); stamp(f); lay(); blob([[x, t + 2], [x - w * .8, n * .36], [x - w, y0 - 2], [x, y0 - 2]]); stamp(f === 1 ? 0 : 1); }
      if (chance(.5) || t > 3) box(x + 1, t, x + 1 + Math.max(2, n * .12), t + Math.max(1, n * .07));
    }
    T = cv; if (ms === 1 && kind === 1 && chance(.6)) ell(n * .13, n * .14, n * .1, n * .1);
    const z = ri(0, 2); for (let x = 0; x < n; x++) { if (z === 0) px(x, g + 1 + (((x >> 1) + 1) & 1)); if (z === 1 && x % 5 < 3) px(x, g + 1); if (z === 2 || g + 2 < n - 1) px(x, n - 1); }
    if (chance(.4)) for (let y = 0; y < n; y++) cv.subarray(y * n, y * n + n).reverse();
  },
  mushroom() {
    const c = n / 2, ch = n * rf(.46, .6), w = n * rf(.4, .48), s = n * rf(.12, .2), f = fillStyle();
    lay(); blob([[c, n * .3], [c - s, ch * .8], [c - s * rf(.7, 1), n * .8], [c - s * rf(1, 1.5), n - .5], [c, n]]); mir(ly); stamp(f === 1 ? 0 : 1);
    lay(); area(c - w, 0, c + w, ch, (x, y) => { const a = (x - c) / w, b = (y - ch) / ch; return a * a + b * b <= 1; }, 1); stamp(f);
    const d = f === 1 ? 0 : 1; if (n > 8 && typeof f !== 'function') { for (const q of [[0, .3], [.52, .55], [.24, .74], [.84, .84]]) if (chance(.8)) { const r = Math.max(.8, n * rf(.045, .08)); ell(c - q[0] * w, ch * q[1], r, r, d); } }
    if (chance(.5)) box(c - w * .9, ch - 1, c + 1, ch, 1);
    if (chance(.4) && n > 12) { box(0, n - 1, n, n); for (let x = 1; x < c - s * 1.6; x += 2) box(x, n - 1 - ri(1, 2), x + 1, n); }
    mir(cv);
  },
  balloon() {
    const c = n / 2, w = n * rf(.36, .46), h = n * rf(.62, .7), b = n * rf(.1, .15), f = ri(0, 3);
    lay(); blob([[c, 0], [c - w * .7, h * .1], [c - w, h * .42], [c - w * .62, h * .8], [c - b, h], [c, h]]); mir(ly);
    stamp(f === 0 ? PAT[2](0, 1) : f === 1 ? PAT[3](0, 0) : f === 2 ? pat() : 0, { m: ri(0, 1) });
    if (f === 3) { ell(c, h * .45, w * .5, h * .46, 1); ell(c, h * .45, w * .24, h * .4, 0); }
    line([[c - b, h], [c - b * .8, n * .86]], 1); box(c - b, n * .84, c + 1, n, 1); if (n > 13 && chance(.6)) box(c - b + 1, n * .84 + 1, c, n * .84 + 2, 0);
    mir(cv);
    if (n > 13) for (let i = 0; i < 2; i++) { const y = Math.round(n * rf(.6, .8)), x = i ? n - Math.round(n * .2) : 0, q = Math.round(n * rf(.12, .2)); if (chance(.6)) { box(x, y, x + q, y + 1); box(x + 1, y - 1, x + q - 1, y); } }
  },
  shield() {
    const c = n / 2, t = chance(.45) && n > 13 ? Math.round(n * .22) : 0, w = n * rf(.4, .48);
    lay(); blob([[c - w * .5, t + .2], [c - w, t - .2], [c - w, t + (n - t) * .4], [c - w * .62, t + (n - t) * .78], [c, n + .4], [c + 1, n * .5], [c, t + .5]]); box(c - w, t, c + 1, t + n * .1); mir(ly);
    const L = ly, h = n - t, k = ri(0, 4), a = chance(.5) ? pat() : null, m = Math.round(t + h * .42), z = ri(2, 4);
    const fl = (x, y) => { const p = ax(x); let v = k === 0 ? (x < c) !== (y < m) : k === 1 ? Math.abs(p - (m - y)) < z || Math.abs(p - (y - m)) < z : k === 2 ? (Math.abs(y - m) < z - 1 || p < z - 1) : k === 3 ? (p + y) % (2 * z) < z : y < m; return k === 0 && a ? (v ? a(x, y) : 0) : v; };
    stamp(fl, { w: 1, m: 1 }); mir(cv);
    if (k === 0) { T = cv; for (let y = 0; y < n; y++) for (let x = Math.ceil(c); x < n; x++) if (L[y * n + x]) { const i = y * n + x; const e = erode(erode(L)); if (e[i]) cv[i] = fl(x, y) ? 1 : 0; } }
    if (k === 4 && n > 12) { const y = t + h * .7; rosette(c, y, h * .16); mir(cv); }
    if (t) { T = cv; const q = Math.round(n * .26); box(c - q, t - 2, c + q, t - 1); for (let i = 0; i < 3; i++) { const x = c - q + i * q; poly([[x - n * .07 + (i === 0 ? 1 : 0), t - 1], [x + (i === 0 ? 1 : i === 2 ? -1 : 0), 0], [x + n * .07, t - 1]]); } mir(cv); }
  },
  snowflake() {
    const c = n / 2, w = n & 1 ? .5 : 1, R = c, d = ri(2, 4), e = [];
    box(c - w, 0, c + w, n); for (let i = 0; i < n; i++) if (Math.abs(i + .5 - c) < R * rf(.7, .7)) { px(i, i); if (n > 14 || w === 1) px(i + 1, i); }
    for (let r = ri(2, 3); r < R - 1; r += d) { const l = Math.min(r, ri(2, Math.max(2, Math.round(n * .2)))); if (e.length < 3) { e.push(r); for (let i = 0; i <= l; i++) px(c - w - i, c - r - i - .5 * (w === .5 ? 1 : 0)); } }
    if (chance(.8)) { const r = n * rf(.1, .3), q = ri(0, 2); if (q === 2) box(c - r * .8, c - r * .8, c + r * .8, c + r * .8); else if (q) poly([[c, c - r], [c + r, c], [c, c + r], [c - r, c]]); else ell(c, c, r, r); if (chance(.6)) ell(c, c, r * .5, r * .5, 0); }
    if (chance(.3)) { lay(); if (chance(.5)) ell(c, c, c, c); else poly([[c, -1], [n + 1, c], [c, n + 1], [-1, c]].concat([])); if (chance(.3)) box(0, 0, n, n); const q = ly, i2 = erode(q); T = cv; for (let i = 0; i < n * n; i++) if (q[i] && !i2[i]) cv[i] = 1; }
    quad();
  },
  vehicle() {
    const g = Math.round(n * rf(.84, .94)), r = Math.max(1.6, n * rf(.1, .14)), k = ri(0, 2), f = chance(.7) ? 1 : fillStyle(), t = Math.round(n * rf(.5, .58)), b = g - Math.round(r * .8), win = f === 1 ? 0 : 1;
    if (k === 0) { lay(); blob([[0, b], [n * .04, t], [n * .24, t - n * .02], [n * .36, t - n * .2], [n * .68, t - n * .2], [n * .82, t], [n * .98, t + n * .06], [n, b], [n * .5, b + .4]]); stamp(f); poly([[n * .3, t], [n * .39, t - n * .13], [n * .48, t - n * .13], [n * .48, t]], win); poly([[n * .55, t], [n * .55, t - n * .13], [n * .65, t - n * .13], [n * .74, t]], win); }
    if (k === 1) { const y = Math.round(n * rf(.2, .34)); lay(); box(0, y, n * .64, b); stamp(f, { m: 1 }); lay(); poly([[n * .7, y + n * .14], [n * .88, y + n * .14], [n, t], [n, b], [n * .7, b]]); stamp(1); box(n * .64, b - 2, n * .72, b); poly([[n * .76, t], [n * .76, y + n * .2], [n * .86, y + n * .2], [n * .93, t]], 0); if (f === 1 && n > 12) { const q = Math.round(n * .3), y1 = Math.round((y + b) / 2); lay(); ell(q, y1, n * .15, n * .13); const s = ly; T = cv; for (let i = 0; i < n * n; i++) if (s[i]) cv[i] = 0; ell(q, y1, n * .06, n * .05, 1); } }
    if (k === 2) { lay(); box(n * .06, t, n * .64, b); stamp(f); lay(); box(n * .62, n * .28, n * .96, b); stamp(1); box(n * .58, n * .24, n, n * .28 + 1); box(n * .7, n * .38, n * .88, t - 1, 0); const x = Math.round(n * .14); box(x, n * .3, x + Math.max(2, n * .12), t); box(x - 1, n * .28, x + Math.max(2, n * .12) + 1, n * .28 + 1); for (let i = 0; i < 3; i++) ell(x + n * (.02 + i * .12), n * (.17 - i * .05), n * (.06 + i * .012), n * .05); if (n > 12) for (let q = Math.round(n * .3); q < n * .6; q += 3) box(q, t + 1, q + 1, b - 1, win); }
    const ws = k === 0 ? [.23, .77] : k === 1 ? [.2, .48, .84] : [.2, .47, .79];
    for (const q of ws) { ell(n * q, g - r + .5, r + 1.1, r + 1.1, 0); lay(); ell(n * q, g - r + .5, r, r); stamp(n > 12 ? (chance(.5) ? 0 : 1) : 1); if (n > 12) ell(n * q, g - r + .5, r * .36, r * .36, cv[Math.round(g - r) * n + Math.floor(n * q)] ? 0 : 1); }
    if (g < n) box(0, g < n - 1 ? g + 1 : g, n, n); if (chance(.5) && k !== 2) { const x = n * rf(.1, .8); ell(x, n * .1, n * .12, n * .06); ell(x + n * .08, n * .08, n * .08, n * .07); }
    if (chance(.5)) for (let y = 0; y < n; y++) cv.subarray(y * n, y * n + n).reverse();
  },
  sprite() {                                                 // very small symmetric icons for the smallest grids
    const hw = (n + 1) >> 1, a = new Uint8Array(hw * n), at = (x, y) => y < 0 || y >= n || x < 0 ? 0 : x >= hw ? a[y * hw + (n - 1 - x)] : a[y * hw + x];
    for (let y = 0; y < n; y++) for (let x = 0; x < hw; x++) { const d = (hw - 1 - x) / hw + Math.abs(y - n * .5) / n; a[y * hw + x] = rnd() < 1.12 - d * .95 ? 1 : 0; }
    if (n > 6) { const b = a.slice(); for (let y = 0; y < n; y++) for (let x = 0; x < hw; x++) { let s = 0; for (let k = 0; k < 9; k++) s += at(x + k % 3 - 1, y + (k / 3 | 0) - 1); b[y * hw + x] = s >= 5 ? 1 : 0; } a.set(b); }
    for (let y = 0; y < n; y++) for (let x = 0; x < hw; x++) cv[y * n + x] = a[y * hw + x];
    mir(cv); if (n > 6 && chance(.7)) { const y = ri(2, n >> 1), x = ri(1, hw - 2); if (cv[y * n + x]) { cv[y * n + x] = 0; mir(cv); } }
    if (n > 6 && chance(.5)) { const y = ri(n >> 1, n - 3); if (cv[y * n + (n >> 1)]) { cv[y * n + (n >> 1)] = 0; cv[y * n + n - 1 - (n >> 1)] = 0; } }
  }
};
function rosette(cx, cy, r) {                                // flower head: petals around a centre
  const k = pick([4, 5, 6, 8]), o = chance(.5) ? 0 : 90, f = r > 3.4 && chance(OUT[LV]) ? 0 : 1, a = ri(0, 1);
  lay(); for (let i = 0; i < k; i++) { const t = o + 360 * i / k - (k === 5 ? 90 + o : 0); ell(cx + r * .62 * cosDeg(t), cy + r * .62 * sinDeg(t), r * (k > 6 ? .3 : .42), r * (k > 6 ? .3 : .42)); }
  ell(cx, cy, r * .5, r * .5); stamp(f);
  if (r > 2) { ell(cx, cy, r * .34, r * .34, f ? 0 : 1); if (a && r > 3.4) ell(cx, cy, r * .14, r * .14, f ? 1 : 0); }
}
const wave = y => { for (let x = 0; x < n; x++) { px(x, y + (((x >> 1) + 1) & 1)); } };
function ground(g) {
  T = cv; const k = ri(0, 2);
  box(0, g, n, g + 1); if (g + 1 >= n) return;
  if (k === 0) box(0, g + 1, n, n); if (k === 1) for (let y = g + 1; y < n; y++) for (let x = 0; x < n; x++) setc(x, y, (x + 2 * (y & 1)) % 4 < 2 ? 1 : 0);
  if (k === 2) box(0, n - 1, n, n);
}
function quad() {                                            // copies the top left quarter to the other three
  mir(cv); for (let y = 0; y < n >> 1; y++) cv.copyWithin((n - 1 - y) * n, y * n, y * n + n);
}
const SYM = { creature: 1, beetle: 1, butterfly: 1, vase: 1, rosette: 2, tile: 2, flower: 1, mushroom: 1, robot: 1, snowflake: 2, shield: 0, castle: 0, sprite: 1 };
function drawOnly(name, size, level, seed) {
  if (seed !== undefined) S = seed | 0;
  n = size; u = n / 20; LV = level; cv = new Uint8Array(n * n); T = cv; FAM[name](); return cv;
}

/* ---------- from picture to puzzle ---------- */
const FL = 'creature beetle butterfly vase castle house hills rosette flower fish tree robot ship mushroom balloon shield snowflake vehicle tile'.split(' ');
const HEAVY = FL.filter(f => !/^(house|hills|shield)$/.test(f));     // these three almost never reach insane without ugly edits
const LEV = {
  //        sizes             lookaheads      d range      edits tried per drawing, most cells changed (share)
  easy:   { s: [5, 5, 8, 10, 10, 10], a: 0, b: 0, lo: 0, hi: EASY_D, it: 40, mv: .02 },
  medium: { s: [10, 15, 15, 15], a: 0, b: 0, lo: 82, hi: 206, it: 80, mv: .015 },
  hard:   { s: [15, 20, 20, 20], a: 0, b: 0, lo: 229, hi: 827, it: 160, mv: .015 },
  expert: { s: [20], a: 2, b: 6, lo: 240, hi: 1250, it: 160, mv: .02 },
  insane: { s: [25], a: 12, b: 45, lo: 1250, hi: 1e9, it: 40, mv: .02 }
};
const masks = g => { const o = new Int32Array(n); for (let y = 0; y < n; y++) { let m = 0; for (let x = 0; x < n; x++) m |= g[y * n + x] << x; o[y] = m; } return o; };
// Single cells that touch nothing of their own kind look like noise.
const specks = g => {
  let s = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x, v = g[i];
    if (!((y && g[i - n] === v) || (y < n - 1 && g[i + n] === v) || (x && g[i - 1] === v) || (x < n - 1 && g[i + 1] === v))) s++;
  }
  return s;
};
// Empty border bands of at most 2 lines and 35-65 % filled, else null. Floating shapes are centred first.
function frame(g) {
  let y0 = n, y1 = -1, x0 = n, x1 = -1, s = 0;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (g[y * n + x]) { s++; if (y < y0) y0 = y; if (y > y1) y1 = y; if (x < x0) x0 = x; if (x > x1) x1 = x; }
  if (s < n * n * .35 || s > n * n * .65) return null;
  if (n - 1 - y1 > 0 && Math.abs(y0 - (n - 1 - y1)) > 1) { const d = ((n - 1 - y1 - y0) >> 1), o = new Uint8Array(n * n); for (let y = y0; y <= y1; y++) o.set(g.subarray(y * n, y * n + n), (y + d) * n); g = o; y0 += d; y1 += d; }
  if (n > 14) {                                              // no big blank or full square: dull to look at and to solve
    const q = new Uint8Array(n * n), m = n * .44;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const i = y * n + x; q[i] = x && y && g[i] === g[i - 1] && g[i] === g[i - n] && g[i] === g[i - n - 1] ? 1 + Math.min(q[i - 1], q[i - n], q[i - n - 1]) : 1; if (q[i] > m) return null; }
  }
  return y0 > 2 || n - 1 - y1 > 2 || x0 > 2 || n - 1 - x1 > 2 ? null : g;
}
let stopAt = 0;
const late = () => Date.now() > stopAt;
/* Distance from the level: 0 = right level. Under 40 = solvable by the level's logic but too light or too heavy. */
function distance(g, L) {
  const R = solve(makeP(masks(g), n, n), false, L.b ? L.b + 1 : 0, STEPS);
  let c;
  if (!R.ok) c = R.look > L.b && L.b ? 25 : 40 + 60 * R.left / (n * n);
  else if (R.look < L.a) c = 5 + 20 * (L.a - R.look) / L.a + (R.look ? 0 : Math.max(0, 10 - R.rounds * .25));
  else if (!L.a) c = R.eff < L.lo ? 1 + 20 * (L.lo - R.eff) / L.lo : R.eff > L.hi ? 1 + 20 * (R.eff - L.hi) / L.hi : 0;
  else c = 0;
  return { c, R };
}
// Changes a few cells on the edges of the shapes until the level fits. Symmetric pictures stay symmetric.
function tune(g, L, sym) {
  const cap = Math.max(1, Math.floor(n * n * L.mv)), sp0 = specks(g);
  let cur = distance(g, L), best = 0;
  const flip = new Map();
  const total = d => d.c;
  let e = total(cur);
  for (let it = 0; it < L.it && cur.c > 0; it++) {
    if (late()) return null;
    if (it === (L.it >> 2) && cur.c > 60) return null;       // hopeless drawing, take the next one
    const c = [], hot = cur.R.ok || cur.R.bad ? null : cur.R;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if ((sym && 2 * x >= n) || (sym > 1 && 2 * y >= n)) continue;
      const i = y * n + x, v = g[i];
      if (!((y && g[i - n] !== v) || (y < n - 1 && g[i + n] !== v) || (x && g[i - 1] !== v) || (x < n - 1 && g[i + 1] !== v))) continue;
      const w = flip.has(i) ? 2 : hot && !((hot.F[y] | hot.E[y]) >>> x & 1) ? 4 : 1;
      for (let k = 0; k < w; k++) c.push(i);
    }
    const h = g.slice(), ch = [];
    for (let k = chance(.3) ? 2 : 1; k; k--) {
      const i = pick(c); if (ch.includes(i)) continue; ch.push(i);
      const y = i / n | 0, x = i % n, v = 1 - g[i];
      h[i] = v; if (sym) h[y * n + n - 1 - x] = v;
      if (sym > 1) { h[(n - 1 - y) * n + x] = v; h[(n - 1 - y) * n + n - 1 - x] = v; }
    }
    let f = flip.size; for (const i of ch) f += flip.has(i) ? -1 : 1;
    if (f * (sym > 1 ? 4 : sym ? 2 : 1) > cap || specks(h) > sp0) continue;
    const q = distance(h, L), eq = total(q) + f * .3;
    if (eq <= e + rnd() * 3 * (1 - it / L.it)) { g = h; cur = q; e = eq; for (const i of ch) if (flip.has(i)) flip.delete(i); else flip.set(i, 1); }
  }
  return cur.c > 0 ? null : g;
}
/* The first family comes from seed >>> 2: workers racing with seeds 4k, 4k+1, 4k+2, 4k+3 draw the same kind of picture,
 * so the quick families do not win every race. */
function gen(level, seed, maxMs, family) {
  const L = LEV[level], t0 = Date.now();
  if (!L) throw new Error('unknown level ' + level);
  stopAt = t0 + (maxMs || 8000);
  S = Math.imul(seed >>> 2, 2654435761) ^ 0x5bd1e995; for (let k = 0; k < 4; k++) rnd();
  const fl = level === 'insane' ? HEAVY : FL;
  let next = family || pick(fl);
  S = (Math.imul((seed >>> 0) ^ 0x9E3779B9, 2654435761) + Object.keys(LEV).indexOf(level) * 7919) | 0;
  for (let k = 0; k < 4; k++) rnd();
  let tries = 0;
  while (!late()) {
    const size = pick(L.s), fam = size < 7 ? 'sprite' : size < 11 && chance(.15) ? 'sprite' : next || pick(fl);
    if (!family) next = '';
    for (let a = 0; a < 40 && !late(); a++) {                // stay with the family, or the easy ones would take over
      const d = frame(drawOnly(fam, size, level));
      if (!d) continue;
      tries++;
      const g = tune(d, L, SYM[fam] || 0);
      if (!g) { if (tries % 12 === 0) break; continue; }
      const z = gradeMask(masks(g), n, n);
      if (z.level !== level || (L.a && (z.d < L.lo || z.d > L.hi))) continue;
      const p = []; for (let y = 0; y < n; y++) p.push(Array.from(g.subarray(y * n, y * n + n)).join(''));
      return { ok: true, puzzle: { p, k: z.k, d: z.d }, ms: Date.now() - t0, tries, fam };
    }
  }
  return { ok: false, ms: Date.now() - t0, tries };
}
/* ---------- interface ---------- */
self.PuzzleGenNonogram = { gen, grade, _draw: drawOnly, _families: () => FAM };
const isWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
if (isWorker) self.onmessage = e => {
  const m = e.data || {};
  try {
    if (m.cmd === 'grade') self.postMessage(Object.assign({ id: m.id, ok: true }, grade(m.puzzle)));
    else if (m.cmd === 'gen') self.postMessage(Object.assign({ id: m.id }, gen(m.level, m.seed, m.maxMs)));
  } catch (err) { self.postMessage({ id: m.id, ok: false, ms: 0, tries: 0, error: String(err && err.message || err) }); }
};
})();
