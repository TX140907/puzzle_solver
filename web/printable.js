(function () {
    "use strict";

    var FIRST_DATE = "2026-12-27";
    var LAST_DATE = "2027-12-31";
    var SVG_NS = "http://www.w3.org/2000/svg";
    var SOLVER_TIMEOUT_MS = 2000;
    var KILLER_PACK_URL = "/printable-packs/killer.json";
    var ALL_DIGITS_MASK = 0x3FE; // bits 1..9

    var MONTHS_LONG = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December"
    ];
    var DAYS_LONG = [
        "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"
    ];

    var PUZZLE_TYPES = [
        { mode: "classic", name: "Sudoku", route: "/sudoku-solver" },
        { mode: "killer", name: "Killer Sudoku", route: "/killer-sudoku-solver" },
        { mode: "nonogram", name: "Nonogram", route: "/nonogram-solver" }
    ];

    var BLANK_SPECS = {
        "sudoku": { title: "Blank Sudoku 9\u00d79", meta: "Empty 9\u00d79 grid", kind: "sudoku", notes: false },
        "sudoku-notes": { title: "Sudoku with room for notes", meta: "9\u00d79 grid with faint 3\u00d73 cell guides", kind: "sudoku", notes: true },
        "nonogram-10": { title: "Blank Nonogram 10\u00d710", meta: "10\u00d710 grid with empty clue areas", kind: "nonogram", size: 10, clueSlots: 5 },
        "nonogram-15": { title: "Blank Nonogram 15\u00d715", meta: "15\u00d715 grid with empty clue areas", kind: "nonogram", size: 15, clueSlots: 7 },
        "nonogram-20": { title: "Blank Nonogram 20\u00d720", meta: "20\u00d720 grid with empty clue areas", kind: "nonogram", size: 20, clueSlots: 8 },
        "nonogram-25": { title: "Blank Nonogram 25\u00d725", meta: "25\u00d725 grid with empty clue areas", kind: "nonogram", size: 25, clueSlots: 9 }
    };

    var KILLER_LEVEL_LABELS = {
        easy: "Easy",
        medium: "Medium",
        hard: "Hard"
    };

    // ======================== SOLVER PRECOMPUTATION ========================
    var POPCOUNT = new Uint8Array(1024);
    var BIT_TO_DIGIT = new Int8Array(1024);
    for (var pm = 1; pm < 1024; pm++) {
        POPCOUNT[pm] = POPCOUNT[pm >> 1] + (pm & 1);
    }
    for (var bd = 1; bd <= 9; bd++) {
        BIT_TO_DIGIT[1 << bd] = bd;
    }

    var ALL_COMBOS = [];
    for (var ac = 0; ac <= 9; ac++) {
        var bySum = [];
        for (var as = 0; as <= 45; as++) {
            bySum.push([]);
        }
        ALL_COMBOS.push(bySum);
    }
    for (var cmask = 0; cmask < 512; cmask++) {
        var cCnt = 0;
        var cSum = 0;
        var cShifted = cmask << 1;
        for (var cd = 1; cd <= 9; cd++) {
            if (cShifted & (1 << cd)) {
                cCnt++;
                cSum += cd;
            }
        }
        if (cSum <= 45) {
            ALL_COMBOS[cCnt][cSum].push(cShifted);
        }
    }

    var CELL_ROW = new Int8Array(81);
    var CELL_COL = new Int8Array(81);
    var CELL_BOX = new Int8Array(81);
    var UNITS = [];
    var PEERS = [];
    for (var u = 0; u < 27; u++) UNITS.push([]);
    for (var ci0 = 0; ci0 < 81; ci0++) {
        var r0 = Math.floor(ci0 / 9);
        var c0 = ci0 % 9;
        var b0 = Math.floor(r0 / 3) * 3 + Math.floor(c0 / 3);
        CELL_ROW[ci0] = r0;
        CELL_COL[ci0] = c0;
        CELL_BOX[ci0] = b0;
        UNITS[r0].push(ci0);
        UNITS[9 + c0].push(ci0);
        UNITS[18 + b0].push(ci0);
    }
    for (var pi0 = 0; pi0 < 81; pi0++) {
        var pSeen = {};
        var pList = [];
        var pUnits = [CELL_ROW[pi0], 9 + CELL_COL[pi0], 18 + CELL_BOX[pi0]];
        for (var pu = 0; pu < 3; pu++) {
            var uCells = UNITS[pUnits[pu]];
            for (var ui = 0; ui < 9; ui++) {
                var pc = uCells[ui];
                if (pc !== pi0 && !pSeen[pc]) {
                    pSeen[pc] = true;
                    pList.push(pc);
                }
            }
        }
        PEERS.push(pList);
    }

    function normalizeGivenString(g) {
        if (g === undefined || g === null || g === "") {
            var zeros = "";
            for (var zi = 0; zi < 81; zi++) zeros += "0";
            return zeros;
        }
        if (typeof g !== "string" || g.length !== 81) return null;
        var out = "";
        for (var i = 0; i < 81; i++) {
            var ch = g.charAt(i);
            if (ch >= "1" && ch <= "9") {
                out += ch;
            } else if (ch === "0" || ch === ".") {
                out += "0";
            } else {
                return null;
            }
        }
        return out;
    }

    function verifySudokuBoard(board, givensStr, cages) {
        for (var i = 0; i < 81; i++) {
            var v = board[i];
            if (v < 1 || v > 9) return false;
            if (givensStr) {
                var gv = givensStr.charCodeAt(i) - 48;
                if (gv > 0 && v !== gv) return false;
            }
        }
        for (var ui = 0; ui < 27; ui++) {
            var um = 0;
            var uCells = UNITS[ui];
            for (var j = 0; j < 9; j++) {
                um |= (1 << board[uCells[j]]);
            }
            if (um !== ALL_DIGITS_MASK) return false;
        }
        if (cages) {
            for (var k = 0; k < cages.length; k++) {
                var cg = cages[k];
                var s = 0;
                var cm = 0;
                for (var m = 0; m < cg.cells.length; m++) {
                    var dv = board[cg.cells[m]];
                    var bit = 1 << dv;
                    if (cm & bit) return false;
                    cm |= bit;
                    s += dv;
                }
                if (s !== cg.sum) return false;
            }
        }
        return true;
    }

    function boardToString(board) {
        var s = "";
        for (var i = 0; i < 81; i++) {
            s += String(board[i]);
        }
        return s;
    }

    // ======================== CLASSIC SUDOKU SOLVER (MRV BACKTRACKING) ========================
    function solveClassic(g) {
        var norm = normalizeGivenString(g);
        if (!norm) return null;

        var board = new Int8Array(81);
        var rowMask = new Int32Array(9);
        var colMask = new Int32Array(9);
        var boxMask = new Int32Array(9);
        var empties = [];

        for (var i = 0; i < 81; i++) {
            var d = norm.charCodeAt(i) - 48;
            if (d > 0) {
                var bit = 1 << d;
                var r = CELL_ROW[i];
                var c = CELL_COL[i];
                var b = CELL_BOX[i];
                if ((rowMask[r] & bit) || (colMask[c] & bit) || (boxMask[b] & bit)) {
                    return null;
                }
                board[i] = d;
                rowMask[r] |= bit;
                colMask[c] |= bit;
                boxMask[b] |= bit;
            } else {
                empties.push(i);
            }
        }

        var deadline = Date.now() + SOLVER_TIMEOUT_MS;
        var nodes = 0;
        var timedOut = false;

        function dfs(depth) {
            if (depth === empties.length) {
                return true;
            }
            if ((++nodes & 1023) === 0 && Date.now() > deadline) {
                timedOut = true;
                return false;
            }

            var bestPos = -1;
            var bestAvail = 0;
            var bestCnt = 10;

            for (var k = depth; k < empties.length; k++) {
                var idx = empties[k];
                var avail = ALL_DIGITS_MASK & ~(rowMask[CELL_ROW[idx]] | colMask[CELL_COL[idx]] | boxMask[CELL_BOX[idx]]);
                var cnt = POPCOUNT[avail];
                if (cnt === 0) return false;
                if (cnt < bestCnt) {
                    bestCnt = cnt;
                    bestPos = k;
                    bestAvail = avail;
                    if (cnt === 1) break;
                }
            }

            var tmp = empties[depth];
            empties[depth] = empties[bestPos];
            empties[bestPos] = tmp;

            var cell = empties[depth];
            var cr = CELL_ROW[cell];
            var cc = CELL_COL[cell];
            var cb = CELL_BOX[cell];
            var rem = bestAvail;

            while (rem !== 0) {
                var bit = rem & -rem;
                rem ^= bit;
                var digit = BIT_TO_DIGIT[bit];
                board[cell] = digit;
                rowMask[cr] |= bit;
                colMask[cc] |= bit;
                boxMask[cb] |= bit;

                if (dfs(depth + 1)) return true;

                board[cell] = 0;
                rowMask[cr] ^= bit;
                colMask[cc] ^= bit;
                boxMask[cb] ^= bit;

                if (timedOut) break;
            }

            tmp = empties[depth];
            empties[depth] = empties[bestPos];
            empties[bestPos] = tmp;
            return false;
        }

        if (!dfs(0) || timedOut) return null;
        return verifySudokuBoard(board, norm, null) ? boardToString(board) : null;
    }

    // ======================== KILLER SUDOKU SOLVER (MRV + CAGE BITMASKS) ========================
    function solveKiller(cagesInput, gInput) {
        if (!Array.isArray(cagesInput)) return null;
        var norm = normalizeGivenString(gInput);
        if (!norm) return null;

        var cages = [];
        var cageOf = new Int16Array(81);
        for (var initIdx = 0; initIdx < 81; initIdx++) cageOf[initIdx] = -1;

        for (var ci = 0; ci < cagesInput.length; ci++) {
            var raw = cagesInput[ci];
            if (!Array.isArray(raw) || raw.length < 2 || raw.length > 10) return null;
            var sum = raw[0];
            if (typeof sum !== "number" || !isFinite(sum) || Math.floor(sum) !== sum || sum < 1 || sum > 45) {
                return null;
            }
            var cells = [];
            for (var j = 1; j < raw.length; j++) {
                var idx = raw[j];
                if (typeof idx !== "number" || !isFinite(idx) || Math.floor(idx) !== idx || idx < 0 || idx > 80) {
                    return null;
                }
                if (cageOf[idx] !== -1) return null;
                cageOf[idx] = ci;
                cells.push(idx);
            }
            cages.push({ sum: sum, cells: cells });
        }

        // Precompute unit innie/outie cage metadata for Rule of 45
        var unitMeta = [];
        for (var ui = 0; ui < 27; ui++) {
            var uCells = UNITS[ui];
            var uSet = {};
            var allCovered = true;
            for (var uc = 0; uc < 9; uc++) {
                uSet[uCells[uc]] = true;
                if (cageOf[uCells[uc]] === -1) allCovered = false;
            }
            var seenTouch = {};
            var insideCages = [];
            var insideCellSet = {};
            var touchingCages = [];
            var outieCells = [];

            for (var uc2 = 0; uc2 < 9; uc2++) {
                var cid = cageOf[uCells[uc2]];
                if (cid === -1 || seenTouch[cid]) continue;
                seenTouch[cid] = true;
                var cg = cages[cid];
                touchingCages.push(cid);
                var fullyIn = true;
                for (var k = 0; k < cg.cells.length; k++) {
                    if (!uSet[cg.cells[k]]) {
                        fullyIn = false;
                        outieCells.push(cg.cells[k]);
                    }
                }
                if (fullyIn) {
                    insideCages.push(cid);
                    for (var k2 = 0; k2 < cg.cells.length; k2++) {
                        insideCellSet[cg.cells[k2]] = true;
                    }
                }
            }

            var innieCells = [];
            for (var uc3 = 0; uc3 < 9; uc3++) {
                if (!insideCellSet[uCells[uc3]]) {
                    innieCells.push(uCells[uc3]);
                }
            }

            unitMeta.push({
                insideCages: insideCages,
                innieCells: innieCells,
                touchingCages: touchingCages,
                outieCells: outieCells,
                allCovered: allCovered
            });
        }

        function makeState() {
            var n = cages.length;
            var st = {
                board: new Int8Array(81),
                cand: new Int32Array(81),
                cageRemSum: new Int8Array(n),
                cageRemCnt: new Int8Array(n),
                cageUsed: new Int32Array(n)
            };
            for (var i = 0; i < 81; i++) st.cand[i] = ALL_DIGITS_MASK;
            for (var ci2 = 0; ci2 < n; ci2++) {
                st.cageRemSum[ci2] = cages[ci2].sum;
                st.cageRemCnt[ci2] = cages[ci2].cells.length;
                st.cageUsed[ci2] = 0;
            }
            return st;
        }

        function cloneState(src) {
            return {
                board: src.board.slice(),
                cand: src.cand.slice(),
                cageRemSum: src.cageRemSum.slice(),
                cageRemCnt: src.cageRemCnt.slice(),
                cageUsed: src.cageUsed.slice()
            };
        }

        function assignCell(st, idx, digit) {
            if (st.board[idx] === digit) return true;
            if (st.board[idx] !== 0) return false;
            var bit = 1 << digit;
            if ((st.cand[idx] & bit) === 0) return false;

            st.board[idx] = digit;
            st.cand[idx] = bit;

            var pList = PEERS[idx];
            for (var p = 0; p < pList.length; p++) {
                var pc = pList[p];
                if (st.board[pc] === digit) return false;
                var nm = st.cand[pc] & ~bit;
                if (nm === 0) return false;
                st.cand[pc] = nm;
            }

            var cid = cageOf[idx];
            if (cid !== -1) {
                if ((st.cageUsed[cid] & bit) !== 0) return false;
                st.cageUsed[cid] |= bit;
                var ns = st.cageRemSum[cid] - digit;
                var nc = st.cageRemCnt[cid] - 1;
                st.cageRemSum[cid] = ns;
                st.cageRemCnt[cid] = nc;
                if (nc === 0) {
                    if (ns !== 0) return false;
                } else if (ns <= 0 || ns > 45) {
                    return false;
                }
                var cCells = cages[cid].cells;
                for (var cc = 0; cc < cCells.length; cc++) {
                    var cIdx = cCells[cc];
                    if (cIdx === idx) continue;
                    if (st.board[cIdx] === digit) return false;
                    var cnm = st.cand[cIdx] & ~bit;
                    if (cnm === 0) return false;
                    st.cand[cIdx] = cnm;
                }
            }
            return true;
        }

        function filterSmallCageExact(st, empties, remSum, cid) {
            var k = empties.length;
            if (k === 2) {
                var a = empties[0];
                var b = empties[1];
                var ma = st.cand[a];
                var mb = st.cand[b];
                var na = 0;
                var nb = 0;
                var tmp = ma;
                while (tmp !== 0) {
                    var bitA = tmp & -tmp;
                    tmp ^= bitA;
                    var da = BIT_TO_DIGIT[bitA];
                    var db = remSum - da;
                    if (db >= 1 && db <= 9 && db !== da) {
                        var bitB = 1 << db;
                        if (mb & bitB) {
                            na |= bitA;
                            nb |= bitB;
                        }
                    }
                }
                if (na === 0 || nb === 0) return -1;
                var ch2 = 0;
                if (na !== ma) { st.cand[a] = na; ch2 = 1; }
                if (nb !== mb) { st.cand[b] = nb; ch2 = 1; }
                return ch2;
            }

            if (k > 4) return 0;

            var supported = new Int32Array(k);
            var used = st.cageUsed[cid];
            var found = false;
            var aborted = false;
            var steps = 0;
            var order = [];
            for (var oi = 0; oi < k; oi++) order.push(oi);
            order.sort(function (x, y) {
                return POPCOUNT[st.cand[empties[x]]] - POPCOUNT[st.cand[empties[y]]];
            });

            function cageDfs(pos, leftSum, curUsed) {
                if (++steps > 260) {
                    aborted = true;
                    return;
                }
                if (pos === k) {
                    if (leftSum === 0) {
                        found = true;
                        for (var si = 0; si < k; si++) {
                            supported[si] |= chosenBits[si];
                        }
                    }
                    return;
                }
                var rem = k - pos;
                if (leftSum < rem || leftSum > rem * 9) return;
                var ePos = order[pos];
                var avail = st.cand[empties[ePos]] & ~curUsed;
                while (avail !== 0) {
                    var b = avail & -avail;
                    avail ^= b;
                    var d = BIT_TO_DIGIT[b];
                    if (d > leftSum) break;
                    chosenBits[ePos] = b;
                    cageDfs(pos + 1, leftSum - d, curUsed | b);
                    if (aborted) return;
                }
            }

            var chosenBits = new Int32Array(k);
            cageDfs(0, remSum, used);
            if (aborted) return 0;
            if (!found) return -1;

            var ch = 0;
            for (var ri = 0; ri < k; ri++) {
                var cell = empties[ri];
                if (supported[ri] === 0) return -1;
                if (supported[ri] !== st.cand[cell]) {
                    st.cand[cell] = supported[ri];
                    ch = 1;
                }
            }
            return ch;
        }

        var deadline = Date.now() + SOLVER_TIMEOUT_MS;
        var propTicks = 0;

        function propagate(st) {
            var changed = true;
            while (changed) {
                if ((++propTicks & 63) === 0 && Date.now() > deadline) {
                    return "timeout";
                }
                changed = false;

                // Naked singles
                for (var i = 0; i < 81; i++) {
                    if (st.board[i] === 0) {
                        var m = st.cand[i];
                        if (m === 0) return false;
                        if (POPCOUNT[m] === 1) {
                            if (!assignCell(st, i, BIT_TO_DIGIT[m])) return false;
                            changed = true;
                        }
                    }
                }

                // Hidden singles in rows, cols, boxes
                for (var ui = 0; ui < 27; ui++) {
                    var uCells = UNITS[ui];
                    var assignedMask = 0;
                    for (var j = 0; j < 9; j++) {
                        if (st.board[uCells[j]] > 0) {
                            assignedMask |= (1 << st.board[uCells[j]]);
                        }
                    }
                    for (var d = 1; d <= 9; d++) {
                        var dBit = 1 << d;
                        if (assignedMask & dBit) continue;
                        var spot = -1;
                        var cnt = 0;
                        for (var j2 = 0; j2 < 9; j2++) {
                            var cell = uCells[j2];
                            if (st.board[cell] === 0 && (st.cand[cell] & dBit)) {
                                spot = cell;
                                cnt++;
                                if (cnt > 1) break;
                            }
                        }
                        if (cnt === 0) return false;
                        if (cnt === 1) {
                            if (!assignCell(st, spot, d)) return false;
                            changed = true;
                        }
                    }
                }

                // Cage combination bitmask filtering + exact small-cage pruning
                for (var ci2 = 0; ci2 < cages.length; ci2++) {
                    var remCnt = st.cageRemCnt[ci2];
                    var remSum = st.cageRemSum[ci2];
                    if (remCnt === 0) {
                        if (remSum !== 0) return false;
                        continue;
                    }
                    if (remSum < 1 || remSum > 45) return false;

                    var cCells = cages[ci2].cells;
                    var empties = [];
                    var emptyUnion = 0;
                    for (var ec = 0; ec < cCells.length; ec++) {
                        var ce = cCells[ec];
                        if (st.board[ce] === 0) {
                            empties.push(ce);
                            emptyUnion |= st.cand[ce];
                        }
                    }
                    if (empties.length !== remCnt) return false;

                    if (remCnt === 1) {
                        if (remSum > 9) return false;
                        if (!assignCell(st, empties[0], remSum)) return false;
                        changed = true;
                        continue;
                    }

                    var combos = ALL_COMBOS[remCnt][remSum];
                    var used = st.cageUsed[ci2];
                    var union = 0;
                    for (var cmi = 0; cmi < combos.length; cmi++) {
                        var cMask = combos[cmi];
                        if ((cMask & used) === 0 && (cMask & emptyUnion) === cMask) {
                            union |= cMask;
                        }
                    }
                    if (union === 0) return false;
                    for (var ei = 0; ei < empties.length; ei++) {
                        var eCell = empties[ei];
                        var filtered = st.cand[eCell] & union;
                        if (filtered === 0) return false;
                        if (filtered !== st.cand[eCell]) {
                            st.cand[eCell] = filtered;
                            changed = true;
                        }
                    }

                    var exRes = filterSmallCageExact(st, empties, remSum, ci2);
                    if (exRes === -1) return false;
                    if (exRes === 1) changed = true;
                }

                // Rule of 45 (single-unit innie & outie)
                for (var ru = 0; ru < 27; ru++) {
                    var meta = unitMeta[ru];
                    var uC = UNITS[ru];

                    // Innie check
                    var insideSum = 0;
                    for (var ic = 0; ic < meta.insideCages.length; ic++) {
                        insideSum += cages[meta.insideCages[ic]].sum;
                    }
                    var remInnies = [];
                    var placedInnieSum = 0;
                    var innieUnion = 0;
                    for (var ii = 0; ii < meta.innieCells.length; ii++) {
                        var iCell = meta.innieCells[ii];
                        if (st.board[iCell] > 0) {
                            placedInnieSum += st.board[iCell];
                        } else {
                            remInnies.push(iCell);
                            innieUnion |= st.cand[iCell];
                        }
                    }
                    var innieTarget = 45 - insideSum - placedInnieSum;
                    if (remInnies.length === 0) {
                        if (innieTarget !== 0) return false;
                    } else if (remInnies.length === 1) {
                        if (innieTarget < 1 || innieTarget > 9) return false;
                        if (!assignCell(st, remInnies[0], innieTarget)) return false;
                        changed = true;
                    } else if (remInnies.length <= 4) {
                        if (innieTarget < 1 || innieTarget > 45) return false;
                        var unitUsed = 0;
                        for (var uj = 0; uj < 9; uj++) {
                            if (st.board[uC[uj]] > 0) unitUsed |= (1 << st.board[uC[uj]]);
                        }
                        var inCombos = ALL_COMBOS[remInnies.length][innieTarget];
                        var inUnion = 0;
                        for (var icm = 0; icm < inCombos.length; icm++) {
                            var icMask = inCombos[icm];
                            if ((icMask & unitUsed) === 0 && (icMask & innieUnion) === icMask) {
                                inUnion |= icMask;
                            }
                        }
                        if (inUnion === 0) return false;
                        for (var rie = 0; rie < remInnies.length; rie++) {
                            var rc = remInnies[rie];
                            var rf = st.cand[rc] & inUnion;
                            if (rf === 0) return false;
                            if (rf !== st.cand[rc]) {
                                st.cand[rc] = rf;
                                changed = true;
                            }
                        }
                    }

                    // Outie check (only when all 9 cells in unit belong to cages)
                    if (meta.allCovered && meta.outieCells.length > 0) {
                        var touchSum = 0;
                        for (var tc = 0; tc < meta.touchingCages.length; tc++) {
                            touchSum += cages[meta.touchingCages[tc]].sum;
                        }
                        var remOuties = [];
                        var placedOutieSum = 0;
                        for (var oi = 0; oi < meta.outieCells.length; oi++) {
                            var oCell = meta.outieCells[oi];
                            if (st.board[oCell] > 0) {
                                placedOutieSum += st.board[oCell];
                            } else {
                                remOuties.push(oCell);
                            }
                        }
                        var outieTarget = touchSum - 45 - placedOutieSum;
                        if (remOuties.length === 0) {
                            if (outieTarget !== 0) return false;
                        } else if (remOuties.length === 1) {
                            if (outieTarget < 1 || outieTarget > 9) return false;
                            if (!assignCell(st, remOuties[0], outieTarget)) return false;
                            changed = true;
                        } else if (remOuties.length <= 4) {
                            var totalMin = 0;
                            var totalMax = 0;
                            var mins = [];
                            var maxs = [];
                            for (var om = 0; om < remOuties.length; om++) {
                                var omMask = st.cand[remOuties[om]];
                                var mn = 10;
                                var mx = 0;
                                for (var od = 1; od <= 9; od++) {
                                    if (omMask & (1 << od)) {
                                        if (od < mn) mn = od;
                                        if (od > mx) mx = od;
                                    }
                                }
                                mins.push(mn);
                                maxs.push(mx);
                                totalMin += mn;
                                totalMax += mx;
                            }
                            if (outieTarget < totalMin || outieTarget > totalMax) return false;
                            for (var om2 = 0; om2 < remOuties.length; om2++) {
                                var lo = outieTarget - (totalMax - maxs[om2]);
                                var hi = outieTarget - (totalMin - mins[om2]);
                                var allowMask = 0;
                                for (var ad = Math.max(1, lo); ad <= Math.min(9, hi); ad++) {
                                    allowMask |= (1 << ad);
                                }
                                var oIdx = remOuties[om2];
                                var ofilt = st.cand[oIdx] & allowMask;
                                if (ofilt === 0) return false;
                                if (ofilt !== st.cand[oIdx]) {
                                    st.cand[oIdx] = ofilt;
                                    changed = true;
                                }
                            }
                        }
                    }
                }
            }
            return true;
        }

        function search(st) {
            var pr = propagate(st);
            if (pr === "timeout") return "timeout";
            if (!pr) return null;

            var bestCell = -1;
            var bestCnt = 10;
            var bestCageCnt = 99;

            for (var i = 0; i < 81; i++) {
                if (st.board[i] !== 0) continue;
                var cnt = POPCOUNT[st.cand[i]];
                if (cnt === 0) return null;
                var cgCnt = cageOf[i] !== -1 ? st.cageRemCnt[cageOf[i]] : 99;
                if (cnt < bestCnt || (cnt === bestCnt && cgCnt < bestCageCnt)) {
                    bestCnt = cnt;
                    bestCageCnt = cgCnt;
                    bestCell = i;
                }
            }

            if (bestCell === -1) {
                return verifySudokuBoard(st.board, norm, cages) ? boardToString(st.board) : null;
            }

            var avail = st.cand[bestCell];
            while (avail !== 0) {
                if (Date.now() > deadline) return "timeout";
                var bit = avail & -avail;
                avail ^= bit;
                var digit = BIT_TO_DIGIT[bit];
                var next = cloneState(st);
                if (!assignCell(next, bestCell, digit)) continue;
                var res = search(next);
                if (res === "timeout") return "timeout";
                if (res !== null) return res;
            }
            return null;
        }

        var root = makeState();
        for (var gi = 0; gi < 81; gi++) {
            var gd = norm.charCodeAt(gi) - 48;
            if (gd > 0 && !assignCell(root, gi, gd)) {
                return null;
            }
        }
        var ans = search(root);
        return (typeof ans === "string") ? ans : null;
    }

    // ======================== NONOGRAM SOLVER (LINE DP + BACKTRACKING) ========================
    function parseClueInts(raw) {
        if (Array.isArray(raw)) {
            var arr = [];
            for (var ai = 0; ai < raw.length; ai++) {
                var nv = Number(raw[ai]);
                if (!isFinite(nv) || Math.floor(nv) !== nv || nv < 0) return null;
                if (nv > 0) arr.push(nv);
            }
            if (raw.length > 0 && arr.length === 0) return [];
            if (arr.length !== raw.length && arr.length > 0) return null;
            return arr;
        }
        var str = String(raw === undefined || raw === null ? "" : raw).trim();
        if (str === "" || str === "0") return [];
        var parts = str.split(/\s+/);
        var out = [];
        var sawZero = false;
        for (var i = 0; i < parts.length; i++) {
            if (!/^\d+$/.test(parts[i])) return null;
            var v = parseInt(parts[i], 10);
            if (v === 0) {
                sawZero = true;
            } else {
                out.push(v);
            }
        }
        if (sawZero && out.length > 0) return null;
        return out;
    }

    function solveNonogramLine(line, clues, outLine) {
        var L = line.length;
        var K = clues.length;

        if (K === 0) {
            var ch0 = 0;
            for (var zi = 0; zi < L; zi++) {
                if (line[zi] === 1) return -1;
                if (line[zi] === -1) {
                    outLine[zi] = 0;
                    ch0 = 1;
                } else {
                    outLine[zi] = 0;
                }
            }
            return ch0;
        }

        var zeroPref = new Int16Array(L + 1);
        for (var zp = 0; zp < L; zp++) {
            zeroPref[zp + 1] = zeroPref[zp] + (line[zp] === 0 ? 1 : 0);
        }

        // fwd[k * (L + 1) + p]: first k clues fit in 0..p-1
        var stride = L + 1;
        var fwd = new Uint8Array((K + 1) * stride);
        fwd[0] = 1;
        for (var p0 = 1; p0 <= L; p0++) {
            if (fwd[p0 - 1] && line[p0 - 1] !== 1) fwd[p0] = 1;
        }

        for (var k = 1; k <= K; k++) {
            var len = clues[k - 1];
            var rowOff = k * stride;
            var prevOff = (k - 1) * stride;
            for (var p = 1; p <= L; p++) {
                var ok = 0;
                if (line[p - 1] !== 1 && fwd[rowOff + p - 1]) {
                    ok = 1;
                } else {
                    var s = p - len;
                    if (s >= 0 && (zeroPref[p] - zeroPref[s]) === 0) {
                        if (k === 1) {
                            if (fwd[s]) ok = 1;
                        } else if (s >= 1 && line[s - 1] !== 1 && fwd[prevOff + s - 1]) {
                            ok = 1;
                        }
                    }
                }
                fwd[rowOff + p] = ok;
            }
        }

        if (!fwd[K * stride + L]) return -1;

        // bwd[k * (L + 1) + p]: clues k..K-1 fit in p..L-1
        var bwd = new Uint8Array((K + 1) * stride);
        bwd[K * stride + L] = 1;
        for (var bp0 = L - 1; bp0 >= 0; bp0--) {
            if (bwd[K * stride + bp0 + 1] && line[bp0] !== 1) {
                bwd[K * stride + bp0] = 1;
            }
        }

        for (var bk = K - 1; bk >= 0; bk--) {
            var blen = clues[bk];
            var browOff = bk * stride;
            var nextOff = (bk + 1) * stride;
            for (var bp = L - 1; bp >= 0; bp--) {
                var bok = 0;
                if (line[bp] !== 1 && bwd[browOff + bp + 1]) {
                    bok = 1;
                } else {
                    var e = bp + blen;
                    if (e <= L && (zeroPref[e] - zeroPref[bp]) === 0) {
                        if (bk === K - 1) {
                            if (bwd[K * stride + e]) bok = 1;
                        } else if (e < L && line[e] !== 1 && bwd[nextOff + e + 1]) {
                            bok = 1;
                        }
                    }
                }
                bwd[browOff + bp] = bok;
            }
        }

        var oneDiff = new Int32Array(L + 1);
        for (var ck = 0; ck < K; ck++) {
            var clen = clues[ck];
            var fOff = ck * stride;
            var bOff = (ck + 1) * stride;
            var maxS = L - clen;
            for (var cs = 0; cs <= maxS; cs++) {
                var ce = cs + clen;
                if ((zeroPref[ce] - zeroPref[cs]) !== 0) continue;
                var leftOk = ck === 0
                    ? fwd[cs]
                    : (cs >= 1 && line[cs - 1] !== 1 && fwd[fOff + cs - 1]);
                if (!leftOk) continue;
                var rightOk = ck === K - 1
                    ? bwd[K * stride + ce]
                    : (ce < L && line[ce] !== 1 && bwd[bOff + ce + 1]);
                if (!rightOk) continue;
                oneDiff[cs] += 1;
                oneDiff[ce] -= 1;
            }
        }

        var runOne = 0;
        var changed = 0;
        for (var i = 0; i < L; i++) {
            runOne += oneDiff[i];
            var canOne = runOne > 0;
            var canZero = false;
            if (line[i] !== 1) {
                for (var zk = 0; zk <= K; zk++) {
                    if (fwd[zk * stride + i] && bwd[zk * stride + i + 1]) {
                        canZero = true;
                        break;
                    }
                }
            }
            if (!canOne && !canZero) return -1;
            if (canOne && !canZero) {
                outLine[i] = 1;
                if (line[i] === -1) changed = 1;
            } else if (canZero && !canOne) {
                outLine[i] = 0;
                if (line[i] === -1) changed = 1;
            } else {
                outLine[i] = line[i];
            }
        }
        return changed;
    }

    function verifyNonogramLine(line, clues) {
        var runs = [];
        var cur = 0;
        for (var i = 0; i < line.length; i++) {
            if (line[i] === 1) {
                cur++;
            } else if (cur > 0) {
                runs.push(cur);
                cur = 0;
            }
        }
        if (cur > 0) runs.push(cur);
        if (runs.length !== clues.length) return false;
        for (var j = 0; j < runs.length; j++) {
            if (runs[j] !== clues[j]) return false;
        }
        return true;
    }

    function solveNonogram(rowInputs, colInputs) {
        if (!Array.isArray(rowInputs) || !Array.isArray(colInputs)) return null;
        var H = rowInputs.length;
        var W = colInputs.length;
        if (H < 1 || W < 1 || H > 60 || W > 60) return null;

        var rowClues = [];
        var colClues = [];
        var totalRow = 0;
        var totalCol = 0;

        for (var r = 0; r < H; r++) {
            var rc = parseClueInts(rowInputs[r]);
            if (rc === null) return null;
            var rSum = 0;
            for (var ri = 0; ri < rc.length; ri++) rSum += rc[ri];
            if (rc.length > 0 && rSum + rc.length - 1 > W) return null;
            rowClues.push(rc);
            totalRow += rSum;
        }
        for (var c = 0; c < W; c++) {
            var cc = parseClueInts(colInputs[c]);
            if (cc === null) return null;
            var cSum = 0;
            for (var ci = 0; ci < cc.length; ci++) cSum += cc[ci];
            if (cc.length > 0 && cSum + cc.length - 1 > H) return null;
            colClues.push(cc);
            totalCol += cSum;
        }
        if (totalRow !== totalCol) return null;

        var deadline = Date.now() + SOLVER_TIMEOUT_MS;
        var lineBufR = new Int8Array(W);
        var outBufR = new Int8Array(W);
        var lineBufC = new Int8Array(H);
        var outBufC = new Int8Array(H);
        var ticks = 0;

        function propagateNono(grid, initRows, initCols) {
            var qType = [];
            var qIdx = [];
            var rInQ = new Uint8Array(H);
            var cInQ = new Uint8Array(W);

            if (initRows) {
                for (var ir = 0; ir < initRows.length; ir++) {
                    var rr = initRows[ir];
                    if (!rInQ[rr]) { rInQ[rr] = 1; qType.push(0); qIdx.push(rr); }
                }
            }
            if (initCols) {
                for (var ic = 0; ic < initCols.length; ic++) {
                    var cc2 = initCols[ic];
                    if (!cInQ[cc2]) { cInQ[cc2] = 1; qType.push(1); qIdx.push(cc2); }
                }
            }

            var head = 0;
            while (head < qType.length) {
                if ((++ticks & 63) === 0 && Date.now() > deadline) return "timeout";
                var isCol = qType[head];
                var idx = qIdx[head];
                head++;

                if (!isCol) {
                    rInQ[idx] = 0;
                    var rowOff = idx * W;
                    for (var c1 = 0; c1 < W; c1++) lineBufR[c1] = grid[rowOff + c1];
                    var resR = solveNonogramLine(lineBufR, rowClues[idx], outBufR);
                    if (resR === -1) return false;
                    if (resR === 1) {
                        for (var c2 = 0; c2 < W; c2++) {
                            if (grid[rowOff + c2] === -1 && outBufR[c2] !== -1) {
                                grid[rowOff + c2] = outBufR[c2];
                                if (!cInQ[c2]) { cInQ[c2] = 1; qType.push(1); qIdx.push(c2); }
                            }
                        }
                    }
                } else {
                    cInQ[idx] = 0;
                    for (var r1 = 0; r1 < H; r1++) lineBufC[r1] = grid[r1 * W + idx];
                    var resC = solveNonogramLine(lineBufC, colClues[idx], outBufC);
                    if (resC === -1) return false;
                    if (resC === 1) {
                        for (var r2 = 0; r2 < H; r2++) {
                            if (grid[r2 * W + idx] === -1 && outBufC[r2] !== -1) {
                                grid[r2 * W + idx] = outBufC[r2];
                                if (!rInQ[r2]) { rInQ[r2] = 1; qType.push(0); qIdx.push(r2); }
                            }
                        }
                    }
                }
            }
            return true;
        }

        function pickBranchCell(grid) {
            var bestScore = -1;
            var bestIdx = -1;
            var rowUnk = new Int16Array(H);
            var colUnk = new Int16Array(W);
            for (var r = 0; r < H; r++) {
                var off = r * W;
                for (var c = 0; c < W; c++) {
                    if (grid[off + c] === -1) {
                        rowUnk[r]++;
                        colUnk[c]++;
                    }
                }
            }
            for (var r2 = 0; r2 < H; r2++) {
                var off2 = r2 * W;
                for (var c2 = 0; c2 < W; c2++) {
                    if (grid[off2 + c2] !== -1) continue;
                    // Favor unknown cells in nearly finished rows/cols with neighbors known
                    var neigh = 0;
                    if (r2 > 0 && grid[off2 - W + c2] !== -1) neigh++;
                    if (r2 + 1 < H && grid[off2 + W + c2] !== -1) neigh++;
                    if (c2 > 0 && grid[off2 + c2 - 1] !== -1) neigh++;
                    if (c2 + 1 < W && grid[off2 + c2 + 1] !== -1) neigh++;
                    var score = neigh * 40 + (W - rowUnk[r2]) + (H - colUnk[c2]);
                    if (score > bestScore) {
                        bestScore = score;
                        bestIdx = off2 + c2;
                    }
                }
            }
            return bestIdx;
        }

        function verifyGrid(grid) {
            for (var r = 0; r < H; r++) {
                var off = r * W;
                for (var c = 0; c < W; c++) lineBufR[c] = grid[off + c];
                if (!verifyNonogramLine(lineBufR, rowClues[r])) return false;
            }
            for (var c2 = 0; c2 < W; c2++) {
                for (var r2 = 0; r2 < H; r2++) lineBufC[r2] = grid[r2 * W + c2];
                if (!verifyNonogramLine(lineBufC, colClues[c2])) return false;
            }
            return true;
        }

        function gridToStrings(grid) {
            var out = [];
            for (var r = 0; r < H; r++) {
                var rowStr = "";
                var off = r * W;
                for (var c = 0; c < W; c++) {
                    rowStr += grid[off + c] === 1 ? "#" : ".";
                }
                out.push(rowStr);
            }
            return out;
        }

        function searchNono(grid, initRows, initCols) {
            var pr = propagateNono(grid, initRows, initCols);
            if (pr === "timeout") return "timeout";
            if (!pr) return null;

            var branch = pickBranchCell(grid);
            if (branch === -1) {
                return verifyGrid(grid) ? gridToStrings(grid) : null;
            }

            var br = Math.floor(branch / W);
            var bc = branch % W;
            var vals = [1, 0];
            for (var vi = 0; vi < 2; vi++) {
                if (Date.now() > deadline) return "timeout";
                var next = grid.slice();
                next[branch] = vals[vi];
                var res = searchNono(next, [br], [bc]);
                if (res === "timeout") return "timeout";
                if (res !== null) return res;
            }
            return null;
        }

        var start = new Int8Array(H * W);
        for (var si = 0; si < start.length; si++) start[si] = -1;
        var allRows = [];
        var allCols = [];
        for (var ar = 0; ar < H; ar++) allRows.push(ar);
        for (var ac2 = 0; ac2 < W; ac2++) allCols.push(ac2);

        var solved = searchNono(start, allRows, allCols);
        return Array.isArray(solved) ? solved : null;
    }

    window.PrintableSolvers = {
        classic: solveClassic,
        killer: solveKiller,
        nonogram: solveNonogram
    };

    // ======================== SHARED HELPERS & SVG BUILDERS ========================
    function pad2(n) {
        return n < 10 ? "0" + n : String(n);
    }

    function formatLocalDate(d) {
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    }

    function getTodayStr() {
        return formatLocalDate(new Date());
    }

    function parseDateParts(dateStr) {
        var parts = dateStr.split("-");
        return {
            y: parseInt(parts[0], 10),
            m: parseInt(parts[1], 10),
            d: parseInt(parts[2], 10)
        };
    }

    function isValidDateStr(str) {
        if (typeof str !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
        var p = parseDateParts(str);
        if (p.m < 1 || p.m > 12 || p.d < 1 || p.d > 31) return false;
        var dt = new Date(p.y, p.m - 1, p.d);
        return dt.getFullYear() === p.y && dt.getMonth() === p.m - 1 && dt.getDate() === p.d;
    }

    function formatFullDate(dateStr) {
        var p = parseDateParts(dateStr);
        var dt = new Date(p.y, p.m - 1, p.d);
        return DAYS_LONG[dt.getDay()] + ", " + MONTHS_LONG[p.m - 1] + " " + p.d + ", " + p.y;
    }

    function utf8ToBase64Url(str) {
        var bytes = new TextEncoder().encode(String(str));
        var bin = "";
        for (var i = 0; i < bytes.length; i++) {
            bin += String.fromCharCode(bytes[i]);
        }
        return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function encodePuzzleToHash(payload) {
        return "#p=" + utf8ToBase64Url(JSON.stringify(payload));
    }

    function svgEl(tag, attrs) {
        var el = document.createElementNS(SVG_NS, tag);
        if (attrs) {
            var keys = Object.keys(attrs);
            for (var i = 0; i < keys.length; i++) {
                el.setAttribute(keys[i], String(attrs[keys[i]]));
            }
        }
        return el;
    }

    function appendSvgTitle(svg, text) {
        var title = svgEl("title");
        title.textContent = text;
        svg.appendChild(title);
    }

    function buildClassicSudokuSvg(gridStr, opts) {
        var S = 40;
        var total = 9 * S;
        var pad = 3;
        var notes = Boolean(opts && opts.notes);
        var givens = (opts && typeof opts.givens === "string" && opts.givens.length === 81) ? opts.givens : "";
        var label = (opts && opts.ariaLabel) ? opts.ariaLabel : "Classic 9 by 9 Sudoku grid";

        var svg = svgEl("svg", {
            viewBox: "0 0 " + (total + pad * 2) + " " + (total + pad * 2),
            role: "img",
            "aria-label": label
        });
        appendSvgTitle(svg, label);

        svg.appendChild(svgEl("rect", {
            x: pad, y: pad, width: total, height: total, fill: "#ffffff"
        }));

        if (notes) {
            var sub = S / 3;
            for (var nr = 0; nr < 9; nr++) {
                for (var nc = 0; nc < 9; nc++) {
                    var cx = pad + nc * S;
                    var cy = pad + nr * S;
                    for (var s = 1; s < 3; s++) {
                        svg.appendChild(svgEl("line", {
                            x1: (cx + s * sub).toFixed(2), y1: cy,
                            x2: (cx + s * sub).toFixed(2), y2: cy + S,
                            stroke: "#cbd5e1", "stroke-width": 0.65, "stroke-dasharray": "2,2"
                        }));
                        svg.appendChild(svgEl("line", {
                            x1: cx, y1: (cy + s * sub).toFixed(2),
                            x2: cx + S, y2: (cy + s * sub).toFixed(2),
                            stroke: "#cbd5e1", "stroke-width": 0.65, "stroke-dasharray": "2,2"
                        }));
                    }
                }
            }
        }

        for (var i = 1; i < 9; i++) {
            var pos = pad + i * S;
            var isBox = i % 3 === 0;
            var stroke = isBox ? "#000000" : "#475569";
            var sw = isBox ? 2.6 : 0.8;
            svg.appendChild(svgEl("line", {
                x1: pos, y1: pad, x2: pos, y2: pad + total, stroke: stroke, "stroke-width": sw
            }));
            svg.appendChild(svgEl("line", {
                x1: pad, y1: pos, x2: pad + total, y2: pos, stroke: stroke, "stroke-width": sw
            }));
        }

        svg.appendChild(svgEl("rect", {
            x: pad, y: pad, width: total, height: total,
            fill: "none", stroke: "#000000", "stroke-width": 3.2
        }));

        if (typeof gridStr === "string" && gridStr.length === 81) {
            var hasAnyGiven = /[1-9]/.test(givens);
            for (var r = 0; r < 9; r++) {
                for (var c = 0; c < 9; c++) {
                    var idx = r * 9 + c;
                    var ch = gridStr.charAt(idx);
                    if (ch >= "1" && ch <= "9") {
                        var isGiven = hasAnyGiven && givens.charAt(idx) >= "1" && givens.charAt(idx) <= "9";
                        var weight = hasAnyGiven ? (isGiven ? 800 : 500) : 700;
                        var fillCol = hasAnyGiven ? (isGiven ? "#000000" : "#334155") : "#000000";
                        var t = svgEl("text", {
                            x: pad + c * S + S / 2,
                            y: pad + r * S + S / 2 + 8.5,
                            "text-anchor": "middle",
                            "font-family": "Inter, Arial, sans-serif",
                            "font-size": 24,
                            "font-weight": weight,
                            fill: fillCol
                        });
                        t.textContent = ch;
                        svg.appendChild(t);
                    }
                }
            }
        }

        return svg;
    }

    function buildKillerSudokuSvg(entry, optsOrDateStr) {
        var opts = (typeof optsOrDateStr === "string")
            ? { id: optsOrDateStr, ariaLabel: "Killer Sudoku grid for " + formatFullDate(optsOrDateStr) }
            : (optsOrDateStr || {});

        var S = 42;
        var d = 3.2;
        var total = 9 * S;
        var pad = 3;
        var safeId = String(opts.id || "k").replace(/[^a-zA-Z0-9_-]/g, "");
        var maskId = "pr-k-mask-" + safeId;
        var label = opts.ariaLabel || "Killer Sudoku grid";
        var givens = (typeof opts.givens === "string" && opts.givens.length === 81) ? opts.givens : "";

        var svg = svgEl("svg", {
            viewBox: "0 0 " + (total + pad * 2) + " " + (total + pad * 2),
            role: "img",
            "aria-label": label
        });
        appendSvgTitle(svg, label);

        svg.appendChild(svgEl("rect", {
            x: pad, y: pad, width: total, height: total, fill: "#ffffff"
        }));

        for (var i = 1; i < 9; i++) {
            var pos = pad + i * S;
            var isBox = i % 3 === 0;
            var stroke = isBox ? "#000000" : "#64748b";
            var sw = isBox ? 2.2 : 0.7;
            svg.appendChild(svgEl("line", {
                x1: pos, y1: pad, x2: pos, y2: pad + total, stroke: stroke, "stroke-width": sw
            }));
            svg.appendChild(svgEl("line", {
                x1: pad, y1: pos, x2: pad + total, y2: pos, stroke: stroke, "stroke-width": sw
            }));
        }

        var defs = svgEl("defs");
        var mask = svgEl("mask", { id: maskId });
        mask.appendChild(svgEl("rect", {
            x: 0, y: 0, width: total + pad * 2, height: total + pad * 2, fill: "#ffffff"
        }));

        var linesGroup = svgEl("g", { mask: "url(#" + maskId + ")" });
        var labelsGroup = svgEl("g");

        var cages = (entry && Array.isArray(entry.c)) ? entry.c : [];
        for (var ci = 0; ci < cages.length; ci++) {
            var raw = cages[ci];
            if (!Array.isArray(raw) || raw.length < 2) continue;
            var sum = raw[0];
            var cellSet = {};
            var cells = [];
            for (var j = 1; j < raw.length; j++) {
                var idx = raw[j];
                var r = Math.floor(idx / 9);
                var c = idx % 9;
                cells.push([r, c]);
                cellSet[r + "," + c] = true;
            }
            cells.sort(function (a, b) {
                return (a[0] - b[0]) || (a[1] - b[1]);
            });

            var pathParts = [];
            var has = function (tr, tc) { return Boolean(cellSet[tr + "," + tc]); };

            for (var k = 0; k < cells.length; k++) {
                var rr = cells[k][0];
                var cc = cells[k][1];
                var x0 = pad + cc * S;
                var x1 = pad + (cc + 1) * S;
                var y0 = pad + rr * S;
                var y1 = pad + (rr + 1) * S;

                if (!has(rr - 1, cc)) {
                    var lx = has(rr, cc - 1) ? (has(rr - 1, cc - 1) ? x0 - d : x0) : (x0 + d);
                    var rx = has(rr, cc + 1) ? (has(rr - 1, cc + 1) ? x1 + d : x1) : (x1 - d);
                    pathParts.push("M" + lx + "," + (y0 + d) + " L" + rx + "," + (y0 + d));
                }
                if (!has(rr + 1, cc)) {
                    var lx2 = has(rr, cc - 1) ? (has(rr + 1, cc - 1) ? x0 - d : x0) : (x0 + d);
                    var rx2 = has(rr, cc + 1) ? (has(rr + 1, cc + 1) ? x1 + d : x1) : (x1 - d);
                    pathParts.push("M" + lx2 + "," + (y1 - d) + " L" + rx2 + "," + (y1 - d));
                }
                if (!has(rr, cc - 1)) {
                    var ty = has(rr - 1, cc) ? (has(rr - 1, cc - 1) ? y0 - d : y0) : (y0 + d);
                    var by = has(rr + 1, cc) ? (has(rr + 1, cc - 1) ? y1 + d : y1) : (y1 - d);
                    pathParts.push("M" + (x0 + d) + "," + ty + " L" + (x0 + d) + "," + by);
                }
                if (!has(rr, cc + 1)) {
                    var ty2 = has(rr - 1, cc) ? (has(rr - 1, cc + 1) ? y0 - d : y0) : (y0 + d);
                    var by2 = has(rr + 1, cc) ? (has(rr + 1, cc + 1) ? y1 + d : y1) : (y1 - d);
                    pathParts.push("M" + (x1 - d) + "," + ty2 + " L" + (x1 - d) + "," + by2);
                }
            }

            linesGroup.appendChild(svgEl("path", {
                d: pathParts.join(" "),
                fill: "none",
                stroke: "#000000",
                "stroke-width": 1.15,
                "stroke-dasharray": "3.4,2.2"
            }));

            var head = cells[0];
            var sumStr = String(sum);
            var holeW = sumStr.length >= 3 ? 21 : (sumStr.length === 2 ? 15.5 : 10);
            mask.appendChild(svgEl("rect", {
                x: pad + head[1] * S + 1.2,
                y: pad + head[0] * S + 1.2,
                width: holeW,
                height: 12.2,
                fill: "#000000"
            }));

            var sumText = svgEl("text", {
                x: pad + head[1] * S + 3,
                y: pad + head[0] * S + 11.4,
                "font-family": "Inter, Arial, sans-serif",
                "font-size": 10.5,
                "font-weight": 700,
                fill: "#000000"
            });
            sumText.textContent = sumStr;
            labelsGroup.appendChild(sumText);
        }

        defs.appendChild(mask);
        svg.appendChild(defs);
        svg.appendChild(linesGroup);
        svg.appendChild(labelsGroup);

        if (givens) {
            for (var gr = 0; gr < 9; gr++) {
                for (var gc = 0; gc < 9; gc++) {
                    var gch = givens.charAt(gr * 9 + gc);
                    if (gch >= "1" && gch <= "9") {
                        // Positioned below the top-left sum label clearance (13.4px) and above the bottom wall (38.8px)
                        var gt = svgEl("text", {
                            x: pad + gc * S + S / 2,
                            y: pad + gr * S + 31.5,
                            "text-anchor": "middle",
                            "font-family": "Inter, Arial, sans-serif",
                            "font-size": 21,
                            "font-weight": 700,
                            fill: "#000000"
                        });
                        gt.textContent = gch;
                        svg.appendChild(gt);
                    }
                }
            }
        }

        svg.appendChild(svgEl("rect", {
            x: pad, y: pad, width: total, height: total,
            fill: "none", stroke: "#000000", "stroke-width": 3.0
        }));

        return svg;
    }

    function parseClueNums(raw) {
        var tokens = String(raw || "").trim().split(/\s+/).filter(Boolean);
        return tokens.length ? tokens : ["0"];
    }

    function buildDailyNonogramSvg(entry, dateStr) {
        var rowLines = (entry && Array.isArray(entry.r)) ? entry.r : [];
        var colLines = (entry && Array.isArray(entry.c)) ? entry.c : [];
        var rows = rowLines.length || 10;
        var cols = colLines.length || 10;

        var parsedRows = rowLines.map(parseClueNums);
        var parsedCols = colLines.map(parseClueNums);
        var maxRowClues = 1;
        var maxColClues = 1;
        for (var r0 = 0; r0 < parsedRows.length; r0++) {
            if (parsedRows[r0].length > maxRowClues) maxRowClues = parsedRows[r0].length;
        }
        for (var c0 = 0; c0 < parsedCols.length; c0++) {
            if (parsedCols[c0].length > maxColClues) maxColClues = parsedCols[c0].length;
        }

        var cell = rows <= 10 ? 24 : (rows <= 15 ? 18 : (rows <= 20 ? 14 : 12));
        var fontSize = rows <= 10 ? 12 : (rows <= 15 ? 10 : (rows <= 20 ? 8.5 : 7.5));
        var clueStepX = Math.max(fontSize * 1.45, cell * 0.72);
        var clueStepY = Math.max(fontSize * 1.35, cell * 0.68);
        var marginL = Math.max(32, Math.ceil(maxRowClues * clueStepX + 10));
        var marginT = Math.max(32, Math.ceil(maxColClues * clueStepY + 10));
        var pad = 3;
        var gridW = cols * cell;
        var gridH = rows * cell;
        var w = marginL + gridW + pad * 2;
        var h = marginT + gridH + pad * 2;
        var gx = marginL + pad;
        var gy = marginT + pad;

        var label = rows + " by " + cols + " Nonogram puzzle with clues for " + formatFullDate(dateStr);
        var svg = svgEl("svg", {
            viewBox: "0 0 " + w + " " + h,
            role: "img",
            "aria-label": label
        });
        appendSvgTitle(svg, label);

        svg.appendChild(svgEl("rect", {
            x: 0, y: 0, width: w, height: h, fill: "#ffffff"
        }));

        svg.appendChild(svgEl("rect", {
            x: pad, y: gy, width: marginL, height: gridH,
            fill: "none", stroke: "#475569", "stroke-width": 1.0
        }));
        svg.appendChild(svgEl("rect", {
            x: gx, y: pad, width: gridW, height: marginT,
            fill: "none", stroke: "#475569", "stroke-width": 1.0
        }));

        for (var rr = 1; rr < rows; rr++) {
            var ry = gy + rr * cell;
            var majorRow = rr % 5 === 0;
            svg.appendChild(svgEl("line", {
                x1: pad, y1: ry, x2: gx, y2: ry,
                stroke: majorRow ? "#475569" : "#cbd5e1",
                "stroke-width": majorRow ? 1.1 : 0.6
            }));
        }
        for (var cc = 1; cc < cols; cc++) {
            var cx = gx + cc * cell;
            var majorCol = cc % 5 === 0;
            svg.appendChild(svgEl("line", {
                x1: cx, y1: pad, x2: cx, y2: gy,
                stroke: majorCol ? "#475569" : "#cbd5e1",
                "stroke-width": majorCol ? 1.1 : 0.6
            }));
        }

        for (var r = 0; r < rows; r++) {
            var rClues = parsedRows[r] || ["0"];
            for (var ri = 0; ri < rClues.length; ri++) {
                var tx = gx - 5 - (rClues.length - 1 - ri) * clueStepX;
                var ty = gy + r * cell + cell / 2 + fontSize * 0.35;
                var rt = svgEl("text", {
                    x: tx,
                    y: ty,
                    "text-anchor": "end",
                    "font-family": "Inter, Arial, sans-serif",
                    "font-size": fontSize,
                    "font-weight": 700,
                    fill: "#000000"
                });
                rt.textContent = rClues[ri];
                svg.appendChild(rt);
            }
        }

        for (var c = 0; c < cols; c++) {
            var cClues = parsedCols[c] || ["0"];
            for (var ci = 0; ci < cClues.length; ci++) {
                var colX = gx + c * cell + cell / 2;
                var colY = gy - 5 - (cClues.length - 1 - ci) * clueStepY;
                var ct = svgEl("text", {
                    x: colX,
                    y: colY,
                    "text-anchor": "middle",
                    "font-family": "Inter, Arial, sans-serif",
                    "font-size": fontSize,
                    "font-weight": 700,
                    fill: "#000000"
                });
                ct.textContent = cClues[ci];
                svg.appendChild(ct);
            }
        }

        for (var gr = 1; gr < rows; gr++) {
            var y = gy + gr * cell;
            var majorR = gr % 5 === 0;
            svg.appendChild(svgEl("line", {
                x1: gx, y1: y, x2: gx + gridW, y2: y,
                stroke: majorR ? "#000000" : "#475569",
                "stroke-width": majorR ? 2.0 : 0.75
            }));
        }
        for (var gc = 1; gc < cols; gc++) {
            var x = gx + gc * cell;
            var majorC = gc % 5 === 0;
            svg.appendChild(svgEl("line", {
                x1: x, y1: gy, x2: x, y2: gy + gridH,
                stroke: majorC ? "#000000" : "#475569",
                "stroke-width": majorC ? 2.0 : 0.75
            }));
        }
        svg.appendChild(svgEl("rect", {
            x: gx, y: gy, width: gridW, height: gridH,
            fill: "none", stroke: "#000000", "stroke-width": 2.6
        }));

        return svg;
    }

    function buildNonogramSolutionSvg(solRows, label) {
        var rows = solRows.length;
        var cols = rows > 0 ? solRows[0].length : 0;
        var cell = 18;
        var pad = 3;
        var gridW = cols * cell;
        var gridH = rows * cell;
        var aria = label || ("Solved " + rows + " by " + cols + " Nonogram");

        var svg = svgEl("svg", {
            viewBox: "0 0 " + (gridW + pad * 2) + " " + (gridH + pad * 2),
            role: "img",
            "aria-label": aria,
            "shape-rendering": "crispEdges"
        });
        appendSvgTitle(svg, aria);

        svg.appendChild(svgEl("rect", {
            x: pad, y: pad, width: gridW, height: gridH, fill: "#ffffff"
        }));

        for (var r = 0; r < rows; r++) {
            var rowStr = solRows[r];
            for (var c = 0; c < cols; c++) {
                if (rowStr.charAt(c) === "#") {
                    svg.appendChild(svgEl("rect", {
                        x: pad + c * cell,
                        y: pad + r * cell,
                        width: cell,
                        height: cell,
                        fill: "#0f172a"
                    }));
                }
            }
        }

        for (var gr = 1; gr < rows; gr++) {
            var y = pad + gr * cell;
            var majorR = gr % 5 === 0;
            svg.appendChild(svgEl("line", {
                x1: pad, y1: y, x2: pad + gridW, y2: y,
                stroke: majorR ? "#475569" : "#cbd5e1",
                "stroke-width": majorR ? 1.5 : 0.65
            }));
        }
        for (var gc = 1; gc < cols; gc++) {
            var x = pad + gc * cell;
            var majorC = gc % 5 === 0;
            svg.appendChild(svgEl("line", {
                x1: x, y1: pad, x2: x, y2: pad + gridH,
                stroke: majorC ? "#475569" : "#cbd5e1",
                "stroke-width": majorC ? 1.5 : 0.65
            }));
        }

        svg.appendChild(svgEl("rect", {
            x: pad, y: pad, width: gridW, height: gridH,
            fill: "none", stroke: "#000000", "stroke-width": 2.4
        }));

        return svg;
    }

    function buildBlankNonogramSvg(size, clueSlots) {
        var cell = size <= 10 ? 22 : (size <= 15 ? 16 : (size <= 20 ? 13.5 : 11.5));
        var clueStep = cell * 0.86;
        var margin = clueSlots * clueStep;
        var grid = size * cell;
        var pad = 3;
        var total = margin + grid + pad * 2;
        var gx = pad + margin;
        var gy = pad + margin;

        var label = "Blank " + size + " by " + size + " Nonogram grid with empty clue areas";
        var svg = svgEl("svg", {
            viewBox: "0 0 " + total.toFixed(1) + " " + total.toFixed(1),
            role: "img",
            "aria-label": label
        });
        appendSvgTitle(svg, label);

        svg.appendChild(svgEl("rect", {
            x: 0, y: 0, width: total, height: total, fill: "#ffffff"
        }));

        for (var ls = 1; ls < clueSlots; ls++) {
            var lx = pad + ls * clueStep;
            svg.appendChild(svgEl("line", {
                x1: lx.toFixed(2), y1: gy, x2: lx.toFixed(2), y2: gy + grid,
                stroke: "#cbd5e1", "stroke-width": 0.6
            }));
        }
        for (var ts = 1; ts < clueSlots; ts++) {
            var ty = pad + ts * clueStep;
            svg.appendChild(svgEl("line", {
                x1: gx, y1: ty.toFixed(2), x2: gx + grid, y2: ty.toFixed(2),
                stroke: "#cbd5e1", "stroke-width": 0.6
            }));
        }

        for (var gr = 1; gr < size; gr++) {
            var y = gy + gr * cell;
            var majorR = gr % 5 === 0;
            svg.appendChild(svgEl("line", {
                x1: pad, y1: y.toFixed(2), x2: gx, y2: y.toFixed(2),
                stroke: majorR ? "#475569" : "#94a3b8",
                "stroke-width": majorR ? 1.05 : 0.6
            }));
            svg.appendChild(svgEl("line", {
                x1: gx, y1: y.toFixed(2), x2: gx + grid, y2: y.toFixed(2),
                stroke: majorR ? "#000000" : "#475569",
                "stroke-width": majorR ? 1.9 : 0.75
            }));
        }
        for (var gc = 1; gc < size; gc++) {
            var x = gx + gc * cell;
            var majorC = gc % 5 === 0;
            svg.appendChild(svgEl("line", {
                x1: x.toFixed(2), y1: pad, x2: x.toFixed(2), y2: gy,
                stroke: majorC ? "#475569" : "#94a3b8",
                "stroke-width": majorC ? 1.05 : 0.6
            }));
            svg.appendChild(svgEl("line", {
                x1: x.toFixed(2), y1: gy, x2: x.toFixed(2), y2: gy + grid,
                stroke: majorC ? "#000000" : "#475569",
                "stroke-width": majorC ? 1.9 : 0.75
            }));
        }

        svg.appendChild(svgEl("rect", {
            x: pad, y: gy, width: margin, height: grid,
            fill: "none", stroke: "#334155", "stroke-width": 1.1
        }));
        svg.appendChild(svgEl("rect", {
            x: gx, y: pad, width: grid, height: margin,
            fill: "none", stroke: "#334155", "stroke-width": 1.1
        }));

        svg.appendChild(svgEl("rect", {
            x: gx, y: gy, width: grid, height: grid,
            fill: "none", stroke: "#000000", "stroke-width": 2.5
        }));

        return svg;
    }

    function createPageFooter() {
        var p = document.createElement("p");
        p.className = "pr-page-footer";
        p.textContent = "puzzlesolver.xyz";
        return p;
    }

    function clearPrintMode() {
        document.body.classList.remove("print-daily");
        document.body.classList.remove("print-blank");
    }

    function triggerPrint(modeClass) {
        clearPrintMode();
        if (modeClass) {
            document.body.classList.add(modeClass);
        }
        openAnswerDetailsForPrint();
        window.print();
    }

    // Track closed <details> state around print so answer key always prints when enabled
    var detailsRestoreList = [];

    function openAnswerDetailsForPrint() {
        detailsRestoreList = [];
        var answerIds = ["daily-answer-details", "pk-answer-details"];
        for (var i = 0; i < answerIds.length; i++) {
            var el = document.getElementById(answerIds[i]);
            if (el && !el.hidden && !el.open) {
                detailsRestoreList.push(el);
                el.open = true;
            }
        }
    }

    function restoreAnswerDetailsAfterPrint() {
        for (var i = 0; i < detailsRestoreList.length; i++) {
            detailsRestoreList[i].open = false;
        }
        detailsRestoreList = [];
    }

    window.addEventListener("beforeprint", openAnswerDetailsForPrint);
    window.addEventListener("afterprint", function () {
        restoreAnswerDetailsAfterPrint();
        clearPrintMode();
    });

    // ======================== DAILY PRINTABLE PAGE (/printable-puzzles) ========================
    function initDailyAndBlankPage() {
        var dateInputEl = document.getElementById("daily-date-input");
        var chkClassicEl = document.getElementById("chk-classic");
        var chkKillerEl = document.getElementById("chk-killer");
        var chkNonogramEl = document.getElementById("chk-nonogram");
        var perPageEl = document.getElementById("per-page-select");
        var chkAnswersEl = document.getElementById("chk-daily-answers");
        var printDailyBtn = document.getElementById("btn-print-daily");
        var dailyStatusEl = document.getElementById("daily-print-status");
        var dailySheetEl = document.getElementById("daily-print-sheet");
        var dailyAnswerDetailsEl = document.getElementById("daily-answer-details");
        var dailyAnswerSheetEl = document.getElementById("daily-answer-sheet");

        var blankSelectEl = document.getElementById("blank-grid-select");
        var printBlankBtn = document.getElementById("btn-print-blank");
        var blankSheetEl = document.getElementById("blank-print-sheet");

        var monthCache = {};
        var loadSeq = 0;

        function fetchMonth(ym) {
            if (monthCache[ym]) {
                return Promise.resolve(monthCache[ym]);
            }
            return window.fetch("/daily-data/" + ym + ".json", { credentials: "same-origin" })
                .then(function (res) {
                    if (!res.ok) throw new Error("HTTP " + res.status);
                    return res.json();
                })
                .then(function (data) {
                    if (!data || typeof data !== "object" || Array.isArray(data)) {
                        throw new Error("Invalid data");
                    }
                    monthCache[ym] = data;
                    return data;
                });
        }

        function showStatus(msg, isInfo) {
            if (!dailyStatusEl) return;
            dailyStatusEl.textContent = msg;
            dailyStatusEl.classList.toggle("is-info", Boolean(isInfo));
            dailyStatusEl.hidden = false;
        }

        function hideStatus() {
            if (!dailyStatusEl) return;
            dailyStatusEl.textContent = "";
            dailyStatusEl.hidden = true;
        }

        function getSelectedModes() {
            var selected = [];
            if (chkClassicEl.checked) selected.push("classic");
            if (chkKillerEl.checked) selected.push("killer");
            if (chkNonogramEl.checked) selected.push("nonogram");
            return selected;
        }

        function getPuzzleMeta(mode, entry) {
            if (mode === "classic") {
                return (entry && entry.level) ? String(entry.level) : "9\u00d79";
            }
            if (mode === "killer") {
                var count = (entry && Array.isArray(entry.c)) ? entry.c.length : 0;
                return count + (count === 1 ? " cage" : " cages");
            }
            var rLen = (entry && Array.isArray(entry.r)) ? entry.r.length : 0;
            var cLen = (entry && Array.isArray(entry.c)) ? entry.c.length : 0;
            return rLen + "\u00d7" + cLen;
        }

        function clearDailyAnswers() {
            if (!dailyAnswerDetailsEl || !dailyAnswerSheetEl) return;
            dailyAnswerSheetEl.textContent = "";
            dailyAnswerDetailsEl.open = false;
            dailyAnswerDetailsEl.hidden = true;
        }

        function renderDailyAnswers(items, dateStr) {
            if (!dailyAnswerDetailsEl || !dailyAnswerSheetEl) return;
            if (!chkAnswersEl || !chkAnswersEl.checked || items.length === 0) {
                clearDailyAnswers();
                return;
            }

            dailyAnswerSheetEl.textContent = "";
            var fullDate = formatFullDate(dateStr);

            var pageEl = document.createElement("div");
            pageEl.className = "pr-page pr-answer-page";

            var heading = document.createElement("h3");
            heading.className = "pr-answer-title";
            heading.textContent = "Answers \u2014 " + fullDate;
            pageEl.appendChild(heading);

            var gridEl = document.createElement("div");
            gridEl.className = "pr-daily-answer-grid";
            gridEl.setAttribute("data-count", String(items.length));

            for (var i = 0; i < items.length; i++) {
                var item = items[i];
                var def = item.def;
                var entryObj = item.entry;

                var card = document.createElement("div");
                card.className = "pr-answer-card";

                var labelEl = document.createElement("p");
                labelEl.className = "pr-answer-label";
                labelEl.textContent = def.name;
                card.appendChild(labelEl);

                var sol = null;
                if (def.mode === "classic") {
                    sol = solveClassic(entryObj.g || "");
                } else if (def.mode === "killer") {
                    sol = solveKiller(entryObj.c || [], entryObj.g || "");
                } else {
                    sol = solveNonogram(entryObj.r || [], entryObj.c || []);
                }

                if (sol) {
                    var box = document.createElement("div");
                    box.className = "pr-answer-svg-box" + (def.mode === "nonogram" ? " is-nono" : "");
                    if (def.mode === "nonogram") {
                        box.appendChild(buildNonogramSolutionSvg(sol, def.name + " solution for " + fullDate));
                    } else {
                        box.appendChild(buildClassicSudokuSvg(sol, {
                            givens: def.mode === "classic" ? (entryObj.g || "") : "",
                            ariaLabel: def.name + " solution for " + fullDate
                        }));
                    }
                    card.appendChild(box);
                } else {
                    var fail = document.createElement("p");
                    fail.className = "pr-answer-fail";
                    fail.textContent = "Could not compute this solution within 2 seconds. Open the puzzle online to check it.";
                    card.appendChild(fail);
                }

                gridEl.appendChild(card);
            }

            pageEl.appendChild(gridEl);
            pageEl.appendChild(createPageFooter());
            dailyAnswerSheetEl.appendChild(pageEl);
            dailyAnswerDetailsEl.hidden = false;
            dailyAnswerDetailsEl.open = false;
        }

        function renderDailySheet() {
            var todayStr = getTodayStr();
            var maxAllowed = todayStr > LAST_DATE ? LAST_DATE : todayStr;
            var selectedModes = getSelectedModes();
            var perPage = perPageEl.value === "2" ? 2 : 1;
            dailySheetEl.setAttribute("data-per-page", String(perPage));

            if (todayStr < FIRST_DATE) {
                printDailyBtn.disabled = true;
                dailySheetEl.textContent = "";
                clearDailyAnswers();
                showStatus("Daily puzzles start on December 27, 2026.", true);
                return;
            }

            if (selectedModes.length === 0) {
                printDailyBtn.disabled = true;
                dailySheetEl.textContent = "";
                clearDailyAnswers();
                showStatus("Select at least one puzzle type to preview and print.", true);
                return;
            }

            var dateStr = dateInputEl.value;
            if (!isValidDateStr(dateStr)) {
                printDailyBtn.disabled = true;
                dailySheetEl.textContent = "";
                clearDailyAnswers();
                showStatus("Please enter a valid date between December 27, 2026 and " + formatFullDate(maxAllowed) + ".", false);
                return;
            }
            if (dateStr > todayStr) {
                printDailyBtn.disabled = true;
                dailySheetEl.textContent = "";
                clearDailyAnswers();
                showStatus("Future puzzles are not available yet. Pick today or an earlier date.", false);
                return;
            }
            if (dateStr < FIRST_DATE || dateStr > LAST_DATE) {
                printDailyBtn.disabled = true;
                dailySheetEl.textContent = "";
                clearDailyAnswers();
                showStatus("Daily puzzles are available from December 27, 2026 through December 31, 2027.", false);
                return;
            }

            hideStatus();
            var seq = ++loadSeq;
            var ym = dateStr.slice(0, 7);

            fetchMonth(ym).then(function (data) {
                if (seq !== loadSeq) return;
                var dayData = data[dateStr];
                if (!dayData || typeof dayData !== "object") {
                    printDailyBtn.disabled = true;
                    dailySheetEl.textContent = "";
                    clearDailyAnswers();
                    showStatus("Couldn't load puzzles for " + formatFullDate(dateStr) + ". Please try another date or reload the page.", false);
                    return;
                }

                var items = [];
                for (var i = 0; i < PUZZLE_TYPES.length; i++) {
                    var p = PUZZLE_TYPES[i];
                    if (selectedModes.indexOf(p.mode) === -1) continue;
                    var entry = dayData[p.mode];
                    if (!entry) continue;
                    items.push({ def: p, entry: entry });
                }

                if (items.length === 0) {
                    printDailyBtn.disabled = true;
                    dailySheetEl.textContent = "";
                    clearDailyAnswers();
                    showStatus("No matching puzzles were found for " + formatFullDate(dateStr) + ".", false);
                    return;
                }

                dailySheetEl.textContent = "";
                var fullDate = formatFullDate(dateStr);

                for (var idx = 0; idx < items.length; idx += perPage) {
                    var pageEl = document.createElement("div");
                    pageEl.className = "pr-page";

                    var sliceEnd = Math.min(items.length, idx + perPage);
                    for (var j = idx; j < sliceEnd; j++) {
                        var item = items[j];
                        var def = item.def;
                        var entryObj = item.entry;

                        var card = document.createElement("div");
                        card.className = "pr-item";

                        var head = document.createElement("div");
                        head.className = "pr-item-head";

                        var title = document.createElement("h3");
                        title.className = "pr-item-title";
                        title.textContent = def.name + " \u2014 " + fullDate;
                        head.appendChild(title);

                        var meta = document.createElement("p");
                        meta.className = "pr-item-meta";
                        meta.textContent = getPuzzleMeta(def.mode, entryObj);
                        head.appendChild(meta);

                        card.appendChild(head);

                        var svgBox = document.createElement("div");
                        svgBox.className = "pr-svg-box" + (def.mode === "nonogram" ? " is-nono" : "");
                        if (def.mode === "classic") {
                            svgBox.appendChild(buildClassicSudokuSvg(entryObj.g || "", {
                                notes: false,
                                ariaLabel: "Classic Sudoku puzzle for " + fullDate + ", " + getPuzzleMeta("classic", entryObj)
                            }));
                        } else if (def.mode === "killer") {
                            svgBox.appendChild(buildKillerSudokuSvg(entryObj, dateStr));
                        } else {
                            svgBox.appendChild(buildDailyNonogramSvg(entryObj, dateStr));
                        }
                        card.appendChild(svgBox);

                        var onlineLink = document.createElement("a");
                        onlineLink.className = "pr-online-link";
                        onlineLink.href = def.route + "#daily=" + dateStr;
                        onlineLink.textContent = "Play or check this puzzle online";
                        card.appendChild(onlineLink);

                        pageEl.appendChild(card);
                    }

                    pageEl.appendChild(createPageFooter());
                    dailySheetEl.appendChild(pageEl);
                }

                renderDailyAnswers(items, dateStr);
                printDailyBtn.disabled = false;
            }).catch(function () {
                if (seq !== loadSeq) return;
                printDailyBtn.disabled = true;
                dailySheetEl.textContent = "";
                clearDailyAnswers();
                showStatus("Couldn't load the daily puzzles. Check your connection and try again.", false);
            });
        }

        function renderBlankSheet() {
            if (!blankSelectEl || !blankSheetEl) return;
            var key = blankSelectEl.value;
            var spec = BLANK_SPECS[key] || BLANK_SPECS.sudoku;

            blankSheetEl.textContent = "";
            blankSheetEl.setAttribute("data-per-page", "1");

            var pageEl = document.createElement("div");
            pageEl.className = "pr-page";

            var card = document.createElement("div");
            card.className = "pr-item";

            var head = document.createElement("div");
            head.className = "pr-item-head";

            var title = document.createElement("h3");
            title.className = "pr-item-title";
            title.textContent = spec.title;
            head.appendChild(title);

            var meta = document.createElement("p");
            meta.className = "pr-item-meta";
            meta.textContent = spec.meta;
            head.appendChild(meta);

            card.appendChild(head);

            var svgBox = document.createElement("div");
            svgBox.className = "pr-svg-box" + (spec.kind === "nonogram" ? " is-nono" : "");
            if (spec.kind === "sudoku") {
                svgBox.appendChild(buildClassicSudokuSvg("", {
                    notes: spec.notes,
                    ariaLabel: spec.title
                }));
            } else {
                svgBox.appendChild(buildBlankNonogramSvg(spec.size, spec.clueSlots));
            }
            card.appendChild(svgBox);

            pageEl.appendChild(card);
            pageEl.appendChild(createPageFooter());
            blankSheetEl.appendChild(pageEl);
        }

        if (dateInputEl && chkClassicEl && chkKillerEl && chkNonogramEl && perPageEl && printDailyBtn && dailySheetEl) {
            var initToday = getTodayStr();
            var initMax = initToday > LAST_DATE ? LAST_DATE : initToday;
            dateInputEl.min = FIRST_DATE;
            dateInputEl.max = initMax >= FIRST_DATE ? initMax : FIRST_DATE;
            if (initToday >= FIRST_DATE && initToday <= LAST_DATE) {
                dateInputEl.value = initToday;
            } else if (initToday > LAST_DATE) {
                dateInputEl.value = LAST_DATE;
            } else {
                dateInputEl.value = FIRST_DATE;
            }

            dateInputEl.addEventListener("change", renderDailySheet);
            chkClassicEl.addEventListener("change", renderDailySheet);
            chkKillerEl.addEventListener("change", renderDailySheet);
            chkNonogramEl.addEventListener("change", renderDailySheet);
            perPageEl.addEventListener("change", renderDailySheet);
            if (chkAnswersEl) {
                chkAnswersEl.addEventListener("change", renderDailySheet);
            }

            printDailyBtn.addEventListener("click", function () {
                if (printDailyBtn.disabled) return;
                triggerPrint("print-daily");
            });

            renderDailySheet();
        }

        if (blankSelectEl && blankSheetEl) {
            blankSelectEl.addEventListener("change", renderBlankSheet);
            if (printBlankBtn) {
                printBlankBtn.addEventListener("click", function () {
                    triggerPrint("print-blank");
                });
            }
        }
    }

    // ======================== KILLER PACK PAGE (/printable-killer-sudoku) ========================
    function initKillerPackPage() {
        var sheetEl = document.getElementById("pk-sheet");
        var checksWrapEl = document.getElementById("pk-puzzle-checks");
        var btnAllEl = document.getElementById("pk-btn-all");
        var btnNoneEl = document.getElementById("pk-btn-none");
        var perPageEl = document.getElementById("pk-per-page");
        var chkAnswersEl = document.getElementById("pk-chk-answers");
        var printBtnEl = document.getElementById("pk-btn-print");
        var statusEl = document.getElementById("pk-status");
        var answerDetailsEl = document.getElementById("pk-answer-details");
        var answerSheetEl = document.getElementById("pk-answer-sheet");
        var levelRadios = document.querySelectorAll('input[name="pk-level"]');

        if (!sheetEl || !checksWrapEl || !perPageEl || !printBtnEl || levelRadios.length === 0) {
            return;
        }

        var packData = null;
        var currentLevel = "easy";
        var puzzleCheckboxes = [];

        function getLevelFromHash() {
            var h = String(window.location.hash || "").replace(/^#/, "").toLowerCase();
            if (h === "easy" || h === "medium" || h === "hard") return h;
            return null;
        }

        function setLevelRadioUI(level) {
            for (var i = 0; i < levelRadios.length; i++) {
                levelRadios[i].checked = levelRadios[i].value === level;
            }
        }

        function showPkStatus(msg, isInfo) {
            if (!statusEl) return;
            statusEl.textContent = msg;
            statusEl.classList.toggle("is-info", Boolean(isInfo));
            statusEl.hidden = false;
        }

        function hidePkStatus() {
            if (!statusEl) return;
            statusEl.textContent = "";
            statusEl.hidden = true;
        }

        function buildPuzzleCheckboxes(level) {
            checksWrapEl.textContent = "";
            puzzleCheckboxes = [];
            var prefix = level === "medium" ? "M" : (level === "hard" ? "H" : "E");
            var list = (packData && Array.isArray(packData[level])) ? packData[level] : null;
            var count = list ? list.length : 8;

            for (var i = 0; i < count; i++) {
                var id = list && list[i] && list[i].id ? String(list[i].id) : (prefix + (i + 1));
                var label = document.createElement("label");
                label.className = "pr-check pk-puzzle-check";

                var cb = document.createElement("input");
                cb.type = "checkbox";
                cb.value = id;
                cb.checked = true;
                cb.addEventListener("change", renderKillerSheet);

                var span = document.createElement("span");
                span.textContent = id;

                label.appendChild(cb);
                label.appendChild(span);
                checksWrapEl.appendChild(label);
                puzzleCheckboxes.push(cb);
            }
        }

        function getSelectedIds() {
            var ids = {};
            for (var i = 0; i < puzzleCheckboxes.length; i++) {
                if (puzzleCheckboxes[i].checked) {
                    ids[puzzleCheckboxes[i].value] = true;
                }
            }
            return ids;
        }

        function clearKillerAnswers() {
            if (!answerDetailsEl || !answerSheetEl) return;
            answerSheetEl.textContent = "";
            answerDetailsEl.open = false;
            answerDetailsEl.hidden = true;
        }

        function countGivens(g) {
            if (typeof g !== "string") return 0;
            var n = 0;
            for (var i = 0; i < g.length; i++) {
                var ch = g.charAt(i);
                if (ch >= "1" && ch <= "9") n++;
            }
            return n;
        }

        function buildPlayOnlineHref(item) {
            // Never include solution ("s") in share link payload
            var payload = {
                v: 1,
                m: "killer",
                g: item.g,
                c: item.c
            };
            return "/killer-sudoku-solver" + encodePuzzleToHash(payload);
        }

        function renderKillerAnswers(selected, levelLabel) {
            if (!answerDetailsEl || !answerSheetEl) return;
            if (!chkAnswersEl || !chkAnswersEl.checked || selected.length === 0) {
                clearKillerAnswers();
                return;
            }

            answerSheetEl.textContent = "";
            for (var start = 0; start < selected.length; start += 8) {
                var pageEl = document.createElement("div");
                pageEl.className = "pr-page pk-answer-page";

                var heading = document.createElement("h3");
                heading.className = "pr-answer-title";
                heading.textContent = "Answers \u2014 " + levelLabel;
                pageEl.appendChild(heading);

                var grid = document.createElement("div");
                grid.className = "pk-answer-grid";

                var end = Math.min(selected.length, start + 8);
                for (var i = start; i < end; i++) {
                    var item = selected[i];
                    var card = document.createElement("div");
                    card.className = "pk-answer-card";

                    var idEl = document.createElement("p");
                    idEl.className = "pr-answer-label";
                    idEl.textContent = item.id;
                    card.appendChild(idEl);

                    var box = document.createElement("div");
                    box.className = "pk-answer-svg-box";
                    box.appendChild(buildClassicSudokuSvg(item.s || "", {
                        givens: item.g || "",
                        ariaLabel: "Solution for Killer Sudoku " + item.id + ", " + levelLabel
                    }));
                    card.appendChild(box);
                    grid.appendChild(card);
                }

                pageEl.appendChild(grid);
                pageEl.appendChild(createPageFooter());
                answerSheetEl.appendChild(pageEl);
            }

            answerDetailsEl.hidden = false;
            answerDetailsEl.open = false;
        }

        function renderKillerSheet() {
            if (!packData) return;
            var list = Array.isArray(packData[currentLevel]) ? packData[currentLevel] : [];
            var selectedMap = getSelectedIds();
            var selected = [];
            for (var i = 0; i < list.length; i++) {
                if (selectedMap[list[i].id]) {
                    selected.push(list[i]);
                }
            }

            var perPage = perPageEl.value === "2" ? 2 : 1;
            sheetEl.setAttribute("data-per-page", String(perPage));

            if (selected.length === 0) {
                printBtnEl.disabled = true;
                sheetEl.textContent = "";
                clearKillerAnswers();
                showPkStatus("Select at least one puzzle to preview and print.", true);
                return;
            }

            hidePkStatus();
            sheetEl.textContent = "";
            var levelLabel = KILLER_LEVEL_LABELS[currentLevel] || currentLevel;

            for (var idx = 0; idx < selected.length; idx += perPage) {
                var pageEl = document.createElement("div");
                pageEl.className = "pr-page";

                var sliceEnd = Math.min(selected.length, idx + perPage);
                for (var j = idx; j < sliceEnd; j++) {
                    var item = selected[j];
                    var card = document.createElement("div");
                    card.className = "pr-item";

                    var head = document.createElement("div");
                    head.className = "pr-item-head";

                    var title = document.createElement("h3");
                    title.className = "pr-item-title";
                    title.textContent = "Killer Sudoku " + item.id + ", " + levelLabel;
                    head.appendChild(title);

                    var cageCount = Array.isArray(item.c) ? item.c.length : 0;
                    var givenCount = countGivens(item.g);
                    var metaParts = [cageCount + (cageCount === 1 ? " cage" : " cages")];
                    metaParts.push(givenCount > 0 ? (givenCount + " given digits") : "No given digits");

                    var meta = document.createElement("p");
                    meta.className = "pr-item-meta";
                    meta.textContent = metaParts.join(" \u00b7 ");
                    head.appendChild(meta);

                    card.appendChild(head);

                    var svgBox = document.createElement("div");
                    svgBox.className = "pr-svg-box";
                    svgBox.appendChild(buildKillerSudokuSvg(item, {
                        id: "pk-" + item.id,
                        givens: item.g || "",
                        ariaLabel: "Killer Sudoku " + item.id + ", " + levelLabel + " puzzle"
                    }));
                    card.appendChild(svgBox);

                    var playLink = document.createElement("a");
                    playLink.className = "pr-online-link";
                    playLink.href = buildPlayOnlineHref(item);
                    playLink.textContent = "Play online";
                    card.appendChild(playLink);

                    pageEl.appendChild(card);
                }

                pageEl.appendChild(createPageFooter());
                sheetEl.appendChild(pageEl);
            }

            renderKillerAnswers(selected, levelLabel);
            printBtnEl.disabled = false;
        }

        function setLevel(level, updateHash) {
            if (level !== "easy" && level !== "medium" && level !== "hard") return;
            currentLevel = level;
            setLevelRadioUI(level);
            buildPuzzleCheckboxes(level);
            if (updateHash && window.location.hash !== "#" + level) {
                window.history.replaceState(null, "", "#" + level);
            }
            renderKillerSheet();
        }

        var initialLevel = getLevelFromHash() || "easy";
        currentLevel = initialLevel;
        setLevelRadioUI(initialLevel);
        buildPuzzleCheckboxes(initialLevel);

        for (var ri = 0; ri < levelRadios.length; ri++) {
            levelRadios[ri].addEventListener("change", function (ev) {
                if (ev.target && ev.target.checked) {
                    setLevel(ev.target.value, true);
                }
            });
        }

        if (btnAllEl) {
            btnAllEl.addEventListener("click", function () {
                for (var i = 0; i < puzzleCheckboxes.length; i++) {
                    puzzleCheckboxes[i].checked = true;
                }
                renderKillerSheet();
            });
        }
        if (btnNoneEl) {
            btnNoneEl.addEventListener("click", function () {
                for (var i = 0; i < puzzleCheckboxes.length; i++) {
                    puzzleCheckboxes[i].checked = false;
                }
                renderKillerSheet();
            });
        }

        perPageEl.addEventListener("change", renderKillerSheet);
        if (chkAnswersEl) {
            chkAnswersEl.addEventListener("change", renderKillerSheet);
        }

        printBtnEl.addEventListener("click", function () {
            if (printBtnEl.disabled) return;
            triggerPrint("");
        });

        window.addEventListener("hashchange", function () {
            var hLevel = getLevelFromHash();
            if (hLevel && hLevel !== currentLevel) {
                setLevel(hLevel, false);
            }
        });

        window.fetch(KILLER_PACK_URL, { credentials: "same-origin" })
            .then(function (res) {
                if (!res.ok) throw new Error("HTTP " + res.status);
                return res.json();
            })
            .then(function (data) {
                if (!data || typeof data !== "object") {
                    throw new Error("Invalid pack data");
                }
                packData = data;
                buildPuzzleCheckboxes(currentLevel);
                renderKillerSheet();
            })
            .catch(function () {
                printBtnEl.disabled = true;
                sheetEl.textContent = "";
                clearKillerAnswers();
                showPkStatus("Couldn't load the Killer Sudoku pack. Check your connection and reload the page.", false);
            });
    }

    initDailyAndBlankPage();
    initKillerPackPage();
})();
