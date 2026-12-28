(function () {
    "use strict";

    var STORAGE_KEY = "puzzle_solver_levels_v1";
    var NONOGRAM_PACK_URL = "/play-packs/nonogram.json";

    var SOLVER_PATHS = {
        classic: "/sudoku-solver",
        killer: "/killer-sudoku-solver",
        nonogram: "/nonogram-solver"
    };

    var grids = Array.prototype.slice.call(
        document.querySelectorAll(".pl-grid[data-mode][data-level][data-total]")
    );
    if (!grids.length) return;

    var nextCardEl = document.querySelector(".pl-next");
    var nextTitleEl = nextCardEl ? nextCardEl.querySelector(".pl-next-title") : null;
    var nextMetaEl = nextCardEl ? nextCardEl.querySelector(".pl-next-meta") : null;
    var nextBtnEl = nextCardEl ? nextCardEl.querySelector(".pl-next-btn") : null;
    var clearBtnEl = document.querySelector(".pl-clear");

    var nonogramPack = null;
    var nonogramPackLoading = false;
    var nonogramPackFailed = false;

    function readProgress() {
        try {
            var raw = window.localStorage.getItem(STORAGE_KEY);
            if (!raw) return {};
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
            return parsed;
        } catch (_err) {
            return {};
        }
    }

    function writeProgress(map) {
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
            return true;
        } catch (_err) {
            return false;
        }
    }

    function formatTime(sec) {
        var n = Number(sec);
        if (!isFinite(n) || n <= 0) return "";
        var total = Math.floor(n);
        if (total <= 0) return "";
        var mins = Math.floor(total / 60);
        var rem = total % 60;
        return mins + ":" + (rem < 10 ? "0" + rem : String(rem));
    }

    function getLevelLabel(grid, level) {
        var section = grid.closest ? grid.closest(".pl-level") : grid.parentNode;
        if (section) {
            var h2 = section.querySelector("h2");
            if (h2 && h2.textContent) {
                var txt = h2.textContent.replace(/\s+/g, " ").trim();
                if (txt) return txt;
            }
        }
        return level.charAt(0).toUpperCase() + level.slice(1);
    }

    function buildHref(mode, level, n) {
        var base = SOLVER_PATHS[mode] || "/sudoku-solver";
        return base + "#play=" + encodeURIComponent(level) + "-" + n;
    }

    function drawNonogramCanvas(rows) {
        if (!Array.isArray(rows) || !rows.length) return null;
        var h = rows.length;
        var w = typeof rows[0] === "string" ? rows[0].length : 0;
        if (!w) return null;

        var scale = Math.max(1, Math.floor(40 / Math.max(w, h)));
        var canvas = document.createElement("canvas");
        canvas.className = "pl-pic";
        canvas.width = w * scale;
        canvas.height = h * scale;
        canvas.setAttribute("aria-hidden", "true");

        var ctx = canvas.getContext ? canvas.getContext("2d") : null;
        if (!ctx) return null;

        ctx.fillStyle = "#0f172a";
        for (var r = 0; r < h; r++) {
            var line = rows[r];
            if (typeof line !== "string") continue;
            for (var c = 0; c < line.length && c < w; c++) {
                if (line.charAt(c) === "1") {
                    ctx.fillRect(c * scale, r * scale, scale, scale);
                }
            }
        }
        return canvas;
    }

    function getNonogramPuzzle(level, n) {
        if (!nonogramPack || !nonogramPack.levels) return null;
        var list = nonogramPack.levels[level];
        if (!Array.isArray(list)) return null;
        var item = list[n - 1];
        return (item && typeof item === "object") ? item : null;
    }

    function ensureNonogramPack() {
        if (nonogramPack || nonogramPackLoading || nonogramPackFailed) return;
        if (typeof window.fetch !== "function") {
            nonogramPackFailed = true;
            return;
        }
        nonogramPackLoading = true;
        window.fetch(NONOGRAM_PACK_URL, { credentials: "same-origin" })
            .then(function (res) {
                if (!res.ok) throw new Error("HTTP " + res.status);
                return res.json();
            })
            .then(function (data) {
                nonogramPackLoading = false;
                if (!data || typeof data !== "object" || !data.levels || typeof data.levels !== "object") {
                    nonogramPackFailed = true;
                    return;
                }
                nonogramPack = data;
                render();
            })
            .catch(function () {
                nonogramPackLoading = false;
                nonogramPackFailed = true;
            });
    }

    function clearTileDecorations(tile) {
        tile.classList.remove("is-done");
        tile.classList.remove("is-next");
        tile.removeAttribute("aria-label");
        tile.removeAttribute("title");

        var oldPics = tile.querySelectorAll(".pl-pic");
        for (var i = 0; i < oldPics.length; i++) {
            if (oldPics[i].parentNode) oldPics[i].parentNode.removeChild(oldPics[i]);
        }
        var oldTimes = tile.querySelectorAll(".pl-t");
        for (var j = 0; j < oldTimes.length; j++) {
            if (oldTimes[j].parentNode) oldTimes[j].parentNode.removeChild(oldTimes[j]);
        }
    }

    function render() {
        var progress = readProgress();
        var totalAll = 0;
        var solvedAll = 0;
        var lastSolvedIdx = -1;
        var hasSolvedNonogram = false;
        var sequence = [];

        for (var g = 0; g < grids.length; g++) {
            var grid = grids[g];
            var mode = grid.getAttribute("data-mode");
            var level = grid.getAttribute("data-level");
            var total = parseInt(grid.getAttribute("data-total"), 10);
            if (!mode || !level || isNaN(total) || total <= 0) continue;

            var key = mode + ":" + level;
            var levelData = progress[key];
            if (!levelData || typeof levelData !== "object" || Array.isArray(levelData)) {
                levelData = {};
            }

            var tileMap = {};
            var tiles = grid.querySelectorAll("a.pl-tile[data-n]");
            for (var ti = 0; ti < tiles.length; ti++) {
                var tile = tiles[ti];
                clearTileDecorations(tile);
                tileMap[String(tile.getAttribute("data-n"))] = tile;
            }

            var levelLabel = getLevelLabel(grid, level);
            var levelSolved = 0;

            for (var n = 1; n <= total; n++) {
                var nStr = String(n);
                var entry = levelData[nStr];
                var solved = Boolean(entry && typeof entry === "object" && !Array.isArray(entry));
                var tStr = solved ? formatTime(entry.t) : "";
                var tileEl = tileMap[nStr] || null;
                var href = (tileEl && tileEl.getAttribute("href")) || buildHref(mode, level, n);

                var seqIdx = sequence.length;
                sequence.push({
                    mode: mode,
                    level: level,
                    levelLabel: levelLabel,
                    n: n,
                    solved: solved,
                    href: href,
                    tile: tileEl
                });

                totalAll++;

                if (solved) {
                    levelSolved++;
                    solvedAll++;
                    lastSolvedIdx = seqIdx;
                    if (mode === "nonogram") {
                        hasSolvedNonogram = true;
                    }

                    if (tileEl) {
                        tileEl.classList.add("is-done");
                        var numSpan = tileEl.querySelector(".pl-n");
                        var labelParts = ["Puzzle " + n];

                        if (mode === "nonogram") {
                            var puzzle = getNonogramPuzzle(level, n);
                            if (puzzle) {
                                if (typeof puzzle.t === "string" && puzzle.t.trim()) {
                                    var picName = puzzle.t.trim();
                                    tileEl.setAttribute("title", picName);
                                    labelParts.push(picName);
                                }
                                var canvas = drawNonogramCanvas(puzzle.p);
                                if (canvas) {
                                    if (numSpan) {
                                        tileEl.insertBefore(canvas, numSpan);
                                    } else {
                                        tileEl.appendChild(canvas);
                                    }
                                }
                            }
                        }

                        if (tStr) {
                            var timeSpan = document.createElement("span");
                            timeSpan.className = "pl-t";
                            timeSpan.textContent = tStr;
                            tileEl.appendChild(timeSpan);
                            labelParts.push("solved in " + tStr);
                        } else {
                            labelParts.push("solved");
                        }

                        tileEl.setAttribute("aria-label", labelParts.join(", "));
                    }
                }
            }

            var countEl = document.querySelector('.pl-count[data-count-for="' + level + '"]');
            if (countEl) {
                countEl.textContent = levelSolved + " of " + total + " solved";
            }
        }

        if (hasSolvedNonogram) {
            ensureNonogramPack();
        }

        if (clearBtnEl) {
            clearBtnEl.hidden = solvedAll === 0;
        }

        if (!sequence.length) return;

        var first = sequence[0];
        var nextItem = null;

        if (solvedAll === 0) {
            nextItem = first;
            if (nextTitleEl) nextTitleEl.textContent = "Start with " + first.levelLabel + " #" + first.n;
            if (nextMetaEl) nextMetaEl.textContent = "0 of " + totalAll + " solved";
            if (nextBtnEl) {
                nextBtnEl.textContent = "Start";
                nextBtnEl.setAttribute("href", first.href);
            }
        } else if (solvedAll >= totalAll) {
            if (nextTitleEl) nextTitleEl.textContent = "You solved all of them.";
            if (nextMetaEl) nextMetaEl.textContent = totalAll + " of " + totalAll + " solved";
            if (nextBtnEl) {
                nextBtnEl.textContent = "Play again";
                nextBtnEl.setAttribute("href", first.href);
            }
        } else {
            for (var i = lastSolvedIdx + 1; i < sequence.length; i++) {
                if (!sequence[i].solved) {
                    nextItem = sequence[i];
                    break;
                }
            }
            if (!nextItem) {
                for (var j = 0; j < sequence.length; j++) {
                    if (!sequence[j].solved) {
                        nextItem = sequence[j];
                        break;
                    }
                }
            }
            if (nextItem) {
                if (nextTitleEl) nextTitleEl.textContent = "Continue with " + nextItem.levelLabel + " #" + nextItem.n;
                if (nextMetaEl) nextMetaEl.textContent = solvedAll + " of " + totalAll + " solved";
                if (nextBtnEl) {
                    nextBtnEl.textContent = "Continue";
                    nextBtnEl.setAttribute("href", nextItem.href);
                }
            }
        }

        if (nextItem && nextItem.tile) {
            nextItem.tile.classList.add("is-next");
        }
    }

    if (clearBtnEl) {
        clearBtnEl.addEventListener("click", function () {
            var ok = window.confirm("Clear your solved progress and best times for all levels on this page?");
            if (!ok) return;

            var progress = readProgress();
            for (var g = 0; g < grids.length; g++) {
                var mode = grids[g].getAttribute("data-mode");
                var level = grids[g].getAttribute("data-level");
                if (mode && level) {
                    delete progress[mode + ":" + level];
                }
            }
            writeProgress(progress);
            render();
        });
    }

    window.addEventListener("pageshow", render);
    window.addEventListener("storage", function (e) {
        if (!e || e.key === null || e.key === STORAGE_KEY) {
            render();
        }
    });

    render();
})();
