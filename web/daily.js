(function () {
    "use strict";

    var STORAGE_KEY = "puzzle_solver_daily_v1";
    var FIRST_DATE = "2026-12-27";
    var LAST_DATE = "2027-12-31";
    var FIRST_MONTH = "2026-12";
    var LAST_MONTH = "2027-12";
    var MAX_STORED_DAYS = 400;

    var MONTHS_LONG = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December"
    ];
    var DAYS_LONG = [
        "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"
    ];

    var PUZZLE_TYPES = [
        { mode: "killer", name: "Killer Sudoku", route: "/killer-sudoku-solver" },
        { mode: "classic", name: "Classic Sudoku", route: "/sudoku-solver" },
        { mode: "nonogram", name: "Nonogram", route: "/nonogram-solver" }
    ];

    var SVG_NS = "http://www.w3.org/2000/svg";

    var todayLabelEl = document.getElementById("daily-today-label");
    var streakLineEl = document.getElementById("daily-streak-line");
    var streakTextEl = document.getElementById("daily-streak-text");
    var statusEl = document.getElementById("daily-status");
    var selectedHeadingEl = document.getElementById("daily-selected-heading");
    var todayBadgeEl = document.getElementById("daily-today-badge");
    var cardsEl = document.getElementById("daily-cards");
    var prevMonthBtn = document.getElementById("daily-prev-month");
    var nextMonthBtn = document.getElementById("daily-next-month");
    var monthLabelEl = document.getElementById("daily-month-label");
    var calGridEl = document.getElementById("daily-cal-grid");

    if (!cardsEl || !calGridEl || !monthLabelEl || !prevMonthBtn || !nextMonthBtn) {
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

    function shiftDateStr(dateStr, deltaDays) {
        var p = parseDateParts(dateStr);
        return formatLocalDate(new Date(p.y, p.m - 1, p.d + deltaDays));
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

    function formatMonthDay(dateStr) {
        var p = parseDateParts(dateStr);
        return MONTHS_LONG[p.m - 1] + " " + p.d;
    }

    function formatMonthYear(ym) {
        var parts = ym.split("-");
        var y = parseInt(parts[0], 10);
        var m = parseInt(parts[1], 10);
        return MONTHS_LONG[m - 1] + " " + y;
    }

    function shiftMonth(ym, delta) {
        var parts = ym.split("-");
        var y = parseInt(parts[0], 10);
        var m = parseInt(parts[1], 10);
        var dt = new Date(y, m - 1 + delta, 1);
        return dt.getFullYear() + "-" + pad2(dt.getMonth() + 1);
    }

    function readProgressMap() {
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

    function countDoneForDay(progressMap, dateStr) {
        var entry = progressMap[dateStr];
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return 0;
        var count = 0;
        if (entry.killer === 1) count++;
        if (entry.classic === 1) count++;
        if (entry.nonogram === 1) count++;
        return count;
    }

    function isModeDone(progressMap, dateStr, mode) {
        var entry = progressMap[dateStr];
        return Boolean(entry && typeof entry === "object" && !Array.isArray(entry) && entry[mode] === 1);
    }

    function computeStreak(progressMap, todayStr) {
        var streak = 0;
        var cur = countDoneForDay(progressMap, todayStr) > 0
            ? todayStr
            : shiftDateStr(todayStr, -1);
        while (streak <= MAX_STORED_DAYS) {
            if (countDoneForDay(progressMap, cur) <= 0) break;
            streak++;
            cur = shiftDateStr(cur, -1);
        }
        return streak;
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

    function buildClassicPreviewSvg(entry) {
        var S = 20;
        var total = 9 * S;
        var svg = svgEl("svg", {
            viewBox: "0 0 " + (total + 4) + " " + (total + 4),
            role: "img",
            "aria-label": "Classic Sudoku preview grid"
        });
        svg.appendChild(svgEl("rect", {
            x: 2, y: 2, width: total, height: total, fill: "#ffffff"
        }));

        var g = (entry && typeof entry.g === "string" && entry.g.length === 81) ? entry.g : "";
        for (var i = 1; i < 9; i++) {
            var pos = 2 + i * S;
            var isBox = i % 3 === 0;
            var stroke = isBox ? "#1e293b" : "#cbd5e1";
            var sw = isBox ? 1.8 : 0.8;
            svg.appendChild(svgEl("line", { x1: pos, y1: 2, x2: pos, y2: 2 + total, stroke: stroke, "stroke-width": sw }));
            svg.appendChild(svgEl("line", { x1: 2, y1: pos, x2: 2 + total, y2: pos, stroke: stroke, "stroke-width": sw }));
        }
        svg.appendChild(svgEl("rect", {
            x: 2, y: 2, width: total, height: total, fill: "none", stroke: "#1e293b", "stroke-width": 2.2
        }));

        for (var r = 0; r < 9; r++) {
            for (var c = 0; c < 9; c++) {
                var ch = g.charAt(r * 9 + c);
                if (ch >= "1" && ch <= "9") {
                    var t = svgEl("text", {
                        x: 2 + c * S + S / 2,
                        y: 2 + r * S + S / 2 + 4.2,
                        "text-anchor": "middle",
                        "font-family": "Inter, sans-serif",
                        "font-size": 12,
                        "font-weight": 700,
                        fill: "#0f172a"
                    });
                    t.textContent = ch;
                    svg.appendChild(t);
                }
            }
        }
        return svg;
    }

    function buildKillerPreviewSvg(entry, dateStr) {
        var S = 30;
        var d = 2.6;
        var total = 9 * S;
        var pad = 2;
        var maskId = "daily-k-mask-" + dateStr;
        var svg = svgEl("svg", {
            viewBox: "0 0 " + (total + pad * 2) + " " + (total + pad * 2),
            role: "img",
            "aria-label": "Killer Sudoku preview grid with cages"
        });
        svg.appendChild(svgEl("rect", {
            x: pad, y: pad, width: total, height: total, fill: "#ffffff"
        }));

        for (var i = 1; i < 9; i++) {
            var pos = pad + i * S;
            var isBox = i % 3 === 0;
            var stroke = isBox ? "#1e293b" : "#cbd5e1";
            var sw = isBox ? 1.8 : 0.7;
            svg.appendChild(svgEl("line", { x1: pos, y1: pad, x2: pos, y2: pad + total, stroke: stroke, "stroke-width": sw }));
            svg.appendChild(svgEl("line", { x1: pad, y1: pos, x2: pad + total, y2: pos, stroke: stroke, "stroke-width": sw }));
        }

        var defs = svgEl("defs");
        var mask = svgEl("mask", { id: maskId });
        mask.appendChild(svgEl("rect", { x: 0, y: 0, width: total + pad * 2, height: total + pad * 2, fill: "#ffffff" }));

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
            for (var k = 0; k < cells.length; k++) {
                var rr = cells[k][0];
                var cc = cells[k][1];
                var x0 = pad + cc * S;
                var x1 = pad + (cc + 1) * S;
                var y0 = pad + rr * S;
                var y1 = pad + (rr + 1) * S;
                var has = function (tr, tc) { return Boolean(cellSet[tr + "," + tc]); };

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
                stroke: "#475569",
                "stroke-width": 1.15,
                "stroke-dasharray": "3.2,2.2"
            }));

            var head = cells[0];
            var sumStr = String(sum);
            var holeW = sumStr.length >= 2 ? 12 : 8;
            mask.appendChild(svgEl("rect", {
                x: pad + head[1] * S + 1,
                y: pad + head[0] * S + 1,
                width: holeW,
                height: 10,
                fill: "#000000"
            }));

            var label = svgEl("text", {
                x: pad + head[1] * S + 2.5,
                y: pad + head[0] * S + 9.2,
                "font-family": "Inter, sans-serif",
                "font-size": 8.5,
                "font-weight": 700,
                fill: "#3730a3"
            });
            label.textContent = sumStr;
            labelsGroup.appendChild(label);
        }

        defs.appendChild(mask);
        svg.appendChild(defs);
        svg.appendChild(linesGroup);
        svg.appendChild(labelsGroup);
        svg.appendChild(svgEl("rect", {
            x: pad, y: pad, width: total, height: total, fill: "none", stroke: "#1e293b", "stroke-width": 2.4
        }));
        return svg;
    }

    function parseClueNums(raw) {
        var tokens = String(raw || "").trim().split(/\s+/).filter(Boolean);
        return tokens.length ? tokens : ["0"];
    }

    function buildNonogramPreviewSvg(entry) {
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

        var cell = 13;
        var clueStepX = 9.5;
        var clueStepY = 9.5;
        var marginL = Math.max(24, Math.ceil(maxRowClues * clueStepX + 8));
        var marginT = Math.max(24, Math.ceil(maxColClues * clueStepY + 8));
        var w = marginL + cols * cell + 3;
        var h = marginT + rows * cell + 3;

        var svg = svgEl("svg", {
            viewBox: "0 0 " + w + " " + h,
            role: "img",
            "aria-label": rows + " by " + cols + " Nonogram preview with clues"
        });

        svg.appendChild(svgEl("rect", {
            x: marginL, y: marginT, width: cols * cell, height: rows * cell, fill: "#ffffff"
        }));

        for (var r = 0; r < rows; r++) {
            var rClues = parsedRows[r] || ["0"];
            for (var ri = 0; ri < rClues.length; ri++) {
                var tx = marginL - 4 - (rClues.length - 1 - ri) * clueStepX;
                var ty = marginT + r * cell + cell / 2 + 2.8;
                var rt = svgEl("text", {
                    x: tx,
                    y: ty,
                    "text-anchor": "end",
                    "font-family": "Inter, sans-serif",
                    "font-size": 7.8,
                    "font-weight": 700,
                    fill: "#334155"
                });
                rt.textContent = rClues[ri];
                svg.appendChild(rt);
            }
        }

        for (var c = 0; c < cols; c++) {
            var cClues = parsedCols[c] || ["0"];
            for (var ci = 0; ci < cClues.length; ci++) {
                var cx = marginL + c * cell + cell / 2;
                var cy = marginT - 3.5 - (cClues.length - 1 - ci) * clueStepY;
                var ct = svgEl("text", {
                    x: cx,
                    y: cy,
                    "text-anchor": "middle",
                    "font-family": "Inter, sans-serif",
                    "font-size": 7.8,
                    "font-weight": 700,
                    fill: "#334155"
                });
                ct.textContent = cClues[ci];
                svg.appendChild(ct);
            }
        }

        for (var gr = 1; gr < rows; gr++) {
            var y = marginT + gr * cell;
            var majorR = gr % 5 === 0;
            svg.appendChild(svgEl("line", {
                x1: marginL, y1: y, x2: marginL + cols * cell, y2: y,
                stroke: majorR ? "#1e293b" : "#cbd5e1",
                "stroke-width": majorR ? 1.4 : 0.7
            }));
        }
        for (var gc = 1; gc < cols; gc++) {
            var x = marginL + gc * cell;
            var majorC = gc % 5 === 0;
            svg.appendChild(svgEl("line", {
                x1: x, y1: marginT, x2: x, y2: marginT + rows * cell,
                stroke: majorC ? "#1e293b" : "#cbd5e1",
                "stroke-width": majorC ? 1.4 : 0.7
            }));
        }
        svg.appendChild(svgEl("rect", {
            x: marginL, y: marginT, width: cols * cell, height: rows * cell,
            fill: "none", stroke: "#1e293b", "stroke-width": 1.8
        }));
        return svg;
    }

    function createCheckSvg() {
        var svg = svgEl("svg", {
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 3,
            "aria-hidden": "true"
        });
        svg.appendChild(svgEl("path", {
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
            d: "M5 13l4 4L19 7"
        }));
        return svg;
    }

    function showStatus(msg, isInfo) {
        if (!statusEl) return;
        statusEl.textContent = msg;
        statusEl.classList.toggle("is-info", Boolean(isInfo));
        statusEl.classList.remove("hidden");
    }

    function hideStatus() {
        if (!statusEl) return;
        statusEl.textContent = "";
        statusEl.classList.add("hidden");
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

    var todayStr = getTodayStr();
    var defaultSelectedDate = todayStr;
    if (defaultSelectedDate < FIRST_DATE) {
        defaultSelectedDate = null;
    } else if (defaultSelectedDate > LAST_DATE) {
        defaultSelectedDate = LAST_DATE;
    }

    var state = {
        todayStr: todayStr,
        selectedDate: defaultSelectedDate,
        viewMonth: defaultSelectedDate ? defaultSelectedDate.slice(0, 7) : FIRST_MONTH
    };

    function renderHeaderAndStreak() {
        if (todayLabelEl && isValidDateStr(state.todayStr)) {
            todayLabelEl.textContent = formatFullDate(state.todayStr) + ".";
        }
        var progressMap = readProgressMap();
        var todayDone = countDoneForDay(progressMap, state.todayStr) > 0;
        var streak = computeStreak(progressMap, state.todayStr);
        if (streakTextEl) {
            if (todayDone) {
                streakTextEl.textContent = streak + "-day streak";
            } else if (streak >= 1) {
                streakTextEl.textContent = streak + "-day streak. Play today to keep it.";
            } else {
                streakTextEl.textContent = "Finish one puzzle a day to start a streak.";
            }
        }
        if (streakLineEl) {
            streakLineEl.classList.toggle("is-active", streak > 0);
        }
    }

    function renderCalendar() {
        var progressMap = readProgressMap();
        monthLabelEl.textContent = formatMonthYear(state.viewMonth);
        prevMonthBtn.disabled = state.viewMonth <= FIRST_MONTH;
        nextMonthBtn.disabled = state.viewMonth >= LAST_MONTH;

        var parts = state.viewMonth.split("-");
        var y = parseInt(parts[0], 10);
        var m = parseInt(parts[1], 10);
        var firstWeekdaySun = new Date(y, m - 1, 1).getDay();
        var leadingBlanks = (firstWeekdaySun + 6) % 7; // Monday = 0
        var daysInMonth = new Date(y, m, 0).getDate();

        calGridEl.textContent = "";

        for (var b = 0; b < leadingBlanks; b++) {
            var spacer = document.createElement("div");
            spacer.className = "daily-cal-spacer";
            spacer.setAttribute("aria-hidden", "true");
            calGridEl.appendChild(spacer);
        }

        for (var d = 1; d <= daysInMonth; d++) {
            var dateStr = y + "-" + pad2(m) + "-" + pad2(d);
            var isOutOfRange = dateStr < FIRST_DATE || dateStr > LAST_DATE;
            var isFuture = dateStr > state.todayStr;
            var isDisabled = isOutOfRange || isFuture;
            var isToday = dateStr === state.todayStr;
            var isSelected = dateStr === state.selectedDate;
            var doneCount = countDoneForDay(progressMap, dateStr);

            var btn = document.createElement("button");
            btn.type = "button";
            btn.className = "daily-cal-day";
            if (isToday) btn.classList.add("is-today");
            if (isSelected) btn.classList.add("is-selected");
            btn.disabled = isDisabled;
            btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
            btn.setAttribute("aria-label", formatMonthDay(dateStr) + ", " + doneCount + " of 3 done");

            var numSpan = document.createElement("span");
            numSpan.className = "daily-cal-num";
            numSpan.textContent = String(d);
            btn.appendChild(numSpan);

            var dots = document.createElement("span");
            dots.className = "daily-cal-dots";
            dots.setAttribute("aria-hidden", "true");
            for (var k = 0; k < doneCount; k++) {
                var dot = document.createElement("span");
                dot.className = "daily-cal-dot";
                dots.appendChild(dot);
            }
            btn.appendChild(dots);

            (function (chosenDate) {
                btn.addEventListener("click", function () {
                    if (chosenDate === state.selectedDate) return;
                    state.selectedDate = chosenDate;
                    renderCalendar();
                    renderSelectedDayCards();
                });
            })(dateStr);

            calGridEl.appendChild(btn);
        }
    }

    function renderFallbackCards() {
        cardsEl.textContent = "";
        for (var i = 0; i < PUZZLE_TYPES.length; i++) {
            var p = PUZZLE_TYPES[i];
            var link = document.createElement("a");
            link.href = p.route;
            link.className = "daily-fallback-link";
            link.appendChild(document.createTextNode(p.name + " "));
            var span = document.createElement("span");
            span.textContent = "Open solver \u2192";
            link.appendChild(span);
            cardsEl.appendChild(link);
        }
    }

    function renderSelectedDayCards() {
        if (!state.selectedDate) {
            if (selectedHeadingEl) {
                selectedHeadingEl.textContent = "Daily puzzles";
            }
            if (todayBadgeEl) {
                todayBadgeEl.classList.add("hidden");
            }
            showStatus("Daily puzzles start on December 27, 2026.", true);
            renderFallbackCards();
            return;
        }

        var dateStr = state.selectedDate;
        if (selectedHeadingEl) {
            selectedHeadingEl.textContent = formatFullDate(dateStr);
        }
        if (todayBadgeEl) {
            todayBadgeEl.classList.toggle("hidden", dateStr !== state.todayStr);
        }

        hideStatus();
        var seq = ++loadSeq;
        var ym = dateStr.slice(0, 7);

        fetchMonth(ym).then(function (data) {
            if (seq !== loadSeq) return;
            var dayData = data[dateStr];
            if (!dayData || typeof dayData !== "object") {
                showStatus("Couldn't load the daily puzzle. Please try again.", false);
                renderFallbackCards();
                return;
            }

            var progressMap = readProgressMap();
            cardsEl.textContent = "";

            for (var i = 0; i < PUZZLE_TYPES.length; i++) {
                var p = PUZZLE_TYPES[i];
                var entry = dayData[p.mode];
                var done = isModeDone(progressMap, dateStr, p.mode);

                var card = document.createElement("article");
                card.className = "daily-card" + (done ? " is-done" : "");

                var top = document.createElement("div");
                top.className = "daily-card-top";

                var headingWrap = document.createElement("div");
                var title = document.createElement("h3");
                title.className = "daily-card-title";
                title.textContent = p.name;
                headingWrap.appendChild(title);

                var meta = document.createElement("p");
                meta.className = "daily-card-meta";
                if (p.mode === "classic") {
                    meta.textContent = (entry && entry.level) ? String(entry.level) : "9\u00d79";
                } else if (p.mode === "killer") {
                    var cageCount = (entry && Array.isArray(entry.c)) ? entry.c.length : 0;
                    meta.textContent = cageCount + (cageCount === 1 ? " cage" : " cages");
                } else {
                    var rLen = (entry && Array.isArray(entry.r)) ? entry.r.length : 0;
                    var cLen = (entry && Array.isArray(entry.c)) ? entry.c.length : 0;
                    meta.textContent = rLen + "\u00d7" + cLen;
                }
                headingWrap.appendChild(meta);
                top.appendChild(headingWrap);

                if (done) {
                    var badge = document.createElement("span");
                    badge.className = "daily-done-badge";
                    badge.appendChild(createCheckSvg());
                    badge.appendChild(document.createTextNode("Done"));
                    top.appendChild(badge);
                }
                card.appendChild(top);

                var preview = document.createElement("div");
                preview.className = "daily-preview";
                if (entry) {
                    if (p.mode === "classic") {
                        preview.appendChild(buildClassicPreviewSvg(entry));
                    } else if (p.mode === "killer") {
                        preview.appendChild(buildKillerPreviewSvg(entry, dateStr));
                    } else {
                        preview.appendChild(buildNonogramPreviewSvg(entry));
                    }
                }
                card.appendChild(preview);

                var playLink = document.createElement("a");
                playLink.href = p.route + "#daily=" + dateStr;
                playLink.className = "daily-play-btn";
                playLink.textContent = done ? "Open" : "Play";
                card.appendChild(playLink);

                cardsEl.appendChild(card);
            }
        }).catch(function () {
            if (seq !== loadSeq) return;
            showStatus("Couldn't load the daily puzzle. Please try again.", false);
            renderFallbackCards();
        });
    }

    prevMonthBtn.addEventListener("click", function () {
        if (state.viewMonth <= FIRST_MONTH) return;
        state.viewMonth = shiftMonth(state.viewMonth, -1);
        renderCalendar();
    });

    nextMonthBtn.addEventListener("click", function () {
        if (state.viewMonth >= LAST_MONTH) return;
        state.viewMonth = shiftMonth(state.viewMonth, 1);
        renderCalendar();
    });

    renderHeaderAndStreak();
    renderCalendar();
    renderSelectedDayCards();
})();
