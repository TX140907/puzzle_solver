/*
 * Classic Sudoku generator and grader for the browser (Web Worker or plain script).
 * Port of training/puzzle_gen/classic_gen.cpp; keep both in step (weights, order, limits).
 *
 * The level is the hardest tier a grid REQUIRES. A tier is tried only when every lower one is stuck:
 *   1 singles   2 locked candidates, pairs   3 triples, X-Wing, Skyscraper, XY-Wing, Swordfish
 *   4 XYZ-Wing, chains with at most 5 strong links   5 longer chains, contradiction chain
 *
 * Worker messages: {id, cmd:"gen", level, seed, maxMs} -> {id, ok, puzzle:{g,s,k,d}, ms, tries}
 *                  {id, cmd:"grade", puzzle}           -> {id, ok, tier, level, k, d, unique}
 */
(function (root) {
    "use strict";

    var LEVELS = ["easy", "medium", "hard", "expert", "master", "extreme"];
    var MIN_GIVENS = { easy: 37, medium: 29, hard: 22, expert: 22, master: 22, extreme: 22 };
    var MAX_GIVENS = { easy: 40, medium: 31, hard: 28, expert: 28, master: 28, extreme: 28 };
    var TIER = { easy: 1, medium: 1, hard: 2, expert: 3, master: 4, extreme: 5 };
    var RANK = {
        "Naked Single": 1, "Hidden Single": 1, "Locked Candidates": 10, "Naked Pair": 11, "Hidden Pair": 12,
        "Naked Triple": 20, "Hidden Triple": 21, "X-Wing": 22, "Skyscraper": 23, "XY-Wing": 24, "Swordfish": 25,
        "XYZ-Wing": 30, "W-Wing": 31, "X-Chain": 32, "XY-Chain": 33, "Chain (AIC)": 34,
        "Long Chain (AIC)": 40, "Contradiction Chain": 41
    };

    // ---------- tables ----------
    var UNIT = [], UB = [], PEER = [], SEES = new Uint8Array(6561);
    var PC = new Uint8Array(512), LO = new Uint8Array(512);
    var SUB = [[], [], [], []]; // SUB[n] = all 9-bit masks with n bits, ascending
    (function () {
        var i, j, x, y, k;
        for (i = 1; i < 512; i++) {
            PC[i] = PC[i >> 1] + (i & 1);
            LO[i] = i & 1 ? 0 : LO[i >> 1] + 1;
            if (PC[i] < 4) SUB[PC[i]].push(i);
        }
        for (i = 0; i < 27; i++) UNIT.push(new Uint8Array(9));
        for (i = 0; i < 9; i++) for (j = 0; j < 9; j++) {
            UNIT[i][j] = i * 9 + j;
            UNIT[9 + i][j] = j * 9 + i;
            UNIT[18 + i][j] = (((i / 3) | 0) * 3 + ((j / 3) | 0)) * 9 + (i % 3) * 3 + j % 3;
        }
        for (x = 0; x < 81; x++) {
            UB.push([(x / 9) | 0, 9 + x % 9, 18 + ((x / 27) | 0) * 3 + (((x % 9) / 3) | 0)]);
            for (k = 0; k < 3; k++) for (j = 0; j < 9; j++) {
                y = UNIT[UB[x][k]][j];
                if (y !== x) SEES[x * 81 + y] = 1;
            }
            var p = [];
            for (y = 0; y < 81; y++) if (SEES[x * 81 + y]) p.push(y);
            PEER.push(Uint8Array.from(p));
        }
    })();

    function makeRng(seed) { // mulberry32
        var a = seed >>> 0;
        return function () {
            a = (a + 0x6D2B79F5) >>> 0;
            var t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function shuffle(a, rnd) {
        for (var i = a.length - 1; i > 0; i--) {
            var j = Math.floor(rnd() * (i + 1)), t = a[i];
            a[i] = a[j];
            a[j] = t;
        }
        return a;
    }

    // ---------- exact solver (candidate masks, naked + hidden singles, then branching) ----------
    var QUEUE = new Uint8Array(1024);

    function assign(cd, x, b) {
        if (!(cd[x] & b)) return false;
        cd[x] = b;
        var n = 0;
        QUEUE[n++] = x;
        while (n) {
            var y = QUEUE[--n], m = cd[y], ps = PEER[y];
            for (var i = 0; i < 20; i++) {
                var p = ps[i];
                if (cd[p] & m) {
                    cd[p] &= ~m;
                    if (!cd[p]) return false;
                    if (PC[cd[p]] === 1) QUEUE[n++] = p;
                }
            }
        }
        return true;
    }

    // Counts solutions up to `limit`; the last one found is written to `out` when given.
    function search(cd, limit, out) {
        for (var changed = true; changed;) {
            changed = false;
            for (var k = 0; k < 27; k++) {
                var u = UNIT[k], one = 0, two = 0, j, m;
                for (j = 0; j < 9; j++) { m = cd[u[j]]; two |= one & m; one |= m; }
                if (one !== 511) return 0;
                var h = one & ~two;
                if (!h) continue;
                for (j = 0; j < 9; j++) {
                    m = cd[u[j]] & h;
                    if (m && cd[u[j]] !== m) {
                        if (PC[m] > 1 || !assign(cd, u[j], m)) return 0;
                        changed = true;
                    }
                }
            }
        }
        var bx = -1, bc = 10;
        for (var x = 0; x < 81; x++) {
            var c = PC[cd[x]];
            if (c > 1 && c < bc) { bc = c; bx = x; if (c === 2) break; }
        }
        if (bx < 0) {
            if (out) for (x = 0; x < 81; x++) out[x] = LO[cd[x]] + 1;
            return 1;
        }
        var total = 0;
        for (var r = cd[bx]; r; r &= r - 1) {
            var copy = cd.slice();
            if (assign(copy, bx, r & -r)) total += search(copy, limit - total, out);
            if (total >= limit) break;
        }
        return total;
    }

    function load(g, skipCell, skipDigit) { // candidate board of the givens, null when they clash
        var cd = new Uint16Array(81).fill(511);
        for (var i = 0; i < 81; i++) if (g[i] && !assign(cd, i, 1 << (g[i] - 1))) return null;
        if (skipCell >= 0) {
            cd[skipCell] &= ~(1 << (skipDigit - 1));
            if (!cd[skipCell]) return null;
            if (PC[cd[skipCell]] === 1 && !assign(cd, skipCell, cd[skipCell])) return null;
        }
        return cd;
    }

    function countSolutions(g, out) {
        var cd = load(g, -1, 0);
        return cd ? search(cd, 2, out) : 0;
    }

    // g had the single solution s before cell x was cleared: is there now one with another digit in x?
    function otherSolution(g, s, x) {
        var cd = load(g, x, s[x]);
        return cd !== null && search(cd, 1, null) > 0;
    }

    function fillGrid(rnd) {
        var cd = new Uint16Array(81).fill(511), out = new Uint8Array(81);
        (function go(c) {
            var bx = -1, bc = 10, x;
            for (x = 0; x < 81; x++) if (PC[c[x]] > 1 && PC[c[x]] < bc) { bc = PC[c[x]]; bx = x; }
            if (bx < 0) { for (x = 0; x < 81; x++) out[x] = LO[c[x]] + 1; return true; }
            var ds = [];
            for (var m = c[bx]; m; m &= m - 1) ds.push(m & -m);
            shuffle(ds, rnd);
            for (var i = 0; i < ds.length; i++) {
                var n = c.slice();
                if (assign(n, bx, ds[i]) && go(n)) return true;
            }
            return false;
        })(cd);
        return out;
    }

    // ---------- human-logic grader ----------
    function grade(g, maxTier) {
        var cd = new Uint16Array(81).fill(511), val = new Uint8Array(81), left = 81;
        var q = { tier: 1, k: "Hidden Single", d: 0, rounds: 0, open: 0, chain: 0, chains: 0, contradictions: 0, givens: 0, ok: false };

        function put(x, d) {
            val[x] = d + 1; cd[x] = 0; left--;
            var ps = PEER[x], m = ~(1 << d);
            for (var i = 0; i < 20; i++) cd[ps[i]] &= m;
        }
        function note(name, w) {
            q.d += w;
            var r = RANK[name];
            if (r > RANK[q.k]) q.k = name;
            if (r >= 30) q.chains++;
            if (r === 41) q.contradictions++;
        }
        function strip(x, m) {
            if (cd[x] & m) { cd[x] &= ~m; return true; }
            return false;
        }
        // remove digits m from every cell that sees all given cells
        function stripCommon(m, a, b, c) {
            var any = false, ps = PEER[a];
            for (var i = 0; i < 20; i++) {
                var p = ps[i];
                if (SEES[p * 81 + b] && (c < 0 || SEES[p * 81 + c]) && strip(p, m)) any = true;
            }
            return any;
        }

        function singles() {
            var cells = [], digits = [], seen = new Uint8Array(81), hidden = 0, i, j, x;
            for (var k = 0; k < 27; k++) {
                var u = UNIT[k], one = 0, two = 0;
                for (j = 0; j < 9; j++) { two |= one & cd[u[j]]; one |= cd[u[j]]; }
                for (var h = one & ~two; h; h &= h - 1) {
                    var b = h & -h;
                    for (j = 0; j < 9; j++) if (cd[u[j]] & b) { x = u[j]; break; }
                    if (!seen[x]) { seen[x] = 1; cells.push(x); digits.push(LO[b]); hidden++; }
                }
            }
            for (x = 0; x < 81; x++) if (PC[cd[x]] === 1 && !seen[x]) { seen[x] = 1; cells.push(x); digits.push(LO[cd[x]]); }
            if (!cells.length) return false;
            q.rounds++;
            q.open += cells.length;
            for (i = 0; i < cells.length; i++) if (!val[cells[i]]) put(cells[i], digits[i]);
            q.d += 2 + 6 / cells.length + (hidden ? 0 : 1.5);
            return true;
        }

        function locked() {
            for (var d = 0; d < 9; d++) for (var a = 0; a < 27; a++) {
                var w = [], u = UNIT[a], b = 1 << d, j;
                for (j = 0; j < 9; j++) if (cd[u[j]] & b) w.push(u[j]);
                if (w.length < 2 || w.length > 3) continue;
                w.sort(function (p, r) { return p - r; });
                for (var k = 0; k < 3; k++) {
                    var o = UB[w[0]][k];
                    if (o === a || (a < 18) === (o < 18)) continue;
                    if (UB[w[1]][k] !== o || (w.length > 2 && UB[w[2]][k] !== o)) continue;
                    var any = false;
                    for (j = 0; j < 9; j++) if (w.indexOf(UNIT[o][j]) < 0 && strip(UNIT[o][j], b)) any = true;
                    if (any) { note("Locked Candidates", 10); return true; }
                }
            }
            return false;
        }

        function naked(n) {
            for (var k = 0; k < 27; k++) {
                var e = [], f = [], u = UNIT[k], j, i;
                for (j = 0; j < 9; j++) if (cd[u[j]]) { e.push(u[j]); if (PC[cd[u[j]]] <= n) f.push(u[j]); }
                if (e.length <= n || f.length < n) continue;
                for (i = 0; i < SUB[n].length; i++) {
                    var s = SUB[n][i], m = 0;
                    if (s >> f.length) break;
                    for (j = 0; j < f.length; j++) if (s >> j & 1) m |= cd[f[j]];
                    if (PC[m] !== n) continue;
                    var any = false;
                    for (j = 0; j < e.length; j++) {
                        var at = f.indexOf(e[j]);
                        if ((at < 0 || !(s >> at & 1)) && strip(e[j], m)) any = true;
                    }
                    if (any) { note(n === 2 ? "Naked Pair" : "Naked Triple", n === 2 ? 14 : 25); return true; }
                }
            }
            return false;
        }

        function hidden(n) {
            for (var k = 0; k < 27; k++) {
                var pos = [0, 0, 0, 0, 0, 0, 0, 0, 0], u = UNIT[k], ds = 0, i, d;
                for (i = 0; i < 9; i++) for (var m = cd[u[i]]; m; m &= m - 1) pos[LO[m]] |= 1 << i;
                for (d = 0; d < 9; d++) if (pos[d] && PC[pos[d]] <= n) ds |= 1 << d;
                for (var s = ds; s; s = (s - 1) & ds) {
                    if (PC[s] !== n) continue;
                    var w = 0, any = false;
                    for (d = 0; d < 9; d++) if (s >> d & 1) w |= pos[d];
                    if (PC[w] !== n) continue;
                    for (i = 0; i < 9; i++) if (w >> i & 1 && strip(u[i], 511 & ~s)) any = true;
                    if (any) { note(n === 2 ? "Hidden Pair" : "Hidden Triple", n === 2 ? 18 : 32); return true; }
                }
            }
            return false;
        }

        function fish(n) {
            for (var d = 0; d < 9; d++) for (var o = 0; o < 2; o++) {
                var m = [0, 0, 0, 0, 0, 0, 0, 0, 0], i, j;
                for (i = 0; i < 9; i++) for (j = 0; j < 9; j++) if (cd[UNIT[o * 9 + i][j]] >> d & 1) m[i] |= 1 << j;
                for (var t = 0; t < SUB[n].length; t++) {
                    var s = SUB[n][t], w = 0, ok = true;
                    for (i = 0; i < 9 && ok; i++) if (s >> i & 1) {
                        if (PC[m[i]] < 2 || PC[m[i]] > n) ok = false;
                        w |= m[i];
                    }
                    if (!ok || PC[w] !== n) continue;
                    var any = false;
                    for (j = 0; j < 9; j++) if (w >> j & 1) for (i = 0; i < 9; i++) {
                        if (!(s >> i & 1) && strip(UNIT[o * 9 + i][j], 1 << d)) any = true;
                    }
                    if (any) { note(n === 2 ? "X-Wing" : "Swordfish", n === 2 ? 30 : 50); return true; }
                }
            }
            return false;
        }

        function skyscraper() {
            for (var d = 0; d < 9; d++) for (var o = 0; o < 2; o++) {
                var L = [], i, j;
                for (i = 0; i < 9; i++) {
                    var m = 0;
                    for (j = 0; j < 9; j++) if (cd[UNIT[o * 9 + i][j]] >> d & 1) m |= 1 << j;
                    if (PC[m] === 2) L.push([i, LO[m], LO[m & (m - 1)]]);
                }
                for (var a = 0; a < L.length; a++) for (var b = a + 1; b < L.length; b++) {
                    for (var p = 1; p < 3; p++) for (var r = 1; r < 3; r++) {
                        if (L[a][p] !== L[b][r] || L[a][3 - p] === L[b][3 - r]) continue;
                        if (stripCommon(1 << d, UNIT[o * 9 + L[a][0]][L[a][3 - p]], UNIT[o * 9 + L[b][0]][L[b][3 - r]], -1)) {
                            note("Skyscraper", 36);
                            return true;
                        }
                    }
                }
            }
            return false;
        }

        function xyWing() {
            for (var x = 0; x < 81; x++) {
                if (PC[cd[x]] !== 2) continue;
                var ps = PEER[x];
                for (var i = 0; i < 20; i++) {
                    var a = ps[i];
                    if (PC[cd[a]] !== 2 || PC[cd[a] & cd[x]] !== 1) continue;
                    for (var j = i + 1; j < 20; j++) {
                        var b = ps[j], z = cd[a] & cd[b];
                        if (PC[cd[b]] === 2 && PC[z] === 1 && !(z & cd[x]) && (cd[a] | cd[b]) === (cd[x] | z) && stripCommon(z, a, b, -1)) {
                            note("XY-Wing", 40);
                            return true;
                        }
                    }
                }
            }
            return false;
        }

        function xyzWing() {
            for (var x = 0; x < 81; x++) {
                if (PC[cd[x]] !== 3) continue;
                var ps = PEER[x];
                for (var i = 0; i < 20; i++) {
                    var a = ps[i];
                    if (PC[cd[a]] !== 2 || cd[a] & ~cd[x]) continue;
                    for (var j = i + 1; j < 20; j++) {
                        var b = ps[j];
                        if (PC[cd[b]] === 2 && !(cd[b] & ~cd[x]) && cd[a] !== cd[b] && stripCommon(cd[a] & cd[b], a, b, x)) {
                            note("XYZ-Wing", 55);
                            return true;
                        }
                    }
                }
            }
            return false;
        }

        // Alternating inference chains over (cell, digit) nodes, shortest first (breadth first from every node).
        function chain(maxStrong) {
            var ix = new Int16Array(729).fill(-1), id = [], n, x, d, m, i, k, S = [], W = [];
            for (x = 0; x < 81; x++) for (m = cd[x]; m; m &= m - 1) { ix[x * 9 + LO[m]] = id.length; id.push(x * 9 + LO[m]); }
            n = id.length;
            var cnt = new Uint8Array(243); // places of digit d in unit u
            for (k = 0; k < 27; k++) for (i = 0; i < 9; i++) for (m = cd[UNIT[k][i]]; m; m &= m - 1) cnt[k * 9 + LO[m]]++;
            for (i = 0; i < n; i++) {
                x = (id[i] / 9) | 0; d = id[i] % 9;
                var st = [], wk = [], ps = PEER[x];
                for (m = cd[x] & ~(1 << d); m; m &= m - 1) {
                    wk.push(ix[x * 9 + LO[m]]);
                    if (PC[cd[x]] === 2) st.push(ix[x * 9 + LO[m]]);
                }
                for (var j = 0; j < 20; j++) {
                    var p = ps[j];
                    if (!(cd[p] >> d & 1)) continue;
                    wk.push(ix[p * 9 + d]);
                    for (k = 0; k < 3; k++) if (UB[p][k] === UB[x][k] && cnt[UB[x][k] * 9 + d] === 2) { st.push(ix[p * 9 + d]); break; }
                }
                S.push(st); W.push(wk);
            }

            // cells/digits a chain from node s to node e removes
            function targets(s, e) {
                var a = (id[s] / 9) | 0, da = id[s] % 9, b = (id[e] / 9) | 0, db = id[e] % 9, out = [], y;
                if (da === db) {
                    if (a !== b) for (y = 0; y < 81; y++) if (SEES[a * 81 + y] && SEES[b * 81 + y] && cd[y] >> da & 1) out.push(y, 1 << da);
                } else if (a === b) {
                    var r = cd[a] & ~(1 << da) & ~(1 << db);
                    if (r) out.push(a, r);
                } else if (SEES[a * 81 + b]) {
                    if (cd[a] >> db & 1) out.push(a, 1 << db);
                    if (cd[b] >> da & 1) out.push(b, 1 << da);
                }
                return out;
            }

            var best = 99, path = null, kill = null;
            var on = new Uint8Array(n), off = new Uint8Array(n), pon = new Int16Array(n), pof = new Int16Array(n);
            for (var s = 0; s < n; s++) {
                on.fill(0); off.fill(0);
                var front = [s];
                off[s] = 1;
                for (k = 1; k <= Math.min(maxStrong, best - 1) && front.length; k++) {
                    var next = [], f, a, b;
                    for (f = 0; f < front.length; f++) {
                        a = front[f];
                        for (i = 0; i < S[a].length; i++) { b = S[a][i]; if (!on[b] && b !== s) { on[b] = k; pon[b] = a; next.push(b); } }
                    }
                    if (k > 1) for (f = 0; f < next.length && k < best; f++) {
                        var t = targets(s, next[f]);
                        if (!t.length) continue;
                        best = k; kill = t; path = [];
                        for (var v = next[f]; ;) { path.push(v); a = pon[v]; path.push(a); if (a === s) break; v = pof[a]; }
                    }
                    front = [];
                    for (f = 0; f < next.length; f++) {
                        b = next[f];
                        for (i = 0; i < W[b].length; i++) { var w = W[b][i]; if (!off[w] && w !== s) { off[w] = k + 1; pof[w] = b; front.push(w); } }
                    }
                }
            }
            if (best > maxStrong) return false;

            var bivalue = true, oneDigit = true;
            for (i = 0; i < path.length; i += 2) if (((id[path[i]] / 9) | 0) !== ((id[path[i + 1]] / 9) | 0)) bivalue = false;
            for (i = 0; i < path.length; i++) if (id[path[i]] % 9 !== id[path[0]] % 9) oneDigit = false;
            function cellOf(z) { return (id[path[z]] / 9) | 0; }
            var wWing = best === 3 && cellOf(0) === cellOf(1) && cellOf(4) === cellOf(5) && cd[cellOf(0)] === cd[cellOf(4)] && cellOf(2) !== cellOf(3);
            var name = best > 5 ? "Long Chain (AIC)" : oneDigit ? "X-Chain" : bivalue ? "XY-Chain" : wWing ? "W-Wing" : "Chain (AIC)";
            for (i = 0; i < kill.length; i += 2) strip(kill[i], kill[i + 1]);
            q.chain = Math.max(q.chain, best);
            note(name, best > 5 ? 60 + 20 * best : 40 + 10 * best);
            return true;
        }

        // Assume one candidate, follow singles only, keep the assumption that fails after the fewest placements.
        function contradiction() {
            var bestSteps = 999, bx = 0, bd = 0;
            for (var x = 0; x < 81; x++) for (var m0 = cd[x]; m0; m0 &= m0 - 1) {
                var c = cd.slice(), v = val.slice(), placed = 0, bad = false, cx = x, d = LO[m0], y, i;
                while (true) {
                    v[cx] = d + 1; c[cx] = 0; placed++;
                    for (i = 0; i < 20; i++) c[PEER[cx][i]] &= ~(1 << d);
                    if (placed >= bestSteps) break;
                    for (y = 0; y < 81 && !bad; y++) if (!v[y] && !c[y]) bad = true;
                    cx = -1;
                    for (var k = 0; k < 27 && !bad; k++) {
                        var u = UNIT[k], one = 0, two = 0, have = 0;
                        for (i = 0; i < 9; i++) { y = u[i]; if (v[y]) have |= 1 << (v[y] - 1); two |= one & c[y]; one |= c[y]; }
                        // digits are looked at in order, so a missing digit after the first single still counts
                        if ((one | have) !== 511) { bad = true; break; }
                        var h = one & ~two & ~have;
                        if (cx < 0 && h) { d = LO[h]; for (i = 0; i < 9; i++) if (c[u[i]] >> d & 1) { cx = u[i]; break; } }
                    }
                    if (bad) break;
                    for (y = 0; y < 81; y++) if (PC[c[y]] === 1) { cx = y; d = LO[c[y]]; break; }
                    if (cx < 0) break;
                }
                if (bad && placed < bestSteps) { bestSteps = placed; bx = x; bd = LO[m0]; }
            }
            if (bestSteps === 999) return false;
            strip(bx, 1 << bd);
            q.chain = Math.max(q.chain, bestSteps);
            note("Contradiction Chain", 120 + 8 * bestSteps);
            return true;
        }

        for (var x0 = 0; x0 < 81; x0++) if (g[x0]) { put(x0, g[x0] - 1); q.givens++; }
        while (left) {
            if (singles()) continue;
            if (locked() || naked(2) || hidden(2)) { q.tier = Math.max(q.tier, 2); if (q.tier > maxTier) return q; continue; }
            if (maxTier < 3) { q.tier = 3; return q; }
            if (naked(3) || hidden(3) || fish(2) || skyscraper() || xyWing() || fish(3)) { q.tier = Math.max(q.tier, 3); continue; }
            if (maxTier < 4) { q.tier = 4; return q; }
            if (xyzWing() || chain(5)) { q.tier = Math.max(q.tier, 4); continue; }
            if (maxTier < 5) { q.tier = 5; return q; }
            if (chain(12) || contradiction()) { q.tier = 5; continue; }
            q.tier = 9;
            return q;
        }
        q.ok = true;
        q.open /= q.rounds || 1;
        return q;
    }

    // Same limits as the published packs, so a generated grid feels like its level.
    function fits(level, q) {
        if (!q.ok || q.tier !== TIER[level]) return false;
        switch (level) {
            case "easy": return q.d <= 15 && q.open >= 10;
            case "medium": return q.d >= 17 && q.open <= 9;
            case "expert": return q.d >= 90;
            case "master": return q.chains <= 7 && q.d >= 150;
            case "extreme": return q.chains <= 14 && q.contradictions <= 6 && q.d >= 450 && q.chain <= 12;
            default: return true;
        }
    }

    function now() { return root.performance && root.performance.now ? root.performance.now() : Date.now(); }
    function toArray(str) { return Uint8Array.from(str, function (ch) { return ch.charCodeAt(0) - 48; }); }

    // Returns {puzzle|null, tries, ms}. The result depends only on level and seed unless maxMs runs out.
    function gen(level, seed, maxMs) {
        if (LEVELS.indexOf(level) < 0) throw new Error("Unknown level: " + level);
        var t0 = now(), tries = 0, rnd = makeRng((seed ^ Math.imul(LEVELS.indexOf(level) + 1, 0x9E3779B1)) >>> 0);
        var order = [], i;
        for (i = 0; i < 41; i++) order.push(i);
        while (now() - t0 < maxMs) {
            var s = fillGrid(rnd), g = s.slice(), n = 81;
            shuffle(order, rnd);
            for (i = 0; i < 41; i++) { // clear clues in point-symmetric pairs while the solution stays unique
                var x = order[i], y = 80 - x, size = x === y ? 1 : 2;
                if (n - size < MIN_GIVENS[level]) continue;
                g[x] = 0; g[y] = 0;
                if (otherSolution(g, s, x) || (x !== y && otherSolution(g, s, y))) { g[x] = s[x]; g[y] = s[y]; } else n -= size;
            }
            if (n > MAX_GIVENS[level]) continue;
            tries++;
            var q = grade(g, TIER[level]);
            if (!fits(level, q)) continue;
            // unnamed chains are by far the most common result; skip most of them so Master stays varied
            if (level === "master" && q.k === "Chain (AIC)" && rnd() < 0.8) continue;
            if (countSolutions(g, null) !== 1) continue;
            return { puzzle: { g: Array.from(g).join(""), s: Array.from(s).join(""), k: q.k, d: Math.round(q.d) }, tries: tries, ms: now() - t0 };
        }
        return { puzzle: null, tries: tries, ms: now() - t0 };
    }

    function gradePuzzle(p) {
        var g = toArray(p.g), out = new Uint8Array(81), unique = countSolutions(g, out) === 1, q = grade(g, 5);
        var level = q.tier === 1 ? (q.givens >= 36 ? "easy" : "medium") : LEVELS[q.tier] || null;
        return { tier: q.tier, level: level, k: q.k, d: Math.round(q.d), unique: unique, givens: q.givens, open: q.open, s: Array.from(out).join("") };
    }

    root.PuzzleGenClassic = { gen: gen, grade: gradePuzzle };

    if (typeof WorkerGlobalScope !== "undefined" && root instanceof WorkerGlobalScope) {
        root.onmessage = function (e) {
            var m = e.data || {};
            try {
                if (m.cmd === "gen") {
                    var r = gen(m.level, m.seed >>> 0, m.maxMs || 8000);
                    root.postMessage({ id: m.id, ok: Boolean(r.puzzle), puzzle: r.puzzle, ms: Math.round(r.ms), tries: r.tries });
                } else if (m.cmd === "grade") {
                    root.postMessage(Object.assign({ id: m.id, ok: true }, gradePuzzle(m.puzzle)));
                }
            } catch (err) {
                root.postMessage({ id: m.id, ok: false, error: String(err && err.message || err), ms: 0, tries: 0 });
            }
        };
    }
})(typeof self !== "undefined" ? self : this);
