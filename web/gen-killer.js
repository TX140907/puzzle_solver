/* Killer Sudoku generator. Runs as a classic Worker, or as a plain script (self.PuzzleGenKiller = {gen, grade}).
 *   in : {id, cmd:"gen", level, seed, maxMs}   out: {id, ok:true, puzzle:{g,c,s,k,d}, ms, tries} or {id, ok:false, ms, tries}
 *   in : {id, cmd:"grade", puzzle}             out: {id, ok:true, tier, level, k, d, unique, ...}
 * Same rules as training/puzzle_gen/killer_gen.cpp. The hardest technique a puzzle REQUIRES decides its level:
 *   tier 1  singles, cage combinations                                                        -> easy (with givens)
 *   tier 2  Rule of 45 on one row, column or box: 1-3 innies or outies                        -> medium
 *   tier 3  locked candidates, mandatory digit of a cage, pairs, Rule of 45 on 2-3 lines      -> hard
 *   tier 35 Rule of 45 with one cell on two boxes or four lines: buffer, belongs to no level
 *   tier 4  cage splitting, triples, other virtual cages, X-Wing, Skyscraper, XY-Wing, Swordfish -> expert
 * The Rule of 45 works on the current grid: filled cells are known, a cage whose open cells all lie in the region is inside.
 * A puzzle is returned only after three proofs: the step-by-step grade, a separate solution counter, and a run limited to
 * what the site's hint engine knows (it keeps the printed cages for the Rule of 45, which is weaker). */
(function (root) {
'use strict';

// ------------------------------------------------------------------ tables
const POP = new Uint8Array(512), LOW = new Uint8Array(512), HIGH = new Uint8Array(512);
for (let m = 1; m < 512; m++) { POP[m] = POP[m >> 1] + (m & 1); LOW[m] = m & 1 ? 1 : LOW[m >> 1] + 1; HIGH[m] = HIGH[m >> 1] + 1; }
const UNIT = new Uint8Array(243);                        // 27 houses x 9 cells: rows, columns, boxes
for (let i = 0; i < 9; i++) for (let j = 0; j < 9; j++) {
    UNIT[i * 9 + j] = i * 9 + j;
    UNIT[(9 + i) * 9 + j] = j * 9 + i;
    UNIT[(18 + i) * 9 + j] = (((i / 3 | 0) * 3 + (j / 3 | 0)) * 9 + i % 3 * 3 + j % 3);
}
const UBITS = new Int32Array(81);                        // houses of a cell as a 27-bit set
for (let u = 0; u < 27; u++) for (let j = 0; j < 9; j++) UBITS[UNIT[u * 9 + j]] |= 1 << u;
const SEES = new Uint8Array(6561), PEERS = new Uint8Array(1620);
for (let x = 0; x < 81; x++) for (let y = 0, n = 0; y < 81; y++) if (x !== y && UBITS[x] & UBITS[y]) { SEES[x * 81 + y] = 1; PEERS[x * 20 + n++] = y; }
const NEAR = [];                                         // orthogonal neighbours
for (let x = 0; x < 81; x++) NEAR.push([x - 9, x + 9, x % 9 ? x - 1 : -1, x % 9 < 8 ? x + 1 : 81].filter(y => y >= 0 && y < 81));

// Regions of the Rule of 45. type 0 one house, 1 two or three lines, 2 neighbouring boxes or four lines, 3 boxes with a gap
const REG = [];
for (let u = 0; u < 27; u++) REG.push({ k: 1, type: 0, units: [u], name: '' });
for (let k = 2; k <= 4; k++) for (const base of [0, 9]) for (let s = 0; s + k <= 9; s++) {
    const units = []; for (let i = 0; i < k; i++) units.push(base + s + i);
    REG.push({ k, type: k < 4 ? 1 : 2, units, name: k + (base ? ' columns' : ' rows') });
}
for (const [a, b] of [[0, 1], [1, 2], [3, 4], [4, 5], [6, 7], [7, 8], [0, 3], [3, 6], [1, 4], [4, 7], [2, 5], [5, 8]]) REG.push({ k: 2, type: 2, units: [18 + a, 18 + b], name: '2 boxes' });
for (const [a, b] of [[0, 2], [3, 5], [6, 8], [0, 6], [1, 7], [2, 8]]) REG.push({ k: 2, type: 3, units: [18 + a, 18 + b], name: '2 boxes' });
const NR = REG.length, RTYPE = new Uint8Array(NR), RSUM = new Uint8Array(NR), REGSOF = [];
for (let x = 0; x < 81; x++) REGSOF.push([]);
REG.forEach((r, i) => { RTYPE[i] = r.type; RSUM[i] = 45 * r.k; for (const u of r.units) for (let j = 0; j < 9; j++) REGSOF[UNIT[u * 9 + j]].push(i); });

const REGHAS = new Uint8Array(NR * 81); REGSOF.forEach((R, x) => { for (const r of R) REGHAS[r * 81 + x] = 1; });
const SETS = [];                                         // SETS[n * 46 + sum] = digit sets of n digits with that sum
for (let i = 0; i < 460; i++) SETS.push([]);
for (let m = 1; m < 512; m++) { let s = 0; for (let d = 0; d < 9; d++) if (m >> d & 1) s += d + 1; SETS[POP[m] * 46 + s].push(m); }

// ------------------------------------------------------------------ technique classes, cheapest first
const SINGLE = 0, COMBO = 1, R1 = 2, V1_2 = 3, V1_3 = 4, LOCKED = 5, MAND = 6, NPAIR = 7, HPAIR = 8, R2 = 9, R3 = 10, V23 = 11, RWIDE = 12,
    SPLIT = 13, NTRI = 14, HTRI = 15, VADV = 16, VMAND = 17, XWING = 18, SKY = 19, XYW = 20, SWORD = 21, NCLS = 22;
const TIER = [1, 1, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 35, 4, 4, 4, 4, 4, 4, 4, 4, 4];
const WEIGHT = [1, 2, 2.5, 2.8, 2.9, 3, 3.2, 3.4, 3.6, 4, 4.3, 4.6, 4.8, 5.5, 5.6, 6, 6, 6.3, 6.6, 6.8, 7, 7.5];
const NAME = ['Singles', 'Cage Combinations', 'Rule of 45', 'Rule of 45 (2 cells)', 'Rule of 45 (3 cells)', 'Locked Candidates', 'Mandatory Digit in Cage',
    'Naked Pair', 'Hidden Pair', 'Rule of 45 (%)', 'Rule of 45 (%)', 'Rule of 45 (%, 2 cells)', 'Rule of 45 (%)', 'Cage Splitting', 'Naked Triple', 'Hidden Triple',
    'Virtual Cage', 'Virtual Cage Mandatory Digit', 'X-Wing', 'Skyscraper', 'XY-Wing', 'Swordfish'];

// ------------------------------------------------------------------ layout: cages as arrays, one global instance
const cageOf = new Uint8Array(81), slot = new Uint8Array(81);                 // cage of a cell, place of the cell in its cage
const cLen = new Uint8Array(81), cSum = new Uint8Array(81), cCell = new Uint8Array(405);
const inBits = new Uint8Array(NR * 81), regCages = new Uint8Array(NR * 81), regN = new Uint8Array(NR);
let nc = 0;
// own = any cage numbering. Cages are renumbered by their first cell, cells inside a cage ascend.
const renum = new Int16Array(256);
function setLayout(own, s) {
    renum.fill(-1); nc = 0;
    for (let x = 0; x < 81; x++) {
        let k = renum[own[x]]; if (k < 0) { k = renum[own[x]] = nc++; cLen[k] = 0; cSum[k] = 0; }
        cageOf[x] = k; slot[x] = cLen[k]; cCell[k * 5 + cLen[k]++] = x; cSum[k] += s[x];
    }
    inBits.fill(0);                                                          // which cells of cage k lie in region r
    for (let x = 0; x < 81; x++) { const k = cageOf[x], b = 1 << slot[x], R = REGSOF[x]; for (let i = 0; i < R.length; i++) inBits[R[i] * 81 + k] |= b; }
    for (let r = 0; r < NR; r++) { let n = 0; for (let k = 0; k < nc; k++) if (inBits[r * 81 + k]) regCages[r * 81 + n++] = k; regN[r] = n; }
}

// ------------------------------------------------------------------ solver state
const c = new Uint16Array(81), val = new Uint8Array(81);                     // candidates; digit once filled
const openBits = new Uint8Array(81), rem = new Int16Array(81);               // per cage: open cells, remaining sum
let nFilled = 0, bad = false, progress = false, ver = 0;                      // ver changes with every candidate change
let staticRegions = false;                                                   // true: Rule of 45 as in the site's hint engine
// collecting (grade): scan() lists moves instead of playing them; first = the first one, kinds = different ones
let collect = false, first = null; const kinds = new Set();

function reset(givens) {
    c.fill(511); val.fill(0); nFilled = 0; bad = false; ver++;
    for (let k = 0; k < nc; k++) { openBits[k] = (1 << cLen[k]) - 1; rem[k] = cSum[k]; keyA[k] = -1; }
    if (givens) for (let x = 0; x < 81; x++) if (givens[x]) place(x, givens[x]);
}
function place(x, d) {
    if (val[x]) return;
    const b = 1 << d - 1, k = cageOf[x]; if (!(c[x] & b)) { bad = true; return; }
    c[x] = b; val[x] = d; nFilled++; ver++; openBits[k] &= ~(1 << slot[x]); rem[k] -= d;
    for (let i = x * 20, e = i + 20; i < e; i++) { const y = PEERS[i]; if (c[y] & b) { if (val[y] || !(c[y] &= ~b)) bad = true; } }
    for (let i = k * 5, e = i + cLen[k]; i < e; i++) { const y = cCell[i]; if (y !== x && c[y] & b) { if (val[y] || !(c[y] &= ~b)) bad = true; } }
}
// a move = one fill, or a list of removals gathered with cut() and closed with done()
const cur = []; let curTag = 0;
function fill(x, d, tag) {
    progress = true;
    if (!collect) { place(x, d); return; }
    if (!first) first = { fill: x, digit: d, out: null, tag };
    kinds.add(-1 - x);
}
function cut(x, m) {
    if (val[x] || !(m &= c[x])) return;
    if (collect) cur.push(x << 9 | m);
    else { progress = true; ver++; if (!(c[x] &= ~m)) bad = true; }
}
function done() {
    if (!collect || !cur.length) return;
    progress = true;
    if (!first) first = { fill: -1, digit: 0, out: cur.slice(), tag: curTag };
    kinds.add(cur.length === 1 ? cur[0] : cur.join()); cur.length = 0;
}

// ------------------------------------------------------------------ cage combinations, exact and cached per cage
const keyA = new Int32Array(81), keyB = new Int32Array(81), sup = new Uint16Array(405), mand = new Uint16Array(81), listN = new Uint8Array(81), list = new Uint8Array(405);
const tm = new Uint16Array(5), ts = new Uint16Array(5), pick = new Uint16Array(5);
let supMand = 0;
// digits of set `set` on cells tm[0..n-1]: adds every pair (cell, digit) that a full assignment uses to ts
function match(i, n, left) {
    if (i === n) { for (let j = 0; j < n; j++) ts[j] |= pick[j]; return true; }
    let ok = false;
    for (let m = tm[i] & left; m; m &= m - 1) { const b = m & -m; pick[i] = b; if (match(i + 1, n, left & ~b)) ok = true; }
    return ok;
}
// different digits on n cells with masks tm and a fixed total -> ts, supMand; false when impossible
function combos(n, total) {
    ts[0] = ts[1] = ts[2] = ts[3] = ts[4] = 0; supMand = 511;
    if (total < 1 || total > 45) return false;
    let uni = 0; for (let i = 0; i < n; i++) uni |= tm[i];
    const S = SETS[n * 46 + total]; let any = false;
    for (let q = 0; q < S.length; q++) {
        const set = S[q]; if (set & ~uni) continue;
        if (n === 2) {                                       // two cells: the two orders
            const a = set & -set, b = set & ~a, p = tm[0], w = tm[1]; let hit = false;
            if (p & a && w & b) { ts[0] |= a; ts[1] |= b; hit = true; }
            if (p & b && w & a) { ts[0] |= b; ts[1] |= a; hit = true; }
            if (hit) { any = true; supMand &= set; } continue;
        }
        let full = true, zero = false, fresh = !any || (supMand & ~set) !== 0;
        for (let i = 0; i < n; i++) { const m = tm[i] & set; if (!m) { zero = true; break; } if (m !== set) full = false; if (m & ~ts[i]) fresh = true; }
        if (zero || !fresh) continue;                        // !fresh: this set cannot add anything
        if (full) { for (let i = 0; i < n; i++) ts[i] |= set; } else if (!match(0, n, set)) continue;
        any = true; supMand &= set;
    }
    return any;
}
function analyse(k) {                                      // -> list/listN = open cells, sup, mand
    const o = k * 5, n = cLen[k]; let a = openBits[k], b = 0;
    for (let i = 0; i < n; i++) if (i < 2) a |= c[cCell[o + i]] << 5 + 9 * i; else b |= c[cCell[o + i]] << 9 * (i - 2);
    if (keyA[k] === a && keyB[k] === b) return;
    keyA[k] = a; keyB[k] = b;
    let e = 0; for (let i = 0; i < n; i++) if (openBits[k] >> i & 1) { list[o + e] = cCell[o + i]; tm[e++] = c[cCell[o + i]]; }
    listN[k] = e; if (e < 2) return;
    if (!combos(e, rem[k])) { bad = true; return; }
    for (let i = 0; i < e; i++) sup[o + i] = ts[i];
    mand[k] = supMand;
}

// ------------------------------------------------------------------ Rule of 45: groups of open innies / outies with a known sum
let gN = 0, gAt = -1; const gReg = new Uint8Array(200), gCnt = new Uint8Array(200), gSum = new Int16Array(200), gCell = new Uint8Array(600);
const ia = new Uint8Array(16), oa = new Uint8Array(16);
function pushGroup(r, n, cells, sum) {                     // up to three cells, ascending
    let a = cells[0], b = cells[1], d = cells[2], t;
    if (n > 1) { if (a > b) { t = a; a = b; b = t; } if (n > 2) { if (b > d) { t = b; b = d; d = t; } if (a > b) { t = a; a = b; b = t; } } }
    gReg[gN] = r; gCnt[gN] = n; gSum[gN] = sum; gCell[gN * 3] = a; gCell[gN * 3 + 1] = b; gCell[gN * 3 + 2] = d; gN++;
}
let filledStamp = 0;
function groups() {
    const stamp = filledStamp * 82 + nFilled; if (gAt === stamp) return;
    gAt = stamp; gN = 0;
    for (let r = 0; r < NR; r++) {
        if (staticRegions && RTYPE[r] === 3) continue;
        let left = RSUM[r], ins = 0, all = 0, ni = 0, no = 0, whole = false;
        const base = r * 81, n = regN[r];
        for (let q = 0; q < n; q++) {
            const k = regCages[base + q], bits = inBits[base + k], op = openBits[k], full = (1 << cLen[k]) - 1; let a = op & bits, b = op & ~bits;
            if (staticRegions) {                           // printed layout: a crossing cage always crosses
                if (bits === full) { whole = true; ins += cSum[k]; all += cSum[k]; continue; }
                all += cSum[k];
                for (let i = 0; i < cLen[k]; i++) { const x = cCell[k * 5 + i]; if (bits >> i & 1) { if (val[x]) ins += val[x]; else if (ni < 4) ia[ni++] = x; } else if (val[x]) all -= val[x]; else if (no < 4) oa[no++] = x; }
                continue;
            }
            let f = full & ~op & bits; for (; f; f &= f - 1) left -= val[cCell[k * 5 + LOW[f & -f] - 1]];
            if (!a) continue;
            all += rem[k];
            if (!b) { ins += rem[k]; continue; }
            if (ni < 4) for (; a; a &= a - 1) { if (ni < 4) ia[ni] = cCell[k * 5 + LOW[a & -a] - 1]; ni++; }
            if (no < 4) for (; b; b &= b - 1) { if (no < 4) oa[no] = cCell[k * 5 + LOW[b & -b] - 1]; no++; }
        }
        if (ni > 0 && ni < 4 && (!staticRegions || whole)) pushGroup(r, ni, ia, left - ins);
        if (no > 0 && no < 4) pushGroup(r, no, oa, all - left);
    }
}
// groups of two or three cells without repeats; class = cheapest region that yields them
let vN = 0, vAt = -1; const vCls = new Uint8Array(200), vReg = new Uint8Array(200), vCnt = new Uint8Array(200), vSum = new Int16Array(200), vCell = new Uint8Array(600), vKey = new Int32Array(200);
const vC = new Int32Array(200), vSup = new Uint16Array(600), vMand = new Uint16Array(200);
function virtuals() {
    groups(); if (vAt === gAt) return; vAt = gAt; vN = 0;
    for (let g = 0; g < gN; g++) {
        const n = gCnt[g], t = RTYPE[gReg[g]]; if (n < 2 || t === 3) continue;
        const a = gCell[g * 3], b = gCell[g * 3 + 1], d = n > 2 ? gCell[g * 3 + 2] : 81, key = (a * 82 + b) * 82 + d, cl = t === 0 ? (n === 2 ? V1_2 : V1_3) : t === 1 && n === 2 ? V23 : VADV;
        if (staticRegions && (gSum[g] < 3 || cageOf[a] === cageOf[b] && (n < 3 || cageOf[d] === cageOf[a]) && cLen[cageOf[a]] === n)) continue;
        let i = 0; while (i < vN && vKey[i] !== key) i++;
        if (i === vN) { vN++; vKey[i] = key; vCnt[i] = n; vSum[i] = gSum[g]; vCell[i * 3] = a; vCell[i * 3 + 1] = b; vCell[i * 3 + 2] = d; vC[i] = -1; }
        else if (WEIGHT[cl] >= WEIGHT[vCls[i]]) continue;
        vCls[i] = cl; vReg[i] = gReg[g];
    }
}
function differ(x, y) { return SEES[x * 81 + y] === 1 || cageOf[x] === cageOf[y]; }
function analyseV(v) {                                     // exact digits of a virtual cage -> vSup, vMand
    const o = v * 3, x = vCell[o], y = vCell[o + 1], z = vCell[o + 2], n = vCnt[v], S = vSum[v];
    const key = c[x] | c[y] << 9 | (n > 2 ? c[z] << 18 : 0); if (vC[v] === key) return;
    vC[v] = key; let A = 0, B = 0, C = 0, M = 511;
    const xy = differ(x, y), xz = n > 2 && differ(x, z), yz = n > 2 && differ(y, z);
    for (let p = c[x]; p; p &= p - 1) {
        const a = p & -p, r = S - LOW[a];
        if (n === 2) { if (r > 0 && r < 10) { const b = 1 << r - 1; if (c[y] & b && !(xy && a === b)) { A |= a; B |= b; M &= a | b; } } continue; }
        for (let q = xy ? c[y] & ~a : c[y]; q; q &= q - 1) {
            const b = q & -q, w = r - LOW[b]; if (w < 1 || w > 9) continue;
            const e = 1 << w - 1; if (!(c[z] & e) || xz && e === a || yz && e === b) continue;
            A |= a; B |= b; C |= e; M &= a | b | e;
        }
    }
    if (!A) bad = true;
    vSup[o] = A; vSup[o + 1] = B; vSup[o + 2] = C; vMand[v] = M;
}

// ------------------------------------------------------------------ the techniques
const seen = new Uint8Array(81), POS = new Uint16Array(243); let posAt = -1;  // POS[house * 9 + digit] = places in the house
function positions() {
    if (posAt === ver) return; posAt = ver; POS.fill(0);
    for (let u = 0; u < 27; u++) for (let j = 0; j < 9; j++) { const x = UNIT[u * 9 + j]; if (!val[x]) for (let m = c[x]; m; m &= m - 1) POS[u * 9 + LOW[m & -m] - 1] |= 1 << j; }
}
const mark = new Int32Array(81); let markNo = 0;
function cutUnits(units, m, skipA, skipB, skipC) {          // remove m from all cells of these houses, ascending, each cell once
    markNo++;
    for (; units; units &= units - 1) { const u = 31 - Math.clz32(units & -units); for (let j = 0; j < 9; j++) mark[UNIT[u * 9 + j]] = markNo; }
    for (let y = 0; y < 81; y++) if (mark[y] === markNo && c[y] & m && y !== skipA && y !== skipB && y !== skipC) cut(y, m);
}
const el = new Uint8Array(9), lm = new Uint16Array(9), li = new Uint8Array(9);
function scan(cl) {
    curTag = 0;
    switch (cl) {
    case SINGLE: {
        if (collect) seen.fill(0);
        const go = (x, d) => { if (val[x]) return; if (collect) { if (seen[x]) return; seen[x] = 1; } fill(x, d, 0); };
        for (let x = 0; x < 81; x++) if (!val[x] && !(c[x] & c[x] - 1)) { if (!c[x]) { bad = true; return; } go(x, LOW[c[x]]); }
        for (let u = 0; u < 27; u++) {
            let once = 0, twice = 0;
            for (let j = u * 9, e = j + 9; j < e; j++) { const x = UNIT[j]; if (!val[x]) { twice |= once & c[x]; once |= c[x]; } }
            for (let h = once & ~twice; h; h &= h - 1) { const b = h & -h; for (let j = u * 9, e = j + 9; j < e; j++) { const x = UNIT[j]; if (!val[x] && c[x] & b) { go(x, LOW[b]); break; } } }
        }
        for (let k = 0; k < nc; k++) { const o = openBits[k]; if (o && !(o & o - 1)) { if (rem[k] < 1 || rem[k] > 9) { bad = true; return; } go(cCell[k * 5 + LOW[o] - 1], rem[k]); } }
        break; }
    case COMBO:
        for (let k = 0; k < nc; k++) {
            const o = openBits[k]; if (!(o & o - 1)) continue;
            analyse(k); if (bad) return;
            for (let i = k * 5, e = i + listN[k]; i < e; i++) cut(list[i], ~sup[i] & 511);
            done();
        }
        break;
    case R1: case R2: case R3: case RWIDE:
        groups(); if (collect) seen.fill(0);
        for (let g = 0; g < gN; g++) {
            const r = gReg[g], t = RTYPE[r]; if (gCnt[g] !== 1 || (t === 0 ? R1 : t >= 2 ? RWIDE : REG[r].k === 2 ? R2 : R3) !== cl) continue;
            const x = gCell[g * 3], s = gSum[g]; if (val[x]) continue;
            if (s < 1 || s > 9 || !(c[x] >> s - 1 & 1)) { bad = true; return; }
            if (collect) { if (seen[x]) continue; seen[x] = 1; }
            fill(x, s, r);
        }
        break;
    case V1_2: case V1_3: case V23: case VADV:
        virtuals();
        for (let v = 0; v < vN; v++) if (vCls[v] === cl) {
            analyseV(v); if (bad) return; curTag = vReg[v];
            for (let i = 0; i < vCnt[v]; i++) cut(vCell[v * 3 + i], ~vSup[v * 3 + i] & 511);
            done();
        }
        break;
    case VMAND:
        virtuals();
        for (let v = 0; v < vN; v++) {
            analyseV(v); if (bad) return; curTag = vReg[v]; const o = v * 3, n = vCnt[v], sa = vCell[o], sb = vCell[o + 1], sc = n > 2 ? vCell[o + 2] : 81;
            for (let m = vMand[v]; m; m &= m - 1) {
                const b = m & -m; let u = (1 << 27) - 1, cage = -1;
                for (let i = 0; i < n; i++) if (vSup[o + i] & b) { const x = vCell[o + i]; u &= UBITS[x]; cage = cage === -1 || cage === cageOf[x] ? cageOf[x] : -2; }
                for (; u; u &= u - 1) { cutUnits(u & -u, b, sa, sb, sc); done(); }
                if (cage >= 0 && POP[openBits[cage]] >= 3) { for (let i = cage * 5, e = i + cLen[cage]; i < e; i++) { const y = cCell[i]; if (y !== sa && y !== sb && y !== sc) cut(y, b); } done(); }
            }
        }
        break;
    case MAND:
        for (let k = 0; k < nc; k++) {
            const op = openBits[k]; if (!(op & op - 1)) continue;
            analyse(k); if (bad) return; const o = k * 5, n = listN[k];
            for (let m = mand[k]; m; m &= m - 1) {
                const b = m & -m; let u = (1 << 27) - 1;
                for (let i = 0; i < n; i++) if (sup[o + i] & b) u &= UBITS[list[o + i]];
                for (; u; u &= u - 1) {
                    const h = 31 - Math.clz32(u & -u);       // house cells ascend for rows, columns and boxes
                    for (let j = h * 9, e = j + 9; j < e; j++) { const y = UNIT[j]; if (c[y] & b && cageOf[y] !== k) cut(y, b); }
                    done();
                }
            }
        }
        break;
    case SPLIT:                                             // a virtual cage inside a real cage fixes the sum of the rest
        virtuals();
        for (let v = 0; v < vN; v++) {
            const o = v * 3, n = vCnt[v], k = cageOf[vCell[o]], op = openBits[k], e = POP[op];
            if (e < 3 || n >= e || cageOf[vCell[o + 1]] !== k || n > 2 && cageOf[vCell[o + 2]] !== k) continue;
            const t = rem[k] - vSum[v]; if (t <= 0) continue;
            let q = 0; for (let i = 0; i < cLen[k]; i++) if (op >> i & 1) { const x = cCell[k * 5 + i]; if (x !== vCell[o] && x !== vCell[o + 1] && !(n > 2 && x === vCell[o + 2])) { el[q] = x; tm[q++] = c[x]; } }
            if (q === 1) { if (t <= 9 && c[el[0]] >> t - 1 & 1) fill(el[0], t, 0); continue; }
            if (!combos(q, t)) { bad = true; return; }
            for (let i = 0; i < q; i++) cut(el[i], ~ts[i] & 511);
            done();
            if (!collect && progress) return;               // fills above may have changed the groups
        }
        break;
    case LOCKED:
        positions();
        for (let u = 0; u < 27; u++) for (let d = 0; d < 9; d++) {
            const m = POS[u * 9 + d]; if (!(m & m - 1)) continue;
            let w = -1, w2 = -1;                            // the other house(s) that hold all places
            if (u < 18) {
                const t = !(m & ~7) ? 0 : !(m & ~56) ? 1 : !(m & ~448) ? 2 : -1; if (t < 0) continue;
                w = 18 + (u < 9 ? (u / 3 | 0) * 3 + t : t * 3 + ((u - 9) / 3 | 0));
            } else {
                const b = u - 18, br = (b / 3 | 0) * 3, bc = b % 3 * 3;
                w = !(m & ~7) ? br : !(m & ~56) ? br + 1 : !(m & ~448) ? br + 2 : -1;
                w2 = !(m & ~73) ? 9 + bc : !(m & ~146) ? 10 + bc : !(m & ~292) ? 11 + bc : -1;
            }
            for (let q = 0; q < 2; q++) {
                const h = q ? w2 : w; if (h < 0) continue;
                for (let j = h * 9, e = j + 9; j < e; j++) { const y = UNIT[j]; if (c[y] >> d & 1 && !(UBITS[y] >> u & 1)) cut(y, 1 << d); }
                done();
            }
        }
        break;
    case NPAIR: case NTRI: {
        const k = cl === NPAIR ? 2 : 3;
        for (let u = 0; u < 27; u++) {
            let n = 0; for (let j = u * 9, e = j + 9; j < e; j++) { const x = UNIT[j], p = POP[c[x]]; if (!val[x] && p >= 2 && p <= k) el[n++] = x; }
            for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
                const m2 = c[el[i]] | c[el[j]]; if (POP[m2] > k) continue;
                if (k === 2) { cutUnits(UBITS[el[i]] & UBITS[el[j]], m2, el[i], el[j], -1); done(); }
                else for (let l = j + 1; l < n; l++) { const m = m2 | c[el[l]]; if (POP[m] === 3) { cutUnits(UBITS[el[i]] & UBITS[el[j]] & UBITS[el[l]], m, el[i], el[j], el[l]); done(); } }
            }
        }
        break; }
    case HPAIR: case HTRI: {
        positions(); const k = cl === HPAIR ? 2 : 3;
        for (let u = 0; u < 27; u++) {
            let n = 0; for (let d = 0; d < 9; d++) { const m = POS[u * 9 + d], p = POP[m]; if (p >= 2 && p <= k) { li[n] = d; lm[n++] = m; } }
            const out = (m, keep) => { for (; m; m &= m - 1) cut(UNIT[u * 9 + LOW[m & -m] - 1], ~keep & 511); done(); };
            for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
                const m2 = lm[i] | lm[j]; if (POP[m2] > k) continue;
                if (k === 2) out(m2, 1 << li[i] | 1 << li[j]);
                else for (let l = j + 1; l < n; l++) if (POP[m2 | lm[l]] === 3) out(m2 | lm[l], 1 << li[i] | 1 << li[j] | 1 << li[l]);
            }
        }
        break; }
    case XWING: case SWORD: {
        positions(); const k = cl === XWING ? 2 : 3;
        for (let d = 0; d < 9; d++) for (let base = 0; base < 18; base += 9) {
            let n = 0; for (let i = 0; i < 9; i++) { const m = POS[(base + i) * 9 + d], p = POP[m]; if (p >= 2 && p <= k) { li[n] = i; lm[n++] = m; } }
            const out = (m, rows) => { for (let r = 0; r < 9; r++) if (!(rows >> r & 1)) for (let j = 0; j < 9; j++) if (m >> j & 1) cut(UNIT[(base + r) * 9 + j], 1 << d); done(); };
            for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
                const m2 = lm[i] | lm[j]; if (POP[m2] > k) continue;
                if (k === 2) out(m2, 1 << li[i] | 1 << li[j]);
                else for (let l = j + 1; l < n; l++) if (POP[m2 | lm[l]] === 3) out(m2 | lm[l], 1 << li[i] | 1 << li[j] | 1 << li[l]);
            }
        }
        break; }
    case SKY:
        positions();
        for (let d = 0; d < 9; d++) for (let base = 0; base < 18; base += 9) for (let i = 0; i < 9; i++) {
            const a = POS[(base + i) * 9 + d]; if (POP[a] !== 2) continue;
            for (let j = i + 1; j < 9; j++) {
                const b = POS[(base + j) * 9 + d], s = a & b; if (POP[b] !== 2 || !s || a === b) continue;
                const at = (row, m) => UNIT[(base + row) * 9 + LOW[m] - 1], r1 = at(i, a & ~s), r2 = at(j, b & ~s), f1 = at(i, s), f2 = at(j, s);
                for (let q = r1 * 20, e = q + 20; q < e; q++) { const y = PEERS[q]; if (c[y] >> d & 1 && SEES[r2 * 81 + y] && y !== f1 && y !== f2) cut(y, 1 << d); }
                done();
            }
        }
        break;
    case XYW:
        for (let x = 0; x < 81; x++) if (!val[x] && POP[c[x]] === 2) for (let p = x * 20, pe = p + 20; p < pe; p++) {
            const a = PEERS[p]; if (val[a] || POP[c[a]] !== 2 || POP[c[a] & c[x]] !== 1) continue;
            for (let q = p + 1; q < pe; q++) {
                const b = PEERS[q]; if (val[b] || POP[c[b]] !== 2 || POP[c[b] & c[x]] !== 1 || (c[a] & c[x]) === (c[b] & c[x])) continue;
                const z = c[a] & ~c[x]; if (z !== (c[b] & ~c[x]) || !z) continue;
                for (let i = a * 20, e = i + 20; i < e; i++) { const y = PEERS[i]; if (c[y] & z && y !== x && SEES[b * 81 + y]) cut(y, z); }
                done();
            }
        }
        break;
    }
}

// Plays everything up to a class at once. Continues from the current state, so tiers can be climbed one after the other.
let rounds4 = 0;
function climb(top) {
    collect = false;
    while (nFilled < 81) {
        progress = false;
        for (let cl = 0; cl <= top && !progress; cl++) { scan(cl); if (bad) return false; if (progress && cl > RWIDE) rounds4++; }
        if (!progress) return false;
    }
    return !bad;
}
function start(givens, fixed) { staticRegions = !!fixed; filledStamp++; if (filledStamp > 2e7) filledStamp = 1; reset(givens); rounds4 = 0; }

// One move at a time, always from the cheapest class with progress; n = different moves of that class on offer.
// Effort of a step = weight * (1 + 1/n): a lone move counts double.
function gradeLayout(givens, s) {
    start(givens, false); collect = true;
    let d = 0, top = 0, tier = 0, k = '', hard = 0, steps = 0;
    while (nFilled < 81 && !bad) {
        let cl = 0; first = null; kinds.clear();
        for (; cl < NCLS; cl++) { progress = false; scan(cl); if (bad || first) break; }
        if (!first || bad) break;
        const w = WEIGHT[cl]; d += w * (1 + 1 / kinds.size); steps++;
        if (TIER[cl] === 4) hard++;
        if (w > top) { top = w; tier = TIER[cl]; k = NAME[cl].replace('%', REG[first.tag].name); }
        if (first.fill >= 0) place(first.fill, first.digit);
        else for (const e of first.out) { const x = e >> 9; if (!val[x]) { ver++; if (!(c[x] &= ~(e & 511))) bad = true; } }
    }
    collect = false;
    let ok = !bad && nFilled === 81; if (ok && s) for (let x = 0; x < 81; x++) if (val[x] !== s[x]) ok = false;
    return { ok, tier, k, d: Math.round(d), hard, steps };
}

// ------------------------------------------------------------------ solution counter
// Exhaustive search on rows, columns, boxes and cage sums, separate from the techniques above. To cut branches early it also
// uses sums that follow from the layout: the cells of a region outside its complete cages, and the cells of its cages outside it.
let xN = 0; const xLen = new Uint8Array(200), xSum = new Int16Array(200), xCell = new Uint8Array(1200);
function layoutSums() {
    xN = 0;
    for (let r = 0; r < NR; r++) for (let side = 0; side < 2; side++) {
        let n = 0, sum = side ? -RSUM[r] : RSUM[r];
        for (let k = 0; k < nc && n < 7; k++) {
            const o = k * 5; let inside = 0; for (let i = 0; i < cLen[k]; i++) if (REGHAS[r * 81 + cCell[o + i]]) inside++;
            if (side ? inside : inside === cLen[k]) sum += side ? cSum[k] : -cSum[k];
            if (inside && inside < cLen[k]) for (let i = 0; i < cLen[k]; i++) if (REGHAS[r * 81 + cCell[o + i]] !== side) { if (n < 6) xCell[xN * 6 + n] = cCell[o + i]; n++; }
        }
        if (n && n < 7) { xLen[xN] = n; xSum[xN++] = sum; }
    }
}
let nodes = 0, found = 0, nodeLimit = 0; const stack = [];
function prune(m) {
    for (let again = true; again;) {
        again = false;
        for (let u = 0; u < 27; u++) {
            let once = 0, twice = 0, fixed = 0; const o = u * 9;
            for (let j = o; j < o + 9; j++) { const v = m[UNIT[j]]; twice |= once & v; once |= v; if (!(v & v - 1)) { if (!v || fixed & v) return false; fixed |= v; } }
            if (once !== 511) return false;
            const hid = once & ~twice;
            for (let j = o; j < o + 9; j++) {
                const x = UNIT[j], v = m[x]; if (!(v & v - 1)) continue;
                let n = v & ~fixed; if (n & hid) { n &= hid; if (n & n - 1) return false; }
                if (n !== v) { if (!n) return false; m[x] = n; again = true; }
            }
        }
        if (again) continue;
        for (let k = 0; k < nc; k++) {                      // digit sets that fit the open cells of the cage
            const o = k * 5, e = o + cLen[k]; let left = cSum[k], n = 0, used = 0;
            for (let i = o; i < e; i++) { const v = m[cCell[i]]; if (v & v - 1) tm[n++] = v; else { if (used & v) return false; used |= v; left -= LOW[v]; } }
            if (!n) { if (left) return false; continue; }
            for (let i = 0; i < n; i++) tm[i] &= ~used;
            if (!combos(n, left)) return false;
            n = 0;
            for (let i = o; i < e; i++) { const x = cCell[i], v = m[x]; if (v & v - 1) { const t = ts[n++]; if (!t) return false; if (t !== v) { m[x] = t; again = true; } } }
        }
        for (let q = 0; q < xN; q++) {                      // range check of the extra sums
            const o = q * 6, e = o + xLen[q]; let lo = 0, hi = 0;
            for (let i = o; i < e; i++) { const v = m[xCell[i]]; lo += LOW[v]; hi += HIGH[v]; }
            const S = xSum[q]; if (S < lo || S > hi) return false;
            if (lo === hi) continue;
            for (let i = o; i < e; i++) {
                const x = xCell[i], v = m[x], a = S - hi + HIGH[v], b = S - lo + LOW[v]; if (a <= LOW[v] && b >= HIGH[v]) continue;
                const t = v & (b > 8 ? 511 : (1 << b) - 1) & (a > 1 ? ~((1 << a - 1) - 1) : 511); if (!t) return false;
                if (t !== v) { m[x] = t; lo += LOW[t] - LOW[v]; hi += HIGH[t] - HIGH[v]; again = true; }
            }
        }
    }
    return true;
}
function search(depth, limit) {
    if (++nodes > nodeLimit) return;
    const m = stack[depth]; if (!prune(m)) return;
    let best = -1, score = 1e9;
    for (let x = 0; x < 81; x++) { const v = m[x]; if (v & v - 1) { let open = 0; const k = cageOf[x]; for (let i = k * 5, e = i + cLen[k]; i < e; i++) { const w = m[cCell[i]]; if (w & w - 1) open++; } const q = POP[v] * 8 + open; if (q < score) { score = q; best = x; } } }
    if (best < 0) { found++; return; }
    if (!stack[depth + 1]) stack[depth + 1] = new Uint16Array(81);
    for (let v = m[best]; v && found < limit && nodes <= nodeLimit; v &= v - 1) { stack[depth + 1].set(m); stack[depth + 1][best] = v & -v; search(depth + 1, limit); }
}
function countSolutions(givens, maxNodes) {                 // 0, 1, 2 (= more than one) or -1 when the node limit is reached
    if (!stack[0]) stack[0] = new Uint16Array(81);
    for (let x = 0; x < 81; x++) stack[0][x] = givens && givens[x] ? 1 << givens[x] - 1 : 511;
    layoutSums(); nodes = 0; found = 0; nodeLimit = maxNodes; search(0, 2);
    return found > 1 ? 2 : nodes > nodeLimit ? -1 : found;
}

// ------------------------------------------------------------------ generator
let r0 = 1;                                                 // seeded PRNG (mulberry32)
function u32() { r0 = r0 + 0x6D2B79F5 | 0; let t = Math.imul(r0 ^ r0 >>> 15, 1 | r0); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return (t ^ t >>> 14) >>> 0; }
function rnd(n) { return u32() % n; }
function chance(p) { return u32() < p * 4294967296; }

function fillGrid(s) {
    let best = -1, bc = 10, bm = 0;
    for (let x = 0; x < 81; x++) if (!s[x]) { let m = 511; for (let i = x * 20, e = i + 20; i < e; i++) if (s[PEERS[i]]) m &= ~(1 << s[PEERS[i]] - 1); if (POP[m] < bc) { bc = POP[m]; best = x; bm = m; } }
    if (best < 0) return true;
    const ds = []; for (; bm; bm &= bm - 1) ds.push(LOW[bm & -bm]);
    for (let i = ds.length - 1; i > 0; i--) { const j = rnd(i + 1), t = ds[i]; ds[i] = ds[j]; ds[j] = t; }
    for (const d of ds) { s[best] = d; if (fillGrid(s)) return true; }
    s[best] = 0; return false;
}
// Limits per level: cage size weights (2,3,4,5 cells), largest cage, single cells, cages (min, max), five-cell cages, effort d
const LEVELS = {
    easy: { w: [6, 5, 1, 0], big: 4, ones: 2, cages: [28, 37], fives: 0, d: [85, 145] },
    medium: { w: [4, 6, 2, 0], big: 4, ones: 1, cages: [27, 34], fives: 0, d: [180, 320] },
    hard: { w: [3, 6, 3, 0], big: 5, ones: 1, cages: [25, 32], fives: 2, d: [270, 482] },
    expert: { w: [3, 6, 4, 1], big: 5, ones: 1, cages: [23, 30], fives: 4, d: [484, 900] },
};
// cages grow from the most enclosed free cell; no digit twice in a cage; surplus single cells join a neighbour
const own = new Uint8Array(81), size = new Uint8Array(256), digits = new Uint16Array(256);
function makeCages(s, L) {
    const W = L.w[0] + L.w[1] + L.w[2] + L.w[3], cells = []; own.fill(255); size.fill(0); digits.fill(0);
    let n = 0, ones = 0;
    for (let left = 81; left;) {
        let x = -1, bs = 1e9; for (let y = 0; y < 81; y++) if (own[y] === 255) { let f = 0; for (const z of NEAR[y]) if (own[z] === 255) f++; const q = f * 1024 + rnd(1024); if (q < bs) { bs = q; x = y; } }
        let t = rnd(W), want = 2; while (t >= L.w[want - 2]) t -= L.w[want++ - 2];
        cells.length = 0; cells.push(x); own[x] = n; left--; let used = 1 << s[x];
        while (cells.length < want) {
            const f = []; for (const a of cells) for (const y of NEAR[a]) if (own[y] === 255 && !(used >> s[y] & 1)) f.push(y);
            if (!f.length) break;
            const y = f[rnd(f.length)]; cells.push(y); own[y] = n; used |= 1 << s[y]; left--;
        }
        size[n] = cells.length; digits[n] = used; if (cells.length === 1) ones++; n++;
    }
    for (let x = 0; x < 81 && ones > L.ones; x++) if (size[own[x]] === 1) {
        const f = []; for (const y of NEAR[x]) { const k = own[y]; if (size[k] < L.big && !(digits[k] >> s[x] & 1)) f.push(k); }
        if (!f.length) return false;
        const t = f[rnd(f.length)]; ones -= size[t] === 1 ? 2 : 1; size[own[x]] = 0; own[x] = t; size[t]++; digits[t] |= 1 << s[x];
    }
    return fits(L);
}
function fits(L) {                                          // cheap statistics before any solving
    let n = 0, one = 0, five = 0; size.fill(0); for (let x = 0; x < 81; x++) size[own[x]]++;
    for (let k = 0; k < 255; k++) if (size[k]) { n++; if (size[k] === 1) one++; if (size[k] > 4) five++; if (size[k] > L.big) return false; }
    return n >= L.cages[0] && n <= L.cages[1] && one <= L.ones && five <= L.fives;
}
function connected(k, without) {                            // cage k stays in one piece without this cell
    let start = -1, n = 0; for (let x = 0; x < 81; x++) if (own[x] === k && x !== without) { n++; start = x; }
    if (n < 2) return n === 1;
    const todo = [start]; markNo++; mark[start] = markNo; let got = 1;
    while (todo.length) for (const y of NEAR[todo.pop()]) if (own[y] === k && y !== without && mark[y] !== markNo) { mark[y] = markNo; got++; todo.push(y); }
    return got === n;
}
// One small change of the cages: hand a cell to a neighbour, join two cages, or cut one in two. lean < 0 prefers cuts, > 0 joins.
function mutate(s, L, lean) {
    size.fill(0); digits.fill(0); for (let x = 0; x < 81; x++) { size[own[x]]++; digits[own[x]] |= 1 << s[x]; }
    const kind = chance(.55) ? 0 : lean > 0 ? 1 : lean < 0 ? 2 : 1 + rnd(2);
    for (let t = 0; t < 40; t++) {
        const x = rnd(81), k = own[x];
        if (kind === 2) {                                    // cut: a connected part of 2 (or 3) cells leaves
            if (size[k] < 4) continue;
            let free = 254; while (size[free]) free--;
            const y = NEAR[x].filter(z => own[z] === k); if (!y.length) continue;
            const z = y[rnd(y.length)]; own[x] = own[z] = free;
            if (connected(k, -1)) return true;
            own[x] = own[z] = k; continue;
        }
        const y = NEAR[x][rnd(NEAR[x].length)], q = own[y]; if (q === k) continue;
        if (kind === 1) {
            if (size[k] + size[q] > L.big || digits[k] & digits[q]) continue;
            for (let z = 0; z < 81; z++) if (own[z] === k) own[z] = q; return true;
        }
        if (size[q] >= L.big || digits[q] >> s[x] & 1 || size[k] === 2 && L.ones < 1) continue;
        if (size[k] > 1 && !connected(k, x)) continue;
        own[x] = q; return true;
    }
    return false;
}
const now = () => root.performance ? root.performance.now() : Date.now();
const STAGES = [1, 2, 3, 35, 4], HARD_STAGES = [1, 2, 2.5, 3];    // 2.5 = hard logic without the Rule of 45 on several lines
const TOP = { 1: COMBO, 2: V1_3, 2.5: HPAIR, 3: V23, 35: RWIDE, 4: SWORD };
// Tier that finishes the grid (5 = none) and how far away the target is
let left = 0;
function tierOf(givens, maxTier) {
    start(givens, false);
    for (const t of maxTier === 3 ? HARD_STAGES : STAGES) { if (t !== 35 && t > maxTier) break; if (climb(TOP[t])) return t; if (bad) return 6; }
    left = 0; for (let x = 0; x < 81; x++) if (!val[x]) left += POP[c[x]] - 1;
    return 5;
}
const stats = { evals: 0, graded: 0, counted: 0, grids: 0, kinds: {} };
function gen(level, seed, maxMs) {
    const L = LEVELS[level], t0 = now(), end = t0 + (maxMs || 1e9), target = { easy: 1, medium: 2, hard: 3, expert: 4 }[level]; let tries = 0;
    if (!L) throw new Error('unknown level ' + level);
    r0 = (Math.imul(seed >>> 0, 2654435761) ^ target * 0x9E3779B1) | 0;
    const s = new Uint8Array(81), g = new Uint8Array(81), keep = new Uint8Array(81);
    let miss = 0;                                           // how far a graded puzzle is from the limits
    const finish = () => {                                  // all proofs; the layout is set
        const T1 = now(), r = gradeLayout(g, s); stats.graded++; stats.msGrade = (stats.msGrade || 0) + now() - T1;
        miss = Math.min(2.5, r.d < L.d[0] ? (L.d[0] - r.d) / 50 : r.d > L.d[1] ? (L.d[1] - r.d) / 50 : 0); if (level === 'expert' && r.hard < 3) miss = Math.abs(miss) + .4 * (3 - r.hard);
        const why = !r.ok || r.tier !== target ? 'tier' : r.d < L.d[0] ? 'd low' : r.d > L.d[1] ? 'd high' : level === 'easy' && r.k !== NAME[COMBO] ? 'k' : level === 'hard' && !r.k.startsWith('Rule of 45') ? 'k' : level === 'expert' && r.hard < 3 ? 'steps' : '';
        stats.kinds[why] = (stats.kinds[why] || 0) + 1; if (why) return null;
        if (target > 1) { start(g, true); if (!climb(SWORD)) { stats.kinds.app = (stats.kinds.app || 0) + 1; return null; } }
        stats.counted++; const T2 = now(), cnt = countSolutions(g, 4000); stats.msCount = (stats.msCount || 0) + now() - T2; if (cnt !== 1) { stats.kinds['count' + cnt] = (stats.kinds['count' + cnt] || 0) + 1; return null; }
        const cages = []; for (let k = 0; k < nc; k++) cages.push([cSum[k], ...cCell.subarray(k * 5, k * 5 + cLen[k])]);
        return { ok: true, puzzle: { g: level === 'easy' ? g.join('') : '', c: cages, s: s.join(''), k: r.k, d: r.d }, ms: now() - t0, tries };
    };
    for (;;) {
        s.fill(0); fillGrid(s); stats.grids++;
        let energy = 1e9, lean = 0;
        const walk = level === 'easy' ? 1 : 250;
        for (let i = 0; i < walk; i++) {
            if (now() > end) return { ok: false, ms: now() - t0, tries };
            if (i === 0) { let q = 0; while (!makeCages(s, L)) if (++q > 50) break; if (q > 50) break; }
            else { keep.set(own); if (!mutate(s, L, lean) || !fits(L)) { own.set(keep); continue; } }
            if (level === 'easy') {                          // 12-14 givens, one or two per box
                g.fill(0); let n = 0;
                for (let b = 18; b < 27; b++) { const a = rnd(9), q = rnd(9); g[UNIT[b * 9 + a]] = s[UNIT[b * 9 + a]]; n++; if (rnd(2) && q !== a) { g[UNIT[b * 9 + q]] = s[UNIT[b * 9 + q]]; n++; } }
                if (n < 12 || n > 14) continue;
            }
            tries++; stats.evals++; setLayout(own, s);
            const t = tierOf(g, target);
            if (t === target) { const r = finish(); if (r) return r; }
            if (level === 'easy') break;
            const e = t === target ? Math.abs(miss) : t > 4 ? 4 + left / 12 : t === 35 ? 3 : 3 + 2 * (target - t), old = energy;
            if (e <= energy || chance(Math.exp((energy - e) / 2))) { energy = e; lean = t > target && t !== 35 ? -1 : t === target ? Math.sign(miss) : 1; } else { own.set(keep); energy = old; }
        }
    }
}

// ------------------------------------------------------------------ public interface
function grade(p) {
    const s = Uint8Array.from(p.s, Number), g = new Uint8Array(81), o = new Uint8Array(81);
    if (p.g) for (let x = 0; x < 81; x++) g[x] = +p.g[x];
    p.c.forEach((q, i) => { for (let j = 1; j < q.length; j++) o[q[j]] = i; });
    setLayout(o, s); const r = gradeLayout(g, s), n = countSolutions(g, 200000);
    start(g, true); const app = climb(SWORD);
    return { tier: r.ok ? r.tier : 0, level: !r.ok ? null : { 1: 'easy', 2: 'medium', 3: 'hard', 4: 'expert' }[r.tier] || null, k: r.k, d: r.d, unique: n === 1, hard: r.hard, steps: r.steps, nodes, app };
}
root.PuzzleGenKiller = { gen, grade, stats };
if (typeof root.importScripts === 'function') root.onmessage = e => {
    const m = e.data;
    try { root.postMessage(Object.assign({ id: m.id }, m.cmd === 'grade' ? Object.assign({ ok: true }, grade(m.puzzle)) : gen(m.level, m.seed, m.maxMs))); }
    catch (err) { root.postMessage({ id: m.id, ok: false, error: String(err), ms: 0, tries: 0 }); }
};
})(self);
