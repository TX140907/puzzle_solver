(function () {
    "use strict";

    var ALL_DIGITS_MASK = 511; // bits 0..8 represent digits 1..9
    var DEFAULT_CELLS = 3;
    var DEFAULT_SUM = 15;

    var sizeGroup = document.getElementById("calc-size-group");
    var sumInput = document.getElementById("calc-sum");
    var sumRangeEl = document.getElementById("calc-sum-range");
    var sumDecBtn = document.getElementById("calc-sum-dec");
    var sumIncBtn = document.getElementById("calc-sum-inc");
    var digitsGroup = document.getElementById("calc-digits-group");
    var resetDigitsBtn = document.getElementById("calc-reset-digits");
    var summaryEl = document.getElementById("calc-summary");
    var chipsEl = document.getElementById("calc-chips");
    var insightsEl = document.getElementById("calc-insights");
    var commonEl = document.getElementById("calc-common");
    var neverEl = document.getElementById("calc-never");
    var printBtn = document.getElementById("btn-print-sheet");

    if (printBtn) {
        printBtn.addEventListener("click", function () {
            window.print();
        });
    }

    if (!sizeGroup || !sumInput || !digitsGroup || !summaryEl || !chipsEl || !insightsEl || !commonEl || !neverEl) {
        return;
    }

    var sizeButtons = Array.prototype.slice.call(sizeGroup.querySelectorAll("[data-size]"));
    var digitButtons = Array.prototype.slice.call(digitsGroup.querySelectorAll("[data-digit]"));

    function minSumForSize(n) {
        return (n * (n + 1)) / 2;
    }

    function maxSumForSize(n) {
        return (n * (19 - n)) / 2;
    }

    function clamp(value, lo, hi) {
        if (value < lo) return lo;
        if (value > hi) return hi;
        return value;
    }

    function maskToDigits(mask) {
        var digits = [];
        for (var d = 1; d <= 9; d++) {
            if (mask & (1 << (d - 1))) {
                digits.push(d);
            }
        }
        return digits;
    }

    function maskToCompactString(mask) {
        return maskToDigits(mask).join("");
    }

    function maskToSpacedString(mask) {
        return maskToDigits(mask).join(" ");
    }

    function parseDigitMask(raw) {
        if (!raw) return 0;
        var mask = 0;
        for (var i = 0; i < raw.length; i++) {
            var code = raw.charCodeAt(i);
            if (code >= 49 && code <= 57) {
                mask |= 1 << (code - 49);
            }
        }
        return mask;
    }

    // Precompute all 9-bit non-empty subsets once (511 masks total)
    var combosByKey = {};
    for (var mask = 1; mask <= ALL_DIGITS_MASK; mask++) {
        var digits = maskToDigits(mask);
        var count = digits.length;
        if (count < 2) continue;
        var total = 0;
        for (var j = 0; j < count; j++) {
            total += digits[j];
        }
        var key = count + ":" + total;
        if (!combosByKey[key]) {
            combosByKey[key] = [];
        }
        combosByKey[key].push({
            mask: mask,
            digits: digits,
            text: digits.join(" ")
        });
    }

    // Sort each bucket lexicographically by digits
    var bucketKeys = Object.keys(combosByKey);
    for (var k = 0; k < bucketKeys.length; k++) {
        combosByKey[bucketKeys[k]].sort(function (a, b) {
            for (var i = 0; i < a.digits.length; i++) {
                if (a.digits[i] !== b.digits[i]) {
                    return a.digits[i] - b.digits[i];
                }
            }
            return 0;
        });
    }

    var state = {
        cells: DEFAULT_CELLS,
        sum: DEFAULT_SUM,
        sumValid: true,
        sumMessage: "",
        withMask: 0,
        withoutMask: 0
    };

    function readStateFromUrl() {
        var params;
        try {
            params = new URLSearchParams(window.location.search);
        } catch (_err) {
            return;
        }

        var rawCells = params.get("cells");
        if (rawCells && /^[2-9]$/.test(rawCells.trim())) {
            state.cells = parseInt(rawCells.trim(), 10);
        }

        var lo = minSumForSize(state.cells);
        var hi = maxSumForSize(state.cells);
        var rawSum = params.get("sum");
        if (rawSum && /^\d+$/.test(rawSum.trim())) {
            var parsedSum = parseInt(rawSum.trim(), 10);
            if (parsedSum >= lo && parsedSum <= hi) {
                state.sum = parsedSum;
            } else {
                state.sum = clamp(DEFAULT_SUM, lo, hi);
            }
        } else {
            state.sum = clamp(DEFAULT_SUM, lo, hi);
        }

        var withMask = parseDigitMask(params.get("with"));
        var withoutMask = parseDigitMask(params.get("without")) & ~withMask;
        state.withMask = withMask;
        state.withoutMask = withoutMask;
    }

    function writeStateToUrl() {
        if (!state.sumValid) return;
        try {
            var params = new URLSearchParams();
            params.set("cells", String(state.cells));
            params.set("sum", String(state.sum));
            if (state.withMask) {
                params.set("with", maskToCompactString(state.withMask));
            }
            if (state.withoutMask) {
                params.set("without", maskToCompactString(state.withoutMask));
            }
            var nextUrl = window.location.pathname + "?" + params.toString() + window.location.hash;
            window.history.replaceState(null, "", nextUrl);
        } catch (_err) {
            // Ignore history restrictions (e.g. sandboxed contexts)
        }
    }

    function syncSizeButtons() {
        for (var i = 0; i < sizeButtons.length; i++) {
            var btn = sizeButtons[i];
            var size = parseInt(btn.getAttribute("data-size"), 10);
            var active = size === state.cells;
            btn.setAttribute("aria-checked", active ? "true" : "false");
            btn.tabIndex = active ? 0 : -1;
        }
    }

    function syncSumMeta() {
        var lo = minSumForSize(state.cells);
        var hi = maxSumForSize(state.cells);
        if (sumRangeEl) {
            sumRangeEl.textContent = "Possible sums: " + lo + "-" + hi;
        }
        sumInput.min = String(lo);
        sumInput.max = String(hi);
        sumInput.setAttribute("aria-invalid", state.sumValid ? "false" : "true");
        if (sumDecBtn) {
            sumDecBtn.disabled = state.sumValid && state.sum <= lo;
        }
        if (sumIncBtn) {
            sumIncBtn.disabled = state.sumValid && state.sum >= hi;
        }
    }

    function syncDigitButtons() {
        for (var i = 0; i < digitButtons.length; i++) {
            var btn = digitButtons[i];
            var digit = parseInt(btn.getAttribute("data-digit"), 10);
            var bit = 1 << (digit - 1);
            var markEl = btn.querySelector(".digit-mark");

            if (state.withMask & bit) {
                btn.setAttribute("data-state", "include");
                btn.setAttribute("aria-label", "Digit " + digit + ": must include");
                if (markEl) markEl.textContent = "\u2713";
            } else if (state.withoutMask & bit) {
                btn.setAttribute("data-state", "exclude");
                btn.setAttribute("aria-label", "Digit " + digit + ": ruled out");
                if (markEl) markEl.textContent = "\u00d7";
            } else {
                btn.setAttribute("data-state", "neutral");
                btn.setAttribute("aria-label", "Digit " + digit + ": neutral");
                if (markEl) markEl.textContent = "";
            }
        }
        if (resetDigitsBtn) {
            resetDigitsBtn.disabled = state.withMask === 0 && state.withoutMask === 0;
        }
    }

    function renderResults() {
        syncSumMeta();

        if (!state.sumValid) {
            summaryEl.textContent = state.sumMessage;
            summaryEl.classList.add("is-error");
            chipsEl.textContent = "";
            chipsEl.hidden = true;
            insightsEl.hidden = true;
            return;
        }

        summaryEl.classList.remove("is-error");

        var bucket = combosByKey[state.cells + ":" + state.sum] || [];
        var matches = [];
        var commonMask = ALL_DIGITS_MASK;
        var unionMask = 0;

        for (var i = 0; i < bucket.length; i++) {
            var item = bucket[i];
            if ((item.mask & state.withMask) !== state.withMask) continue;
            if ((item.mask & state.withoutMask) !== 0) continue;
            matches.push(item);
            commonMask &= item.mask;
            unionMask |= item.mask;
        }

        if (matches.length === 0) {
            summaryEl.textContent = "No combination fits. Check the sum or reset a digit.";
            chipsEl.textContent = "";
            chipsEl.hidden = true;
            insightsEl.hidden = true;
            return;
        }

        summaryEl.textContent = matches.length === 1 ? "1 combination" : matches.length + " combinations";

        var frag = document.createDocumentFragment();
        for (var j = 0; j < matches.length; j++) {
            var chip = document.createElement("span");
            chip.className = "combo-chip";
            chip.textContent = matches[j].text;
            frag.appendChild(chip);
        }
        chipsEl.textContent = "";
        chipsEl.appendChild(frag);
        chipsEl.hidden = false;

        var neverMask = ALL_DIGITS_MASK & ~unionMask;
        commonEl.textContent = commonMask ? maskToSpacedString(commonMask) : "none";
        neverEl.textContent = neverMask ? maskToSpacedString(neverMask) : "none";
        insightsEl.hidden = false;
    }

    function setSize(newSize, shouldFocus) {
        var lo = minSumForSize(newSize);
        var hi = maxSumForSize(newSize);
        state.cells = newSize;
        state.sum = clamp(state.sum, lo, hi);
        state.sumValid = true;
        state.sumMessage = "";
        sumInput.value = String(state.sum);

        syncSizeButtons();
        if (shouldFocus) {
            for (var i = 0; i < sizeButtons.length; i++) {
                if (parseInt(sizeButtons[i].getAttribute("data-size"), 10) === newSize) {
                    sizeButtons[i].focus();
                    break;
                }
            }
        }
        renderResults();
        writeStateToUrl();
    }

    function handleSumInput() {
        var lo = minSumForSize(state.cells);
        var hi = maxSumForSize(state.cells);
        var raw = sumInput.value.trim();

        if (raw === "") {
            state.sumValid = false;
            state.sumMessage = "Enter a sum from " + lo + " to " + hi + ".";
            renderResults();
            return;
        }
        if (!/^\d+$/.test(raw)) {
            state.sumValid = false;
            state.sumMessage = "Enter a whole number from " + lo + " to " + hi + ".";
            renderResults();
            return;
        }

        var num = parseInt(raw, 10);
        if (num < lo || num > hi) {
            state.sumValid = false;
            state.sumMessage = "Sum " + num + " is out of range for a " + state.cells + "-cell cage. Enter " + lo + " to " + hi + ".";
            renderResults();
            return;
        }

        state.sum = num;
        state.sumValid = true;
        state.sumMessage = "";
        renderResults();
        writeStateToUrl();
    }

    function stepSum(delta) {
        var lo = minSumForSize(state.cells);
        var hi = maxSumForSize(state.cells);
        var nextVal;

        if (state.sumValid) {
            nextVal = clamp(state.sum + delta, lo, hi);
        } else {
            var raw = sumInput.value.trim();
            if (/^\d+$/.test(raw)) {
                var parsed = parseInt(raw, 10);
                if (parsed < lo) {
                    nextVal = lo;
                } else if (parsed > hi) {
                    nextVal = hi;
                } else {
                    nextVal = clamp(parsed + delta, lo, hi);
                }
            } else {
                nextVal = clamp(state.sum, lo, hi);
            }
        }

        state.sum = nextVal;
        state.sumValid = true;
        state.sumMessage = "";
        sumInput.value = String(nextVal);
        renderResults();
        writeStateToUrl();
    }

    function cycleDigit(digit) {
        var bit = 1 << (digit - 1);
        if (state.withMask & bit) {
            state.withMask &= ~bit;
            state.withoutMask |= bit;
        } else if (state.withoutMask & bit) {
            state.withoutMask &= ~bit;
        } else {
            state.withMask |= bit;
        }
        syncDigitButtons();
        renderResults();
        writeStateToUrl();
    }

    sizeGroup.addEventListener("click", function (event) {
        var btn = event.target.closest("[data-size]");
        if (!btn) return;
        var size = parseInt(btn.getAttribute("data-size"), 10);
        if (size >= 2 && size <= 9) {
            setSize(size, false);
        }
    });

    sizeGroup.addEventListener("keydown", function (event) {
        var key = event.key;
        var targetSize = null;
        if (key === "ArrowRight" || key === "ArrowDown") {
            targetSize = state.cells >= 9 ? 2 : state.cells + 1;
        } else if (key === "ArrowLeft" || key === "ArrowUp") {
            targetSize = state.cells <= 2 ? 9 : state.cells - 1;
        } else if (key === "Home") {
            targetSize = 2;
        } else if (key === "End") {
            targetSize = 9;
        }
        if (targetSize !== null) {
            event.preventDefault();
            setSize(targetSize, true);
        }
    });

    sumInput.addEventListener("input", handleSumInput);

    if (sumDecBtn) {
        sumDecBtn.addEventListener("click", function () {
            stepSum(-1);
        });
    }
    if (sumIncBtn) {
        sumIncBtn.addEventListener("click", function () {
            stepSum(1);
        });
    }

    digitsGroup.addEventListener("click", function (event) {
        var btn = event.target.closest("[data-digit]");
        if (!btn) return;
        var digit = parseInt(btn.getAttribute("data-digit"), 10);
        if (digit >= 1 && digit <= 9) {
            cycleDigit(digit);
        }
    });

    if (resetDigitsBtn) {
        resetDigitsBtn.addEventListener("click", function () {
            state.withMask = 0;
            state.withoutMask = 0;
            syncDigitButtons();
            renderResults();
            writeStateToUrl();
        });
    }

    // Initialize from URL and render
    readStateFromUrl();
    sumInput.value = String(state.sum);
    syncSizeButtons();
    syncDigitButtons();
    renderResults();
})();
