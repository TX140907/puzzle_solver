/* Play hubs and level pages (html written by training/puzzle_gen/build_level_pages.py).
 * The page works without this script; the script adds saved progress, any open
 * draft in the feature panel, suggested levels on hubs, and the random link.
 * Page data: <article data-play="classic" data-levels="easy:60,..." [data-level="hard"]>
 */
(function () {
    "use strict";

    var STORAGE_KEY = "puzzle_solver_levels_v1";
    var GEN_KEY = "puzzle_solver_gen_v1";
    var DRAFT_KEY = "puzzle_solver_draft_v1"; // written by app.js, only read here
    var DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
    var PACK_VERSION = "20261231";
    var OLD_SIZES = ["5x5", "10x10", "15x15", "20x20"];
    var SOLVER_PATHS = {
        classic: "/sudoku-solver",
        killer: "/killer-sudoku-solver",
        nonogram: "/nonogram-solver"
    };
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
        feature: find(".pl-feature"),
        eyebrow: find(".pl-eyebrow"),
        title: find(".pl-feature-title"),
        facts: find(".pl-feature-facts"),
        meta: find(".pl-feature-meta"),
        play: find(".pl-play"),
        second: find(".pl-second"),
        board: find(".pl-board"),
        bar: find(".pl-collection-bar .pl-bar"),
        count: find(".pl-collection-bar .pl-count"),
        random: find(".pl-random"),
        clear: find(".pl-clear")
    };
    var exampleTag = find(".pl-example-tag", els.board);
    var staticText = {
        eyebrow: els.eyebrow ? els.eyebrow.textContent : "",
        title: els.title ? els.title.textContent : "",
        facts: els.facts ? els.facts.textContent : "",
        play: els.play ? els.play.textContent : ""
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

    function writeJson(key, map) {
        try {
            window.localStorage.setItem(key, JSON.stringify(map));
            return true;
        } catch (_err) {
            return false;
        }
    }

    function writeProgress(map) { return writeJson(STORAGE_KEY, map); }

    function genEntry(genStats, levelKey) {
        var entry = genStats[mode + ":" + levelKey];
        if (!isObject(entry)) return { n: 0, t: 0 };
        var n = Math.floor(Number(entry.n));
        var t = Math.floor(Number(entry.t));
        return {
            n: isFinite(n) && n > 0 ? n : 0,
            t: isFinite(t) && t > 0 ? t : 0
        };
    }

    function levelByKey(key) {
        return levels.filter(function (l) { return l.key === key; })[0] || null;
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
     * { level, n, gen, t, open, solved } with open = has moves and is not solved. */
    function readDraft() {
        var data = readJson(DRAFT_KEY);
        if (!data || !(Date.now() - Number(data.savedAt) < DRAFT_TTL_MS)) return null;
        var slot = data[mode];
        var key = isObject(slot) ? slot.dailyKey : null;
        if (!isObject(key)) return null;

        var level = null;
        var n = 0;
        var isGen = false;
        if (typeof key.gen === "string") {
            level = levelByKey(key.gen);
            if (!level) return null;
            isGen = true;
        } else if (typeof key.pack === "string") {
            var id = key.pack + "-" + key.n;
            if (mode === "nonogram" && OLD_SIZES.indexOf(key.pack) >= 0) {
                if (packState !== "ready") {
                    loadPack();
                    return null;
                }
                id = aliasOf(key.pack, key.n);
            }
            var m = /^([a-z]+)-([1-9]\d*)$/.exec(id);
            level = m ? levelByKey(m[1]) : null;
            if (!level || Number(m[2]) > level.total) return null;
            n = Number(m[2]);
        } else {
            return null;
        }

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
            n: n,
            gen: isGen,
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

    function newHref(levelKey) {
        return SOLVER_PATHS[mode] + "#new=" + levelKey;
    }

    function hrefOf(level, n) {
        return SOLVER_PATHS[mode] + "#play=" + level + "-" + n;
    }

    function label(draft) {
        return draft.gen ? draft.level.name + " puzzle" : draft.level.name + " #" + draft.n;
    }

    function continueHref(draft) {
        return draft.gen ? SOLVER_PATHS[mode] : hrefOf(draft.level.key, draft.n);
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
        var solved = 0;
        for (var n = 1; n <= level.total; n++) {
            if (entryOf(progress, level.key, n)) solved++;
        }
        return solved;
    }

    /* Hub: level of the kept solved draft, else the level with the most solved
     * (generated + collection), else the first level. */
    function suggestedLevel(stats, genStats, draft) {
        if (pageLevel) return scope[0];
        if (draft && draft.solved) return draft.level;
        var best = null;
        var bestSum = 0;
        levels.forEach(function (level) {
            var sum = stats[level.key] + genEntry(genStats, level.key).n;
            if (sum > bestSum) {
                bestSum = sum;
                best = level;
            }
        });
        return best || scope[0];
    }

    var firstBoard = scope[0].key + "-1"; // drawn in the html
    var shownBoard = firstBoard;
    var emptyBoard = "";

    function setBoardSvg(svgHtml) {
        if (!els.board) return;
        var prev = find(".pl-svg", els.board);
        var tmp = document.createElement("div");
        tmp.innerHTML = svgHtml;
        var next = tmp.firstChild;
        if (prev && next) els.board.replaceChild(next, prev);
        else if (next) els.board.insertBefore(next, els.board.firstChild);
    }

    function renderBoard(level, n, showTag, dim) {
        if (!els.board) return;
        els.board.classList.toggle("is-dim", Boolean(dim));
        if (exampleTag) exampleTag.hidden = !showTag;
        var id = level + "-" + n;
        if (id === shownBoard) {
            els.board.style.visibility = "";
            return;
        }
        if (packState === "ready" || packState === "failed") {
            var p = puzzleOf(level, n);
            if (p) {
                setBoardSvg(boardSvg(p));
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
            setBoardSvg(emptyBoard);
            els.board.style.visibility = "";
            shownBoard = "";
            return;
        }
        if (dim) {
            // Keep the static board dimmed while loading rather than flashing blank.
            els.board.style.visibility = "";
            loadPack();
            return;
        }
        // Loading: keep the space, hide the board that belongs to another number.
        els.board.style.visibility = "hidden";
        shownBoard = "";
        loadPack();
    }

    function factsOf(level, n) {
        var p = puzzleOf(level, n);
        return p ? puzzleFacts(p) : "";
    }

    function newCountText(n, best) {
        if (!n) return "\u00a0";
        var s = n + " new " + (n === 1 ? "puzzle" : "puzzles") + " solved";
        if (pageLevel && best) s += ", best time " + formatTime(best);
        return s;
    }

    function renderFeature(draft, stats, genStats) {
        var open = draft && draft.open && scope.indexOf(draft.level) >= 0;
        var level;
        var mainHref;
        if (open) {
            level = draft.level;
            mainHref = continueHref(draft);
            var freshHref = newHref(level.key);
            if (els.feature) els.feature.hidden = false;
            // A generated puzzle has no picture here: the dimmed board is only a stand-in
            if (els.board) els.board.classList.toggle("is-example", Boolean(draft.gen));
            renderBoard(level.key, draft.gen ? 1 : draft.n, false, draft.gen);
            if (!draft.gen && !puzzleOf(level.key, draft.n) && !packState) loadPack();
            setText(els.eyebrow, "In progress" + (draft.t ? ", " + formatTime(draft.t) + " so far" : ""));
            setText(els.title, label(draft));
            setText(els.facts, draft.gen ? "Made in your browser." : (factsOf(level.key, draft.n) || "\u00a0"));
            setText(els.play, "Continue");
            if (els.play) els.play.setAttribute("href", mainHref);
            if (els.second) {
                setText(els.second, pageLevel ? "New " + level.name + " puzzle" : "New puzzle");
                els.second.setAttribute("href", freshHref);
                els.second.hidden = false;
            }
            if (els.board) els.board.setAttribute("href", mainHref);
        } else {
            level = suggestedLevel(stats, genStats, draft);
            mainHref = newHref(level.key);
            if (els.feature) els.feature.hidden = !pageLevel;
            if (els.board) els.board.classList.add("is-example");
            if (pageLevel) renderBoard(level.key, 1, true, false);
            setText(els.eyebrow, staticText.eyebrow);
            setText(els.title, pageLevel ? staticText.title : "New " + level.name + " puzzle");
            setText(els.facts, staticText.facts);
            setText(els.play, staticText.play);
            if (els.play) els.play.setAttribute("href", mainHref);
            if (els.second) {
                els.second.hidden = true;
                els.second.setAttribute("href", mainHref);
            }
            if (els.board) els.board.setAttribute("href", mainHref);
        }

        if (pageLevel) {
            var g = genEntry(genStats, scope[0].key);
            setText(els.meta, newCountText(g.n, g.t));
        } else {
            var totalGen = 0;
            scope.forEach(function (l) { totalGen += genEntry(genStats, l.key).n; });
            setText(els.meta, newCountText(totalGen, 0));
        }
    }

    function renderRandom(level, progress, target) {
        if (!els.random) return;
        var open = [];
        var allOpen = [];
        var others = [];
        for (var n = 1; n <= level.total; n++) {
            others.push(n);
            if (!entryOf(progress, level.key, n)) {
                allOpen.push(n);
                if (n !== target) open.push(n);
            }
        }
        var pool = open.length ? open : (allOpen.length ? allOpen : others);
        setText(els.random, allOpen.length ? "Random unsolved" : "Random puzzle");
        if (pool.length) {
            els.random.setAttribute("href", hrefOf(level.key, pool[Math.floor(Math.random() * pool.length)]));
        }
    }

    function renderTiles(level, progress, openNum, nextNum) {
        var wantsPack = false;
        findAll(".pl-tile[data-n]").forEach(function (tile) {
            var n = Number(tile.getAttribute("data-n"));
            var entry = entryOf(progress, level.key, n);
            findAll(".pl-pic, .pl-t", tile).forEach(function (el) { tile.removeChild(el); });
            tile.classList.toggle("is-done", Boolean(entry));
            var isNext = openNum ? n === openNum : n === nextNum;
            tile.classList.toggle("is-next", isNext);
            tile.removeAttribute("title");
            var labelText = String(n);
            var z = find(".pl-z", tile);
            if (entry) {
                if (mode === "nonogram") {
                    var p = puzzleOf(level.key, n);
                    if (!p) wantsPack = true;
                    var pic = p ? pictureCanvas(p.p) : null;
                    if (pic) tile.insertBefore(pic, tile.firstChild);
                    if (p && typeof p.t === "string" && p.t) {
                        tile.setAttribute("title", p.t);
                        labelText += ", " + p.t;
                    }
                }
                var time = formatTime(seconds(entry));
                if (time) {
                    var span = document.createElement("span");
                    span.className = "pl-t";
                    span.textContent = time;
                    tile.appendChild(span);
                }
                labelText += time ? ", solved in " + time : ", solved";
            } else if (z) {
                labelText += ", " + z.textContent;
            }
            if (isNext) labelText += openNum ? ", in progress" : ", next";
            tile.setAttribute("aria-label", labelText);
        });
        if (wantsPack) loadPack();
    }

    function renderRungs(stats, genStats) {
        findAll(".pl-rung[data-level]").forEach(function (rung) {
            var level = levelByKey(rung.getAttribute("data-level"));
            if (!level) return;
            var solved = stats[level.key];
            var genSolved = genEntry(genStats, level.key).n;
            var progressWrap = find(".pl-rung-progress", rung);
            if (progressWrap) progressWrap.hidden = (solved + genSolved) === 0;
            var bar = find(".pl-bar", rung);
            if (bar) bar.value = solved;
            var countText = "Numbered puzzles solved: " + solved + " of " + level.total;
            if (genSolved) countText = genSolved + (genSolved === 1 ? " new puzzle solved. " : " new puzzles solved. ") + countText;
            setText(find(".pl-count", rung), countText);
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
        var genStats = readJson(GEN_KEY) || {};

        var stats = {};
        var solved = 0;
        var genSolvedTotal = 0;
        scope.forEach(function (level) {
            stats[level.key] = countSolved(level, progress);
            solved += stats[level.key];
            genSolvedTotal += genEntry(genStats, level.key).n;
        });

        var draft = readDraft();
        renderFeature(draft, stats, genStats);
        if (pageLevel) {
            var level = scope[0];
            var openNum = draft && draft.open && !draft.gen && draft.level === level ? draft.n : 0;
            var nextNum = nextUnsolved(level, progress);
            if (els.bar) {
                els.bar.max = level.total;
                els.bar.value = solved;
            }
            setText(els.count, solved + " of " + level.total + " solved");
            renderRandom(level, progress, openNum || nextNum);
            renderTiles(level, progress, openNum, nextNum);
        } else {
            renderRungs(stats, genStats);
        }
        if (els.clear) els.clear.hidden = (solved + genSolvedTotal) === 0;
    }

    if (els.clear) {
        els.clear.addEventListener("click", function () {
            var what = pageLevel ? "this level" : "all levels on this page";
            if (!window.confirm("Clear your solved puzzles and best times for " + what + "?")) return;
            var progress = readProgress();
            var genStats = readJson(GEN_KEY) || {};
            var genChanged = false;
            scope.forEach(function (level) {
                delete progress[mode + ":" + level.key];
                if (Object.prototype.hasOwnProperty.call(genStats, mode + ":" + level.key)) {
                    delete genStats[mode + ":" + level.key];
                    genChanged = true;
                }
            });
            if (!pageLevel && mode === "nonogram") {
                OLD_SIZES.forEach(function (size) { delete progress["nonogram:" + size]; });
            }
            writeProgress(progress);
            if (genChanged) writeJson(GEN_KEY, genStats);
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
        var name = label(draft);
        var title = make("h2", "pl-dialog-title", name + " is not finished");
        title.id = "pl-dialog-title";
        var info = make("p", "pl-dialog-text", "Only one " + GAME_NAME[mode] + " board is kept at a time. If you start " +
            target + ", your moves in " + (draft.gen ? "the " : "") + name + (draft.t ? " (" + formatTime(draft.t) + " so far)" : "") + " are lost.");
        info.id = "pl-dialog-text";
        var stay = make("a", "g-btn", "Continue " + name);
        stay.setAttribute("href", continueHref(draft));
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
        var link = e.target.closest ? e.target.closest('a[href*="#play="], a[href*="#new="]') : null;
        if (!link || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        if (typeof window.HTMLDialogElement !== "function" || !window.HTMLDialogElement.prototype.showModal) return;
        var href = link.getAttribute("href") || "";
        var mNew = /#new=([a-z]+)$/.exec(href);
        var mPlay = mNew ? null : /#play=([a-z]+)-(\d+)$/.exec(href);
        if (!mNew && !mPlay) return;
        var draft = readDraft();
        if (!draft || !draft.open) return;
        if (mPlay && !draft.gen && draft.level.key === mPlay[1] && draft.n === Number(mPlay[2])) return;
        e.preventDefault();
        if (mNew) {
            var newLevel = levelByKey(mNew[1]);
            askBeforeReplacing(draft, "a new " + (newLevel ? newLevel.name : mNew[1]) + " puzzle", href);
        } else {
            var playLevel = levelByKey(mPlay[1]);
            askBeforeReplacing(draft, (playLevel ? playLevel.name : mPlay[1]) + " #" + mPlay[2], href);
        }
    });

    window.addEventListener("pageshow", function (e) {
        if (!e.persisted) return;
        if (dialog && dialog.open) dialog.close();
        render();
    });
    window.addEventListener("storage", function (e) {
        if (e.key === null || e.key === STORAGE_KEY || e.key === GEN_KEY || e.key === DRAFT_KEY) render();
    });

    render();
})();
