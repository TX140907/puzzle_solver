(function () {
    "use strict";

    var STORAGE_KEY = "puzzle_solver_maker_v1";
    var SHARE_HASH_PREFIX = "#p=";
    var SHARE_HASH_MAX_LENGTH = 8000;
    var MIN_SIZE = 5;
    var MAX_SIZE = 35;
    var MAX_TITLE_LEN = 40;
    var MAX_WORK_DIM = 600;
    var MAX_UNDO = 50;
    var CHECK_DEBOUNCE_MS = 250;
    var SOLVE_TIME_LIMIT_MS = 1200;
    var FIX_TIME_LIMIT_MS = 6000;
    var FIX_MAX_STEPS = 40;
    var SVG_NS = "http://www.w3.org/2000/svg";

    // Default 10x10 heart (uniquely solvable line by line, row 9 empty shows clue 0)
    var DEFAULT_HEART = [
        "0011001100",
        "0111111110",
        "1111111111",
        "1111111111",
        "1111111111",
        "0111111110",
        "0011111100",
        "0001111000",
        "0000110000",
        "0000000000"
    ];

    /* ------------------------------------------------------------------
     * Self-contained solver core (runs on main thread and inside Blob Worker)
     * ------------------------------------------------------------------ */
    function createSolverCore() {
        function normalizeLineClues(raw) {
            var arr;
            if (typeof raw === "string") {
                var trimmed = raw.trim();
                if (!trimmed || trimmed === "0") return [];
                arr = trimmed.split(/\s+/);
            } else if (Array.isArray(raw)) {
                arr = raw;
            } else {
                return [];
            }
            var out = [];
            for (var i = 0; i < arr.length; i++) {
                var v = parseInt(arr[i], 10);
                if (v > 0) out.push(v);
            }
            return out;
        }

        function cluesOf(grid) {
            var rows = grid.length;
            var cols = rows > 0 ? grid[0].length : 0;
            var rowClues = [];
            var colClues = [];
            var r, c, run;
            for (r = 0; r < rows; r++) {
                var rc = [];
                run = 0;
                for (c = 0; c < cols; c++) {
                    if (grid[r][c]) {
                        run++;
                    } else if (run > 0) {
                        rc.push(run);
                        run = 0;
                    }
                }
                if (run > 0) rc.push(run);
                rowClues.push(rc.length ? rc : [0]);
            }
            for (c = 0; c < cols; c++) {
                var cc = [];
                run = 0;
                for (r = 0; r < rows; r++) {
                    if (grid[r][c]) {
                        run++;
                    } else if (run > 0) {
                        cc.push(run);
                        run = 0;
                    }
                }
                if (run > 0) cc.push(run);
                colClues.push(cc.length ? cc : [0]);
            }
            return { rows: rowClues, cols: colClues };
        }

        function sumArray(arr) {
            var s = 0;
            for (var i = 0; i < arr.length; i++) s += arr[i];
            return s;
        }

        // Exact DP line solver using a sentinel empty cell at index L.
        // line: Int8Array length L (-1 unknown, 0 empty, 1 filled).
        // clues: array of positive run lengths (empty array for an empty line).
        // Returns { ok: boolean, changed: boolean }.
        function solveLineDP(line, L, clues, scratch) {
            var K = clues.length;
            var i, changed = false;

            if (K === 0) {
                for (i = 0; i < L; i++) {
                    if (line[i] === 1) return { ok: false, changed: false };
                    if (line[i] === -1) {
                        line[i] = 0;
                        changed = true;
                    }
                }
                return { ok: true, changed: changed };
            }

            // Quick lower bound on needed space
            var minNeeded = K - 1;
            for (i = 0; i < K; i++) minNeeded += clues[i];
            if (minNeeded > L) return { ok: false, changed: false };

            var M = L + 1;       // virtual length with sentinel 0 at index L
            var stride = M + 1;  // valid positions 0..M
            var states = (K + 1) * stride;

            if (scratch.fwd.length < states) {
                scratch.fwd = new Uint8Array(states);
                scratch.bwd = new Uint8Array(states);
            }
            var fwd = scratch.fwd;
            var bwd = scratch.bwd;
            var lineBuf = scratch.lineBuf;
            var prefZero = scratch.prefZero;
            var canZero = scratch.canZero;
            var diffOne = scratch.diffOne;

            for (i = 0; i < states; i++) {
                fwd[i] = 0;
                bwd[i] = 0;
            }
            prefZero[0] = 0;
            for (i = 0; i < L; i++) {
                lineBuf[i] = line[i];
                prefZero[i + 1] = prefZero[i] + (line[i] === 0 ? 1 : 0);
                canZero[i] = 0;
                diffOne[i] = 0;
            }
            lineBuf[L] = 0; // virtual empty separator at end
            prefZero[M] = prefZero[L] + 1;
            diffOne[L] = 0;
            diffOne[M] = 0;

            var k, p, rowOff, nextOff, len, end;

            // Forward pass
            fwd[0] = 1;
            for (k = 0; k <= K; k++) {
                rowOff = k * stride;
                nextOff = (k + 1) * stride;
                len = k < K ? clues[k] : 0;
                for (p = 0; p < M; p++) {
                    if (!fwd[rowOff + p]) continue;
                    if (lineBuf[p] !== 1) {
                        fwd[rowOff + p + 1] = 1;
                    }
                    if (k < K) {
                        end = p + len;
                        if (end <= L && prefZero[end] === prefZero[p] && lineBuf[end] !== 1) {
                            fwd[nextOff + end + 1] = 1;
                        }
                    }
                }
            }

            if (!fwd[K * stride + M]) {
                return { ok: false, changed: false };
            }

            // Backward pass
            bwd[K * stride + M] = 1;
            for (k = K; k >= 0; k--) {
                rowOff = k * stride;
                nextOff = (k + 1) * stride;
                len = k < K ? clues[k] : 0;
                for (p = M - 1; p >= 0; p--) {
                    if (lineBuf[p] !== 1 && bwd[rowOff + p + 1]) {
                        bwd[rowOff + p] = 1;
                    }
                    if (k < K) {
                        end = p + len;
                        if (end <= L && prefZero[end] === prefZero[p] && lineBuf[end] !== 1 && bwd[nextOff + end + 1]) {
                            bwd[rowOff + p] = 1;
                        }
                    }
                }
            }

            // Accumulate cells that can be 0 or 1 in at least one valid line assignment
            for (k = 0; k <= K; k++) {
                rowOff = k * stride;
                nextOff = (k + 1) * stride;
                len = k < K ? clues[k] : 0;
                for (p = 0; p < M; p++) {
                    if (!fwd[rowOff + p]) continue;
                    if (p < L && lineBuf[p] !== 1 && bwd[rowOff + p + 1]) {
                        canZero[p] = 1;
                    }
                    if (k < K) {
                        end = p + len;
                        if (end <= L && prefZero[end] === prefZero[p] && lineBuf[end] !== 1 && bwd[nextOff + end + 1]) {
                            diffOne[p]++;
                            diffOne[end]--;
                            if (end < L) canZero[end] = 1;
                        }
                    }
                }
            }

            var runningOne = 0;
            for (i = 0; i < L; i++) {
                runningOne += diffOne[i];
                var oneOk = runningOne > 0;
                var zeroOk = canZero[i] === 1;
                if (!oneOk && !zeroOk) {
                    return { ok: false, changed: false };
                }
                if (line[i] === -1) {
                    if (oneOk && !zeroOk) {
                        line[i] = 1;
                        changed = true;
                    } else if (zeroOk && !oneOk) {
                        line[i] = 0;
                        changed = true;
                    }
                }
            }

            return { ok: true, changed: changed };
        }

        function makeScratch(maxLen) {
            return {
                fwd: new Uint8Array(2048),
                bwd: new Uint8Array(2048),
                lineBuf: new Int8Array(maxLen + 2),
                tmpLine: new Int8Array(maxLen),
                prefZero: new Int32Array(maxLen + 3),
                canZero: new Uint8Array(maxLen + 1),
                diffOne: new Int32Array(maxLen + 3)
            };
        }

        function propagate(board, rows, cols, rClues, cClues, scratch, initRows, initCols, deadline) {
            var qRow = new Uint8Array(rows);
            var qCol = new Uint8Array(cols);
            var queue = [];
            var i, r, c;

            if (initRows) {
                for (i = 0; i < initRows.length; i++) {
                    r = initRows[i];
                    if (!qRow[r]) {
                        qRow[r] = 1;
                        queue.push(r);
                    }
                }
            } else {
                for (r = 0; r < rows; r++) {
                    qRow[r] = 1;
                    queue.push(r);
                }
            }

            if (initCols) {
                for (i = 0; i < initCols.length; i++) {
                    c = initCols[i];
                    if (!qCol[c]) {
                        qCol[c] = 1;
                        queue.push(rows + c);
                    }
                }
            } else {
                for (c = 0; c < cols; c++) {
                    qCol[c] = 1;
                    queue.push(rows + c);
                }
            }

            var head = 0;
            var tmp = scratch.tmpLine;
            var iter = 0;
            while (head < queue.length) {
                if (deadline > 0 && (++iter & 31) === 0 && Date.now() > deadline) {
                    return { ok: true, timedOut: true };
                }
                var item = queue[head++];
                if (item < rows) {
                    r = item;
                    qRow[r] = 0;
                    var rowOff = r * cols;
                    for (c = 0; c < cols; c++) tmp[c] = board[rowOff + c];
                    var rr = solveLineDP(tmp, cols, rClues[r], scratch);
                    if (!rr.ok) return { ok: false, timedOut: false };
                    if (rr.changed) {
                        for (c = 0; c < cols; c++) {
                            if (board[rowOff + c] !== tmp[c]) {
                                board[rowOff + c] = tmp[c];
                                if (!qCol[c]) {
                                    qCol[c] = 1;
                                    queue.push(rows + c);
                                }
                            }
                        }
                    }
                } else {
                    c = item - rows;
                    qCol[c] = 0;
                    for (r = 0; r < rows; r++) tmp[r] = board[r * cols + c];
                    var cr = solveLineDP(tmp, rows, cClues[c], scratch);
                    if (!cr.ok) return { ok: false, timedOut: false };
                    if (cr.changed) {
                        for (r = 0; r < rows; r++) {
                            if (board[r * cols + c] !== tmp[r]) {
                                board[r * cols + c] = tmp[r];
                                if (!qRow[r]) {
                                    qRow[r] = 1;
                                    queue.push(r);
                                }
                            }
                        }
                    }
                }
            }
            return { ok: true, timedOut: false };
        }

        function boardToGrid(board, rows, cols) {
            var out = [];
            for (var r = 0; r < rows; r++) {
                var row = [];
                var off = r * cols;
                for (var c = 0; c < cols; c++) {
                    row.push(board[off + c] === 1 ? 1 : 0);
                }
                out.push(row);
            }
            return out;
        }

        function countUnknowns(board) {
            var u = 0;
            for (var i = 0; i < board.length; i++) {
                if (board[i] === -1) u++;
            }
            return u;
        }

        // Heuristic: pick unknown cell in the tightest row/column (fewest remaining unknowns,
        // tie-break by clue density and orthogonal known neighbors).
        function pickBranchCell(board, rows, cols, rSums, cSums) {
            var rUnk = new Int32Array(rows);
            var cUnk = new Int32Array(cols);
            var r, c;
            for (r = 0; r < rows; r++) {
                var off = r * cols;
                for (c = 0; c < cols; c++) {
                    if (board[off + c] === -1) {
                        rUnk[r]++;
                        cUnk[c]++;
                    }
                }
            }
            var bestIdx = -1;
            var bestScore = -1e9;
            for (r = 0; r < rows; r++) {
                if (rUnk[r] === 0) continue;
                var rowOff = r * cols;
                var rTight = 1 / (rUnk[r] + 0.5) + rSums[r] / (cols * 4);
                for (c = 0; c < cols; c++) {
                    if (board[rowOff + c] !== -1) continue;
                    var cTight = 1 / (cUnk[c] + 0.5) + cSums[c] / (rows * 4);
                    var adj = 0;
                    if (r > 0 && board[rowOff - cols + c] !== -1) adj++;
                    if (r + 1 < rows && board[rowOff + cols + c] !== -1) adj++;
                    if (c > 0 && board[rowOff + c - 1] !== -1) adj++;
                    if (c + 1 < cols && board[rowOff + c + 1] !== -1) adj++;
                    var minU = rUnk[r] < cUnk[c] ? rUnk[r] : cUnk[c];
                    var score = (rTight + cTight) * 3 - minU * 0.25 + adj * 0.15;
                    if (score > bestScore) {
                        bestScore = score;
                        bestIdx = rowOff + c;
                    }
                }
            }
            return bestIdx;
        }

        function solveClues(rowCluesRaw, colCluesRaw, opts) {
            var options = opts || {};
            var timeLimitMs = typeof options.timeLimitMs === "number" ? options.timeLimitMs : 1200;
            var deadline = timeLimitMs > 0 ? (Date.now() + timeLimitMs) : 0;

            var rows = rowCluesRaw.length;
            var cols = colCluesRaw.length;
            if (rows === 0 || cols === 0) {
                return { count: 0, timedOut: false, lineOnly: false, a: null, b: null };
            }

            var rClues = [];
            var cClues = [];
            var rSums = [];
            var cSums = [];
            var totalR = 0;
            var totalC = 0;
            var i;

            for (i = 0; i < rows; i++) {
                var rc = normalizeLineClues(rowCluesRaw[i]);
                rClues.push(rc);
                var rs = sumArray(rc);
                rSums.push(rs);
                totalR += rs;
            }
            for (i = 0; i < cols; i++) {
                var cc = normalizeLineClues(colCluesRaw[i]);
                cClues.push(cc);
                var cs = sumArray(cc);
                cSums.push(cs);
                totalC += cs;
            }

            if (totalR !== totalC) {
                return { count: 0, timedOut: false, lineOnly: false, a: null, b: null };
            }

            var board = new Int8Array(rows * cols);
            for (i = 0; i < board.length; i++) board[i] = -1;
            var scratch = makeScratch(rows > cols ? rows : cols);

            var init = propagate(board, rows, cols, rClues, cClues, scratch, null, null, deadline);
            if (init.timedOut) {
                return { count: 0, timedOut: true, lineOnly: false, a: null, b: null };
            }
            if (!init.ok) {
                return { count: 0, timedOut: false, lineOnly: false, a: null, b: null };
            }

            if (countUnknowns(board) === 0) {
                return {
                    count: 1,
                    timedOut: false,
                    lineOnly: true,
                    a: boardToGrid(board, rows, cols),
                    b: null
                };
            }

            var solutions = [];
            var timedOut = false;

            function dfs(curBoard) {
                if (solutions.length >= 2) return;
                if (deadline > 0 && Date.now() > deadline) {
                    timedOut = true;
                    return;
                }
                var idx = pickBranchCell(curBoard, rows, cols, rSums, cSums);
                if (idx === -1) {
                    solutions.push(boardToGrid(curBoard, rows, cols));
                    return;
                }
                var r = Math.floor(idx / cols);
                var c = idx % cols;
                var vals = [1, 0];
                for (var vi = 0; vi < 2; vi++) {
                    if (solutions.length >= 2) return;
                    if (deadline > 0 && Date.now() > deadline) {
                        timedOut = true;
                        return;
                    }
                    var next = new Int8Array(curBoard);
                    next[idx] = vals[vi];
                    var pr = propagate(next, rows, cols, rClues, cClues, scratch, [r], [c], deadline);
                    if (pr.timedOut) {
                        timedOut = true;
                        return;
                    }
                    if (!pr.ok) continue;
                    dfs(next);
                }
            }

            dfs(board);

            return {
                count: solutions.length,
                timedOut: timedOut && solutions.length < 2,
                lineOnly: false,
                a: solutions.length > 0 ? solutions[0] : null,
                b: solutions.length > 1 ? solutions[1] : null
            };
        }

        function propagateUnknowns(rowCluesRaw, colCluesRaw, deadline) {
            var rows = rowCluesRaw.length;
            var cols = colCluesRaw.length;
            var rClues = [];
            var cClues = [];
            var i;
            for (i = 0; i < rows; i++) rClues.push(normalizeLineClues(rowCluesRaw[i]));
            for (i = 0; i < cols; i++) cClues.push(normalizeLineClues(colCluesRaw[i]));
            var board = new Int8Array(rows * cols);
            for (i = 0; i < board.length; i++) board[i] = -1;
            var scratch = makeScratch(rows > cols ? rows : cols);
            var pr = propagate(board, rows, cols, rClues, cClues, scratch, null, null, deadline || 0);
            if (pr.timedOut) return { ok: false, timedOut: true, unknowns: rows * cols };
            if (!pr.ok) return { ok: false, timedOut: false, unknowns: rows * cols };
            return { ok: true, timedOut: false, unknowns: countUnknowns(board) };
        }

        function cloneGrid(grid) {
            var out = [];
            for (var r = 0; r < grid.length; r++) out.push(grid[r].slice());
            return out;
        }

        function gridKey(grid) {
            var parts = [];
            for (var r = 0; r < grid.length; r++) parts.push(grid[r].join(""));
            return parts.join("|");
        }

        function gridHasAnyFill(grid) {
            for (var r = 0; r < grid.length; r++) {
                for (var c = 0; c < grid[r].length; c++) {
                    if (grid[r][c]) return true;
                }
            }
            return false;
        }

        function countGridDiffs(a, b) {
            var diffs = 0;
            for (var r = 0; r < a.length; r++) {
                for (var c = 0; c < a[r].length; c++) {
                    if ((a[r][c] ? 1 : 0) !== (b[r][c] ? 1 : 0)) diffs++;
                }
            }
            return diffs;
        }

        function collectFixCandidates(solA, solB, rows, cols) {
            var isAmbig = new Uint8Array(rows * cols);
            var seen = new Uint8Array(rows * cols);
            var list = [];
            var r, c, nr, nc, d;
            var dirs = [[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]];
            for (r = 0; r < rows; r++) {
                for (c = 0; c < cols; c++) {
                    if (solA[r][c] !== solB[r][c]) {
                        isAmbig[r * cols + c] = 1;
                    }
                }
            }
            for (r = 0; r < rows; r++) {
                for (c = 0; c < cols; c++) {
                    if (!isAmbig[r * cols + c]) continue;
                    for (d = 0; d < dirs.length; d++) {
                        nr = r + dirs[d][0];
                        nc = c + dirs[d][1];
                        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
                        var key = nr * cols + nc;
                        if (seen[key]) continue;
                        seen[key] = 1;
                        list.push({ r: nr, c: nc, direct: d === 0 ? 1 : 0 });
                    }
                }
            }
            return list;
        }

        function fixGrid(startGrid, initialCheck, opts, onProgress) {
            var options = opts || {};
            var totalLimitMs = options.timeLimitMs || 6000;
            var maxSteps = options.maxSteps || 40;
            var deadline = Date.now() + totalLimitMs;
            var rows = startGrid.length;
            var cols = startGrid[0].length;
            var work = cloneGrid(startGrid);
            var curRes = initialCheck;
            var visited = {};
            visited[gridKey(work)] = 1;

            if (!curRes || curRes.count !== 2 || !curRes.a || !curRes.b) {
                var c0 = cluesOf(work);
                curRes = solveClues(c0.rows, c0.cols, { timeLimitMs: 1200 });
            }

            if (curRes.count === 1 && !curRes.timedOut) {
                return { fixed: true, grid: work, changed: 0, check: curRes, steps: 0 };
            }

            for (var step = 1; step <= maxSteps; step++) {
                if (Date.now() > deadline) break;
                if (curRes.count !== 2 || !curRes.a || !curRes.b) break;
                if (onProgress) onProgress(step, maxSteps);

                var candidates = collectFixCandidates(curRes.a, curRes.b, rows, cols);
                if (candidates.length === 0) break;

                var best = null;
                var bestUnknowns = 1e9;
                var bestDirect = -1;
                var immediateHit = null;

                for (var i = 0; i < candidates.length; i++) {
                    if (Date.now() > deadline) break;
                    var cand = candidates[i];
                    var r = cand.r;
                    var c = cand.c;
                    work[r][c] = work[r][c] ? 0 : 1;

                    if (!gridHasAnyFill(work)) {
                        work[r][c] = work[r][c] ? 0 : 1;
                        continue;
                    }

                    var key = gridKey(work);
                    if (visited[key]) {
                        work[r][c] = work[r][c] ? 0 : 1;
                        continue;
                    }

                    var testClues = cluesOf(work);
                    var prop = propagateUnknowns(testClues.rows, testClues.cols, deadline);
                    if (prop.timedOut) {
                        work[r][c] = work[r][c] ? 0 : 1;
                        break;
                    }
                    if (prop.ok) {
                        if (prop.unknowns === 0) {
                            immediateHit = { r: r, c: c, key: key, clues: testClues };
                            work[r][c] = work[r][c] ? 0 : 1;
                            break;
                        }
                        if (prop.unknowns < bestUnknowns || (prop.unknowns === bestUnknowns && cand.direct > bestDirect)) {
                            bestUnknowns = prop.unknowns;
                            bestDirect = cand.direct;
                            best = { r: r, c: c, key: key, clues: testClues };
                        }
                    }

                    work[r][c] = work[r][c] ? 0 : 1;
                }

                var chosen = immediateHit || best;
                if (!chosen) break;

                work[chosen.r][chosen.c] = work[chosen.r][chosen.c] ? 0 : 1;
                visited[chosen.key] = 1;

                if (immediateHit) {
                    var verify = {
                        count: 1,
                        timedOut: false,
                        lineOnly: true,
                        a: cloneGrid(work),
                        b: null
                    };
                    return {
                        fixed: true,
                        grid: work,
                        changed: countGridDiffs(startGrid, work),
                        check: verify,
                        steps: step
                    };
                }

                var remaining = deadline - Date.now();
                if (remaining < 100) break;
                var checkLimit = remaining < 1200 ? remaining : 1200;
                curRes = solveClues(chosen.clues.rows, chosen.clues.cols, { timeLimitMs: checkLimit });
                if (curRes.count === 1 && !curRes.timedOut) {
                    return {
                        fixed: true,
                        grid: work,
                        changed: countGridDiffs(startGrid, work),
                        check: curRes,
                        steps: step
                    };
                }
            }

            return {
                fixed: false,
                grid: startGrid,
                changed: 0,
                check: initialCheck,
                steps: maxSteps
            };
        }

        return {
            solveClues: solveClues,
            cluesOf: cluesOf,
            propagateUnknowns: propagateUnknowns,
            fixGrid: fixGrid
        };
    }

    var localCore = createSolverCore();

    /* ------------------------------------------------------------------
     * Image conversion (pure function, exposed via window.NonogramMaker)
     * ------------------------------------------------------------------ */
    function computeOtsuThreshold(gray) {
        var hist = new Int32Array(256);
        var total = gray.length;
        if (total === 0) return 128;
        var i;
        for (i = 0; i < total; i++) hist[gray[i]]++;

        var sumAll = 0;
        for (i = 0; i < 256; i++) sumAll += i * hist[i];

        var sumB = 0;
        var wB = 0;
        var bestVar = -1;
        var bestT = 128;
        for (i = 0; i < 255; i++) {
            wB += hist[i];
            if (wB === 0) continue;
            var wF = total - wB;
            if (wF === 0) break;
            sumB += i * hist[i];
            var mB = sumB / wB;
            var mF = (sumAll - sumB) / wF;
            var diff = mB - mF;
            var v = wB * wF * diff * diff;
            if (v > bestVar) {
                bestVar = v;
                bestT = i;
            }
        }
        return bestT;
    }

    function analyzeImageData(imageData, w, h) {
        var data = imageData && imageData.data ? imageData.data : imageData;
        var width = (imageData && imageData.width) ? imageData.width : w;
        var height = (imageData && imageData.height) ? imageData.height : h;
        var n = width * height;
        var gray = new Uint8Array(n);
        var i, p;
        for (i = 0; i < n; i++) {
            p = i * 4;
            var a = data[p + 3] / 255;
            var r = data[p] * a + 255 * (1 - a);
            var g = data[p + 1] * a + 255 * (1 - a);
            var b = data[p + 2] * a + 255 * (1 - a);
            gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
        }

        var otsu = computeOtsuThreshold(gray);

        // Determine background side from perimeter pixels
        var darkBorder = 0;
        var totalBorder = 0;
        var x, y;
        for (x = 0; x < width; x++) {
            totalBorder++;
            if (gray[x] <= otsu) darkBorder++;
            if (height > 1) {
                totalBorder++;
                if (gray[(height - 1) * width + x] <= otsu) darkBorder++;
            }
        }
        for (y = 1; y < height - 1; y++) {
            totalBorder++;
            if (gray[y * width] <= otsu) darkBorder++;
            if (width > 1) {
                totalBorder++;
                if (gray[y * width + (width - 1)] <= otsu) darkBorder++;
            }
        }
        var bgIsDark = totalBorder > 0 ? (darkBorder > totalBorder * 0.5) : false;
        var defaultThreshold = bgIsDark ? (255 - otsu) : otsu;
        if (defaultThreshold < 1) defaultThreshold = 1;
        if (defaultThreshold > 254) defaultThreshold = 254;

        return {
            width: width,
            height: height,
            gray: gray,
            otsu: otsu,
            bgIsDark: bgIsDark,
            defaultThreshold: defaultThreshold
        };
    }

    function gridFromAnalysis(analysis, opts) {
        var options = opts || {};
        var rows = clampInt(options.rows, MIN_SIZE, MAX_SIZE, 10);
        var cols = clampInt(options.cols, MIN_SIZE, MAX_SIZE, 10);
        var invert = Boolean(options.invert);
        var crop = options.crop !== false;
        var threshold = (typeof options.threshold === "number" && !isNaN(options.threshold))
            ? options.threshold
            : analysis.defaultThreshold;

        var width = analysis.width;
        var height = analysis.height;
        var srcGray = analysis.gray;
        var shouldFlip = analysis.bgIsDark ? !invert : invert;
        var n = width * height;
        var norm = shouldFlip ? new Uint8Array(n) : srcGray;
        var i;
        if (shouldFlip) {
            for (i = 0; i < n; i++) norm[i] = 255 - srcGray[i];
        }

        // Crop to bounding box of subject pixels (pixels darker than threshold)
        var minX = 0;
        var minY = 0;
        var maxX = width - 1;
        var maxY = height - 1;
        if (crop) {
            var bx0 = width, by0 = height, bx1 = -1, by1 = -1;
            var x, y;
            for (y = 0; y < height; y++) {
                var off = y * width;
                for (x = 0; x < width; x++) {
                    if (norm[off + x] < threshold) {
                        if (x < bx0) bx0 = x;
                        if (x > bx1) bx1 = x;
                        if (y < by0) by0 = y;
                        if (y > by1) by1 = y;
                    }
                }
            }
            if (bx1 >= bx0 && by1 >= by0) {
                minX = bx0;
                minY = by0;
                maxX = bx1;
                maxY = by1;
            }
        }

        var subW = maxX - minX + 1;
        var subH = maxY - minY + 1;
        var scale = Math.min(cols / subW, rows / subH);
        var drawW = subW * scale;
        var drawH = subH * scale;
        var offsetX = (cols - drawW) / 2;
        var offsetY = (rows - drawH) / 2;

        var grid = [];
        var r, c;
        for (r = 0; r < rows; r++) {
            var row = [];
            var sy0 = minY + (r - offsetY) / scale;
            var sy1 = minY + (r + 1 - offsetY) / scale;
            var cy0 = sy0 > minY ? sy0 : minY;
            var cy1 = sy1 < maxY + 1 ? sy1 : maxY + 1;

            for (c = 0; c < cols; c++) {
                if (cy1 <= cy0) {
                    row.push(0);
                    continue;
                }
                var sx0 = minX + (c - offsetX) / scale;
                var sx1 = minX + (c + 1 - offsetX) / scale;
                var cx0 = sx0 > minX ? sx0 : minX;
                var cx1 = sx1 < maxX + 1 ? sx1 : maxX + 1;
                if (cx1 <= cx0) {
                    row.push(0);
                    continue;
                }

                var iy0 = Math.floor(cy0);
                var iy1 = Math.ceil(cy1) - 1;
                var ix0 = Math.floor(cx0);
                var ix1 = Math.ceil(cx1) - 1;
                var wSum = 0;
                var wTot = 0;
                var py, px;
                for (py = iy0; py <= iy1; py++) {
                    var oy = Math.min(py + 1, cy1) - Math.max(py, cy0);
                    if (oy <= 0) continue;
                    var rowOff = py * width;
                    for (px = ix0; px <= ix1; px++) {
                        var ox = Math.min(px + 1, cx1) - Math.max(px, cx0);
                        if (ox <= 0) continue;
                        var wt = ox * oy;
                        wSum += norm[rowOff + px] * wt;
                        wTot += wt;
                    }
                }
                row.push((wTot > 0 && (wSum / wTot) < threshold) ? 1 : 0);
            }
            grid.push(row);
        }
        return grid;
    }

    function gridFromImageData(imageData, w, h, opts) {
        var analysis = analyzeImageData(imageData, w, h);
        return gridFromAnalysis(analysis, opts);
    }

    /* ------------------------------------------------------------------
     * Public API (exposed immediately even if DOM is absent)
     * ------------------------------------------------------------------ */
    window.NonogramMaker = {
        solveClues: function (rowClues, colClues, opts) {
            return localCore.solveClues(rowClues, colClues, opts);
        },
        cluesOf: function (grid) {
            return localCore.cluesOf(grid);
        },
        gridFromImageData: gridFromImageData
    };

    /* ------------------------------------------------------------------
     * Utility helpers
     * ------------------------------------------------------------------ */
    function clampInt(val, min, max, fallback) {
        var n = parseInt(val, 10);
        if (isNaN(n)) return fallback;
        if (n < min) return min;
        if (n > max) return max;
        return n;
    }

    function cloneGrid(grid) {
        var out = [];
        for (var r = 0; r < grid.length; r++) out.push(grid[r].slice());
        return out;
    }

    function makeEmptyGrid(rows, cols) {
        var out = [];
        for (var r = 0; r < rows; r++) {
            var row = [];
            for (var c = 0; c < cols; c++) row.push(0);
            out.push(row);
        }
        return out;
    }

    function parseGridStrings(lines, rows, cols) {
        var out = [];
        for (var r = 0; r < rows; r++) {
            var row = [];
            var line = lines[r];
            for (var c = 0; c < cols; c++) {
                row.push(line.charAt(c) === "1" ? 1 : 0);
            }
            out.push(row);
        }
        return out;
    }

    function gridToStrings(grid) {
        var out = [];
        for (var r = 0; r < grid.length; r++) out.push(grid[r].join(""));
        return out;
    }

    function gridHasFill(grid) {
        for (var r = 0; r < grid.length; r++) {
            for (var c = 0; c < grid[r].length; c++) {
                if (grid[r][c]) return true;
            }
        }
        return false;
    }

    function gridsEqual(a, b) {
        if (a.length !== b.length) return false;
        for (var r = 0; r < a.length; r++) {
            if (a[r].length !== b[r].length) return false;
            for (var c = 0; c < a[r].length; c++) {
                if (a[r][c] !== b[r][c]) return false;
            }
        }
        return true;
    }

    function utf8ToBase64Url(str) {
        var bytes = new TextEncoder().encode(String(str));
        var bin = "";
        for (var i = 0; i < bytes.length; i++) {
            bin += String.fromCharCode(bytes[i]);
        }
        return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function buildShareHash(grid) {
        var clues = localCore.cluesOf(grid);
        var payload = {
            v: 1,
            m: "nonogram",
            r: clues.rows.map(function (arr) { return arr.length ? arr.join(" ") : "0"; }),
            c: clues.cols.map(function (arr) { return arr.length ? arr.join(" ") : "0"; })
        };
        return SHARE_HASH_PREFIX + utf8ToBase64Url(JSON.stringify(payload));
    }

    function slugifyFilename(title) {
        var s = String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
        return s.slice(0, 32);
    }

    function createStatusIcon(stateName) {
        var svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "2");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        svg.setAttribute("aria-hidden", "true");

        function path(d) {
            var p = document.createElementNS(SVG_NS, "path");
            p.setAttribute("d", d);
            svg.appendChild(p);
        }
        function circle(cx, cy, r) {
            var c = document.createElementNS(SVG_NS, "circle");
            c.setAttribute("cx", cx);
            c.setAttribute("cy", cy);
            c.setAttribute("r", r);
            svg.appendChild(c);
        }

        if (stateName === "unique") {
            path("M5 13l4 4L19 7");
        } else if (stateName === "multiple") {
            path("M12 9v4m0 4h.01");
            path("M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z");
        } else if (stateName === "none") {
            circle("12", "12", "9");
            path("M12 8v4m0 4h.01");
        } else if (stateName === "timeout") {
            circle("12", "12", "9");
            path("M12 7v5l3 2");
        } else if (stateName === "checking" || stateName === "fixing") {
            circle("12", "12", "9");
            path("M12 3a9 9 0 019 9");
        } else {
            circle("12", "12", "9");
            path("M12 16v-4m0-4h.01");
        }
        return svg;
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

    /* ------------------------------------------------------------------
     * DOM references
     * ------------------------------------------------------------------ */
    var toolEl = document.getElementById("nm-tool");
    var fileInputEl = document.getElementById("nm-file-input");
    var imageErrorEl = document.getElementById("nm-image-error");
    var canvasScrollEl = document.getElementById("nm-canvas-scroll");
    var canvasEl = document.getElementById("nm-canvas");
    var liveA11yEl = document.getElementById("nm-live-a11y");

    var statusEl = document.getElementById("nm-status");
    var statusIconEl = document.getElementById("nm-status-icon");
    var statusTextEl = document.getElementById("nm-status-text");
    var btnFixEl = document.getElementById("nm-btn-fix");

    var picturePanelEl = document.getElementById("nm-picture-panel");
    var darknessEl = document.getElementById("nm-darkness");
    var darknessValEl = document.getElementById("nm-darkness-val");
    var invertEl = document.getElementById("nm-invert");
    var cropEl = document.getElementById("nm-crop");

    var presetBtns = document.querySelectorAll(".nm-presets [data-size]");
    var widthEl = document.getElementById("nm-width");
    var heightEl = document.getElementById("nm-height");
    var btnResizeEl = document.getElementById("nm-btn-resize");

    var btnToolDrawEl = document.getElementById("nm-tool-draw");
    var btnToolEraseEl = document.getElementById("nm-tool-erase");
    var btnUndoEl = document.getElementById("nm-btn-undo");
    var btnClearEl = document.getElementById("nm-btn-clear");

    var titleEl = document.getElementById("nm-title");
    var btnPlayEl = document.getElementById("nm-btn-play");
    var btnCopyEl = document.getElementById("nm-btn-copy");
    var ambiguousNoteEl = document.getElementById("nm-ambiguous-note");
    var linkErrorEl = document.getElementById("nm-link-error");
    var copyFeedbackEl = document.getElementById("nm-copy-feedback");
    var copyFallbackEl = document.getElementById("nm-copy-fallback");
    var copyInputEl = document.getElementById("nm-copy-input");
    var pngModeEl = document.getElementById("nm-png-mode");
    var btnPngEl = document.getElementById("nm-btn-png");
    var printAnswerEl = document.getElementById("nm-print-answer");
    var btnPrintEl = document.getElementById("nm-btn-print");
    var printRootEl = document.getElementById("nm-print-root");

    if (!canvasEl || !toolEl) return;

    /* ------------------------------------------------------------------
     * Application state
     * ------------------------------------------------------------------ */
    var DEFAULT_HEART_GRID = parseGridStrings(DEFAULT_HEART, 10, 10);

    var state = {
        rows: 10,
        cols: 10,
        grid: cloneGrid(DEFAULT_HEART_GRID),
        title: "",
        tool: "draw",            // "draw" | "erase"
        undoStack: [],
        imageAnalysis: null,
        handEdited: false,
        userPickedSize: false,
        sliderDragChecked: false,
        sliderPrevVal: 128,
        ambiguousMask: null,     // Uint8Array(rows * cols)
        lastCheck: null,
        isFixing: false,
        cursor: { r: 0, c: 0 },
        hasFocus: false,
        shareHash: "",
        shareTooLong: false
    };

    // Canvas layout metrics (updated on render)
    var layout = {
        cell: 24,
        gridX: 40,
        gridY: 40,
        width: 300,
        height: 300,
        fontSize: 11,
        colFontSize: 11,
        colLineH: 14,
        rowGap: 7.5
    };

    // Gap between separate numbers in a row clue (>= 0.6em so "1 1" never reads as "11")
    var ROW_CLUE_GAP_EM = 0.65;

    function getRowClueGap(fontSize) {
        return fontSize * ROW_CLUE_GAP_EM;
    }

    function measureRowClueWidth(ctx, clueArr, gap) {
        var total = 0;
        for (var i = 0; i < clueArr.length; i++) {
            total += ctx.measureText(String(clueArr[i])).width;
            if (i > 0) total += gap;
        }
        return total;
    }

    function measureMaxRowClueWidth(ctx, rowClues, gap) {
        var maxW = 0;
        for (var r = 0; r < rowClues.length; r++) {
            var w = measureRowClueWidth(ctx, rowClues[r], gap);
            if (w > maxW) maxW = w;
        }
        return maxW;
    }

    function drawRowClueNumbers(ctx, clueArr, rightX, centerY, gap) {
        ctx.textAlign = "right";
        var curX = rightX;
        for (var i = clueArr.length - 1; i >= 0; i--) {
            var s = String(clueArr[i]);
            ctx.fillText(s, curX, centerY);
            if (i > 0) {
                curX -= ctx.measureText(s).width + gap;
            }
        }
    }

    /* ------------------------------------------------------------------
     * Web Worker wrapper (Blob worker with clean fallback)
     * ------------------------------------------------------------------ */
    var activeWorker = null;
    var activeWorkerJobId = 0;
    var checkDebounceTimer = null;
    var fallbackTimer = null;

    function buildWorkerUrl() {
        var source = [
            "var core = (" + createSolverCore.toString() + ")();",
            "self.onmessage = function (ev) {",
            "  var msg = ev.data || {};",
            "  if (msg.type === 'solve') {",
            "    var res = core.solveClues(msg.rows, msg.cols, { timeLimitMs: msg.timeLimitMs });",
            "    self.postMessage({ type: 'solve-result', id: msg.id, res: res });",
            "  } else if (msg.type === 'fix') {",
            "    var out = core.fixGrid(msg.grid, msg.initialCheck, { timeLimitMs: msg.timeLimitMs, maxSteps: msg.maxSteps }, function (step, maxSteps) {",
            "      self.postMessage({ type: 'fix-progress', id: msg.id, step: step, maxSteps: maxSteps });",
            "    });",
            "    self.postMessage({ type: 'fix-result', id: msg.id, out: out });",
            "  }",
            "};"
        ].join("\n");
        var blob = new Blob([source], { type: "text/javascript" });
        return URL.createObjectURL(blob);
    }

    function cancelRunningJobs() {
        activeWorkerJobId++;
        if (checkDebounceTimer) {
            clearTimeout(checkDebounceTimer);
            checkDebounceTimer = null;
        }
        if (fallbackTimer) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
        }
        if (activeWorker) {
            try { activeWorker.terminate(); } catch (e) {}
            activeWorker = null;
        }
        if (state.isFixing) {
            state.isFixing = false;
            updateActionButtons();
        }
    }

    function runSolverJob(rowClues, colClues, timeLimitMs, onDone) {
        var jobId = ++activeWorkerJobId;
        var worker = null;
        var url = null;
        try {
            if (typeof Worker === "function" && typeof Blob === "function" && typeof URL === "function" && URL.createObjectURL) {
                url = buildWorkerUrl();
                worker = new Worker(url);
                activeWorker = worker;
                worker.onmessage = function (ev) {
                    var data = ev.data;
                    if (!data || data.id !== jobId) return;
                    if (activeWorker === worker) activeWorker = null;
                    try { worker.terminate(); } catch (e) {}
                    try { URL.revokeObjectURL(url); } catch (e) {}
                    onDone(data.res);
                };
                worker.onerror = function () {
                    if (activeWorker === worker) activeWorker = null;
                    try { worker.terminate(); } catch (e) {}
                    try { URL.revokeObjectURL(url); } catch (e) {}
                    if (jobId !== activeWorkerJobId) return;
                    fallbackTimer = setTimeout(function () {
                        if (jobId !== activeWorkerJobId) return;
                        onDone(localCore.solveClues(rowClues, colClues, { timeLimitMs: timeLimitMs }));
                    }, 0);
                };
                worker.postMessage({
                    type: "solve",
                    id: jobId,
                    rows: rowClues,
                    cols: colClues,
                    timeLimitMs: timeLimitMs
                });
                return;
            }
        } catch (e) {
            if (url) {
                try { URL.revokeObjectURL(url); } catch (err) {}
            }
            if (worker) {
                try { worker.terminate(); } catch (err) {}
            }
            activeWorker = null;
        }

        fallbackTimer = setTimeout(function () {
            if (jobId !== activeWorkerJobId) return;
            onDone(localCore.solveClues(rowClues, colClues, { timeLimitMs: timeLimitMs }));
        }, 0);
    }

    function runFixJob(startGrid, initialCheck, onProgress, onDone) {
        var jobId = ++activeWorkerJobId;
        var worker = null;
        var url = null;
        try {
            if (typeof Worker === "function" && typeof Blob === "function" && typeof URL === "function" && URL.createObjectURL) {
                url = buildWorkerUrl();
                worker = new Worker(url);
                activeWorker = worker;
                worker.onmessage = function (ev) {
                    var data = ev.data;
                    if (!data || data.id !== jobId) return;
                    if (data.type === "fix-progress") {
                        onProgress(data.step, data.maxSteps);
                    } else if (data.type === "fix-result") {
                        if (activeWorker === worker) activeWorker = null;
                        try { worker.terminate(); } catch (e) {}
                        try { URL.revokeObjectURL(url); } catch (e) {}
                        onDone(data.out);
                    }
                };
                worker.onerror = function () {
                    if (activeWorker === worker) activeWorker = null;
                    try { worker.terminate(); } catch (e) {}
                    try { URL.revokeObjectURL(url); } catch (e) {}
                    if (jobId !== activeWorkerJobId) return;
                    fallbackTimer = setTimeout(function () {
                        if (jobId !== activeWorkerJobId) return;
                        onDone(localCore.fixGrid(startGrid, initialCheck, { timeLimitMs: FIX_TIME_LIMIT_MS, maxSteps: FIX_MAX_STEPS }, onProgress));
                    }, 0);
                };
                worker.postMessage({
                    type: "fix",
                    id: jobId,
                    grid: startGrid,
                    initialCheck: initialCheck,
                    timeLimitMs: FIX_TIME_LIMIT_MS,
                    maxSteps: FIX_MAX_STEPS
                });
                return;
            }
        } catch (e) {
            if (url) {
                try { URL.revokeObjectURL(url); } catch (err) {}
            }
            if (worker) {
                try { worker.terminate(); } catch (err) {}
            }
            activeWorker = null;
        }

        fallbackTimer = setTimeout(function () {
            if (jobId !== activeWorkerJobId) return;
            onDone(localCore.fixGrid(startGrid, initialCheck, { timeLimitMs: FIX_TIME_LIMIT_MS, maxSteps: FIX_MAX_STEPS }, onProgress));
        }, 0);
    }

    /* ------------------------------------------------------------------
     * LocalStorage persistence (never throws if blocked)
     * ------------------------------------------------------------------ */
    function saveToStorage() {
        try {
            var payload = {
                v: 1,
                rows: state.rows,
                cols: state.cols,
                title: state.title,
                grid: gridToStrings(state.grid),
                userPickedSize: state.userPickedSize
            };
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
        } catch (e) {
            // Storage blocked or full
        }
    }

    function loadFromStorage() {
        try {
            var raw = window.localStorage.getItem(STORAGE_KEY);
            if (!raw) return false;
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== "object" || parsed.v !== 1) return false;
            var rows = parseInt(parsed.rows, 10);
            var cols = parseInt(parsed.cols, 10);
            if (isNaN(rows) || isNaN(cols) || rows < MIN_SIZE || rows > MAX_SIZE || cols < MIN_SIZE || cols > MAX_SIZE) {
                return false;
            }
            if (!Array.isArray(parsed.grid) || parsed.grid.length !== rows) return false;
            for (var r = 0; r < rows; r++) {
                if (typeof parsed.grid[r] !== "string" || parsed.grid[r].length !== cols) return false;
                if (!/^[01]+$/.test(parsed.grid[r])) return false;
            }
            state.rows = rows;
            state.cols = cols;
            state.grid = parseGridStrings(parsed.grid, rows, cols);
            state.title = typeof parsed.title === "string" ? parsed.title.slice(0, MAX_TITLE_LEN) : "";
            state.userPickedSize = parsed.userPickedSize === true;
            return true;
        } catch (e) {
            return false;
        }
    }

    /* ------------------------------------------------------------------
     * Undo stack
     * ------------------------------------------------------------------ */
    function makeSnapshot() {
        return {
            rows: state.rows,
            cols: state.cols,
            grid: cloneGrid(state.grid),
            handEdited: state.handEdited
        };
    }

    function pushUndoSnapshot(snap) {
        state.undoStack.push(snap);
        if (state.undoStack.length > MAX_UNDO) {
            state.undoStack.shift();
        }
        updateUndoButton();
    }

    function updateUndoButton() {
        if (btnUndoEl) {
            btnUndoEl.disabled = state.isFixing || state.undoStack.length === 0;
        }
    }

    function performUndo() {
        if (state.undoStack.length === 0) return;
        cancelRunningJobs();
        var prev = state.undoStack.pop();
        state.rows = prev.rows;
        state.cols = prev.cols;
        state.grid = cloneGrid(prev.grid);
        state.handEdited = prev.handEdited;
        state.ambiguousMask = null;
        state.lastCheck = null;
        clampCursor();
        syncSizeControls();
        updateUndoButton();
        hideCopyUi();
        renderAll();
        saveToStorage();
        scheduleCheck();
    }

    /* ------------------------------------------------------------------
     * UI synchronization & status line
     * ------------------------------------------------------------------ */
    function clampCursor() {
        if (state.cursor.r >= state.rows) state.cursor.r = state.rows - 1;
        if (state.cursor.c >= state.cols) state.cursor.c = state.cols - 1;
        if (state.cursor.r < 0) state.cursor.r = 0;
        if (state.cursor.c < 0) state.cursor.c = 0;
    }

    function syncSizeControls() {
        if (widthEl) widthEl.value = String(state.cols);
        if (heightEl) heightEl.value = String(state.rows);
        for (var i = 0; i < presetBtns.length; i++) {
            var btn = presetBtns[i];
            var sz = parseInt(btn.getAttribute("data-size"), 10);
            btn.setAttribute("aria-pressed", (state.rows === sz && state.cols === sz) ? "true" : "false");
        }
    }

    function syncToolButtons() {
        if (btnToolDrawEl) btnToolDrawEl.setAttribute("aria-pressed", state.tool === "draw" ? "true" : "false");
        if (btnToolEraseEl) btnToolEraseEl.setAttribute("aria-pressed", state.tool === "erase" ? "true" : "false");
    }

    function showImageError(msg) {
        if (!imageErrorEl) return;
        if (!msg) {
            imageErrorEl.textContent = "";
            imageErrorEl.hidden = true;
        } else {
            imageErrorEl.textContent = msg;
            imageErrorEl.hidden = false;
        }
    }

    function hideCopyUi() {
        if (copyFeedbackEl) {
            copyFeedbackEl.textContent = "";
            copyFeedbackEl.hidden = true;
        }
        if (copyFallbackEl) {
            copyFallbackEl.hidden = true;
        }
        if (copyInputEl) {
            copyInputEl.value = "";
        }
    }

    function setStatus(stateName, text, showFixBtn) {
        if (!statusEl) return;
        statusEl.setAttribute("data-state", stateName);
        if (statusIconEl) {
            statusIconEl.textContent = "";
            statusIconEl.appendChild(createStatusIcon(stateName));
        }
        if (statusTextEl) {
            statusTextEl.textContent = text;
        }
        if (btnFixEl) {
            btnFixEl.hidden = !showFixBtn;
            btnFixEl.disabled = state.isFixing;
        }
    }

    function updateShareAndActionState() {
        var hasFill = gridHasFill(state.grid);
        if (hasFill) {
            var hash = buildShareHash(state.grid);
            state.shareHash = hash;
            state.shareTooLong = hash.length > SHARE_HASH_MAX_LENGTH;
        } else {
            state.shareHash = "";
            state.shareTooLong = false;
        }
        updateActionButtons();
    }

    function updateActionButtons() {
        var hasFill = gridHasFill(state.grid);
        var disabled = !hasFill || state.isFixing;

        if (btnPlayEl) {
            if (disabled || state.shareTooLong) {
                btnPlayEl.setAttribute("aria-disabled", "true");
                btnPlayEl.setAttribute("tabindex", "-1");
                btnPlayEl.setAttribute("href", "/nonogram-solver");
            } else {
                btnPlayEl.removeAttribute("aria-disabled");
                btnPlayEl.removeAttribute("tabindex");
                btnPlayEl.setAttribute("href", "/nonogram-solver" + state.shareHash);
            }
        }
        if (btnCopyEl) btnCopyEl.disabled = disabled || state.shareTooLong;
        if (btnPngEl) btnPngEl.disabled = disabled;
        if (btnPrintEl) btnPrintEl.disabled = disabled;
        if (btnClearEl) btnClearEl.disabled = state.isFixing || !hasFill;
        if (btnFixEl) btnFixEl.disabled = state.isFixing;
        updateUndoButton();

        if (linkErrorEl) {
            if (hasFill && state.shareTooLong) {
                linkErrorEl.textContent = "This puzzle is too large to fit in a share link (over 8000 characters). You can still print or save a PNG.";
                linkErrorEl.hidden = false;
            } else {
                linkErrorEl.textContent = "";
                linkErrorEl.hidden = true;
            }
        }

        if (ambiguousNoteEl) {
            var showNote = hasFill && state.lastCheck && state.lastCheck.count === 2;
            ambiguousNoteEl.hidden = !showNote;
        }
    }

    function buildAmbiguousMask(solA, solB) {
        if (!solA || !solB) return null;
        var mask = new Uint8Array(state.rows * state.cols);
        for (var r = 0; r < state.rows; r++) {
            for (var c = 0; c < state.cols; c++) {
                if (solA[r][c] !== solB[r][c]) {
                    mask[r * state.cols + c] = 1;
                }
            }
        }
        return mask;
    }

    function applyCheckResult(res, extraNote) {
        state.lastCheck = res;
        if (!gridHasFill(state.grid)) {
            state.ambiguousMask = null;
            setStatus("empty", "Draw something first", false);
            updateActionButtons();
            renderCanvas();
            return;
        }
        if (res.count === 2) {
            state.ambiguousMask = buildAmbiguousMask(res.a, res.b);
            var mMsg = "More than one solution.";
            if (extraNote) mMsg += " " + extraNote;
            setStatus("multiple", mMsg, true);
        } else if (res.timedOut) {
            state.ambiguousMask = null;
            setStatus("timeout", "Too hard to check in time", false);
        } else if (res.count === 1) {
            state.ambiguousMask = null;
            var msg = res.lineOnly
                ? "One solution. Ready to share. Solvable line by line, no guessing."
                : "One solution. Ready to share. Needs some trial and error.";
            if (extraNote) msg += " " + extraNote;
            setStatus("unique", msg, false);
        } else {
            state.ambiguousMask = null;
            setStatus("none", "No solution found", false);
        }
        updateActionButtons();
        renderCanvas();
    }

    function scheduleCheck(immediate) {
        cancelRunningJobs();
        if (!gridHasFill(state.grid)) {
            state.lastCheck = null;
            state.ambiguousMask = null;
            setStatus("empty", "Draw something first", false);
            updateActionButtons();
            renderCanvas();
            return;
        }

        state.lastCheck = null;
        state.ambiguousMask = null;
        setStatus("checking", "Checking solutions\u2026", false);
        updateActionButtons();
        renderCanvas();

        var delay = immediate ? 0 : CHECK_DEBOUNCE_MS;
        var startJob = function () {
            checkDebounceTimer = null;
            var clues = localCore.cluesOf(state.grid);
            runSolverJob(clues.rows, clues.cols, SOLVE_TIME_LIMIT_MS, function (res) {
                applyCheckResult(res, "");
            });
        };
        if (delay === 0) {
            startJob();
        } else {
            checkDebounceTimer = setTimeout(startJob, delay);
        }
    }

    function handleFixClick() {
        if (state.isFixing || !state.lastCheck || state.lastCheck.count !== 2) return;
        cancelRunningJobs();
        state.isFixing = true;
        updateActionButtons();
        setStatus("fixing", "Fixing\u2026 step 1 of " + FIX_MAX_STEPS, false);

        var startSnap = makeSnapshot();
        var startGrid = cloneGrid(state.grid);
        var initialCheck = state.lastCheck;

        runFixJob(
            startGrid,
            initialCheck,
            function (step, maxSteps) {
                setStatus("fixing", "Fixing\u2026 step " + step + " of " + maxSteps, false);
            },
            function (out) {
                state.isFixing = false;
                if (out && out.fixed && out.changed > 0) {
                    pushUndoSnapshot(startSnap);
                    state.grid = out.grid;
                    state.handEdited = true;
                    state.ambiguousMask = null;
                    saveToStorage();
                    updateShareAndActionState();
                    var word = out.changed === 1 ? "cell" : "cells";
                    applyCheckResult(out.check, "Changed " + out.changed + " " + word + ".");
                } else {
                    state.lastCheck = initialCheck;
                    state.ambiguousMask = buildAmbiguousMask(initialCheck.a, initialCheck.b);
                    setStatus("multiple", "Could not fix it automatically. Try another size or darkness.", true);
                    updateActionButtons();
                    renderCanvas();
                }
            }
        );
    }

    /* ------------------------------------------------------------------
     * Canvas editor rendering (single canvas for clues + grid)
     * ------------------------------------------------------------------ */
    function computeCanvasLayout(clues, availW) {
        var rows = state.rows;
        var cols = state.cols;
        var maxRowClues = 1;
        var maxColClues = 1;
        var r, c, len;

        for (r = 0; r < rows; r++) {
            len = clues.rows[r].length;
            if (len > maxRowClues) maxRowClues = len;
        }
        for (c = 0; c < cols; c++) {
            len = clues.cols[c].length;
            if (len > maxColClues) maxColClues = len;
        }

        var fontSize;
        if (Math.max(rows, cols) <= 12) fontSize = 11.5;
        else if (Math.max(rows, cols) <= 18) fontSize = 10.5;
        else if (Math.max(rows, cols) <= 25) fontSize = 9.5;
        else fontSize = 9;

        var ctx = canvasEl.getContext("2d");
        var pad = 4;
        var rowGap, maxRowW, marginL, colLineH, marginT;

        function recalcMargins(fs, minMargin) {
            ctx.font = "700 " + fs + "px Inter, system-ui, sans-serif";
            rowGap = getRowClueGap(fs);
            maxRowW = measureMaxRowClueWidth(ctx, clues.rows, rowGap);
            marginL = Math.max(minMargin, Math.ceil(maxRowW + 9));
            colLineH = Math.ceil(fs * 1.18);
            marginT = Math.max(minMargin, Math.ceil(maxColClues * colLineH + 10));
        }

        recalcMargins(fontSize, 28);

        // Choose cell size to fit container nicely while staying tappable
        var maxCellForSize;
        if (cols <= 10 && rows <= 10) maxCellForSize = 36;
        else if (cols <= 15 && rows <= 15) maxCellForSize = 28;
        else if (cols <= 20 && rows <= 20) maxCellForSize = 24;
        else if (cols <= 25 && rows <= 25) maxCellForSize = 20;
        else maxCellForSize = 18;

        var minCell = cols >= 30 ? 15 : (cols >= 25 ? 12 : 10);
        var fitCell = Math.floor((availW - marginL - pad * 2) / cols);
        var cell = fitCell;
        if (cell > maxCellForSize) cell = maxCellForSize;
        if (cell < minCell) cell = minCell;

        // If cells are large enough, widen clue font slightly for crispness
        if (cell >= 24 && fontSize < 12) {
            fontSize = 12;
            recalcMargins(fontSize, 28);
            fitCell = Math.floor((availW - marginL - pad * 2) / cols);
            cell = fitCell;
            if (cell > maxCellForSize) cell = maxCellForSize;
            if (cell < minCell) cell = minCell;
        }
        if (cell < 13 && fontSize > 8.5) {
            fontSize = 8.5;
            recalcMargins(fontSize, 22);
            fitCell = Math.floor((availW - marginL - pad * 2) / cols);
            cell = fitCell;
            if (cell > maxCellForSize) cell = maxCellForSize;
            if (cell < minCell) cell = minCell;
        }

        // Also keep vertical clue font proportional when cells are narrow
        var colFontSize = fontSize;
        if (cell < colFontSize * 1.35) {
            colFontSize = Math.max(7.5, Math.floor(cell * 0.72 * 2) / 2);
            colLineH = Math.ceil(colFontSize * 1.2);
            marginT = Math.max(22, Math.ceil(maxColClues * colLineH + 8));
        }

        var gridW = cols * cell;
        var gridH = rows * cell;
        var totalW = marginL + gridW + pad * 2;
        var totalH = marginT + gridH + pad * 2;

        layout = {
            cell: cell,
            gridX: pad + marginL,
            gridY: pad + marginT,
            width: totalW,
            height: totalH,
            fontSize: fontSize,
            colFontSize: colFontSize,
            colLineH: colLineH,
            rowGap: rowGap
        };
        return clues;
    }

    function renderCanvas() {
        var clues = localCore.cluesOf(state.grid);
        var availW = canvasScrollEl ? canvasScrollEl.clientWidth : 600;
        if (availW < 180) availW = 260;

        computeCanvasLayout(clues, availW);

        var dpr = window.devicePixelRatio || 1;
        if (dpr > 3) dpr = 3;

        canvasEl.width = Math.round(layout.width * dpr);
        canvasEl.height = Math.round(layout.height * dpr);
        canvasEl.style.width = layout.width + "px";
        canvasEl.style.height = layout.height + "px";

        if (canvasScrollEl) {
            canvasScrollEl.classList.add("nm-is-ready");
            canvasScrollEl.classList.toggle("nm-is-overflowing", layout.width > availW + 1);
        }

        var ctx = canvasEl.getContext("2d");
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        // Background
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, layout.width, layout.height);

        var gx = layout.gridX;
        var gy = layout.gridY;
        var cell = layout.cell;
        var rows = state.rows;
        var cols = state.cols;
        var gw = cols * cell;
        var gh = rows * cell;
        var r, c;

        // Subtle alternating 5-block tint on clue strips for easier reading
        for (r = 0; r < rows; r++) {
            if (Math.floor(r / 5) % 2 === 1) {
                ctx.fillStyle = "#f8fafc";
                ctx.fillRect(2, gy + r * cell, gx - 2, cell);
            }
        }
        for (c = 0; c < cols; c++) {
            if (Math.floor(c / 5) % 2 === 1) {
                ctx.fillStyle = "#f8fafc";
                ctx.fillRect(gx + c * cell, 2, cell, gy - 2);
            }
        }

        // Row clues (each number drawn separately, right-aligned with >= 0.6em gap)
        ctx.fillStyle = "#334155";
        ctx.font = "700 " + layout.fontSize + "px Inter, system-ui, sans-serif";
        ctx.textBaseline = "middle";
        for (r = 0; r < rows; r++) {
            drawRowClueNumbers(ctx, clues.rows[r], gx - 5, gy + r * cell + cell / 2 + 0.5, layout.rowGap);
        }

        // Column clues (bottom-aligned stacked)
        ctx.font = "700 " + layout.colFontSize + "px Inter, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        for (c = 0; c < cols; c++) {
            var cc = clues.cols[c];
            var cx = gx + c * cell + cell / 2;
            for (var ci = 0; ci < cc.length; ci++) {
                var cy = gy - 4 - (cc.length - 1 - ci) * layout.colLineH;
                ctx.fillText(String(cc[ci]), cx, cy);
            }
        }

        // Filled cells
        var inset = cell >= 16 ? 1 : 0.5;
        ctx.fillStyle = "#0f172a";
        for (r = 0; r < rows; r++) {
            for (c = 0; c < cols; c++) {
                if (state.grid[r][c]) {
                    ctx.fillRect(gx + c * cell + inset, gy + r * cell + inset, cell - inset * 2, cell - inset * 2);
                }
            }
        }

        // Grid hairlines
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (r = 1; r < rows; r++) {
            if (r % 5 === 0) continue;
            var y = gy + r * cell + 0.5;
            ctx.moveTo(gx, y);
            ctx.lineTo(gx + gw, y);
        }
        for (c = 1; c < cols; c++) {
            if (c % 5 === 0) continue;
            var x = gx + c * cell + 0.5;
            ctx.moveTo(x, gy);
            ctx.lineTo(x, gy + gh);
        }
        ctx.stroke();

        // Major 5-cell lines
        ctx.strokeStyle = "#1e293b";
        ctx.lineWidth = cell >= 16 ? 1.8 : 1.4;
        ctx.beginPath();
        for (r = 5; r < rows; r += 5) {
            var my = gy + r * cell;
            ctx.moveTo(gx, my);
            ctx.lineTo(gx + gw, my);
        }
        for (c = 5; c < cols; c += 5) {
            var mx = gx + c * cell;
            ctx.moveTo(mx, gy);
            ctx.lineTo(mx, gy + gh);
        }
        ctx.stroke();

        // Outer border
        ctx.strokeStyle = "#0f172a";
        ctx.lineWidth = 2;
        ctx.strokeRect(gx, gy, gw, gh);

        // Ambiguous cell outlines (when multiple solutions found)
        if (state.ambiguousMask) {
            for (r = 0; r < rows; r++) {
                for (c = 0; c < cols; c++) {
                    if (!state.ambiguousMask[r * cols + c]) continue;
                    var ax = gx + c * cell;
                    var ay = gy + r * cell;
                    ctx.fillStyle = state.grid[r][c]
                        ? "rgba(251, 191, 36, 0.28)"
                        : "rgba(253, 224, 71, 0.42)";
                    ctx.fillRect(ax + 1, ay + 1, cell - 2, cell - 2);
                    ctx.strokeStyle = "#d97706";
                    ctx.lineWidth = 2;
                    ctx.strokeRect(ax + 1.5, ay + 1.5, cell - 3, cell - 3);
                }
            }
        }

        // Keyboard focus cursor ring
        if (state.hasFocus) {
            var fr = state.cursor.r;
            var fc = state.cursor.c;
            ctx.strokeStyle = "#4f46e5";
            ctx.lineWidth = 2.5;
            ctx.strokeRect(gx + fc * cell + 1.5, gy + fr * cell + 1.5, cell - 3, cell - 3);
        }
    }

    function renderAll() {
        updateShareAndActionState();
        renderCanvas();
        syncSizeControls();
        syncToolButtons();
    }

    /* ------------------------------------------------------------------
     * Pointer drawing & keyboard editing
     * ------------------------------------------------------------------ */
    var dragState = null;

    function cellFromClientPoint(clientX, clientY) {
        var rect = canvasEl.getBoundingClientRect();
        var x = clientX - rect.left;
        var y = clientY - rect.top;
        var c = Math.floor((x - layout.gridX) / layout.cell);
        var r = Math.floor((y - layout.gridY) / layout.cell);
        if (r < 0 || r >= state.rows || c < 0 || c >= state.cols) return null;
        return { r: r, c: c };
    }

    function applyLineCells(r0, c0, r1, c1, val) {
        var dr = Math.abs(r1 - r0);
        var dc = Math.abs(c1 - c0);
        var sr = r0 < r1 ? 1 : -1;
        var sc = c0 < c1 ? 1 : -1;
        var err = dc - dr;
        var changed = false;

        while (true) {
            if (state.grid[r0][c0] !== val) {
                state.grid[r0][c0] = val;
                changed = true;
            }
            if (r0 === r1 && c0 === c1) break;
            var e2 = err * 2;
            if (e2 > -dr) {
                err -= dr;
                c0 += sc;
            }
            if (e2 < dc) {
                err += dc;
                r0 += sr;
            }
        }
        return changed;
    }

    function handlePointerDown(ev) {
        if (state.isFixing) return;
        if (ev.button === 2) {
            // Right click erases
        } else if (ev.button !== 0 && ev.pointerType === "mouse") {
            return;
        }
        var hit = cellFromClientPoint(ev.clientX, ev.clientY);
        if (!hit) return;

        ev.preventDefault();
        state.cursor.r = hit.r;
        state.cursor.c = hit.c;

        var targetVal;
        if (ev.button === 2 || state.tool === "erase") {
            targetVal = 0;
        } else {
            // First cell decides fill or clear
            targetVal = state.grid[hit.r][hit.c] ? 0 : 1;
        }

        dragState = {
            pointerId: ev.pointerId,
            val: targetVal,
            lastR: hit.r,
            lastC: hit.c,
            snapshot: makeSnapshot(),
            changed: false
        };

        try { canvasEl.setPointerCapture(ev.pointerId); } catch (e) {}

        if (state.grid[hit.r][hit.c] !== targetVal) {
            state.grid[hit.r][hit.c] = targetVal;
            dragState.changed = true;
            state.handEdited = true;
            hideCopyUi();
            updateShareAndActionState();
            renderCanvas();
        }
    }

    function handlePointerMove(ev) {
        if (!dragState || ev.pointerId !== dragState.pointerId) return;
        ev.preventDefault();
        var hit = cellFromClientPoint(ev.clientX, ev.clientY);
        if (!hit) return;
        if (hit.r === dragState.lastR && hit.c === dragState.lastC) return;

        state.cursor.r = hit.r;
        state.cursor.c = hit.c;
        var changed = applyLineCells(dragState.lastR, dragState.lastC, hit.r, hit.c, dragState.val);
        dragState.lastR = hit.r;
        dragState.lastC = hit.c;
        if (changed) {
            dragState.changed = true;
            state.handEdited = true;
            hideCopyUi();
            updateShareAndActionState();
            renderCanvas();
        }
    }

    function finishPointerDrag(ev) {
        if (!dragState) return;
        if (ev && ev.pointerId !== undefined && ev.pointerId !== dragState.pointerId) return;
        var finished = dragState;
        dragState = null;
        try { canvasEl.releasePointerCapture(finished.pointerId); } catch (e) {}
        if (finished.changed) {
            pushUndoSnapshot(finished.snapshot);
            saveToStorage();
            scheduleCheck();
        }
    }

    function announceCell(r, c, val) {
        if (!liveA11yEl) return;
        liveA11yEl.textContent = "Row " + (r + 1) + ", column " + (c + 1) + (val ? " filled" : " empty");
    }

    function handleCanvasKeyDown(ev) {
        if (state.isFixing) return;
        var key = ev.key;
        var handled = false;
        if (key === "ArrowUp") {
            state.cursor.r = Math.max(0, state.cursor.r - 1);
            handled = true;
        } else if (key === "ArrowDown") {
            state.cursor.r = Math.min(state.rows - 1, state.cursor.r + 1);
            handled = true;
        } else if (key === "ArrowLeft") {
            state.cursor.c = Math.max(0, state.cursor.c - 1);
            handled = true;
        } else if (key === "ArrowRight") {
            state.cursor.c = Math.min(state.cols - 1, state.cursor.c + 1);
            handled = true;
        } else if (key === " " || key === "Spacebar" || key === "Enter") {
            var r = state.cursor.r;
            var c = state.cursor.c;
            pushUndoSnapshot(makeSnapshot());
            var nextVal = state.tool === "erase" ? 0 : (state.grid[r][c] ? 0 : 1);
            state.grid[r][c] = nextVal;
            state.handEdited = true;
            hideCopyUi();
            updateShareAndActionState();
            saveToStorage();
            scheduleCheck();
            announceCell(r, c, nextVal);
            handled = true;
        }
        if (handled) {
            ev.preventDefault();
            state.hasFocus = true;
            renderCanvas();
        }
    }

    /* ------------------------------------------------------------------
     * Image upload, drop, paste & picture adjustment handlers
     * ------------------------------------------------------------------ */
    function decodeImageFile(file) {
        return new Promise(function (resolve, reject) {
            if (typeof createImageBitmap === "function") {
                createImageBitmap(file).then(function (bmp) {
                    var w = bmp.width;
                    var h = bmp.height;
                    if (!w || !h) {
                        try { bmp.close(); } catch (e) {}
                        reject(new Error("Empty image"));
                        return;
                    }
                    var scale = Math.min(1, MAX_WORK_DIM / Math.max(w, h));
                    var dw = Math.max(1, Math.round(w * scale));
                    var dh = Math.max(1, Math.round(h * scale));
                    var c = document.createElement("canvas");
                    c.width = dw;
                    c.height = dh;
                    var ctx = c.getContext("2d");
                    ctx.drawImage(bmp, 0, 0, dw, dh);
                    try { bmp.close(); } catch (e) {}
                    resolve(ctx.getImageData(0, 0, dw, dh));
                }).catch(function () {
                    decodeViaImgElement(file, resolve, reject);
                });
            } else {
                decodeViaImgElement(file, resolve, reject);
            }
        });
    }

    function decodeViaImgElement(file, resolve, reject) {
        var url = null;
        try {
            url = URL.createObjectURL(file);
        } catch (e) {
            reject(e);
            return;
        }
        var img = new Image();
        img.onload = function () {
            var w = img.naturalWidth || img.width;
            var h = img.naturalHeight || img.height;
            try {
                if (!w || !h) throw new Error("Empty image");
                var scale = Math.min(1, MAX_WORK_DIM / Math.max(w, h));
                var dw = Math.max(1, Math.round(w * scale));
                var dh = Math.max(1, Math.round(h * scale));
                var c = document.createElement("canvas");
                c.width = dw;
                c.height = dh;
                var ctx = c.getContext("2d");
                ctx.drawImage(img, 0, 0, dw, dh);
                URL.revokeObjectURL(url);
                resolve(ctx.getImageData(0, 0, dw, dh));
            } catch (err) {
                URL.revokeObjectURL(url);
                reject(err);
            }
        };
        img.onerror = function () {
            URL.revokeObjectURL(url);
            reject(new Error("Decode failed"));
        };
        img.src = url;
    }

    function applyPictureToGrid(opts) {
        if (!state.imageAnalysis) return;
        var threshold = parseInt(darknessEl.value, 10);
        if (isNaN(threshold)) threshold = state.imageAnalysis.defaultThreshold;
        var grid = gridFromAnalysis(state.imageAnalysis, {
            rows: state.rows,
            cols: state.cols,
            threshold: threshold,
            invert: Boolean(invertEl.checked),
            crop: Boolean(cropEl.checked)
        });
        if (!opts || !opts.skipUndo) {
            pushUndoSnapshot(makeSnapshot());
        }
        state.grid = grid;
        state.ambiguousMask = null;
        state.lastCheck = null;
        hideCopyUi();
        saveToStorage();
        renderAll();
        scheduleCheck(opts && opts.immediate);
    }

    function confirmReplaceHandEdits() {
        if (!state.handEdited || !state.imageAnalysis) return true;
        return window.confirm("Replace your hand edits with the picture?");
    }

    function handleImageFile(file) {
        if (!file) return;
        showImageError("");
        decodeImageFile(file).then(function (imgData) {
            var analysis = analyzeImageData(imgData);
            var wasUntouchedHeart = !state.userPickedSize &&
                !state.imageAnalysis &&
                !state.handEdited &&
                state.rows === 10 &&
                state.cols === 10 &&
                gridsEqual(state.grid, DEFAULT_HEART_GRID);
            pushUndoSnapshot(makeSnapshot());
            state.imageAnalysis = analysis;
            state.handEdited = false;
            if (wasUntouchedHeart) {
                state.rows = 20;
                state.cols = 20;
                clampCursor();
            }
            if (picturePanelEl) picturePanelEl.hidden = false;
            if (darknessEl) {
                darknessEl.value = String(analysis.defaultThreshold);
                state.sliderPrevVal = analysis.defaultThreshold;
            }
            if (darknessValEl) darknessValEl.textContent = String(analysis.defaultThreshold);
            if (invertEl) invertEl.checked = false;
            applyPictureToGrid({ skipUndo: true, immediate: true });
        }).catch(function () {
            showImageError("Could not read that picture. Try a PNG, JPG, or WebP file.");
        });
    }

    function handleResize(newRows, newCols) {
        newRows = clampInt(newRows, MIN_SIZE, MAX_SIZE, state.rows);
        newCols = clampInt(newCols, MIN_SIZE, MAX_SIZE, state.cols);
        if (newRows === state.rows && newCols === state.cols) {
            state.userPickedSize = true;
            saveToStorage();
            syncSizeControls();
            return;
        }
        if (state.imageAnalysis) {
            if (!confirmReplaceHandEdits()) {
                syncSizeControls();
                return;
            }
            state.userPickedSize = true;
            pushUndoSnapshot(makeSnapshot());
            state.rows = newRows;
            state.cols = newCols;
            state.handEdited = false;
            clampCursor();
            applyPictureToGrid({ skipUndo: true, immediate: true });
            return;
        }

        state.userPickedSize = true;
        pushUndoSnapshot(makeSnapshot());
        var next = makeEmptyGrid(newRows, newCols);
        var copyR = Math.min(state.rows, newRows);
        var copyC = Math.min(state.cols, newCols);
        for (var r = 0; r < copyR; r++) {
            for (var c = 0; c < copyC; c++) {
                next[r][c] = state.grid[r][c];
            }
        }
        state.rows = newRows;
        state.cols = newCols;
        state.grid = next;
        state.ambiguousMask = null;
        state.lastCheck = null;
        clampCursor();
        hideCopyUi();
        saveToStorage();
        renderAll();
        scheduleCheck();
    }

    /* ------------------------------------------------------------------
     * Copy link
     * ------------------------------------------------------------------ */
    function showCopyFallback(url) {
        if (copyFeedbackEl) copyFeedbackEl.hidden = true;
        if (copyFallbackEl && copyInputEl) {
            copyInputEl.value = url;
            copyFallbackEl.hidden = false;
            copyInputEl.focus();
            copyInputEl.select();
        }
    }

    function handleCopyLink() {
        if (!gridHasFill(state.grid) || state.shareTooLong) return;
        var url = window.location.origin + "/nonogram-solver" + state.shareHash;
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            navigator.clipboard.writeText(url).then(function () {
                if (copyFallbackEl) copyFallbackEl.hidden = true;
                if (copyFeedbackEl) {
                    copyFeedbackEl.textContent = "Link copied.";
                    copyFeedbackEl.hidden = false;
                }
            }).catch(function () {
                showCopyFallback(url);
            });
        } else {
            showCopyFallback(url);
        }
    }

    /* ------------------------------------------------------------------
     * PNG export & Print SVG generation
     * ------------------------------------------------------------------ */
    function renderExportCanvas(showAnswer) {
        var clues = localCore.cluesOf(state.grid);
        var rows = state.rows;
        var cols = state.cols;
        var maxSide = Math.max(rows, cols);
        var cell = maxSide <= 15 ? 36 : (maxSide <= 25 ? 28 : 22);
        var fontSize = maxSide <= 15 ? 16 : (maxSide <= 25 ? 13 : 11);
        var colLineH = Math.ceil(fontSize * 1.2);
        var pad = 24;
        var titleText = state.title.trim();
        var headerH = titleText ? 42 : 0;
        var footerH = 30;

        var measCanvas = document.createElement("canvas");
        var mctx = measCanvas.getContext("2d");
        mctx.font = "700 " + fontSize + "px Inter, system-ui, sans-serif";

        var rowGap = getRowClueGap(fontSize);
        var maxRowW = measureMaxRowClueWidth(mctx, clues.rows, rowGap);
        var maxColLen = 1;
        var r, c;
        for (c = 0; c < cols; c++) {
            if (clues.cols[c].length > maxColLen) maxColLen = clues.cols[c].length;
        }

        var marginL = Math.max(36, Math.ceil(maxRowW + 16));
        var marginT = Math.max(36, Math.ceil(maxColLen * colLineH + 14));
        var gw = cols * cell;
        var gh = rows * cell;
        var totalW = pad * 2 + marginL + gw;
        var totalH = pad * 2 + headerH + marginT + gh + footerH;

        var out = document.createElement("canvas");
        out.width = totalW;
        out.height = totalH;
        var ctx = out.getContext("2d");

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, totalW, totalH);

        if (titleText) {
            ctx.fillStyle = "#000000";
            ctx.font = "700 22px Inter, system-ui, sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(titleText, totalW / 2, pad + 18);
        }

        var gx = pad + marginL;
        var gy = pad + headerH + marginT;

        ctx.fillStyle = "#000000";
        ctx.font = "700 " + fontSize + "px Inter, system-ui, sans-serif";
        ctx.textBaseline = "middle";
        for (r = 0; r < rows; r++) {
            drawRowClueNumbers(ctx, clues.rows[r], gx - 8, gy + r * cell + cell / 2, rowGap);
        }

        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        for (c = 0; c < cols; c++) {
            var cc = clues.cols[c];
            var cx = gx + c * cell + cell / 2;
            for (var ci = 0; ci < cc.length; ci++) {
                var cy = gy - 7 - (cc.length - 1 - ci) * colLineH;
                ctx.fillText(String(cc[ci]), cx, cy);
            }
        }

        if (showAnswer) {
            ctx.fillStyle = "#000000";
            for (r = 0; r < rows; r++) {
                for (c = 0; c < cols; c++) {
                    if (state.grid[r][c]) {
                        ctx.fillRect(gx + c * cell, gy + r * cell, cell, cell);
                    }
                }
            }
        }

        ctx.strokeStyle = "#888888";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (r = 1; r < rows; r++) {
            if (r % 5 === 0) continue;
            var ly = gy + r * cell + 0.5;
            ctx.moveTo(gx, ly);
            ctx.lineTo(gx + gw, ly);
        }
        for (c = 1; c < cols; c++) {
            if (c % 5 === 0) continue;
            var lx = gx + c * cell + 0.5;
            ctx.moveTo(lx, gy);
            ctx.lineTo(lx, gy + gh);
        }
        ctx.stroke();

        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        for (r = 5; r < rows; r += 5) {
            var my = gy + r * cell;
            ctx.moveTo(gx, my);
            ctx.lineTo(gx + gw, my);
        }
        for (c = 5; c < cols; c += 5) {
            var mx = gx + c * cell;
            ctx.moveTo(mx, gy);
            ctx.lineTo(mx, gy + gh);
        }
        ctx.stroke();

        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 3;
        ctx.strokeRect(gx, gy, gw, gh);

        ctx.fillStyle = "#333333";
        ctx.font = "500 13px Inter, system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("puzzlesolver.xyz/nonogram-maker", totalW / 2, totalH - pad - 4);

        return out;
    }

    function handleSavePng() {
        if (!gridHasFill(state.grid)) return;
        var showAnswer = pngModeEl && pngModeEl.value === "answer";
        var canvas = renderExportCanvas(showAnswer);
        var slug = slugifyFilename(state.title);
        var base = slug ? ("nonogram-" + slug) : ("nonogram-" + state.cols + "x" + state.rows);
        var filename = base + (showAnswer ? "-answer.png" : "-puzzle.png");

        function triggerDownload(href, revokeAfter) {
            var a = document.createElement("a");
            a.href = href;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            if (revokeAfter) {
                setTimeout(function () {
                    try { URL.revokeObjectURL(href); } catch (e) {}
                }, 1500);
            }
        }

        if (typeof canvas.toBlob === "function") {
            canvas.toBlob(function (blob) {
                if (blob) {
                    triggerDownload(URL.createObjectURL(blob), true);
                } else {
                    triggerDownload(canvas.toDataURL("image/png"), false);
                }
            }, "image/png");
        } else {
            triggerDownload(canvas.toDataURL("image/png"), false);
        }
    }

    function buildPrintSvg(showAnswer) {
        var clues = localCore.cluesOf(state.grid);
        var rows = state.rows;
        var cols = state.cols;
        var cell = 14;
        var fontSize = Math.max(rows, cols) >= 28 ? 7.2 : 8.2;
        var colLineH = fontSize * 1.22;

        // Measure each row clue number at a large size for sub-pixel accuracy,
        // with a conservative floor so numbers never collide if printed with a wider font.
        var measureCtx = null;
        try {
            var mc = document.createElement("canvas");
            measureCtx = mc.getContext("2d");
            if (measureCtx) measureCtx.font = "700 100px Inter, system-ui, sans-serif";
        } catch (e) {}

        function svgNumberWidth(text) {
            var floorW = text.length * fontSize * 0.62;
            if (measureCtx) {
                var measured = measureCtx.measureText(text).width * (fontSize / 100);
                return measured > floorW ? measured : floorW;
            }
            return text.length * fontSize * 0.68;
        }

        var rowGap = getRowClueGap(fontSize);
        var maxRowW = 0;
        var maxColLen = 1;
        var r, c, ri;
        for (r = 0; r < rows; r++) {
            var rcMeasure = clues.rows[r];
            var rw = 0;
            for (ri = 0; ri < rcMeasure.length; ri++) {
                rw += svgNumberWidth(String(rcMeasure[ri]));
                if (ri > 0) rw += rowGap;
            }
            if (rw > maxRowW) maxRowW = rw;
        }
        for (c = 0; c < cols; c++) {
            if (clues.cols[c].length > maxColLen) maxColLen = clues.cols[c].length;
        }

        var marginL = Math.max(24, Math.ceil(maxRowW + 10));
        var marginT = Math.max(24, Math.ceil(maxColLen * colLineH + 10));
        var pad = 4;
        var totalW = marginL + cols * cell + pad * 2;
        var totalH = marginT + rows * cell + pad * 2;
        var gx = pad + marginL;
        var gy = pad + marginT;

        var svg = svgEl("svg", {
            viewBox: "0 0 " + totalW + " " + totalH,
            role: "img",
            "aria-label": (showAnswer ? "Nonogram answer " : "Nonogram puzzle ") + cols + " by " + rows
        });

        svg.appendChild(svgEl("rect", {
            x: 0, y: 0, width: totalW, height: totalH, fill: "#ffffff"
        }));

        // Row clues (each number as a separate right-aligned text element with >= 0.6em gap)
        for (r = 0; r < rows; r++) {
            var rc = clues.rows[r];
            var ry = gy + r * cell + cell / 2 + fontSize * 0.34;
            var curX = gx - 4;
            for (ri = rc.length - 1; ri >= 0; ri--) {
                var numStr = String(rc[ri]);
                var rt = svgEl("text", {
                    x: curX.toFixed(2),
                    y: ry.toFixed(2),
                    "text-anchor": "end",
                    "font-family": "Inter, system-ui, sans-serif",
                    "font-size": fontSize,
                    "font-weight": 700,
                    fill: "#000000"
                });
                rt.textContent = numStr;
                svg.appendChild(rt);
                if (ri > 0) {
                    curX -= svgNumberWidth(numStr) + rowGap;
                }
            }
        }

        // Column clues
        for (c = 0; c < cols; c++) {
            var cc = clues.cols[c];
            var cx = gx + c * cell + cell / 2;
            for (var ci = 0; ci < cc.length; ci++) {
                var ct = svgEl("text", {
                    x: cx,
                    y: gy - 3.5 - (cc.length - 1 - ci) * colLineH,
                    "text-anchor": "middle",
                    "font-family": "Inter, system-ui, sans-serif",
                    "font-size": fontSize,
                    "font-weight": 700,
                    fill: "#000000"
                });
                ct.textContent = String(cc[ci]);
                svg.appendChild(ct);
            }
        }

        // Filled answer cells
        if (showAnswer) {
            for (r = 0; r < rows; r++) {
                for (c = 0; c < cols; c++) {
                    if (state.grid[r][c]) {
                        svg.appendChild(svgEl("rect", {
                            x: gx + c * cell,
                            y: gy + r * cell,
                            width: cell,
                            height: cell,
                            fill: "#000000"
                        }));
                    }
                }
            }
        }

        // Thin lines
        for (r = 1; r < rows; r++) {
            if (r % 5 === 0) continue;
            svg.appendChild(svgEl("line", {
                x1: gx, y1: gy + r * cell, x2: gx + cols * cell, y2: gy + r * cell,
                stroke: "#666666", "stroke-width": 0.55
            }));
        }
        for (c = 1; c < cols; c++) {
            if (c % 5 === 0) continue;
            svg.appendChild(svgEl("line", {
                x1: gx + c * cell, y1: gy, x2: gx + c * cell, y2: gy + rows * cell,
                stroke: "#666666", "stroke-width": 0.55
            }));
        }

        // Thick 5-cell lines
        for (r = 5; r < rows; r += 5) {
            svg.appendChild(svgEl("line", {
                x1: gx, y1: gy + r * cell, x2: gx + cols * cell, y2: gy + r * cell,
                stroke: "#000000", "stroke-width": 1.35
            }));
        }
        for (c = 5; c < cols; c += 5) {
            svg.appendChild(svgEl("line", {
                x1: gx + c * cell, y1: gy, x2: gx + c * cell, y2: gy + rows * cell,
                stroke: "#000000", "stroke-width": 1.35
            }));
        }

        // Outer border
        svg.appendChild(svgEl("rect", {
            x: gx, y: gy, width: cols * cell, height: rows * cell,
            fill: "none", stroke: "#000000", "stroke-width": 1.8
        }));

        return svg;
    }

    function buildPrintPage(showAnswer) {
        var page = document.createElement("div");
        page.className = "nm-print-page";

        var head = document.createElement("div");
        head.className = "nm-print-head";
        var h = document.createElement("h2");
        h.className = "nm-print-title";
        var titleText = state.title.trim();
        h.textContent = titleText
            ? (showAnswer ? titleText + " \u2014 Answer" : titleText)
            : (showAnswer ? "Nonogram Answer" : "Nonogram");
        head.appendChild(h);

        var sub = document.createElement("p");
        sub.className = "nm-print-sub";
        sub.textContent = state.cols + "\u00d7" + state.rows + (showAnswer ? " solution" : " puzzle");
        head.appendChild(sub);
        page.appendChild(head);

        var box = document.createElement("div");
        box.className = "nm-print-svg-box";
        box.appendChild(buildPrintSvg(showAnswer));
        page.appendChild(box);

        var footer = document.createElement("p");
        footer.className = "nm-print-footer";
        footer.textContent = "puzzlesolver.xyz/nonogram-maker";
        page.appendChild(footer);

        return page;
    }

    function renderPrintPages() {
        if (!printRootEl) return;
        printRootEl.textContent = "";
        if (!gridHasFill(state.grid)) return;
        printRootEl.appendChild(buildPrintPage(false));
        if (!printAnswerEl || printAnswerEl.checked) {
            printRootEl.appendChild(buildPrintPage(true));
        }
    }

    function handlePrint() {
        if (!gridHasFill(state.grid)) return;
        renderPrintPages();
        window.print();
    }

    /* ------------------------------------------------------------------
     * Event listeners
     * ------------------------------------------------------------------ */
    canvasEl.addEventListener("pointerdown", handlePointerDown);
    canvasEl.addEventListener("pointermove", handlePointerMove);
    canvasEl.addEventListener("pointerup", finishPointerDrag);
    canvasEl.addEventListener("pointercancel", finishPointerDrag);
    canvasEl.addEventListener("contextmenu", function (ev) { ev.preventDefault(); });
    canvasEl.addEventListener("keydown", handleCanvasKeyDown);
    canvasEl.addEventListener("focus", function () {
        state.hasFocus = true;
        renderCanvas();
    });
    canvasEl.addEventListener("blur", function () {
        state.hasFocus = false;
        renderCanvas();
    });

    if (fileInputEl) {
        fileInputEl.addEventListener("change", function () {
            var file = fileInputEl.files && fileInputEl.files[0];
            fileInputEl.value = "";
            if (file) handleImageFile(file);
        });
    }

    // Drag-and-drop onto tool card
    var dragDepth = 0;
    toolEl.addEventListener("dragenter", function (ev) {
        ev.preventDefault();
        dragDepth++;
        toolEl.classList.add("nm-is-dragover");
    });
    toolEl.addEventListener("dragover", function (ev) {
        ev.preventDefault();
    });
    toolEl.addEventListener("dragleave", function () {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) toolEl.classList.remove("nm-is-dragover");
    });
    toolEl.addEventListener("drop", function (ev) {
        ev.preventDefault();
        dragDepth = 0;
        toolEl.classList.remove("nm-is-dragover");
        var dt = ev.dataTransfer;
        if (!dt || !dt.files || !dt.files.length) return;
        handleImageFile(dt.files[0]);
    });

    // Paste image onto tool card or anywhere on the page
    function handlePasteEvent(ev) {
        var clip = ev.clipboardData;
        if (!clip || !clip.items) return;
        for (var i = 0; i < clip.items.length; i++) {
            var item = clip.items[i];
            if (item.kind === "file" && item.type && item.type.indexOf("image/") === 0) {
                var blob = item.getAsFile();
                if (blob) {
                    ev.preventDefault();
                    handleImageFile(blob);
                    return;
                }
            }
        }
    }
    toolEl.addEventListener("paste", handlePasteEvent);
    document.addEventListener("paste", function (ev) {
        if (toolEl.contains(ev.target)) return;
        handlePasteEvent(ev);
    });

    // Picture adjustment controls
    if (darknessEl) {
        darknessEl.addEventListener("pointerdown", function () {
            state.sliderDragChecked = false;
            state.sliderPrevVal = parseInt(darknessEl.value, 10) || 128;
        });
        darknessEl.addEventListener("input", function () {
            if (!state.imageAnalysis) return;
            if (!state.sliderDragChecked) {
                if (state.handEdited) {
                    if (!window.confirm("Replace your hand edits with the updated picture?")) {
                        darknessEl.value = String(state.sliderPrevVal);
                        if (darknessValEl) darknessValEl.textContent = String(state.sliderPrevVal);
                        state.sliderDragChecked = false;
                        return;
                    }
                    state.handEdited = false;
                }
                state.sliderDragChecked = true;
                pushUndoSnapshot(makeSnapshot());
            }
            if (darknessValEl) darknessValEl.textContent = darknessEl.value;
            applyPictureToGrid({ skipUndo: true });
        });
        darknessEl.addEventListener("change", function () {
            state.sliderDragChecked = false;
            state.sliderPrevVal = parseInt(darknessEl.value, 10) || 128;
        });
    }

    if (invertEl) {
        invertEl.addEventListener("change", function () {
            if (!state.imageAnalysis) return;
            if (!confirmReplaceHandEdits()) {
                invertEl.checked = !invertEl.checked;
                return;
            }
            state.handEdited = false;
            applyPictureToGrid({ immediate: true });
        });
    }

    if (cropEl) {
        cropEl.addEventListener("change", function () {
            if (!state.imageAnalysis) return;
            if (!confirmReplaceHandEdits()) {
                cropEl.checked = !cropEl.checked;
                return;
            }
            state.handEdited = false;
            applyPictureToGrid({ immediate: true });
        });
    }

    // Size presets & custom width/height
    for (var pi = 0; pi < presetBtns.length; pi++) {
        (function (btn) {
            btn.addEventListener("click", function () {
                var sz = parseInt(btn.getAttribute("data-size"), 10);
                handleResize(sz, sz);
            });
        })(presetBtns[pi]);
    }

    if (btnResizeEl) {
        btnResizeEl.addEventListener("click", function () {
            handleResize(heightEl ? heightEl.value : state.rows, widthEl ? widthEl.value : state.cols);
        });
    }
    if (widthEl) {
        widthEl.addEventListener("keydown", function (ev) {
            if (ev.key === "Enter") {
                ev.preventDefault();
                handleResize(heightEl ? heightEl.value : state.rows, widthEl.value);
            }
        });
    }
    if (heightEl) {
        heightEl.addEventListener("keydown", function (ev) {
            if (ev.key === "Enter") {
                ev.preventDefault();
                handleResize(heightEl.value, widthEl ? widthEl.value : state.cols);
            }
        });
    }

    // Draw / Erase / Undo / Clear
    if (btnToolDrawEl) {
        btnToolDrawEl.addEventListener("click", function () {
            state.tool = "draw";
            syncToolButtons();
        });
    }
    if (btnToolEraseEl) {
        btnToolEraseEl.addEventListener("click", function () {
            state.tool = "erase";
            syncToolButtons();
        });
    }
    if (btnUndoEl) {
        btnUndoEl.addEventListener("click", performUndo);
    }
    if (btnClearEl) {
        btnClearEl.addEventListener("click", function () {
            if (!gridHasFill(state.grid)) return;
            pushUndoSnapshot(makeSnapshot());
            state.grid = makeEmptyGrid(state.rows, state.cols);
            state.imageAnalysis = null;
            state.handEdited = false;
            if (picturePanelEl) picturePanelEl.hidden = true;
            showImageError("");
            hideCopyUi();
            saveToStorage();
            renderAll();
            scheduleCheck(true);
        });
    }

    if (btnFixEl) {
        btnFixEl.addEventListener("click", handleFixClick);
    }

    if (titleEl) {
        titleEl.addEventListener("input", function () {
            state.title = titleEl.value.slice(0, MAX_TITLE_LEN);
            saveToStorage();
        });
    }

    if (btnPlayEl) {
        btnPlayEl.addEventListener("click", function (ev) {
            if (!gridHasFill(state.grid) || state.shareTooLong || state.isFixing) {
                ev.preventDefault();
            }
        });
    }
    if (btnCopyEl) btnCopyEl.addEventListener("click", handleCopyLink);
    if (btnPngEl) btnPngEl.addEventListener("click", handleSavePng);
    if (btnPrintEl) btnPrintEl.addEventListener("click", handlePrint);
    window.addEventListener("beforeprint", renderPrintPages);

    // Ctrl+Z / Cmd+Z undo shortcut
    document.addEventListener("keydown", function (ev) {
        if (!(ev.ctrlKey || ev.metaKey) || ev.shiftKey) return;
        if (ev.key !== "z" && ev.key !== "Z") return;
        var tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : "";
        if (tag === "input" || tag === "textarea") return;
        if (state.undoStack.length === 0 || state.isFixing) return;
        ev.preventDefault();
        performUndo();
    });

    // Resize observer / window resize for responsive canvas scaling
    var resizeTimer = null;
    window.addEventListener("resize", function () {
        if (resizeTimer) clearTimeout(resizeTimer);
        resizeTimer = setTimeout(renderCanvas, 60);
    });

    // Re-measure and redraw once web fonts finish loading so clue widths match Inter
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(function () {
            if (!dragState) renderCanvas();
        });
    }

    /* ------------------------------------------------------------------
     * Initialize
     * ------------------------------------------------------------------ */
    loadFromStorage();
    if (titleEl) titleEl.value = state.title;
    renderAll();
    scheduleCheck(true);
})();
