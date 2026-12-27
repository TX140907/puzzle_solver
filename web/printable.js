(function () {
    "use strict";

    var FIRST_DATE = "2026-12-27";
    var LAST_DATE = "2027-12-31";
    var SVG_NS = "http://www.w3.org/2000/svg";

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

    var dateInputEl = document.getElementById("daily-date-input");
    var chkClassicEl = document.getElementById("chk-classic");
    var chkKillerEl = document.getElementById("chk-killer");
    var chkNonogramEl = document.getElementById("chk-nonogram");
    var perPageEl = document.getElementById("per-page-select");
    var printDailyBtn = document.getElementById("btn-print-daily");
    var dailyStatusEl = document.getElementById("daily-print-status");
    var dailySheetEl = document.getElementById("daily-print-sheet");

    var blankSelectEl = document.getElementById("blank-grid-select");
    var printBlankBtn = document.getElementById("btn-print-blank");
    var blankSheetEl = document.getElementById("blank-print-sheet");

    if (!dateInputEl || !chkClassicEl || !chkKillerEl || !chkNonogramEl || !perPageEl || !printDailyBtn || !dailySheetEl) {
        return;
    }

    var monthCache = {};
    var loadSeq = 0;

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
            for (var r = 0; r < 9; r++) {
                for (var c = 0; c < 9; c++) {
                    var ch = gridStr.charAt(r * 9 + c);
                    if (ch >= "1" && ch <= "9") {
                        var t = svgEl("text", {
                            x: pad + c * S + S / 2,
                            y: pad + r * S + S / 2 + 8.5,
                            "text-anchor": "middle",
                            "font-family": "Inter, Arial, sans-serif",
                            "font-size": 24,
                            "font-weight": 700,
                            fill: "#000000"
                        });
                        t.textContent = ch;
                        svg.appendChild(t);
                    }
                }
            }
        }

        return svg;
    }

    function buildKillerSudokuSvg(entry, dateStr) {
        var S = 42;
        var d = 3.2;
        var total = 9 * S;
        var pad = 3;
        var maskId = "pr-k-mask-" + dateStr.replace(/[^a-zA-Z0-9_-]/g, "");
        var label = "Killer Sudoku grid for " + formatFullDate(dateStr);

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

        // Clue area frame and subtle row/column guides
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

        // Row clue numbers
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

        // Column clue numbers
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

        // Main grid lines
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

        // Empty left clue grid
        for (var ls = 1; ls < clueSlots; ls++) {
            var lx = pad + ls * clueStep;
            svg.appendChild(svgEl("line", {
                x1: lx.toFixed(2), y1: gy, x2: lx.toFixed(2), y2: gy + grid,
                stroke: "#cbd5e1", "stroke-width": 0.6
            }));
        }
        // Empty top clue grid
        for (var ts = 1; ts < clueSlots; ts++) {
            var ty = pad + ts * clueStep;
            svg.appendChild(svgEl("line", {
                x1: gx, y1: ty.toFixed(2), x2: gx + grid, y2: ty.toFixed(2),
                stroke: "#cbd5e1", "stroke-width": 0.6
            }));
        }

        // Clue row/col dividers aligned with main grid (stronger every 5)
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

        // Clue area outer borders
        svg.appendChild(svgEl("rect", {
            x: pad, y: gy, width: margin, height: grid,
            fill: "none", stroke: "#334155", "stroke-width": 1.1
        }));
        svg.appendChild(svgEl("rect", {
            x: gx, y: pad, width: grid, height: margin,
            fill: "none", stroke: "#334155", "stroke-width": 1.1
        }));

        // Main grid border
        svg.appendChild(svgEl("rect", {
            x: gx, y: gy, width: grid, height: grid,
            fill: "none", stroke: "#000000", "stroke-width": 2.5
        }));

        return svg;
    }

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

    function createPageFooter() {
        var p = document.createElement("p");
        p.className = "pr-page-footer";
        p.textContent = "puzzlesolver.xyz";
        return p;
    }

    function renderDailySheet() {
        var todayStr = getTodayStr();
        var maxAllowed = todayStr > LAST_DATE ? LAST_DATE : todayStr;
        var selectedModes = getSelectedModes();
        var perPage = perPageEl.value === "2" ? 2 : 1;
        dailySheetEl.setAttribute("data-per-page", String(perPage));

        // Ensure future dates cannot be requested even via manual typing
        if (todayStr < FIRST_DATE) {
            printDailyBtn.disabled = true;
            dailySheetEl.textContent = "";
            showStatus("Daily puzzles start on December 27, 2026.", true);
            return;
        }

        if (selectedModes.length === 0) {
            printDailyBtn.disabled = true;
            dailySheetEl.textContent = "";
            showStatus("Select at least one puzzle type to preview and print.", true);
            return;
        }

        var dateStr = dateInputEl.value;
        if (!isValidDateStr(dateStr)) {
            printDailyBtn.disabled = true;
            dailySheetEl.textContent = "";
            showStatus("Please enter a valid date between December 27, 2026 and " + formatFullDate(maxAllowed) + ".", false);
            return;
        }
        if (dateStr > todayStr) {
            printDailyBtn.disabled = true;
            dailySheetEl.textContent = "";
            showStatus("Future puzzles are not available yet. Pick today or an earlier date.", false);
            return;
        }
        if (dateStr < FIRST_DATE || dateStr > LAST_DATE) {
            printDailyBtn.disabled = true;
            dailySheetEl.textContent = "";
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

            printDailyBtn.disabled = false;
        }).catch(function () {
            if (seq !== loadSeq) return;
            printDailyBtn.disabled = true;
            dailySheetEl.textContent = "";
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

    function clearPrintMode() {
        document.body.classList.remove("print-daily");
        document.body.classList.remove("print-blank");
    }

    function triggerPrint(modeClass) {
        clearPrintMode();
        document.body.classList.add(modeClass);
        window.print();
    }

    // Initialize date bounds and default value (local today, never future)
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

    printDailyBtn.addEventListener("click", function () {
        if (printDailyBtn.disabled) return;
        triggerPrint("print-daily");
    });

    if (blankSelectEl) {
        blankSelectEl.addEventListener("change", renderBlankSheet);
    }
    if (printBlankBtn) {
        printBlankBtn.addEventListener("click", function () {
            triggerPrint("print-blank");
        });
    }

    window.addEventListener("afterprint", clearPrintMode);

    renderDailySheet();
})();
