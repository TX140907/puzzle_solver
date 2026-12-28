/* Play hubs and level pages (html written by training/puzzle_gen/build_level_pages.py).
 * The page works without this script; the script adds saved progress, the next
 * unsolved puzzle with its board, and the random link.
 * Page data: <article data-play="classic" data-levels="easy:60,..." [data-level="hard"]>
 */
(function () {
    "use strict";

    var STORAGE_KEY = "puzzle_solver_levels_v1";
    var DRAFT_KEY = "puzzle_solver_draft_v1"; // written by app.js, only read here
    var DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
    var PACK_VERSION = "20261230";
    var OLD_SIZES = ["5x5", "10x10", "15x15", "20x20"];
    var SOLVER_PATHS = {
        classic: "/sudoku-solver",
        killer: "/killer-sudoku-solver",
        nonogram: "/nonogram-solver"
    };
    var LEVEL_SUFFIX = { classic: "-sudoku", killer: "-killer-sudoku", nonogram: "-nonograms" };
    var GAME_NAME = { classic: "Sudoku", killer: "Killer Sudoku", nonogram: "Nonogram" };

    // Same cleanup as clearReplacedKillerHardProgress() in app.js: these numbers hold new puzzles since 2026-12-29.
    var REPLACED_KILLER_HARD = [1, 2, 3, 5, 6, 8, 9, 12, 15, 17, 19, 20, 26, 28];
    var LEVELS_FIX_KEY = "puzzle_solver_levels_fix_20261229";
    clearReplacedKillerHardProgress();

    var article = document.querySelector("article[data-play][data-levels]");
    if (!article) return;

    var mode = article.getAttribute("data-play");
    var pageLevel = article.getAttribute("data-level") || "";
    if (!SOLVER_PATHS[mode]) return;

    var levels = article.getAttribute("data-levels").split(",").map(function (part) {
        var bits = part.split(":");
        return {
            key: bits[0],
            name: bits[0].charAt(0).toUpperCase() + bits[0].slice(1),
            total: parseInt(bits[1], 10) || 0
        };
    });
    var scope = pageLevel
        ? levels.filter(function (l) { return l.key === pageLevel; })
        : levels;
    if (!scope.length) return;

    function find(sel, root) { return (root || article).querySelector(sel); }
    function findAll(sel, root) { return Array.prototype.slice.call((root || article).querySelectorAll(sel)); }

    var els = {
        eyebrow: find(".pl-eyebrow"),
        title: find(".pl-feature-title"),
        facts: find(".pl-feature-facts"),
        bar: find(".pl-feature .pl-bar"),
        meta: find(".pl-feature-meta"),
        play: find(".pl-play"),
        random: find(".pl-random"),
        board: find(".pl-board"),
        clear: find(".pl-clear")
    };

    /* ---------- storage ---------- */

    function isObject(v) { return Boolean(v) && typeof v === "object" && !Array.isArray(v); }

    function readJson(key) {
        try {
            var data = JSON.parse(window.localStorage.getItem(key) || "null");
            return isObject(data) ? data : null;
        } catch (_err) {
            return null;
        }
    }

    function readProgress() { return readJson(STORAGE_KEY) || {}; }

    function clearReplacedKillerHardProgress() {
        try {
            if (window.localStorage.getItem(LEVELS_FIX_KEY) === "1") return;
            var progress = readProgress();
            var bucket = progress["killer:hard"];
            if (isObject(bucket)) {
                var stale = REPLACED_KILLER_HARD.filter(function (n) {
                    return Object.prototype.hasOwnProperty.call(bucket, String(n));
                });
                stale.forEach(function (n) { delete bucket[String(n)]; });
                if (stale.length && !writeProgress(progress)) return;
            }
            window.localStorage.setItem(LEVELS_FIX_KEY, "1");
        } catch (_err) { /* storage is blocked */ }
    }

    function writeProgress(map) {
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
            return true;
        } catch (_err) {
            return false;
        }
    }

    function entryOf(progress, level, n) {
        var bucket = progress[mode + ":" + level];
        var entry = isObject(bucket) ? bucket[String(n)] : null;
        return isObject(entry) ? entry : null;
    }

    function seconds(entry) {
        var t = entry ? Math.floor(Number(entry.t)) : 0;
        return isFinite(t) && t > 0 ? t : 0;
    }

    function better(a, b) {
        if (!isObject(a)) return b;
        if (!isObject(b)) return a;
        var ta = seconds(a);
        var tb = seconds(b);
        if (!ta) return tb ? b : a;
        return tb && tb < ta ? b : a;
    }

    function formatTime(total) {
        if (!total) return "";
        var s = total % 60;
        var m = Math.floor(total / 60);
        var h = Math.floor(m / 60);
        if (h) m = m % 60;
        return (h ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + (s < 10 ? "0" : "") + s;
    }

    /* The board app.js keeps for this game, when it is one of these puzzles:
     * { level, n, t, open } with open = has moves and is not solved. */
    function readDraft() {
        var data = readJson(DRAFT_KEY);
        if (!data || !(Date.now() - Number(data.savedAt) < DRAFT_TTL_MS)) return null;
        var slot = data[mode];
        var key = isObject(slot) ? slot.dailyKey : null;
        if (!isObject(key) || typeof key.pack !== "string") return null;
        var id = key.pack + "-" + key.n;
        if (mode === "nonogram" && OLD_SIZES.indexOf(key.pack) >= 0) {
            if (packState !== "ready") {
                loadPack();
                return null;
            }
            id = aliasOf(key.pack, key.n);
        }
        var m = /^([a-z]+)-([1-9]\d*)$/.exec(id);
        var level = m ? levels.filter(function (l) { return l.key === m[1]; })[0] : null;
        if (!level || Number(m[2]) > level.total) return null;

        var moves = 0;
        var solved = true;
        eachCell(slot.playerGrid, function (v, r, c) {
            if (mode === "nonogram" ? (v === 0 || v === 1) : v > 0) moves++;
            if (mode !== "nonogram" && (v || cellOf(slot.givenGrid, r, c)) !== cellOf(slot.solutionGrid, r, c)) solved = false;
        });
        if (mode === "nonogram") {
            solved = slot.isSolved === true;
        } else {
            eachCell(slot.notesGrid, function (v) {
                if (Array.isArray(v) && v.length) moves++;
            });
            solved = solved && moves > 0;
        }
        return {
            level: level,
            n: Number(m[2]),
            t: Math.floor((Number(slot.playElapsedMs) || 0) / 1000),
            open: slot.isPlayMode === true && moves > 0 && !solved,
            solved: solved
        };
    }

    function cellOf(grid, r, c) {
        return Array.isArray(grid) && Array.isArray(grid[r]) ? grid[r][c] : 0;
    }

    function eachCell(grid, fn) {
        (Array.isArray(grid) ? grid : []).forEach(function (row, r) {
            (Array.isArray(row) ? row : []).forEach(function (v, c) { fn(v, r, c); });
        });
    }

    /* ---------- pack ---------- */

    var pack = null;
    var packState = ""; // "", "loading", "ready", "failed"

    function loadPack() {
        if (packState || typeof window.fetch !== "function") {
            if (!packState) packState = "failed";
            return;
        }
        packState = "loading";
        window.fetch("/play-packs/" + mode + ".json?v=" + PACK_VERSION, { credentials: "same-origin" })
            .then(function (res) {
                if (!res.ok) throw new Error("HTTP " + res.status);
                return res.json();
            })
            .then(function (data) {
                if (!isObject(data) || !isObject(data.levels)) throw new Error("bad pack");
                pack = data;
                packState = "ready";
            })
            .catch(function () {
                packState = "failed";
            })
            .then(function () {
                migrateOldSizes();
                render();
            });
    }

    function puzzleOf(level, n) {
        var list = pack && pack.levels[level];
        var p = Array.isArray(list) ? list[n - 1] : null;
        if (!isObject(p)) return null;
        if (mode === "nonogram") {
            var ok = Array.isArray(p.p) && p.p.length > 0 && p.p.every(function (row) {
                return typeof row === "string" && row.length === p.p[0].length && /^[01]+$/.test(row);
            });
            return ok ? p : null;
        }
        if (!/^([0-9]{81})?$/.test(String(p.g || ""))) return null;
        return mode === "killer" && !Array.isArray(p.c) ? null : p;
    }

    function aliasOf(size, n) {
        var targets = pack && isObject(pack.alias) ? pack.alias[size] : null;
        return Array.isArray(targets) ? String(targets[Number(n) - 1] || "") : "";
    }

    /* Nonograms were once sorted by grid size ("nonogram:10x10"). The pack's alias
     * table says where each of them lives now. Entries without a target stay put. */
    function hasOldSizes(progress) {
        return mode === "nonogram" && OLD_SIZES.some(function (size) {
            return isObject(progress["nonogram:" + size]);
        });
    }

    function migrateOldSizes() {
        var progress = readProgress();
        if (!pack || !isObject(pack.alias) || !hasOldSizes(progress)) return;
        var changed = false;
        OLD_SIZES.forEach(function (size) {
            var oldKey = "nonogram:" + size;
            var from = progress[oldKey];
            if (!isObject(from)) return;
            Object.keys(from).forEach(function (n) {
                var m = /^([a-z]+)-([1-9]\d*)$/.exec(aliasOf(size, n));
                if (!m || !isObject(from[n])) return;
                var newKey = "nonogram:" + m[1];
                if (!isObject(progress[newKey])) progress[newKey] = {};
                progress[newKey][m[2]] = better(progress[newKey][m[2]], from[n]);
                delete from[n];
                changed = true;
            });
            if (!Object.keys(from).length) {
                delete progress[oldKey];
                changed = true;
            }
        });
        if (changed) writeProgress(progress);
    }

    /* ---------- drawings (same markup as build_level_pages.py) ---------- */

    var CELL = 40;
    var CROP_FROM = 20;
    var CROP_CELLS = 12;

    function cagePath(cages) {
        var inset = 4;
        var owner = {};
        cages.forEach(function (cage, i) {
            cage.slice(1).forEach(function (idx) { owner[idx] = i; });
        });
        function same(i, r, c) {
            return r >= 0 && r < 9 && c >= 0 && c < 9 && owner[r * 9 + c] === i;
        }
        function reach(side, diag) { return !side ? inset : (diag ? -inset : 0); }
        var out = "";
        Object.keys(owner).forEach(function (key) {
            var idx = Number(key);
            var i = owner[key];
            var r = Math.floor(idx / 9);
            var c = idx % 9;
            var x0 = 2 + c * CELL;
            var y0 = 2 + r * CELL;
            [[-1, inset], [1, CELL - inset]].forEach(function (s) {
                if (!same(i, r + s[0], c)) {
                    out += "M" + (x0 + reach(same(i, r, c - 1), same(i, r + s[0], c - 1))) + " " + (y0 + s[1]) +
                        "H" + (x0 + CELL - reach(same(i, r, c + 1), same(i, r + s[0], c + 1)));
                }
                if (!same(i, r, c + s[0])) {
                    out += "M" + (x0 + s[1]) + " " + (y0 + reach(same(i, r - 1, c), same(i, r - 1, c + s[0]))) +
                        "V" + (y0 + CELL - reach(same(i, r + 1, c), same(i, r + 1, c + s[0])));
                }
            });
        });
        return out;
    }

    function svgOpen(box, extra) {
        return '<svg class="pl-svg' + (extra || "") + '" viewBox="' + box + '" aria-hidden="true" focusable="false">';
    }

    function text(x, y, value) {
        return '<text x="' + x + '" y="' + y + '">' + Number(value) + "</text>";
    }

    function sudokuSvg(givens, cages) {
        var shade = "";
        var digits = "";
        var thin = "";
        var thick = "";
        var i;
        for (i = 0; i < givens.length; i++) {
            if (givens.charAt(i) === "0") continue;
            var x = 2 + (i % 9) * CELL;
            var y = 2 + Math.floor(i / 9) * CELL;
            shade += "M" + x + " " + y + "h40v40h-40z";
            digits += text(x + (cages.length ? 23 : 20), y + (cages.length ? 33 : 28), givens.charAt(i));
        }
        for (i = 0; i <= 9; i++) {
            var p = 2 + i * CELL;
            if (i % 3) thin += "M" + p + " 2V362M2 " + p + "H362";
            else thick += "M" + p + " 1V363M1 " + p + "H363";
        }
        var svg = svgOpen("0 0 364 364") +
            '<path class="pl-s-given" d="' + shade + '"/>' +
            '<path class="pl-s-thin" d="' + thin + '"/><path class="pl-s-thick" d="' + thick + '"/>';
        if (cages.length) {
            svg += '<path class="pl-s-cage" d="' + cagePath(cages) + '"/><g class="pl-s-sum">';
            cages.forEach(function (cage) {
                var head = Math.min.apply(null, cage.slice(1));
                svg += text(8 + (head % 9) * CELL, 17 + Math.floor(head / 9) * CELL, cage[0]);
            });
            svg += "</g>";
        }
        return svg + '<g class="pl-s-digit">' + digits + "</g></svg>";
    }

    function runs(bits) {
        var found = bits.match(/1+/g);
        return found ? found.map(function (r) { return r.length; }) : [0];
    }

    function nonogramSvg(rows) {
        var h = rows.length;
        var w = rows[0].length;
        var rowClues = rows.map(runs);
        var colClues = [];
        var i;
        for (i = 0; i < w; i++) {
            colClues.push(runs(rows.map(function (row) { return row.charAt(i); }).join("")));
        }
        function longest(list) {
            return Math.max.apply(null, list.map(function (clue) { return clue.length; }));
        }
        var left = longest(rowClues) * 15 + 8;
        var top = longest(colClues) * 15 + 6;
        var tw = left + w * 20;
        var th = top + h * 20;
        var thin = "";
        var thick = "";
        var line;
        for (i = 0; i <= w; i++) {
            line = "M" + (left + i * 20) + " " + top + "V" + th;
            if (i % 5 === 0 || i === w) thick += line; else thin += line;
        }
        for (i = 0; i <= h; i++) {
            line = "M" + left + " " + (top + i * 20) + "H" + tw;
            if (i % 5 === 0 || i === h) thick += line; else thin += line;
        }
        // Big grids: only the top left corner, so that the clues stay readable.
        var big = Math.max(w, h) >= CROP_FROM;
        var show = big ? CROP_CELLS + 1 : Math.max(w, h);
        var side = Math.max(left, top) + CROP_CELLS * 20;
        var clues = "";
        rowClues.slice(0, show).forEach(function (clue, r) {
            clue.slice().reverse().forEach(function (n, j) {
                clues += text(left - 11 - j * 15, top + r * 20 + 15, n);
            });
        });
        colClues.slice(0, show).forEach(function (clue, c) {
            clue.slice().reverse().forEach(function (n, j) {
                clues += text(left + c * 20 + 10, top - 6 - j * 15, n);
            });
        });
        return svgOpen("-2 -2 " + (big ? side + " " + side : (tw + 4) + " " + (th + 4)),
            big ? " pl-svg-crop" : Math.max(w, h) >= 10 ? " pl-svg-dense" : "") +
            '<path class="pl-s-given" d="M' + left + " 0H" + tw + "V" + top + "H" + left + "zM0 " + top + "H" + left + "V" + th + 'H0z"/>' +
            '<path class="pl-s-cells" d="M' + left + " " + top + "H" + tw + "V" + th + "H" + left + 'z"/>' +
            '<path class="pl-s-thin" d="' + thin + '"/><path class="pl-s-thick" d="' + thick + '"/>' +
            '<g class="pl-s-clue">' + clues + "</g></svg>";
    }

    function boardSvg(p) {
        if (mode === "nonogram") return nonogramSvg(p.p);
        return sudokuSvg(String(p.g || ""), mode === "killer" ? p.c : []);
    }

    function puzzleFacts(p) {
        if (mode === "nonogram") return p.p[0].length + "\u00d7" + p.p.length + " grid";
        var n = String(p.g || "").replace(/0/g, "").length;
        var givens = n === 0 ? "no givens" : n + " given" + (n > 1 ? "s" : "");
        return mode === "killer" ? p.c.length + " cages, " + givens : givens;
    }

    function pictureCanvas(rows) {
        var h = rows.length;
        var w = rows[0].length;
        var scale = Math.max(1, Math.floor(52 / Math.max(w, h)));
        var canvas = document.createElement("canvas");
        canvas.className = "pl-pic";
        canvas.width = w * scale;
        canvas.height = h * scale;
        canvas.setAttribute("aria-hidden", "true");
        var ctx = canvas.getContext ? canvas.getContext("2d") : null;
        if (!ctx) return null;
        ctx.fillStyle = "#0f172a";
        rows.forEach(function (row, r) {
            for (var c = 0; c < w; c++) {
                if (row.charAt(c) === "1") ctx.fillRect(c * scale, r * scale, scale, scale);
            }
        });
        return canvas;
    }

    /* ---------- page ---------- */

    function setText(el, value) {
        if (el && el.textContent !== value) el.textContent = value;
    }

    function hrefOf(level, n) {
        return SOLVER_PATHS[mode] + "#play=" + level + "-" + n;
    }

    /* First unsolved puzzle after the last solved one, else the first unsolved at all. */
    function nextUnsolved(level, progress) {
        var first = 0;
        var after = 0;
        for (var n = 1; n <= level.total; n++) {
            if (entryOf(progress, level.key, n)) {
                after = 0;
            } else {
                if (!first) first = n;
                if (!after) after = n;
            }
        }
        return after || first;
    }

    function countSolved(level, progress) {
        var stats = { solved: 0, best: 0 };
        for (var n = 1; n <= level.total; n++) {
            var entry = entryOf(progress, level.key, n);
            if (!entry) continue;
            var t = seconds(entry);
            stats.solved++;
            if (t && (!stats.best || t < stats.best)) stats.best = t;
        }
        return stats;
    }

    /* First level of the list that still has unsolved puzzles. */
    function firstOpen(list, stats) {
        return list.filter(function (l) { return stats[l.key].solved < l.total; })[0] || null;
    }

    /* Hub, in this order: the level solved last (known while its board is still kept),
     * the unfinished level with most solved puzzles, the level after the last complete one. */
    function currentLevel(stats, draft) {
        if (pageLevel) return firstOpen(scope, stats);
        if (draft && draft.solved && stats[draft.level.key].solved) {
            var up = firstOpen(levels.slice(levels.indexOf(draft.level)), stats);
            if (up) return up;
        }
        var most = null;
        var complete = -1;
        levels.forEach(function (level, i) {
            var solved = stats[level.key].solved;
            if (solved >= level.total) complete = i;
            else if (solved && (!most || solved >= stats[most.key].solved)) most = level;
        });
        return most || firstOpen(levels.slice(complete + 1), stats) || firstOpen(levels, stats);
    }

    function pickFeature(progress, stats, draft) {
        if (draft && draft.open && scope.indexOf(draft.level) >= 0) {
            return { state: "open", level: draft.level, n: draft.n, t: draft.t };
        }
        var level = currentLevel(stats, draft);
        if (!level) return { state: "done", level: scope[0], n: 1 };
        var any = scope.some(function (l) { return stats[l.key].solved > 0; });
        return { state: any ? "next" : "new", level: level, n: nextUnsolved(level, progress) };
    }

    var firstBoard = scope[0].key + "-1"; // drawn in the html
    var firstFacts = els.facts ? els.facts.textContent : "";
    var shownBoard = firstBoard;
    var emptyBoard = "";

    function renderBoard(level, n) {
        if (!els.board) return;
        var id = level + "-" + n;
        if (id === shownBoard) return;
        if (packState === "ready" || packState === "failed") {
            var p = puzzleOf(level, n);
            if (p) {
                els.board.innerHTML = boardSvg(p);
                els.board.style.visibility = "";
                shownBoard = id;
                return;
            }
            // No data: a blank grid is better than another puzzle's board.
            if (!emptyBoard) {
                emptyBoard = mode === "nonogram"
                    ? nonogramSvg(["0000000000", "0000000000", "0000000000", "0000000000", "0000000000",
                        "0000000000", "0000000000", "0000000000", "0000000000", "0000000000"]).replace(/<text.*<\/text>/, "")
                    : sudokuSvg("", []);
            }
            els.board.innerHTML = emptyBoard;
            els.board.style.visibility = "";
            shownBoard = "";
            return;
        }
        // Loading: keep the space, hide the board that belongs to another number.
        els.board.style.visibility = "hidden";
        shownBoard = "";
        loadPack();
    }

    function factsOf(level, n) {
        var p = puzzleOf(level, n);
        return p ? puzzleFacts(p) : level + "-" + n === firstBoard ? firstFacts : "";
    }

    function renderFeature(pick, solved, total, best, upLevel) {
        var done = pick.state === "done";
        var labels = {
            "new": ["Start here", "Play"],
            next: ["Next puzzle", "Play"],
            open: ["In progress" + (pick.t ? ", " + formatTime(pick.t) + " so far" : ""), "Continue"],
            done: [pageLevel ? "Level complete" : "All levels complete", upLevel ? "Go to " + upLevel.name : "Play again"]
        }[pick.state];
        var href = hrefOf(pick.level.key, pick.n);
        renderBoard(pick.level.key, pick.n);
        setText(els.eyebrow, labels[0]);
        setText(els.title, done ? "All " + total + " solved" : pick.level.name + " #" + pick.n);
        setText(els.facts, done ? "Every puzzle here is solved." : factsOf(pick.level.key, pick.n));
        setText(els.play, labels[1]);
        if (els.play) els.play.setAttribute("href", done && upLevel ? "/" + upLevel.key + LEVEL_SUFFIX[mode] : href);
        if (els.board) els.board.setAttribute("href", href);
        if (els.bar) {
            els.bar.max = total;
            els.bar.value = solved;
        }
        setText(els.meta, solved + " of " + total + " solved" +
            (pageLevel && best ? ", best time " + formatTime(best) : ""));
    }

    function renderRandom(level, progress, pick, upLevel) {
        if (!els.random) return;
        if (pick.state === "done" && upLevel) {
            setText(els.random, "Play again");
            els.random.setAttribute("href", hrefOf(level.key, 1));
            return;
        }
        var open = [];
        var others = [];
        for (var n = 1; n <= level.total; n++) {
            if (n === pick.n) continue;
            others.push(n);
            if (!entryOf(progress, level.key, n)) open.push(n);
        }
        var pool = open.length ? open : others;
        setText(els.random, open.length ? "Random unsolved" : "Random puzzle");
        if (pool.length) {
            els.random.setAttribute("href", hrefOf(level.key, pool[Math.floor(Math.random() * pool.length)]));
        }
    }

    function renderTiles(level, progress, pick) {
        var wantsPack = false;
        findAll(".pl-tile[data-n]").forEach(function (tile) {
            var n = Number(tile.getAttribute("data-n"));
            var entry = entryOf(progress, level.key, n);
            findAll(".pl-pic, .pl-t", tile).forEach(function (el) { tile.removeChild(el); });
            tile.classList.toggle("is-done", Boolean(entry));
            var isNext = n === pick.n && pick.state !== "done";
            tile.classList.toggle("is-next", isNext);
            tile.removeAttribute("title");
            var label = String(n);
            var z = find(".pl-z", tile);
            if (entry) {
                if (mode === "nonogram") {
                    var p = puzzleOf(level.key, n);
                    if (!p) wantsPack = true;
                    var pic = p ? pictureCanvas(p.p) : null;
                    if (pic) tile.insertBefore(pic, tile.firstChild);
                    if (p && typeof p.t === "string" && p.t) {
                        tile.setAttribute("title", p.t);
                        label += ", " + p.t;
                    }
                }
                var time = formatTime(seconds(entry));
                if (time) {
                    var span = document.createElement("span");
                    span.className = "pl-t";
                    span.textContent = time;
                    tile.appendChild(span);
                }
                label += time ? ", solved in " + time : ", solved";
            } else if (z) {
                label += ", " + z.textContent;
            }
            if (isNext) label += pick.state === "open" ? ", in progress" : ", next";
            tile.setAttribute("aria-label", label);
        });
        if (wantsPack) loadPack();
    }

    function renderRungs(progress, stats, pick) {
        findAll(".pl-rung[data-level]").forEach(function (rung) {
            var level = scope.filter(function (l) { return l.key === rung.getAttribute("data-level"); })[0];
            if (!level) return;
            var solved = stats[level.key].solved;
            var next = pick.state === "open" && pick.level === level ? pick.n : nextUnsolved(level, progress);
            var bar = find(".pl-bar", rung);
            var play = find(".pl-rung-play", rung);
            if (bar) bar.value = solved;
            setText(find(".pl-count", rung), solved + " of " + level.total + " solved");
            if (play) {
                setText(play, next ? "Play #" + next : "Play again");
                play.setAttribute("href", hrefOf(level.key, next || 1));
                play.setAttribute("aria-label", play.textContent + ", " + level.name);
            }
        });
    }

    function render() {
        var progress = readProgress();
        if (hasOldSizes(progress)) {
            if (packState === "ready") {
                migrateOldSizes();
                progress = readProgress();
            } else {
                loadPack();
            }
        }

        var stats = {};
        levels.forEach(function (level) {
            stats[level.key] = countSolved(level, progress);
            setText(find('.pl-lv-count[data-count-for="' + level.key + '"]'),
                stats[level.key].solved + "/" + level.total);
        });
        var solved = 0;
        var total = 0;
        scope.forEach(function (level) {
            solved += stats[level.key].solved;
            total += level.total;
        });

        var draft = readDraft();
        var pick = pickFeature(progress, stats, draft);
        var upLevel = pageLevel
            ? firstOpen(levels.slice(levels.indexOf(scope[0]) + 1), stats) || firstOpen(levels, stats)
            : null;
        renderFeature(pick, solved, total, stats[scope[0].key].best, upLevel);
        if (pageLevel) {
            renderRandom(scope[0], progress, pick, upLevel);
            renderTiles(scope[0], progress, pick);
        } else {
            renderRungs(progress, stats, pick);
        }
        if (els.clear) els.clear.hidden = solved === 0;
    }

    if (els.clear) {
        els.clear.addEventListener("click", function () {
            var what = pageLevel ? "this level" : "all levels on this page";
            if (!window.confirm("Clear your solved puzzles and best times for " + what + "?")) return;
            var progress = readProgress();
            scope.forEach(function (level) { delete progress[mode + ":" + level.key]; });
            if (!pageLevel && mode === "nonogram") {
                OLD_SIZES.forEach(function (size) { delete progress["nonogram:" + size]; });
            }
            writeProgress(progress);
            render();
        });
    }

    /* ---------- another puzzle is still in progress ---------- */

    var dialog = null;

    function make(tag, className, content) {
        var el = document.createElement(tag);
        el.className = className;
        if (content) el.textContent = content;
        return el;
    }

    function askBeforeReplacing(draft, target, href) {
        if (!dialog) {
            dialog = make("dialog", "pl-dialog");
            dialog.setAttribute("aria-labelledby", "pl-dialog-title");
            dialog.setAttribute("aria-describedby", "pl-dialog-text");
            dialog.addEventListener("click", function (e) {
                if (e.target === dialog) dialog.close(); // backdrop
            });
            document.body.appendChild(dialog);
        }
        var name = draft.level.name + " #" + draft.n;
        var title = make("h2", "pl-dialog-title", name + " is not finished");
        title.id = "pl-dialog-title";
        var info = make("p", "pl-dialog-text", "Only one " + GAME_NAME[mode] + " board is kept at a time. If you start " +
            target + ", your moves in " + name + (draft.t ? " (" + formatTime(draft.t) + " so far)" : "") + " are lost.");
        info.id = "pl-dialog-text";
        var stay = make("a", "g-btn", "Continue " + name);
        stay.setAttribute("href", hrefOf(draft.level.key, draft.n));
        var go = make("a", "g-btn-secondary", "Start the new one");
        go.setAttribute("href", href);
        var cancel = make("button", "pl-dialog-cancel", "Cancel");
        cancel.type = "button";
        cancel.addEventListener("click", function () { dialog.close(); });
        var buttons = make("div", "pl-dialog-actions");
        [stay, go, cancel].forEach(function (el) { buttons.appendChild(el); });
        dialog.textContent = "";
        [title, info, buttons].forEach(function (el) { dialog.appendChild(el); });
        dialog.showModal();
        stay.focus();
    }

    article.addEventListener("click", function (e) {
        var link = e.target.closest ? e.target.closest('a[href*="#play="]') : null;
        if (!link || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        if (typeof window.HTMLDialogElement !== "function" || !window.HTMLDialogElement.prototype.showModal) return;
        var href = link.getAttribute("href");
        var m = /#play=([a-z]+)-(\d+)$/.exec(href);
        var draft = m ? readDraft() : null;
        if (!draft || !draft.open || (draft.level.key === m[1] && draft.n === Number(m[2]))) return;
        e.preventDefault();
        var level = levels.filter(function (l) { return l.key === m[1]; })[0];
        askBeforeReplacing(draft, (level ? level.name : m[1]) + " #" + m[2], href);
    });

    window.addEventListener("pageshow", function (e) {
        if (!e.persisted) return;
        if (dialog && dialog.open) dialog.close();
        render();
    });
    window.addEventListener("storage", function (e) {
        if (e.key === null || e.key === STORAGE_KEY || e.key === DRAFT_KEY) render();
    });

    render();
})();
