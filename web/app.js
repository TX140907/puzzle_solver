// ======================== TRẠNG THÁI ỨNG DỤNG ========================
window.__APP_VERSION = '20261231f';
const state = {
    gameMode: 'killer',     // 'killer' | 'classic' | 'nonogram'
    givenGrid: createEmptyGrid(),
    solutionGrid: null,
    cages: [],              // [{ id, sum: number|null, cells: [[r, c], ...] }]
    nextCageId: 1,
    selectedCell: null,     // { r, c } | null
    selectedCageId: null,   // number | null
    isDrawingMode: false,
    drawingCells: [],       // [[r, c], ...]
    drawingSum: null,       // number | null
    expandingCageId: null,  // number | null
    cagesSnapshot: null,
    isSolvedView: false,
    hideSolvedCells: false,
    isPlayMode: false,
    playerGrid: createEmptyGrid(),
    notesGrid: createEmptyNotesGrid(),
    isNoteMode: false,
    wrongCell: null,        // { r, c } | null
    activeHint: null,       // { type, title, message, ... } | null
    playUndoStack: [],
    isLoading: false,
    uncertainCells: new Set(),  // "r,c" strings
    dailyKey: null,             // { date: 'YYYY-MM-DD', mode } | { pack: LEVEL, n: N, mode } | { gen: LEVEL, mode, k, done } | null
    playElapsedMs: 0,
    playHintsUsed: 0,
    lastWinNewBest: false,
    lastUploadedFile: null,
    suggestedMode: null,
    sudokuUndoStack: [],
    nonogram: {
        rows: 10,
        cols: 10,
        rowTexts: Array(10).fill(''),
        colTexts: Array(10).fill(''),
        uncertainRows: new Set(),
        uncertainCols: new Set(),
        serverInvalidRows: new Set(),
        serverInvalidCols: new Set(),
        revealedCells: new Set(), // "r,c" strings (legacy/hint highlights)
        selectedPlayCell: null,   // { r, c } | null
        lastPlayCell: null,       // { r, c } | null (tie-break for hints)
        isPlayMode: false,
        playerGrid: [],           // rows x cols of -1 (empty), 0 (cross X), 1 (filled ■)
        playTool: 'fill',         // 'fill' | 'cross'
        autoCross: true,          // Auto-fill × on remaining blanks once a line's clues are satisfied
        manualClueCross: new Set(), // "row:r:idx" | "col:c:idx" manually crossed clue tokens
        playUndoStack: [],
        hintState: null,          // { boardHash, targetLine: { axis, index }, level, hint }
        hideSolution: false,
        undoStack: [],
        solutionGrid: null,
        isSolved: false,
        dailyKey: null,           // same as state.dailyKey, with mode: 'nonogram'
        playElapsedMs: 0,
        playHintsUsed: 0,
        lastWinNewBest: false,
        solveMs: null,
        steps: null,
        statusText: 'Input Ready',
        statusKind: 'neutral',
        resultMessage: 'Enter clues for each row and column, then click Solve Puzzle.',
    },
};

const DRAFT_STORAGE_KEY = 'puzzle_solver_draft_v1';
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // Auto-clear saved puzzles after 24 hours of inactivity
const PLAY_TIP_STORAGE_KEY = 'puzzle_solver_play_tip_v1';
const CHECK_MISTAKES_STORAGE_KEY = 'puzzle_solver_check_mistakes_v1';
const AUTO_SWITCH_LABELS = {
    killer: { a: 'a Killer Sudoku', name: 'Killer Sudoku' },
    classic: { a: 'a Classic Sudoku', name: 'Classic Sudoku' },
    nonogram: { a: 'a Nonogram', name: 'Nonogram' },
};
const SAMPLE_PUZZLE_PATHS = {
    killer: '/sample-puzzles/killer.png',
    classic: '/sample-puzzles/classic.png',
    nonogram: '/sample-puzzles/nonogram.png',
};
let isFetchingSample = false;
let _completedInThisVisit = { killer: false, classic: false, nonogram: false };
let _solvedInThisVisit = { killer: false, classic: false, nonogram: false };
let _manualEntry = { killer: false, classic: false, nonogram: false };
let _playMoreOpen = { sudoku: false, nonogram: false };
let _isRestoredHomeDraft = false;
let _uploadProgressTimerId = null;
let _checkMistakes = true;
let _boardObserver = null;
let _backToBoardSawLeave = false;

// ======================== THAM CHIẾU DOM ========================
const appHeaderEl = document.getElementById('app-header');
const heroEl = document.getElementById('hero');
const uploadProgressEl = document.getElementById('upload-progress');
const uploadProgressTextEl = document.getElementById('upload-progress-text');
const sudokuBoardCardEl = document.getElementById('sudoku-board-card');
const nonogramBoardCardEl = document.getElementById('nonogram-board-card');
const sudokuBackLinkEl = document.getElementById('sudoku-back-link');
const nonogramBackLinkEl = document.getElementById('nonogram-back-link');
const sudokuToolsCardEl = document.getElementById('sudoku-tools-card');
const nonogramToolsCardEl = document.getElementById('nonogram-tools-card');
const boardFrameEl = document.getElementById('sudoku-board-frame');
const boardEl = document.getElementById('sudoku-board');
const cageSvgEl = document.getElementById('cage-svg');
const loadingOverlayEl = document.getElementById('board-loading');
const loadingLabelEl = document.getElementById('loading-label');
const statusBannerEl = document.getElementById('status-banner');
const statusIconEl = document.getElementById('status-icon');
const statusTextEl = document.getElementById('status-text');
const statusDetailEl = document.getElementById('status-detail');
const statusShareLinkWrapEl = document.getElementById('status-share-link-wrap');
const statusShareLinkInputEl = document.getElementById('status-share-link-input');
const bannerActionsEl = document.getElementById('banner-actions');
const btnBannerSolveEl = document.getElementById('btn-banner-solve');
const btnBannerPlayEl = document.getElementById('btn-banner-play');
const btnBannerHintEl = document.getElementById('btn-banner-hint');
const btnCloseBannerEl = document.getElementById('btn-close-banner');
const toastEl = document.getElementById('toast');
const toastCardEl = document.getElementById('toast-card');
const toastIconEl = document.getElementById('toast-icon');
const toastTitleEl = document.getElementById('toast-title');
const toastDetailEl = document.getElementById('toast-detail');
const btnCloseToastEl = document.getElementById('btn-close-toast');

const sudokuWorkspaceEl = document.getElementById('sudoku-workspace');
const nonogramWorkspaceEl = document.getElementById('nonogram-workspace');
const btnModeKillerEl = document.getElementById('btn-mode-killer');
const btnModeClassicEl = document.getElementById('btn-mode-classic');
const btnModeNonogramEl = document.getElementById('btn-mode-nonogram');
const cageSumSectionEl = document.getElementById('cage-sum-section');
const sudokuToolsHeadingEl = document.getElementById('sudoku-tools-heading');
const sudokuToolsTitleEl = document.getElementById('sudoku-tools-title');
const toolSubtitleEl = document.getElementById('tool-subtitle');
const uploadTitleEl = document.getElementById('upload-title');
const uploadSubtitleEl = document.getElementById('upload-subtitle');
const uploadErrorBannerEl = document.getElementById('upload-error-banner');
const uploadErrorTextEl = document.getElementById('upload-error-text');
const btnSwitchSuggestedModeEl = document.getElementById('btn-switch-suggested-mode');
const btnCloseUploadErrorEl = document.getElementById('btn-close-upload-error');

const cageSumInputEl = document.getElementById('cage-sum-input');
const btnAssignSumEl = document.getElementById('btn-assign-sum');
const cageSelectionBadgeEl = document.getElementById('cage-selection-badge');
const numpadGridEl = document.getElementById('numpad-grid');
const numpadDigitBtns = Array.from(document.querySelectorAll('.numpad-btn[data-digit]'));
const drawActionsPanelEl = document.getElementById('draw-actions-panel');
const drawActionsGridEl = document.getElementById('draw-actions-grid');
const actionsFooterEl = document.getElementById('actions-footer');
const keypadLabelRowEl = document.getElementById('keypad-label-row');
const keypadLabelEl = document.getElementById('keypad-label');
const sudokuInputToolsEl = document.getElementById('sudoku-input-tools');
const btnEraseDigitEl = document.getElementById('btn-erase-digit');
const btnNumpadEraseEl = document.getElementById('btn-numpad-erase');
const btnToggleNoteEl = document.getElementById('btn-toggle-note');
const noteModeBadgeEl = document.getElementById('note-mode-badge');

const btnDrawCageEl = document.getElementById('btn-draw-cage');
const btnConfirmDrawEl = document.getElementById('btn-confirm-draw');
const btnCancelDrawEl = document.getElementById('btn-cancel-draw');
const btnStopDrawEl = document.getElementById('btn-stop-draw');
const btnDeleteCageEl = document.getElementById('btn-delete-cage');
const classicHintPanelEl = document.getElementById('classic-hint-panel');
const classicHintCardEl = document.getElementById('classic-hint-card');
const classicHintIconEl = document.getElementById('classic-hint-icon');
const classicHintTitleEl = document.getElementById('classic-hint-title');
const classicHintLevelBadgeEl = document.getElementById('classic-hint-level-badge');
const classicHintStepperEl = document.getElementById('classic-hint-stepper');
const classicHintMsgEl = document.getElementById('classic-hint-msg');
const classicHintFormulaEl = document.getElementById('classic-hint-formula');
const classicHintLegendEl = document.getElementById('classic-hint-legend');
const btnDismissClassicHintEl = document.getElementById('btn-dismiss-classic-hint');
const btnClassicHintEl = document.getElementById('btn-classic-hint');
const btnClassicHintLabelEl = document.getElementById('btn-classic-hint-label');
const btnPlayPuzzleEl = document.getElementById('btn-play-puzzle');
const btnSudokuGuideEl = document.getElementById('btn-sudoku-guide');
const btnPlayMoreEl = document.getElementById('btn-play-more');
const btnShareSudokuEl = document.getElementById('btn-share-sudoku');
const btnShareSudokuSolvedEl = document.getElementById('btn-share-sudoku-solved');
const btnShareSudokuSolvedLabelEl = document.getElementById('btn-share-sudoku-solved-label');
const playQuickActionsEl = document.getElementById('play-quick-actions');
const btnUndoPlaySideEl = document.getElementById('btn-undo-play-side');
const btnResetPlaySideEl = document.getElementById('btn-reset-play-side');
const btnToggleSolutionEl = document.getElementById('btn-toggle-solution');
const btnPlayAgainSudokuEl = document.getElementById('btn-play-again-sudoku');
const btnSolveManualEl = document.getElementById('btn-solve-manual');
const btnNewPuzzleEl = document.getElementById('btn-new-puzzle');
const btnMoreDailySudokuEl = document.getElementById('btn-more-daily-sudoku');
const btnNextLevelSudokuEl = document.getElementById('btn-next-level-sudoku');
const btnNextLevelSudokuLabelEl = document.getElementById('btn-next-level-sudoku-label');
const linkAllLevelsSudokuEl = document.getElementById('link-all-levels-sudoku');
const btnOwnPuzzleSudokuEl = document.getElementById('btn-own-puzzle-sudoku');
const btnToggleMistakesEl = document.getElementById('btn-toggle-mistakes');
const btnBackToBoardEl = document.getElementById('btn-back-to-board');
const btnNewPuzzleTopEl = document.getElementById('btn-new-puzzle-top');
const btnExitPlayEl = document.getElementById('btn-exit-play');
const btnResetPlayEl = document.getElementById('btn-reset-play');
const btnUndoSudokuEl = document.getElementById('btn-undo-sudoku');
const btnClearBoardEl = document.getElementById('btn-clear-board');
const sudokuExportActionsEl = document.getElementById('sudoku-export-actions');
const btnDownloadSudokuPngEl = document.getElementById('btn-download-sudoku-png');
const btnCopySudokuTextEl = document.getElementById('btn-copy-sudoku-text');
const btnPrintSudokuEl = document.getElementById('btn-print-sudoku');
const printSheetEl = document.getElementById('print-sheet');

const solutionLegendEl = document.getElementById('solution-legend');
const legendSolvedEl = document.getElementById('legend-solved');
const legendSolvedTextEl = document.getElementById('legend-solved-text');
const legendWrongEl = document.getElementById('legend-wrong');
const legendNeedsCheckEl = document.getElementById('legend-needs-check');
const solveMetaBadgeEl = document.getElementById('solve-meta-badge');
const uploadInputEl = document.getElementById('upload-image');
const cameraInputEl = document.getElementById('camera-image');
const btnCameraCaptureEl = document.getElementById('btn-camera-capture');
const btnTrySampleEl = document.getElementById('btn-try-sample');
const heroDailyLinkEl = document.getElementById('hero-daily-link');
const heroMakerLinkEl = document.getElementById('hero-maker-link');
const sudokuDailyPillEl = document.getElementById('sudoku-daily-pill');
const sudokuPlayTimerEl = document.getElementById('sudoku-play-timer');
const sudokuPlayTimerTextEl = document.getElementById('sudoku-play-timer-text');
const nonogramDailyPillEl = document.getElementById('nonogram-daily-pill');
const nonogramPlayTimerEl = document.getElementById('nonogram-play-timer');
const nonogramPlayTimerTextEl = document.getElementById('nonogram-play-timer-text');
const dropzoneLabelEl = document.getElementById('dropzone-label');
const boardHintEl = document.getElementById('board-hint');

const nonogramBoardTitleEl = document.getElementById('nonogram-board-title');
const nonogramBoardHintEl = document.getElementById('nonogram-board-hint');
const nonogramBoardScrollEl = document.getElementById('nonogram-board-scroll');
const nonogramBoardGridEl = document.getElementById('nonogram-board-grid');
const nonogramPlayToolbarEl = document.getElementById('nonogram-play-toolbar');
const btnNonoToolFillEl = document.getElementById('btn-nono-tool-fill');
const btnNonoToolCrossEl = document.getElementById('btn-nono-tool-cross');
const btnNonoAutoCrossEl = document.getElementById('btn-nono-auto-cross');
const nonoAutoCrossDotEl = document.getElementById('nono-auto-cross-dot');
const btnNonoToolbarHintEl = document.getElementById('btn-nono-toolbar-hint');
const nonogramSizeBarEl = document.getElementById('nonogram-size-bar');
const nonogramToolsTitleEl = document.getElementById('nonogram-tools-title');
const nonogramToolsSubtitleEl = document.getElementById('nonogram-tools-subtitle');
const nonogramLoadingEl = document.getElementById('nonogram-loading');
const nonogramLoadingLabelEl = document.getElementById('nonogram-loading-label');
const nonogramRowsInputEl = document.getElementById('nonogram-rows-input');
const nonogramColsInputEl = document.getElementById('nonogram-cols-input');
const btnNonogramResizeEl = document.getElementById('btn-nonogram-resize');
const btnNonogramSolveEl = document.getElementById('btn-nonogram-solve');
const btnNonogramNewEl = document.getElementById('btn-nonogram-new');
const btnMoreDailyNonogramEl = document.getElementById('btn-more-daily-nonogram');
const btnNextLevelNonogramEl = document.getElementById('btn-next-level-nonogram');
const btnNextLevelNonogramLabelEl = document.getElementById('btn-next-level-nonogram-label');
const linkAllLevelsNonogramEl = document.getElementById('link-all-levels-nonogram');
const btnNewGeneratedSudokuEl = document.getElementById('btn-new-generated-sudoku');
const btnNewGeneratedNonogramEl = document.getElementById('btn-new-generated-nonogram');
const btnManualEntryEl = document.getElementById('btn-manual-entry');
const newPuzzleRowEl = document.getElementById('new-puzzle-row');
const newPuzzleRowTitleEl = document.getElementById('new-puzzle-row-title');
const newPuzzleRowLinksEl = document.getElementById('new-puzzle-row-links');
const genWaitDialogEl = document.getElementById('gen-wait-dialog');
const genWaitTitleEl = document.getElementById('gen-wait-title');
const genWaitTextEl = document.getElementById('gen-wait-text');
const btnGenCancelEl = document.getElementById('btn-gen-cancel');
const genConfirmDialogEl = document.getElementById('gen-confirm-dialog');
const btnGenConfirmEl = document.getElementById('btn-gen-confirm');
const btnGenKeepEl = document.getElementById('btn-gen-keep');
const btnOwnPuzzleNonogramEl = document.getElementById('btn-own-puzzle-nonogram');
const btnNonogramNewTopEl = document.getElementById('btn-nonogram-new-top');
const btnNonogramExitPlayEl = document.getElementById('btn-nonogram-exit-play');
const btnNonogramResetPlayEl = document.getElementById('btn-nonogram-reset-play');
const btnNonogramUndoEl = document.getElementById('btn-nonogram-undo');
const btnNonogramClearEl = document.getElementById('btn-nonogram-clear');
const nonogramHintPanelEl = document.getElementById('nonogram-hint-panel');
const nonogramHintCardEl = document.getElementById('nonogram-hint-card');
const nonogramHintIconEl = document.getElementById('nonogram-hint-icon');
const nonogramHintTitleEl = document.getElementById('nonogram-hint-title');
const nonogramHintLevelBadgeEl = document.getElementById('nonogram-hint-level-badge');
const nonogramHintStepperEl = document.getElementById('nonogram-hint-stepper');
const nonogramHintMsgEl = document.getElementById('nonogram-hint-msg');
const nonogramHintDetailEl = document.getElementById('nonogram-hint-detail');
const nonogramHintLegendEl = document.getElementById('nonogram-hint-legend');
const btnDismissNonogramHintEl = document.getElementById('btn-dismiss-nonogram-hint');
const btnNonogramHintEl = document.getElementById('btn-nonogram-hint');
const btnNonogramHintLabelEl = document.getElementById('btn-nonogram-hint-label');
const nonogramPlayQuickActionsEl = document.getElementById('nonogram-play-quick-actions');
const btnNonogramUndoSideEl = document.getElementById('btn-nonogram-undo-side');
const btnNonogramResetSideEl = document.getElementById('btn-nonogram-reset-side');
const nonogramActionsFooterEl = document.getElementById('nonogram-actions-footer');
const btnNonogramPlayEl = document.getElementById('btn-nonogram-play');
const btnNonogramGuideEl = document.getElementById('btn-nonogram-guide');
const btnNonogramPlayMoreEl = document.getElementById('btn-nonogram-play-more');
const btnShareNonogramEl = document.getElementById('btn-share-nonogram');
const btnShareNonogramSolvedEl = document.getElementById('btn-share-nonogram-solved');
const btnShareNonogramSolvedLabelEl = document.getElementById('btn-share-nonogram-solved-label');
const btnNonogramToggleSolutionEl = document.getElementById('btn-nonogram-toggle-solution');
const puzzleGuidesEl = document.getElementById('puzzle-guides');
const GUIDE_MODES = ['killer', 'classic', 'nonogram'];
const guidePanelPromises = {};
const nonogramExportActionsEl = document.getElementById('nonogram-export-actions');
const btnNonogramDownloadPngEl = document.getElementById('btn-nonogram-download-png');
const btnNonogramCopyTextEl = document.getElementById('btn-nonogram-copy-text');
const btnPrintNonogramEl = document.getElementById('btn-print-nonogram');
const nonogramStatusCardEl = document.getElementById('nonogram-status-card');
const nonogramStatusBadgeEl = document.getElementById('nonogram-status-badge');
const nonogramSumRowEl = document.getElementById('nonogram-sum-row');
const nonogramSumTextEl = document.getElementById('nonogram-sum-text');
const nonogramSumBadgeEl = document.getElementById('nonogram-sum-badge');
const nonogramResultMsgEl = document.getElementById('nonogram-result-msg');

let nonogramRowInputs = [];
let nonogramColInputs = [];
let nonogramRowClueEls = [];
let nonogramColClueEls = [];
let nonogramPlayCells = [];

const cellElements = Array.from({ length: 9 }, () => Array(9).fill(null));

// ======================== TIỆN ÍCH DỮ LIỆU ========================
function createEmptyGrid() {
    return Array.from({ length: 9 }, () => Array(9).fill(0));
}

function createEmptyNotesGrid() {
    return Array.from({ length: 9 }, () => Array.from({ length: 9 }, () => new Set()));
}

function serializeNotesGrid(notesGrid) {
    return notesGrid.map(row => row.map(s => Array.from(s).sort((a, b) => a - b)));
}

function deserializeNotesGrid(raw) {
    if (!Array.isArray(raw) || raw.length !== 9) return createEmptyNotesGrid();
    return raw.map(row => {
        if (!Array.isArray(row) || row.length !== 9) return Array.from({ length: 9 }, () => new Set());
        return row.map(arr => new Set(Array.isArray(arr) ? arr.map(Number).filter(n => n >= 1 && n <= 9) : []));
    });
}

function cloneCages(cages) {
    return cages.map(c => ({
        id: c.id,
        sum: c.sum,
        cells: c.cells.map(([r, col]) => [r, col]),
    }));
}

function findCageByCell(r, c, cagesList = state.cages) {
    return cagesList.find(cage => cage.cells.some(([cr, cc]) => cr === r && cc === c)) || null;
}

function findCageById(id, cagesList = state.cages) {
    return cagesList.find(cage => cage.id === id) || null;
}

function getCageHead(cells) {
    if (!cells || cells.length === 0) return null;
    return cells.slice().sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]))[0];
}

function getCageSumRange(cellCount) {
    if (!cellCount || cellCount < 1 || cellCount > 9) return null;
    return {
        min: (cellCount * (cellCount + 1)) / 2,
        max: (cellCount * (19 - cellCount)) / 2,
    };
}

function isCageSumUnreasonable(cage) {
    if (!cage || !cage.cells || cage.cells.length === 0) return false;
    const n = cage.cells.length;
    const head = getCageHead(cage.cells);
    const headKey = head ? `${head[0]},${head[1]}` : '';
    const hasSum = cage.sum !== null && cage.sum !== undefined && cage.sum > 0;
    if (!hasSum) {
        return (!cage.isDrawing && state.uncertainCells.has(headKey)) || n > 9;
    }
    const range = getCageSumRange(n);
    const s = Number(cage.sum);
    if (!range || !Number.isInteger(s) || s < 1 || s > 45 || s < range.min || s > range.max) {
        return true;
    }
    const filled = [];
    const seen = new Set();
    let filledSum = 0;
    for (const [r, c] of cage.cells) {
        const v = state.givenGrid[r][c] || (state.isPlayMode ? state.playerGrid[r][c] : 0);
        if (v > 0) {
            if (seen.has(v)) return true;
            seen.add(v);
            filled.push(v);
            filledSum += v;
        }
    }
    if (filledSum > s || (filled.length === n && filledSum !== s)) {
        return true;
    }
    const rem = n - filled.length;
    if (rem > 0 && filled.length > 0) {
        const avail = [];
        for (let d = 1; d <= 9; d++) {
            if (!seen.has(d)) avail.push(d);
        }
        if (avail.length < rem) return true;
        let minRem = 0;
        let maxRem = 0;
        for (let i = 0; i < rem; i++) {
            minRem += avail[i];
            maxRem += avail[avail.length - 1 - i];
        }
        if (s < filledSum + minRem || s > filledSum + maxRem) {
            return true;
        }
    }
    return false;
}

const NOTICE_TONE_BY_TYPE = {
    info: 'indigo',
    success: 'emerald',
    warning: 'amber',
    error: 'rose',
};

let _toastTimerId = null;

function prefersReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function getStickyHeaderBottom() {
    if (!appHeaderEl) return 0;
    const headerStyle = window.getComputedStyle(appHeaderEl);
    if (headerStyle.position === 'sticky' || headerStyle.position === 'fixed') {
        return Math.max(0, appHeaderEl.getBoundingClientRect().bottom);
    }
    return 0;
}

function createNoticeIconSvg(kind) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const addPath = (d) => {
        const p = document.createElementNS(svgNS, 'path');
        p.setAttribute('d', d);
        svg.appendChild(p);
    };
    const addCircle = (cx, cy, r) => {
        const c = document.createElementNS(svgNS, 'circle');
        c.setAttribute('cx', cx);
        c.setAttribute('cy', cy);
        c.setAttribute('r', r);
        svg.appendChild(c);
    };

    if (kind === 'success') {
        addPath('M5 13l4 4L19 7');
    } else if (kind === 'warning') {
        addPath('M12 9v4m0 4h.01');
        addPath('M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z');
    } else if (kind === 'error') {
        addCircle('12', '12', '9');
        addPath('M12 8v4m0 4h.01');
    } else if (kind === 'bulb') {
        addPath('M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z');
    } else {
        addCircle('12', '12', '9');
        addPath('M12 16v-4m0-4h.01');
    }
    return svg;
}

function setIconElement(el, kind) {
    if (!el) return;
    el.textContent = '';
    el.appendChild(createNoticeIconSvg(kind));
}

function isTouchPointer() {
    return Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
}

function pointerText(str) {
    if (str === undefined || str === null) return '';
    let out = String(str);
    if (!isTouchPointer()) return out;
    out = out.replace(/Left-click\/drag/gi, 'Tap or drag');
    out = out.replace(/right-click for \u00d7/gi, 'switch to Cross for \u00d7');
    out = out.replace(/\bClicking\b/g, 'Tapping');
    out = out.replace(/\bclicking\b/g, 'tapping');
    out = out.replace(/\bClicks\b/g, 'Taps');
    out = out.replace(/\bclicks\b/g, 'taps');
    out = out.replace(/\bClick\b/g, 'Tap');
    out = out.replace(/\bclick\b/g, 'tap');
    return out;
}

function hasSeenPlayTip(kind) {
    try {
        const raw = localStorage.getItem(PLAY_TIP_STORAGE_KEY);
        if (!raw) return false;
        const map = JSON.parse(raw);
        return Boolean(map && typeof map === 'object' && !Array.isArray(map) && map[kind] === 1);
    } catch (e) {
        return false;
    }
}

function markPlayTipSeen(kind) {
    try {
        let map = {};
        const raw = localStorage.getItem(PLAY_TIP_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                map = { ...parsed };
            }
        }
        map[kind] = 1;
        localStorage.setItem(PLAY_TIP_STORAGE_KEY, JSON.stringify(map));
    } catch (e) {
        // Ignore blocked storage
    }
}

function readCheckMistakesPref() {
    try {
        return localStorage.getItem(CHECK_MISTAKES_STORAGE_KEY) !== '0';
    } catch (e) {
        return true;
    }
}

function writeCheckMistakesPref(enabled) {
    try {
        localStorage.setItem(CHECK_MISTAKES_STORAGE_KEY, enabled ? '1' : '0');
    } catch (e) {
        // Ignore blocked storage
    }
}

function isSavedDraftInProgress(targetMode) {
    const saved = readDraftPayloadFromStorage();
    if (!saved) return false;
    if (targetMode === 'nonogram') {
        const ng = saved.nonogram;
        return Boolean(
            ng && ng.isPlayMode && !ng.isSolved &&
            Array.isArray(ng.playerGrid) &&
            ng.playerGrid.some(row => Array.isArray(row) && row.some(v => v === 0 || v === 1))
        );
    }
    const slot = targetMode === 'classic' ? saved.classic : saved.killer;
    if (!slot || !slot.isPlayMode || slot.isSolvedView) return false;
    const hasPlayerDigit = Array.isArray(slot.playerGrid) && slot.playerGrid.some(row => Array.isArray(row) && row.some(v => Number(v) > 0));
    const hasPlayerNote = Array.isArray(slot.notesGrid) && slot.notesGrid.some(row => Array.isArray(row) && row.some(cell => Array.isArray(cell) && cell.length > 0));
    return hasPlayerDigit || hasPlayerNote;
}

function canAutoSwitchMode(suggestedMode, currentMode, autoSwitchedFrom) {
    if (autoSwitchedFrom) return false;
    if (suggestedMode !== 'killer' && suggestedMode !== 'classic' && suggestedMode !== 'nonogram') return false;
    if (suggestedMode === currentMode) return false;
    if (isSavedDraftInProgress(suggestedMode)) return false;
    return true;
}

let _guideCloseCleanup = null;

function cancelPendingGuideClose() {
    if (_guideCloseCleanup) {
        _guideCloseCleanup();
        _guideCloseCleanup = null;
    }
}

function closeGuideAfterScroll() {
    cancelPendingGuideClose();
    if (!document.body.classList.contains('is-playing') || !document.body.classList.contains('is-guide-open')) {
        return;
    }
    let done = false;
    let idleTimer = null;
    let maxTimer = null;
    const finish = () => {
        if (done) return;
        done = true;
        cancelPendingGuideClose();
        if (document.body.classList.contains('is-playing')) {
            document.body.classList.remove('is-guide-open');
        }
    };
    const onScroll = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(finish, 120);
    };
    const onScrollEnd = () => {
        finish();
    };
    _guideCloseCleanup = () => {
        clearTimeout(idleTimer);
        clearTimeout(maxTimer);
        window.removeEventListener('scroll', onScroll);
        window.removeEventListener('scrollend', onScrollEnd);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    if ('onscrollend' in window) {
        window.addEventListener('scrollend', onScrollEnd, { once: true });
    }
    idleTimer = setTimeout(finish, prefersReducedMotion() ? 50 : 180);
    maxTimer = setTimeout(finish, 2000);
}

function hideBackToBoard() {
    _backToBoardSawLeave = false;
    if (_boardObserver) {
        _boardObserver.disconnect();
        _boardObserver = null;
    }
    if (btnBackToBoardEl) {
        btnBackToBoardEl.classList.add('hidden');
    }
    if (document.body.classList.contains('is-playing') && document.body.classList.contains('is-guide-open')) {
        closeGuideAfterScroll();
    }
}

function showBackToBoard() {
    if (!btnBackToBoardEl || isCurrentModeEmptyForSample()) return;
    _backToBoardSawLeave = false;
    btnBackToBoardEl.classList.remove('hidden');
    if (_boardObserver) {
        _boardObserver.disconnect();
        _boardObserver = null;
    }
    const targetEl = state.gameMode === 'nonogram' ? nonogramBoardScrollEl : boardFrameEl;
    if (targetEl && typeof IntersectionObserver === 'function') {
        _boardObserver = new IntersectionObserver((entries) => {
            const isVisible = entries.some(entry => entry.isIntersecting);
            if (!isVisible) {
                _backToBoardSawLeave = true;
            } else if (_backToBoardSawLeave) {
                hideBackToBoard();
            }
        }, { threshold: 0.05 });
        _boardObserver.observe(targetEl);
    }
}

function updateNumpadDigitCounts() {
    const counts = Array(10).fill(0);
    if (state.isPlayMode && !state.isSolvedView) {
        for (let r = 0; r < 9; r++) {
            for (let c = 0; c < 9; c++) {
                const v = state.givenGrid[r][c] || state.playerGrid[r][c];
                if (v >= 1 && v <= 9) counts[v]++;
            }
        }
    }
    numpadDigitBtns.forEach(btn => {
        const d = Number(btn.dataset.digit);
        if (!Number.isInteger(d) || d < 1 || d > 9) return;
        let badge = btn.querySelector('.numpad-left');
        if (!state.isPlayMode || state.isSolvedView) {
            btn.classList.remove('is-complete');
            btn.setAttribute('aria-label', String(d));
            if (badge) badge.remove();
            return;
        }
        const left = Math.max(0, 9 - counts[d]);
        if (left === 0) {
            btn.classList.add('is-complete');
            btn.setAttribute('aria-label', `${d}, complete`);
            if (badge) badge.remove();
        } else {
            btn.classList.remove('is-complete');
            btn.setAttribute('aria-label', `${d}, ${left} left`);
            if (!badge) {
                badge = document.createElement('span');
                badge.className = 'numpad-left';
                badge.setAttribute('aria-hidden', 'true');
                btn.appendChild(badge);
            }
            badge.textContent = String(left);
        }
    });
}

function isSudokuBoardFull() {
    for (let rr = 0; rr < 9; rr++) {
        for (let cc = 0; cc < 9; cc++) {
            if (!state.givenGrid[rr][cc] && !state.playerGrid[rr][cc]) {
                return false;
            }
        }
    }
    return true;
}

function toggleCheckMistakes() {
    _checkMistakes = !_checkMistakes;
    writeCheckMistakesPref(_checkMistakes);
    if (state.isPlayMode && !state.isSolvedView) {
        state.wrongCell = findWrongCell();
        if (_checkMistakes && state.wrongCell) {
            state.selectedCell = { r: state.wrongCell.r, c: state.wrongCell.c };
        } else if (!_checkMistakes) {
            hideBanner();
        }
    }
    renderAll();
}

function startUploadProgress(initialText = 'Reading your puzzle\u2026') {
    if (_uploadProgressTimerId) {
        clearTimeout(_uploadProgressTimerId);
        _uploadProgressTimerId = null;
    }
    document.body.classList.add('is-reading');
    if (uploadProgressEl && uploadProgressTextEl) {
        uploadProgressTextEl.textContent = initialText;
        uploadProgressEl.classList.remove('hidden');
    }
    if (heroEl && !document.body.classList.contains('is-play-view')) {
        const heroRect = heroEl.getBoundingClientRect();
        const viewportH = window.innerHeight || document.documentElement.clientHeight;
        const topLimit = getStickyHeaderBottom();
        if (heroRect.top < topLimit || heroRect.bottom > viewportH) {
            heroEl.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
        }
    }
    _uploadProgressTimerId = setTimeout(() => {
        _uploadProgressTimerId = null;
        if (document.body.classList.contains('is-reading') && uploadProgressTextEl) {
            uploadProgressTextEl.textContent = 'Still reading. Photos can take a little longer.';
        }
    }, 6000);
}

function stopUploadProgress() {
    if (_uploadProgressTimerId) {
        clearTimeout(_uploadProgressTimerId);
        _uploadProgressTimerId = null;
    }
    document.body.classList.remove('is-reading');
    if (uploadProgressEl) {
        uploadProgressEl.classList.add('hidden');
    }
}

function updateBoardBackLink(linkEl, mode, key, show) {
    if (!linkEl) return;
    const shouldShow = Boolean(show && key);
    linkEl.classList.toggle('hidden', !shouldShow);
    if (!shouldShow) return;
    const level = key.pack || key.gen || '';
    const isDaily = Boolean(key.date && !level);
    const href = level ? getPackPagePath(mode, level) : (isDaily ? '/daily' : getPackPagePath(mode));
    const label = level ? formatAllLevelLabel(mode, level) : (isDaily ? 'Daily puzzles' : 'All puzzles');
    linkEl.setAttribute('href', href);
    linkEl.setAttribute('aria-label', label);
    const textEl = linkEl.querySelector('.play-back-link-text');
    if (textEl) textEl.textContent = label;
}

function setPlayMoreOpen(which, isOpen) {
    const open = Boolean(isOpen);
    _playMoreOpen[which] = open;
    const footerEl = which === 'nonogram' ? nonogramActionsFooterEl : actionsFooterEl;
    const btnEl = which === 'nonogram' ? btnNonogramPlayMoreEl : btnPlayMoreEl;
    if (footerEl) footerEl.classList.toggle('is-more-open', open);
    if (btnEl) btnEl.setAttribute('aria-expanded', String(open));
}

function closeAllPlayMore() {
    setPlayMoreOpen('sudoku', false);
    setPlayMoreOpen('nonogram', false);
}

function syncBodyPlayClasses() {
    const isNonogram = state.gameMode === 'nonogram';
    let isPlaying = false;
    let isPlayView = false;
    let isLibraryPuzzle = false;

    if (isNonogram) {
        const ng = state.nonogram;
        const ngDk = normalizeDailyKey(ng.dailyKey, 'nonogram');
        const isNonogramPlayerWin = Boolean(ng.isSolved && ng.statusText === 'Solved by Player');
        const isNonogramSolvedByUs = Boolean(ng.isSolved && !isNonogramPlayerWin);
        isPlaying = Boolean(ng.isPlayMode && !ng.isSolved);
        isPlayView = !_isRestoredHomeDraft && (isPlaying || Boolean(isNonogramPlayerWin && _completedInThisVisit.nonogram) || Boolean(isNonogramSolvedByUs && _solvedInThisVisit.nonogram));
        isLibraryPuzzle = Boolean(ngDk);
    } else {
        const wonInPlayMode = Boolean(state.isPlayMode && !state.isSolvedView && isBoardSolvedByPlayer());
        const skDk = normalizeDailyKey(state.dailyKey, state.gameMode);
        isPlaying = Boolean(state.isPlayMode && !state.isSolvedView && !wonInPlayMode);
        isPlayView = !_isRestoredHomeDraft && (isPlaying || Boolean(wonInPlayMode && _completedInThisVisit[state.gameMode]) || Boolean(state.isSolvedView && _solvedInThisVisit[state.gameMode]));
        isLibraryPuzzle = Boolean(skDk);
    }

    const isStart = isCurrentModeEmptyForSample() && !_manualEntry[state.gameMode];
    document.body.classList.toggle('is-playing', isPlaying);
    document.body.classList.toggle('is-play-view', isPlayView);
    document.body.classList.toggle('is-library-puzzle', isLibraryPuzzle);
    document.body.classList.toggle('is-start', isStart);
}

function normalizeNoticeText(text) {
    if (text === undefined || text === null) return '';
    let out = String(text);
    out = out.replace(/\bRow\s+(\d+)\s*,?\s*Column\s+(\d+)\b/gi, 'R$1C$2');
    out = out.replace(/\(\s*([1-9])\s*,\s*([1-9])\s*\)/g, 'R$1C$2');
    out = out.replace(/((?:\b(\d+)(?:\s+[A-Za-z\u25a0\u00d7-]+){0,2}\s+)?)([A-Za-z-]+)\(s\)/g, (match, prefix, num, word) => {
        const suffix = num === '1' ? word : `${word}s`;
        return `${prefix}${suffix}`;
    });
    return pointerText(out);
}

function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatHintTitle(rawTitle) {
    const t = String(rawTitle || '').trim().replace(/^Step\s+0[abc]?\s*\u00b7\s*/i, '');
    if (!t) return '';
    if (t === 'Wrong Digit Detected') {
        return 'Wrong digit';
    }
    if (t === 'Duplicate Digit in Cage') {
        return 'Duplicate in cage';
    }
    if (t === 'Cage Sum Violation') {
        return 'Wrong cage sum';
    }
    if (t === 'Hint \u00b7 Where to Look' || t === 'Killer Hint \u00b7 Where to Look' || t === 'Direct Hint \u00b7 Where to Look') {
        return 'Where to look';
    }
    if (t === 'Candidate Notes Needed for Next Step') {
        return 'Notes needed first';
    }
    if (t === 'Direct Hint (Fallback)') {
        return 'No simple step left';
    }
    const spotlightMatch = t.match(/^Spotlight \u00b7 (Row|Column) (\d+)$/);
    if (spotlightMatch) {
        return `Look at ${spotlightMatch[1].toLowerCase()} ${spotlightMatch[2]}`;
    }
    return t;
}

function formatHintText(text, title) {
    let out = String(text || '').trim();
    if (!out) return '';

    const rawTitle = String(title || '').trim();
    if (rawTitle) {
        const leadRe = new RegExp(`^${escapeRegExp(rawTitle)}:\\s*`, 'i');
        if (leadRe.test(out)) {
            out = out.replace(leadRe, '');
        }
    }

    out = out.replace(/\s*Click (?:Apply Fix|Fill|Apply)\b[^.]*\.?\s*$/i, '').trim();
    const cellModifiers = new Set([
        'last', 'only', 'empty', 'open', 'single', 'remaining', 'target', 'final',
        'one', 'other', 'this', 'that', 'the', 'a', 'each', 'every', 'any', 'outie', 'innie',
    ]);
    out = out.replace(/\(\s*([1-9])\s*,\s*([1-9])\s*\)/g, 'R$1C$2');
    out = out.replace(/\b[Cc]ell\s+(R[1-9]C[1-9])\b/g, (match, coord, offset, full) => {
        const before = full.slice(0, offset).trimEnd();
        const prevWordMatch = before.match(/([A-Za-z]+)$/);
        if (prevWordMatch && cellModifiers.has(prevWordMatch[1].toLowerCase())) {
            return match;
        }
        return coord;
    });
    out = out.replace(/\b([Tt]he\s+(?:highlighted\s+)?)?Cage\s+(\d+)\b/g, (match, prefix, sum, offset, full) => {
        if (prefix) {
            const lowerPrefix = prefix.charAt(0).toLowerCase() + prefix.slice(1);
            const before = full.slice(0, offset);
            const atStart = offset === 0 || /[.!?:]\s+$/.test(before);
            const fixed = `${lowerPrefix}cage with sum ${sum}`;
            return atStart ? fixed.charAt(0).toUpperCase() + fixed.slice(1) : fixed;
        }
        const before = full.slice(0, offset);
        const atStart = offset === 0 || /[.!?:]\s+$/.test(before);
        return atStart ? `The cage with sum ${sum}` : `the cage with sum ${sum}`;
    });
    out = out.replace(/((?:\b(\d+)(?:\s+[A-Za-z\u25a0\u00d7-]+){0,2}\s+)?)([A-Za-z-]+)\(s\)/g, (match, prefix, num, word) => {
        const suffix = num === '1' ? word : `${word}s`;
        return `${prefix}${suffix}`;
    });
    out = out.replace(/\s{2,}/g, ' ').trim();
    if (out.length > 0) {
        out = out.charAt(0).toUpperCase() + out.slice(1);
    }
    return pointerText(out);
}

function updateToastTopPosition() {
    if (!toastEl) return;
    const headerBottom = getStickyHeaderBottom();
    const topPx = headerBottom > 0 ? Math.round(headerBottom) + 10 : 10;
    toastEl.style.setProperty('--toast-top', `${topPx}px`);
}

function hideToast() {
    if (_toastTimerId) {
        clearTimeout(_toastTimerId);
        _toastTimerId = null;
    }
    if (!toastEl) return;
    toastEl.classList.remove('is-visible');
    toastEl.setAttribute('aria-hidden', 'true');
}

function showToast(type, title, detail = '') {
    if (!toastEl || !toastCardEl || !toastTitleEl || !toastDetailEl) return;
    if (_toastTimerId) {
        clearTimeout(_toastTimerId);
        _toastTimerId = null;
    }
    const normType = NOTICE_TONE_BY_TYPE[type] ? type : 'info';
    toastCardEl.setAttribute('data-tone', NOTICE_TONE_BY_TYPE[normType]);
    setIconElement(toastIconEl, normType);
    toastTitleEl.textContent = title;
    if (detail) {
        toastDetailEl.textContent = detail;
        toastDetailEl.classList.remove('hidden');
    } else {
        toastDetailEl.textContent = '';
        toastDetailEl.classList.add('hidden');
    }
    updateToastTopPosition();
    toastEl.setAttribute('aria-hidden', 'false');
    // Force reflow so rapid replacements cleanly restart the entrance
    void toastCardEl.offsetWidth;
    toastEl.classList.add('is-visible');

    const totalLen = title.length + (detail ? detail.length : 0);
    const durationMs = (normType === 'error' || normType === 'warning' || totalLen > 80) ? 6000 : 3500;
    _toastTimerId = setTimeout(() => {
        hideToast();
    }, durationMs);
}

function isInlineBannerInViewport() {
    if (!statusBannerEl || statusBannerEl.classList.contains('hidden')) return false;
    const headerBottom = getStickyHeaderBottom();
    const viewportH = window.innerHeight || document.documentElement.clientHeight;
    const rect = statusBannerEl.getBoundingClientRect();
    return rect.top >= headerBottom && rect.bottom <= viewportH;
}

function showBanner(type, message, options = {}) {
    const normType = NOTICE_TONE_BY_TYPE[type] ? type : 'info';
    const hasExplicitTitle = options.title !== undefined && options.title !== null && String(options.title) !== '';
    const finalTitle = normalizeNoticeText(hasExplicitTitle ? options.title : message);
    const finalDetail = options.detail !== undefined && options.detail !== null && String(options.detail) !== ''
        ? normalizeNoticeText(options.detail)
        : '';

    const showActions = Boolean(options.showActions);
    const forceInline = Boolean(options.forceInline);
    const shareUrl = options.shareUrl ? String(options.shareUrl) : '';
    const wantsInline = forceInline || Boolean(shareUrl) || showActions || Boolean(options.persist) || normType === 'warning' || normType === 'error';

    if (!wantsInline) {
        const bannerHasActions = bannerActionsEl && !bannerActionsEl.classList.contains('hidden');
        if (!bannerHasActions) {
            hideBanner();
        }
        showToast(normType, finalTitle, finalDetail);
        return;
    }

    statusBannerEl.className = 'notice-card';
    statusBannerEl.setAttribute('data-tone', NOTICE_TONE_BY_TYPE[normType]);
    setIconElement(statusIconEl, normType);
    statusTextEl.textContent = finalTitle;
    if (statusDetailEl) {
        if (finalDetail) {
            statusDetailEl.textContent = finalDetail;
            statusDetailEl.classList.remove('hidden');
        } else {
            statusDetailEl.textContent = '';
            statusDetailEl.classList.add('hidden');
        }
    }
    if (statusShareLinkWrapEl && statusShareLinkInputEl) {
        if (shareUrl) {
            statusShareLinkInputEl.value = shareUrl;
            statusShareLinkWrapEl.classList.remove('hidden');
        } else {
            statusShareLinkInputEl.value = '';
            statusShareLinkWrapEl.classList.add('hidden');
        }
    }
    if (bannerActionsEl) {
        bannerActionsEl.classList.toggle('hidden', !showActions);
    }

    if (!forceInline && !shareUrl && !showActions && !isInlineBannerInViewport()) {
        hideBanner();
        showToast(normType, finalTitle, finalDetail);
        return;
    }

    if (shareUrl && statusShareLinkInputEl) {
        requestAnimationFrame(() => {
            statusBannerEl.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
            statusShareLinkInputEl.focus();
            statusShareLinkInputEl.select();
        });
    }
}

function hideBanner() {
    if (statusShareLinkWrapEl && statusShareLinkInputEl) {
        statusShareLinkInputEl.value = '';
        statusShareLinkWrapEl.classList.add('hidden');
    }
    if (bannerActionsEl) {
        bannerActionsEl.classList.add('hidden');
    }
    statusBannerEl.classList.add('hidden');
}

// ======================== POST-SOLVE REVEAL ANIMATION ========================
let _sudokuRevealTimerId = null;
let _nonogramRevealTimerId = null;

function clearSudokuRevealAnimation() {
    if (_sudokuRevealTimerId) {
        clearTimeout(_sudokuRevealTimerId);
        _sudokuRevealTimerId = null;
    }
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            const cellEl = cellElements[r] && cellElements[r][c];
            const span = cellEl && cellEl.children[0];
            if (span) {
                span.classList.remove('sudoku-digit-reveal');
                span.style.removeProperty('--reveal-delay');
            }
        }
    }
}

function triggerSudokuRevealAnimation() {
    clearSudokuRevealAnimation();
    if (prefersReducedMotion()) return;
    if (!state.isSolvedView || state.hideSolvedCells || !state.solutionGrid) return;

    const animEls = [];
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            if (state.givenGrid[r][c] !== 0) continue;
            if (!state.solutionGrid[r] || state.solutionGrid[r][c] <= 0) continue;
            const cellEl = cellElements[r] && cellElements[r][c];
            const span = cellEl && cellEl.children[0];
            if (!span) continue;
            const delayMs = Math.round(((r + c) / 16) * 560);
            span.style.setProperty('--reveal-delay', `${delayMs}ms`);
            span.classList.add('sudoku-digit-reveal');
            animEls.push(span);
        }
    }
    if (animEls.length === 0) return;

    _sudokuRevealTimerId = setTimeout(() => {
        clearSudokuRevealAnimation();
    }, 960);
}

function clearNonogramRevealAnimation() {
    if (_nonogramRevealTimerId) {
        clearTimeout(_nonogramRevealTimerId);
        _nonogramRevealTimerId = null;
    }
    for (let r = 0; r < nonogramPlayCells.length; r++) {
        const row = nonogramPlayCells[r];
        if (!Array.isArray(row)) continue;
        for (let c = 0; c < row.length; c++) {
            const cell = row[c];
            if (cell) {
                cell.classList.remove('nono-cell-reveal');
                cell.style.removeProperty('--reveal-delay');
            }
        }
    }
}

function triggerNonogramRevealAnimation() {
    clearNonogramRevealAnimation();
    if (prefersReducedMotion()) return;
    const ng = state.nonogram;
    if (!ng.isSolved || ng.hideSolution || !ng.solutionGrid) return;

    const maxDiag = (ng.rows - 1) + (ng.cols - 1);
    let animated = 0;
    for (let r = 0; r < ng.rows; r++) {
        for (let c = 0; c < ng.cols; c++) {
            const val = ng.solutionGrid[r] ? ng.solutionGrid[r][c] : 0;
            if (val !== 1) continue;
            const cell = nonogramPlayCells[r] && nonogramPlayCells[r][c];
            if (!cell) continue;
            const delayMs = maxDiag > 0 ? Math.round(((r + c) / maxDiag) * 800) : 0;
            cell.style.setProperty('--reveal-delay', `${delayMs}ms`);
            cell.classList.add('nono-cell-reveal');
            animated++;
        }
    }
    if (animated === 0) return;

    _nonogramRevealTimerId = setTimeout(() => {
        clearNonogramRevealAnimation();
    }, 1140);
}

// ======================== SHARE PUZZLE BY LINK ========================
const SHARE_HASH_PREFIX = '#p=';
const SHARE_HASH_MAX_LENGTH = 8000;
const NONOGRAM_SHARE_CLUE_RE = /^\d{1,2}( \d{1,2})*$/;
const SHARE_TEXT_BY_MODE = {
    killer: 'Can you solve this Killer Sudoku?',
    classic: 'Can you solve this Sudoku?',
    nonogram: 'Can you solve this Nonogram?',
};
const DAILY_HASH_TODAY = '#daily';
const DAILY_HASH_PREFIX = '#daily=';
const DAILY_STORAGE_KEY = 'puzzle_solver_daily_v1';
const DAILY_FIRST_DATE = '2026-12-27';
const DAILY_LAST_DATE = '2027-12-31';
const DAILY_MAX_STORED_DAYS = 400;
const DAILY_SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAILY_SHARE_TEXT_BY_MODE = {
    killer: 'Can you solve this daily Killer Sudoku?',
    classic: 'Can you solve this daily Sudoku?',
    nonogram: 'Can you solve this daily Nonogram?',
};
const _dailyMonthCache = {};
let _dailyLoadSeq = 0;
let _pendingPackBoardScroll = false;

const PLAY_PACK_HASH_PREFIX = '#play=';
const PLAY_PACK_PROGRESS_KEY = 'puzzle_solver_levels_v1';
const TIMER_HIDDEN_STORAGE_KEY = 'puzzle_solver_timer_hidden_v1';
const PACK_LEVELS_BY_MODE = {
    classic: ['easy', 'medium', 'hard', 'expert', 'master', 'extreme'],
    killer: ['easy', 'medium', 'hard', 'expert'],
    nonogram: ['easy', 'medium', 'hard', 'expert', 'insane'],
};
// Nonograms used to be grouped by size. Old links and drafts are mapped through the pack file's "alias" table.
const LEGACY_NONOGRAM_LEVELS = ['5x5', '10x10', '15x15', '20x20'];
const PLAY_PACK_DATA_VERSION = '20261230';
const PACK_PAGE_PATH_BY_MODE = {
    classic: '/play-sudoku',
    killer: '/play-killer-sudoku',
    nonogram: '/play-nonograms',
};
const PACK_LEVEL_PAGE_SUFFIX_BY_MODE = {
    classic: '-sudoku',
    killer: '-killer-sudoku',
    nonogram: '-nonograms',
};
const MODE_DISPLAY_NAME = {
    killer: 'Killer Sudoku',
    classic: 'Sudoku',
    nonogram: 'Nonogram',
};
const _playPackCache = {};
const _playPackPromises = {};
let _playTimerId = null;
let _playTimerLastTick = 0;
let _isTimerHidden = false;

function sanitizeNonNegMs(v) {
    const n = Number(v);
    return (Number.isFinite(n) && n > 0 && n < 100 * 3600 * 1000) ? Math.floor(n) : 0;
}

function sanitizeNonNegInt(v) {
    const n = Number(v);
    return (Number.isInteger(n) && n > 0 && n < 100000) ? n : 0;
}

function formatPlayTime(ms) {
    const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const ss = String(s).padStart(2, '0');
    if (h > 0) {
        return `${h}:${String(m).padStart(2, '0')}:${ss}`;
    }
    return `${m}:${ss}`;
}

function formatResultSummary(elapsedMs, hintsUsed) {
    const h = sanitizeNonNegInt(hintsUsed);
    const hintText = h === 0 ? 'no hints' : (h === 1 ? '1 hint' : `${h} hints`);
    const secs = Math.floor((Number(elapsedMs) || 0) / 1000);
    if (secs > 0) {
        return `in ${formatPlayTime(secs * 1000)} with ${hintText}`;
    }
    return `with ${hintText}`;
}

function readTimerHiddenPref() {
    try {
        return localStorage.getItem(TIMER_HIDDEN_STORAGE_KEY) === '1';
    } catch (e) {
        return false;
    }
}

function writeTimerHiddenPref(hidden) {
    try {
        localStorage.setItem(TIMER_HIDDEN_STORAGE_KEY, hidden ? '1' : '0');
    } catch (e) {
        // Ignore blocked storage
    }
}

function isCurrentGameInProgress() {
    if (state.gameMode === 'nonogram') {
        const ng = state.nonogram;
        return Boolean(ng.isPlayMode && !ng.isSolved && ng.solutionGrid);
    }
    return Boolean(state.isPlayMode && !state.isSolvedView && state.solutionGrid && !isBoardSolvedByPlayer());
}

function flushPlayTimerTick() {
    if (_playTimerId === null) return;
    const now = Date.now();
    const delta = now - _playTimerLastTick;
    _playTimerLastTick = now;
    if (document.visibilityState === 'visible' && delta > 0 && isCurrentGameInProgress()) {
        const clamped = Math.min(2000, delta);
        if (state.gameMode === 'nonogram') {
            state.nonogram.playElapsedMs = (state.nonogram.playElapsedMs || 0) + clamped;
        } else {
            state.playElapsedMs = (state.playElapsedMs || 0) + clamped;
        }
    }
}

function updatePlayTimerTextOnly() {
    const isNonogram = state.gameMode === 'nonogram';
    const elapsed = isNonogram ? state.nonogram.playElapsedMs : state.playElapsedMs;
    const textEl = isNonogram ? nonogramPlayTimerTextEl : sudokuPlayTimerTextEl;
    if (textEl) {
        textEl.textContent = formatPlayTime(elapsed);
    }
}

function updatePlayTimerChips() {
    const isNonogram = state.gameMode === 'nonogram';
    const btnEl = isNonogram ? nonogramPlayTimerEl : sudokuPlayTimerEl;
    const textEl = isNonogram ? nonogramPlayTimerTextEl : sudokuPlayTimerTextEl;
    if (!btnEl) return;

    let showChip = false;
    let elapsed = 0;
    if (isNonogram) {
        const ng = state.nonogram;
        showChip = Boolean((ng.isPlayMode && !ng.isSolved) || (ng.isSolved && ng.statusText === 'Solved by Player'));
        elapsed = ng.playElapsedMs || 0;
    } else {
        const wonInPlay = state.isPlayMode && !state.isSolvedView && isBoardSolvedByPlayer();
        showChip = Boolean(state.isPlayMode && !state.isSolvedView && (wonInPlay || state.solutionGrid));
        elapsed = state.playElapsedMs || 0;
    }

    if (!showChip) {
        btnEl.classList.add('hidden');
        return;
    }
    btnEl.classList.remove('hidden');
    btnEl.classList.toggle('is-time-hidden', _isTimerHidden);
    btnEl.setAttribute('title', _isTimerHidden ? 'Show timer' : 'Hide timer');
    btnEl.setAttribute('aria-label', _isTimerHidden ? 'Show timer' : 'Hide timer');
    btnEl.setAttribute('aria-pressed', String(_isTimerHidden));
    if (textEl) {
        textEl.textContent = formatPlayTime(elapsed);
        textEl.classList.toggle('hidden', _isTimerHidden);
    }
}

function togglePlayTimerHidden() {
    _isTimerHidden = !_isTimerHidden;
    writeTimerHiddenPref(_isTimerHidden);
    updatePlayTimerChips();
}

function stopPlayTimer() {
    if (_playTimerId !== null) {
        clearInterval(_playTimerId);
        _playTimerId = null;
    }
    _playTimerLastTick = 0;
}

function syncPlayTimerState() {
    const shouldRun = isCurrentGameInProgress() && document.visibilityState === 'visible';
    if (shouldRun) {
        if (_playTimerId === null) {
            _playTimerLastTick = Date.now();
            _playTimerId = setInterval(() => {
                if (document.visibilityState !== 'visible' || !isCurrentGameInProgress()) {
                    stopPlayTimer();
                    return;
                }
                const now = Date.now();
                const delta = Math.min(2000, Math.max(0, now - _playTimerLastTick));
                _playTimerLastTick = now;
                if (delta > 0) {
                    if (state.gameMode === 'nonogram') {
                        state.nonogram.playElapsedMs = (state.nonogram.playElapsedMs || 0) + delta;
                    } else {
                        state.playElapsedMs = (state.playElapsedMs || 0) + delta;
                    }
                }
                updatePlayTimerTextOnly();
            }, 1000);
        }
    } else {
        stopPlayTimer();
    }
    updatePlayTimerChips();
}

function isValidPackLevel(mode, level) {
    const allowed = PACK_LEVELS_BY_MODE[mode];
    return Boolean(allowed && typeof level === 'string' && allowed.includes(level));
}

function isLegacyPackLevel(mode, level) {
    return mode === 'nonogram' && LEGACY_NONOGRAM_LEVELS.includes(level);
}

// Old size key -> { pack, n } of the same puzzle in the new levels, or null when the pack has no such entry
function resolveLegacyPackLevel(packData, level, n) {
    const list = packData && packData.alias && packData.alias[level];
    const target = Array.isArray(list) ? list[n - 1] : null;
    const match = typeof target === 'string' ? /^([a-z]+)-([1-9]\d{0,2})$/.exec(target) : null;
    if (!match || !isValidPackLevel('nonogram', match[1])) return null;
    return { pack: match[1], n: Number(match[2]) };
}

function isPackKey(raw, expectedMode = null) {
    const k = normalizeDailyKey(raw, expectedMode);
    return Boolean(k && k.pack);
}

function isDateDailyKey(raw, expectedMode = null) {
    const k = normalizeDailyKey(raw, expectedMode);
    return Boolean(k && k.date);
}

function formatPackLevelLabel(level) {
    if (typeof level !== 'string' || !level) return '';
    if (/^\d+x\d+$/.test(level)) return level.replace('x', '\u00d7');
    return level.charAt(0).toUpperCase() + level.slice(1);
}

function formatPackPillLabel(key) {
    if (key && key.gen) return formatPackLevelLabel(key.gen);
    if (!key || !key.pack) return '';
    return `${formatPackLevelLabel(key.pack)} #${key.n}`;
}

function getPackLevelHref(mode, level, n) {
    const routeMeta = MODE_SEO_META[mode];
    const routePath = routeMeta ? routeMeta.path : '/';
    return `${routePath}#play=${level}-${n}`;
}

function getPackPagePath(mode, level = '') {
    if (isValidPackLevel(mode, level)) return `/${level}${PACK_LEVEL_PAGE_SUFFIX_BY_MODE[mode]}`;
    return PACK_PAGE_PATH_BY_MODE[mode] || '/play-sudoku';
}

function formatAllLevelLabel(mode, level) {
    return isValidPackLevel(mode, level) ? `All ${formatPackLevelLabel(level)} puzzles` : 'All puzzles';
}

function readPackProgressMap() {
    try {
        const raw = localStorage.getItem(PLAY_PACK_PROGRESS_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        return parsed;
    } catch (e) {
        return {};
    }
}

// Killer hard has new puzzles at these numbers since 2026-12-29: old ticks and times there belong to other puzzles.
// Runs once per browser, here or in play.js, whichever page is opened first.
const REPLACED_KILLER_HARD = [1, 2, 3, 5, 6, 8, 9, 12, 15, 17, 19, 20, 26, 28];
const LEVELS_FIX_STORAGE_KEY = 'puzzle_solver_levels_fix_20261229';

function clearReplacedKillerHardProgress() {
    try {
        if (localStorage.getItem(LEVELS_FIX_STORAGE_KEY) === '1') return;
        const map = readPackProgressMap();
        const bucket = map['killer:hard'];
        if (bucket && typeof bucket === 'object' && !Array.isArray(bucket)) {
            const stale = REPLACED_KILLER_HARD.filter(n => Object.prototype.hasOwnProperty.call(bucket, String(n)));
            if (stale.length > 0) {
                for (const n of stale) delete bucket[String(n)];
                localStorage.setItem(PLAY_PACK_PROGRESS_KEY, JSON.stringify(map));
            }
        }
        localStorage.setItem(LEVELS_FIX_STORAGE_KEY, '1');
    } catch (e) {
        // Ignore blocked storage
    }
}

// A saved game keeps its level and number only while the pack still has the same puzzle there
function dropPackKeyIfPuzzleChanged(key) {
    const data = _playPackCache[key.mode];
    const list = data && data.levels ? data.levels[key.pack] : null;
    const built = Array.isArray(list) ? buildPackPayloadAndSolution(list[key.n - 1], key.mode) : null;
    if (built && isSamePackPuzzleLoaded(key.pack, key.n, key.mode, built.decoded)) return;
    if (key.mode === 'nonogram') state.nonogram.dailyKey = null;
    else state.dailyKey = null;
    saveDraftToStorage();
}

function recordPackCompletion(key, elapsedMs, hintsUsed) {
    const pk = normalizeDailyKey(key);
    if (!pk || !pk.pack) return { saved: false, isNewBest: false };
    const t = (Number.isFinite(elapsedMs) && elapsedMs > 0) ? Math.floor(elapsedMs / 1000) : 0;
    const h = sanitizeNonNegInt(hintsUsed);
    const bucketKey = `${pk.mode}:${pk.pack}`;
    const itemKey = String(pk.n);
    try {
        const map = readPackProgressMap();
        const bucket = (map[bucketKey] && typeof map[bucketKey] === 'object' && !Array.isArray(map[bucketKey]))
            ? { ...map[bucketKey] }
            : {};
        const prev = bucket[itemKey];
        const prevValid = prev && typeof prev === 'object' && !Array.isArray(prev);
        const prevT = (prevValid && Number.isFinite(Number(prev.t)) && Number(prev.t) > 0)
            ? Math.floor(Number(prev.t))
            : 0;

        let shouldWrite = false;
        let isNewBest = false;
        if (!prevValid) {
            shouldWrite = true;
        } else if (t === 0) {
            shouldWrite = false;
        } else if (prevT === 0) {
            shouldWrite = true;
        } else if (t < prevT) {
            shouldWrite = true;
            isNewBest = true;
        }

        if (shouldWrite) {
            bucket[itemKey] = { t, h };
            map[bucketKey] = bucket;
            localStorage.setItem(PLAY_PACK_PROGRESS_KEY, JSON.stringify(map));
            return { saved: true, isNewBest };
        }
        return { saved: false, isNewBest: false };
    } catch (e) {
        return { saved: false, isNewBest: false };
    }
}

function getCachedPackPuzzleMeta(key) {
    if (!key || !key.pack) return { loaded: false, levelLen: 0, title: '', hardestStep: '' };
    const data = _playPackCache[key.mode];
    if (!data || !data.levels || !Array.isArray(data.levels[key.pack])) {
        return { loaded: false, levelLen: 0, title: '', hardestStep: '' };
    }
    const list = data.levels[key.pack];
    const entry = list[key.n - 1];
    return {
        loaded: true,
        levelLen: list.length,
        title: (entry && typeof entry.t === 'string') ? entry.t : '',
        hardestStep: (entry && typeof entry.k === 'string' && entry.k.length <= 40) ? entry.k : '',
    };
}

function fetchPlayPackData(mode) {
    if (!PACK_LEVELS_BY_MODE[mode]) return Promise.reject(new Error('Invalid mode'));
    if (_playPackCache[mode]) return Promise.resolve(_playPackCache[mode]);
    if (_playPackPromises[mode]) return _playPackPromises[mode];
    const promise = fetch(`/play-packs/${mode}.json?v=${PLAY_PACK_DATA_VERSION}`, { credentials: 'same-origin' })
        .then(res => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json();
        })
        .then(data => {
            if (!data || typeof data !== 'object' || Array.isArray(data) || !data.levels || typeof data.levels !== 'object') {
                throw new Error('Invalid pack data');
            }
            _playPackCache[mode] = data;
            return data;
        })
        .catch(err => {
            delete _playPackPromises[mode];
            throw err;
        });
    _playPackPromises[mode] = promise;
    return promise;
}

function refreshNonogramWinResultText() {
    const ng = state.nonogram;
    if (!ng.isSolved || ng.statusText !== 'Solved by Player') return;
    const dk = normalizeDailyKey(ng.dailyKey, 'nonogram');
    const info = buildWinResultDetails('nonogram', dk, ng.playElapsedMs, ng.playHintsUsed, ng.lastWinNewBest);
    ng.resultMessage = info.detail;
    renderNonogramResultPanel();
}

function ensurePackMetaLoadedForKey(key) {
    if (!key || !key.pack) return;
    if (_playPackCache[key.mode] || _playPackPromises[key.mode]) return;
    fetchPlayPackData(key.mode)
        .then(() => {
            const curKey = state.gameMode === 'nonogram'
                ? normalizeDailyKey(state.nonogram.dailyKey, 'nonogram')
                : normalizeDailyKey(state.dailyKey, state.gameMode);
            if (curKey && curKey.pack && curKey.mode === key.mode) {
                dropPackKeyIfPuzzleChanged(curKey);
                if (key.mode === 'nonogram' && state.nonogram.isSolved && state.nonogram.statusText === 'Solved by Player') {
                    refreshNonogramWinResultText();
                }
                updateControlsUI();
            }
        })
        .catch(() => {});
}

function updateNextLevelLink(linkEl, labelEl, packKey) {
    if (linkEl && packKey && packKey.gen) {
        linkEl.setAttribute('href', getNewPuzzleHref(packKey.mode, packKey.gen));
        if (labelEl) labelEl.textContent = `New ${formatPackLevelLabel(packKey.gen)} puzzle`;
        return;
    }
    if (!linkEl || !packKey || !packKey.pack) return;
    const meta = getCachedPackPuzzleMeta(packKey);
    const isLast = meta.loaded && packKey.n >= meta.levelLen;
    if (isLast) {
        const levels = PACK_LEVELS_BY_MODE[packKey.mode] || [];
        const nextLevel = levels[levels.indexOf(packKey.pack) + 1];
        if (nextLevel) {
            linkEl.setAttribute('href', getPackLevelHref(packKey.mode, nextLevel, 1));
            if (labelEl) labelEl.textContent = `Next level: ${formatPackLevelLabel(nextLevel)}`;
        } else {
            linkEl.setAttribute('href', getPackPagePath(packKey.mode, packKey.pack));
            if (labelEl) labelEl.textContent = 'All puzzles';
        }
    } else {
        linkEl.setAttribute('href', getPackLevelHref(packKey.mode, packKey.pack, packKey.n + 1));
        if (labelEl) labelEl.textContent = 'Next puzzle';
        if (!meta.loaded) {
            ensurePackMetaLoadedForKey(packKey);
        }
    }
}

function computeNonogramCluesFromLine(bits) {
    const runs = [];
    let cur = 0;
    for (let i = 0; i < bits.length; i++) {
        if (bits[i] === 1 || bits[i] === '1') {
            cur++;
        } else if (cur > 0) {
            runs.push(cur);
            cur = 0;
        }
    }
    if (cur > 0) runs.push(cur);
    return runs.length > 0 ? runs.join(' ') : '0';
}

function parseValidatedPresetSolution(rawSol, mode, decoded = null) {
    if (mode === 'classic' || mode === 'killer') {
        if (typeof rawSol !== 'string' || !/^[1-9]{81}$/.test(rawSol)) return null;
        const solutionGrid = Array.from({ length: 9 }, (_, r) =>
            Array.from({ length: 9 }, (_, c) => rawSol.charCodeAt(r * 9 + c) - 48)
        );
        if (decoded && Array.isArray(decoded.givenGrid) && decoded.givenGrid.length === 9) {
            for (let r = 0; r < 9; r++) {
                for (let c = 0; c < 9; c++) {
                    const g = decoded.givenGrid[r][c];
                    if (g > 0 && g !== solutionGrid[r][c]) {
                        return null;
                    }
                }
            }
        }
        return solutionGrid;
    }
    if (mode === 'nonogram') {
        if (!Array.isArray(rawSol) || rawSol.length === 0) return null;
        const rows = rawSol.length;
        const cols = typeof rawSol[0] === 'string' ? rawSol[0].length : 0;
        if (cols === 0) return null;
        if (decoded && (rows !== decoded.rows || cols !== decoded.cols)) return null;
        const solutionGrid = [];
        for (let r = 0; r < rows; r++) {
            const rowStr = rawSol[r];
            if (typeof rowStr !== 'string' || rowStr.length !== cols || !/^[01]+$/.test(rowStr)) return null;
            solutionGrid.push(Array.from({ length: cols }, (_, c) => (rowStr.charCodeAt(c) === 49 ? 1 : 0)));
        }
        if (decoded) {
            for (let r = 0; r < rows; r++) {
                if (computeNonogramCluesFromLine(solutionGrid[r]) !== normalizeClueStringForCompare(decoded.rowTexts[r])) {
                    return null;
                }
            }
            for (let c = 0; c < cols; c++) {
                const colArr = Array.from({ length: rows }, (_, r) => solutionGrid[r][c]);
                if (computeNonogramCluesFromLine(colArr) !== normalizeClueStringForCompare(decoded.colTexts[c])) {
                    return null;
                }
            }
        }
        return solutionGrid;
    }
    return null;
}

function buildPackPayloadAndSolution(entry, mode) {
    if (!entry || typeof entry !== 'object') return null;
    if (mode === 'classic') {
        if (typeof entry.g !== 'string') return null;
        const payload = { v: 1, m: 'classic', g: entry.g };
        const decoded = validateSharedPuzzlePayload(payload);
        if (!decoded.valid) return null;
        const solutionGrid = parseValidatedPresetSolution(entry.s, 'classic', decoded);
        if (!solutionGrid) return null;
        return { payload, decoded, solutionGrid };
    }
    if (mode === 'killer') {
        if (!Array.isArray(entry.c)) return null;
        const gStr = (typeof entry.g === 'string' && entry.g.length === 81) ? entry.g : '0'.repeat(81);
        const payload = { v: 1, m: 'killer', g: gStr, c: entry.c };
        const decoded = validateSharedPuzzlePayload(payload);
        if (!decoded.valid) return null;
        const solutionGrid = parseValidatedPresetSolution(entry.s, 'killer', decoded);
        if (!solutionGrid) return null;
        return { payload, decoded, solutionGrid };
    }
    if (mode === 'nonogram') {
        const solutionGrid = parseValidatedPresetSolution(entry.p, 'nonogram');
        if (!solutionGrid) return null;
        const rows = solutionGrid.length;
        const cols = solutionGrid[0].length;
        const rClues = solutionGrid.map(rowArr => computeNonogramCluesFromLine(rowArr));
        const cClues = [];
        for (let c = 0; c < cols; c++) {
            const colArr = Array.from({ length: rows }, (_, r) => solutionGrid[r][c]);
            cClues.push(computeNonogramCluesFromLine(colArr));
        }
        const payload = { v: 1, m: 'nonogram', r: rClues, c: cClues };
        const decoded = validateSharedPuzzlePayload(payload);
        if (!decoded.valid) return null;
        return { payload, decoded, solutionGrid };
    }
    return null;
}

function buildWinResultDetails(mode, dk, elapsedMs, hintsUsed, isNewBest = false) {
    const resultPhrase = `Solved ${formatResultSummary(elapsedMs, hintsUsed)}`;
    const parts = [`${resultPhrase}.`];
    let pictureName = '';
    const hardestStep = (dk && dk.gen) ? (dk.k || '') : ((dk && dk.pack) ? getCachedPackPuzzleMeta(dk).hardestStep : '');
    if (dk && dk.pack && mode === 'nonogram') {
        pictureName = getCachedPackPuzzleMeta(dk).title || '';
        if (pictureName) {
            parts.push(`You drew: ${pictureName}.`);
        }
    }
    if (dk && dk.date) {
        const todayStr = getTodayLocalDateStr();
        const streakText = dk.date === todayStr
            ? `${computeDailyStreak(todayStr)}-day streak. See you tomorrow.`
            : 'Added to your calendar.';
        parts.push(streakText);
    }
    if (dk && (dk.pack || dk.gen) && isNewBest) {
        parts.push('New best time.');
    }
    if (hardestStep) {
        parts.push(`Hardest step: ${hardestStep}.`);
    }
    return {
        title: (dk && dk.date) ? 'Daily puzzle complete!' : 'Puzzle complete!',
        detail: parts.join(' '),
        pictureName,
    };
}

function formatLocalDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function getTodayLocalDateStr() {
    return formatLocalDate(new Date());
}

function isValidCalendarDateStr(dateStr) {
    if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
    const parts = dateStr.split('-').map(Number);
    const y = parts[0];
    const m = parts[1];
    const d = parts[2];
    if (m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function shiftLocalDateStr(dateStr, deltaDays) {
    const parts = dateStr.split('-').map(Number);
    const dt = new Date(parts[0], parts[1] - 1, parts[2] + deltaDays);
    return formatLocalDate(dt);
}

function formatDailyShortLabel(dateStr) {
    if (!isValidCalendarDateStr(dateStr)) return '';
    const parts = dateStr.split('-').map(Number);
    return `${DAILY_SHORT_MONTHS[parts[1] - 1]} ${parts[2]}`;
}

function normalizeDailyKey(raw, expectedMode = null) {
    if (!raw || typeof raw !== 'object') return null;
    const mode = raw.mode;
    if (mode !== 'classic' && mode !== 'killer' && mode !== 'nonogram') return null;
    if (expectedMode && mode !== expectedMode) return null;
    if (isValidCalendarDateStr(raw.date)) {
        return { date: raw.date, mode };
    }
    if (isValidPackLevel(mode, raw.gen)) {
        // A puzzle made in this browser: k = its hardest step, done = the win is already counted
        const key = { gen: raw.gen, mode };
        if (typeof raw.k === 'string' && raw.k && raw.k.length <= 40) key.k = raw.k;
        if (raw.done === true) key.done = true;
        return key;
    }
    if (isValidPackLevel(mode, raw.pack) && Number.isInteger(raw.n) && raw.n >= 1 && raw.n <= 200) {
        return { pack: raw.pack, n: raw.n, mode };
    }
    if (isLegacyPackLevel(mode, raw.pack) && Number.isInteger(raw.n) && raw.n >= 1 && raw.n <= 200) {
        // Kept as it is until the pack file is loaded, then replaced by its new level and number
        if (!_playPackCache[mode]) return { pack: raw.pack, n: raw.n, mode };
        const target = resolveLegacyPackLevel(_playPackCache[mode], raw.pack, raw.n);
        return target ? { pack: target.pack, n: target.n, mode } : null;
    }
    return null;
}

function readDailyProgressMap() {
    try {
        const raw = localStorage.getItem(DAILY_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        return parsed;
    } catch (e) {
        return {};
    }
}

function recordDailyCompletion(dateStr, mode) {
    if (!isValidCalendarDateStr(dateStr)) return;
    if (mode !== 'classic' && mode !== 'killer' && mode !== 'nonogram') return;
    try {
        const map = readDailyProgressMap();
        const dayEntry = (map[dateStr] && typeof map[dateStr] === 'object' && !Array.isArray(map[dateStr]))
            ? { ...map[dateStr] }
            : {};
        dayEntry[mode] = 1;
        map[dateStr] = dayEntry;

        const keys = Object.keys(map).filter(k => isValidCalendarDateStr(k)).sort();
        const trimmed = {};
        const startIdx = Math.max(0, keys.length - DAILY_MAX_STORED_DAYS);
        for (let i = startIdx; i < keys.length; i++) {
            const k = keys[i];
            if (map[k] && typeof map[k] === 'object' && !Array.isArray(map[k])) {
                trimmed[k] = map[k];
            }
        }
        localStorage.setItem(DAILY_STORAGE_KEY, JSON.stringify(trimmed));
    } catch (e) {
        // Ignore blocked storage or quota errors
    }
}

function computeDailyStreak(todayStr) {
    const map = readDailyProgressMap();
    let streak = 0;
    let cur = todayStr || getTodayLocalDateStr();
    const isDayDone = (dateStr) => {
        const entry = map[dateStr];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
        return (entry.classic === 1) || (entry.killer === 1) || (entry.nonogram === 1);
    };
    if (!isDayDone(cur)) {
        cur = shiftLocalDateStr(cur, -1);
    }
    while (streak <= DAILY_MAX_STORED_DAYS) {
        if (!isDayDone(cur)) break;
        streak++;
        cur = shiftLocalDateStr(cur, -1);
    }
    return streak;
}

function showPlayWinNotice(dailyKey, winInfo = null) {
    const dk = normalizeDailyKey(dailyKey, state.gameMode);
    if (dk && dk.date) {
        recordDailyCompletion(dk.date, dk.mode);
    }
    const elapsedMs = winInfo ? winInfo.elapsedMs : (state.gameMode === 'nonogram' ? state.nonogram.playElapsedMs : state.playElapsedMs);
    const hintsUsed = winInfo ? winInfo.hintsUsed : (state.gameMode === 'nonogram' ? state.nonogram.playHintsUsed : state.playHintsUsed);
    const isNewBest = Boolean(winInfo && winInfo.isNewBest);
    const info = buildWinResultDetails(state.gameMode, dk, elapsedMs, hintsUsed, isNewBest);
    showBanner('success', info.detail, {
        title: info.title,
        detail: info.detail,
    });
}

function finishSudokuPlayWin() {
    flushPlayTimerTick();
    stopPlayTimer();
    closeAllPlayMore();
    _completedInThisVisit[state.gameMode] = true;
    _solvedInThisVisit[state.gameMode] = false;
    const dk = normalizeDailyKey(state.dailyKey, state.gameMode);
    let isNewBest = false;
    if (dk && dk.pack) {
        const res = recordPackCompletion(dk, state.playElapsedMs, state.playHintsUsed);
        isNewBest = res.isNewBest;
    } else if (dk && dk.gen) {
        if (!dk.done) isNewBest = recordGeneratedCompletion(dk, state.playElapsedMs);
        state.dailyKey = { ...dk, done: true };
        prepareNextPuzzle(dk);
    }
    state.lastWinNewBest = isNewBest;
    if (solveMetaBadgeEl) solveMetaBadgeEl.textContent = 'Solved by Player';
    showPlayWinNotice(dk, {
        elapsedMs: state.playElapsedMs,
        hintsUsed: state.playHintsUsed,
        isNewBest,
    });
}

function stripHashFromUrl() {
    if (window.location.hash) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
}

function buildDailyPayloadForMode(dayData, mode) {
    if (!dayData || typeof dayData !== 'object') return null;
    const entry = dayData[mode];
    if (!entry || typeof entry !== 'object') return null;
    if (mode === 'classic') {
        return { v: 1, m: 'classic', g: entry.g };
    }
    if (mode === 'killer') {
        return { v: 1, m: 'killer', g: '0'.repeat(81), c: entry.c };
    }
    if (mode === 'nonogram') {
        return { v: 1, m: 'nonogram', r: entry.r, c: entry.c };
    }
    return null;
}

function normalizeClueStringForCompare(raw) {
    const parsed = parseNonogramLineText(raw);
    return parsed.clues.length > 0 ? parsed.clues.join(' ') : '0';
}

function isSameCagesList(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const sig = (cage) => {
        if (!cage || !Array.isArray(cage.cells)) return '';
        const s = (cage.sum !== null && cage.sum !== undefined && cage.sum > 0) ? Number(cage.sum) : 0;
        const cells = cage.cells.map(([r, c]) => r * 9 + c).sort((x, y) => x - y).join(',');
        return `${s}:${cells}`;
    };
    const sa = a.map(sig).sort();
    const sb = b.map(sig).sort();
    for (let i = 0; i < sa.length; i++) {
        if (sa[i] !== sb[i]) return false;
    }
    return true;
}

function isSameDailyPuzzleLoaded(dateStr, mode, decoded) {
    if (state.gameMode !== mode || !decoded || !decoded.valid) return false;
    if (mode === 'nonogram') {
        const ng = state.nonogram;
        const dk = normalizeDailyKey(ng.dailyKey, 'nonogram');
        if (!dk || dk.date !== dateStr) return false;
        if (ng.rows !== decoded.rows || ng.cols !== decoded.cols) return false;
        for (let r = 0; r < decoded.rows; r++) {
            if (normalizeClueStringForCompare(ng.rowTexts[r]) !== normalizeClueStringForCompare(decoded.rowTexts[r])) {
                return false;
            }
        }
        for (let c = 0; c < decoded.cols; c++) {
            if (normalizeClueStringForCompare(ng.colTexts[c]) !== normalizeClueStringForCompare(decoded.colTexts[c])) {
                return false;
            }
        }
        return true;
    }
    const dk = normalizeDailyKey(state.dailyKey, mode);
    if (!dk || dk.date !== dateStr) return false;
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            if (state.givenGrid[r][c] !== decoded.givenGrid[r][c]) return false;
        }
    }
    if (mode === 'killer') {
        return isSameCagesList(state.cages, decoded.cages);
    }
    return true;
}

function isSamePackPuzzleLoaded(level, n, mode, decoded) {
    if (state.gameMode !== mode || !decoded || !decoded.valid) return false;
    if (mode === 'nonogram') {
        const ng = state.nonogram;
        const dk = normalizeDailyKey(ng.dailyKey, 'nonogram');
        if (!dk || dk.pack !== level || dk.n !== n) return false;
        if (ng.rows !== decoded.rows || ng.cols !== decoded.cols) return false;
        for (let r = 0; r < decoded.rows; r++) {
            if (normalizeClueStringForCompare(ng.rowTexts[r]) !== normalizeClueStringForCompare(decoded.rowTexts[r])) {
                return false;
            }
        }
        for (let c = 0; c < decoded.cols; c++) {
            if (normalizeClueStringForCompare(ng.colTexts[c]) !== normalizeClueStringForCompare(decoded.colTexts[c])) {
                return false;
            }
        }
        return true;
    }
    const dk = normalizeDailyKey(state.dailyKey, mode);
    if (!dk || dk.pack !== level || dk.n !== n) return false;
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            if (state.givenGrid[r][c] !== decoded.givenGrid[r][c]) return false;
        }
    }
    if (mode === 'killer') {
        return isSameCagesList(state.cages, decoded.cages);
    }
    return true;
}

async function fetchDailyMonthData(ym) {
    if (_dailyMonthCache[ym]) return _dailyMonthCache[ym];
    const res = await fetch(`/daily-data/${ym}.json`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('Invalid daily data');
    }
    _dailyMonthCache[ym] = data;
    return data;
}

function utf8ToBase64Url(str) {
    const bytes = new TextEncoder().encode(String(str));
    let bin = '';
    for (let i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUtf8(b64url) {
    if (typeof b64url !== 'string' || !b64url || !/^[A-Za-z0-9\-_]+$/.test(b64url)) {
        return null;
    }
    if (b64url.length % 4 === 1) return null;
    let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4 !== 0) b64 += '=';
    let bin;
    try {
        bin = atob(b64);
    } catch (e) {
        return null;
    }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
        bytes[i] = bin.charCodeAt(i);
    }
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (e) {
        return null;
    }
}

function serializePuzzleForShare(mode, givenGrid, cages, nonogram) {
    if (mode === 'classic' || mode === 'killer') {
        if (!Array.isArray(givenGrid) || givenGrid.length !== 9) return null;
        let g = '';
        for (let r = 0; r < 9; r++) {
            const row = givenGrid[r];
            if (!Array.isArray(row) || row.length !== 9) return null;
            for (let c = 0; c < 9; c++) {
                const v = Number(row[c]);
                const d = (Number.isInteger(v) && v >= 1 && v <= 9) ? v : 0;
                g += String(d);
            }
        }
        if (mode === 'classic') {
            return { v: 1, m: 'classic', g };
        }
        if (!Array.isArray(cages) || cages.length < 1 || cages.length > 81) return null;
        const cArr = [];
        for (const cage of cages) {
            if (!cage || !Array.isArray(cage.cells) || cage.cells.length < 1 || cage.cells.length > 9) {
                return null;
            }
            const rawSum = Number(cage.sum);
            const sum = (cage.sum !== null && cage.sum !== undefined && Number.isInteger(rawSum) && rawSum >= 1 && rawSum <= 45)
                ? rawSum
                : 0;
            const entry = [sum];
            for (const pair of cage.cells) {
                if (!Array.isArray(pair) || pair.length !== 2) return null;
                const rr = Number(pair[0]);
                const cc = Number(pair[1]);
                if (!Number.isInteger(rr) || !Number.isInteger(cc) || rr < 0 || rr > 8 || cc < 0 || cc > 8) {
                    return null;
                }
                entry.push(rr * 9 + cc);
            }
            cArr.push(entry);
        }
        return { v: 1, m: 'killer', g, c: cArr };
    }
    if (mode === 'nonogram') {
        if (!nonogram || !Number.isInteger(nonogram.rows) || !Number.isInteger(nonogram.cols)) return null;
        if (nonogram.rows < 1 || nonogram.rows > 50 || nonogram.cols < 1 || nonogram.cols > 50) return null;
        const encodeLines = (texts, count) => {
            const out = [];
            for (let i = 0; i < count; i++) {
                const parsed = parseNonogramLineText(texts[i]);
                if (!parsed.validFormat) return null;
                const lineStr = parsed.clues.length > 0 ? parsed.clues.join(' ') : '0';
                if (!NONOGRAM_SHARE_CLUE_RE.test(lineStr)) return null;
                out.push(lineStr);
            }
            return out;
        };
        const rArr = encodeLines(nonogram.rowTexts || [], nonogram.rows);
        const cArr = encodeLines(nonogram.colTexts || [], nonogram.cols);
        if (!rArr || !cArr) return null;
        return { v: 1, m: 'nonogram', r: rArr, c: cArr };
    }
    return null;
}

function encodePuzzleToHash(payload) {
    return `${SHARE_HASH_PREFIX}${utf8ToBase64Url(JSON.stringify(payload))}`;
}

function validateSharedPuzzlePayload(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { valid: false };
    if (raw.v !== 1) return { valid: false };
    const mode = raw.m;
    if (mode !== 'classic' && mode !== 'killer' && mode !== 'nonogram') return { valid: false };

    if (mode === 'classic' || mode === 'killer') {
        if (typeof raw.g !== 'string' || !/^[0-9]{81}$/.test(raw.g)) return { valid: false };
        const givenGrid = Array.from({ length: 9 }, (_, r) =>
            Array.from({ length: 9 }, (_, c) => Number(raw.g.charCodeAt(r * 9 + c) - 48))
        );
        if (mode === 'classic') {
            return { valid: true, mode: 'classic', givenGrid, cages: [] };
        }
        if (!Array.isArray(raw.c) || raw.c.length < 1 || raw.c.length > 81) return { valid: false };
        const usedCells = new Set();
        const cages = [];
        for (let i = 0; i < raw.c.length; i++) {
            const entry = raw.c[i];
            if (!Array.isArray(entry) || entry.length < 2 || entry.length > 10) return { valid: false };
            const sum = entry[0];
            if (typeof sum !== 'number' || !Number.isInteger(sum) || sum < 0 || sum > 45) return { valid: false };
            const cells = [];
            for (let j = 1; j < entry.length; j++) {
                const idx = entry[j];
                if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx > 80) return { valid: false };
                if (usedCells.has(idx)) return { valid: false };
                usedCells.add(idx);
                cells.push([Math.floor(idx / 9), idx % 9]);
            }
            cages.push({
                id: i + 1,
                sum: sum === 0 ? null : sum,
                cells,
            });
        }
        return { valid: true, mode: 'killer', givenGrid, cages };
    }

    if (!Array.isArray(raw.r) || !Array.isArray(raw.c)) return { valid: false };
    if (raw.r.length < 1 || raw.r.length > 50 || raw.c.length < 1 || raw.c.length > 50) return { valid: false };
    const rowTexts = [];
    for (let i = 0; i < raw.r.length; i++) {
        const s = raw.r[i];
        if (typeof s !== 'string' || !NONOGRAM_SHARE_CLUE_RE.test(s)) return { valid: false };
        rowTexts.push(s);
    }
    const colTexts = [];
    for (let i = 0; i < raw.c.length; i++) {
        const s = raw.c[i];
        if (typeof s !== 'string' || !NONOGRAM_SHARE_CLUE_RE.test(s)) return { valid: false };
        colTexts.push(s.replace(/ /g, '\n'));
    }
    return {
        valid: true,
        mode: 'nonogram',
        rows: rowTexts.length,
        cols: colTexts.length,
        rowTexts,
        colTexts,
    };
}

function decodeSharedPuzzleHash(hashStr) {
    if (typeof hashStr !== 'string' || !hashStr.startsWith(SHARE_HASH_PREFIX)) return { valid: false };
    if (hashStr.length > SHARE_HASH_MAX_LENGTH) return { valid: false };
    const b64url = hashStr.slice(SHARE_HASH_PREFIX.length);
    const jsonStr = base64UrlToUtf8(b64url);
    if (jsonStr === null) return { valid: false };
    let parsed;
    try {
        parsed = JSON.parse(jsonStr);
    } catch (e) {
        return { valid: false };
    }
    return validateSharedPuzzlePayload(parsed);
}

function canShareCurrentPuzzle() {
    if (state.gameMode === 'nonogram') {
        const ng = state.nonogram;
        if (ng.rows < 1 || ng.rows > 50 || ng.cols < 1 || ng.cols > 50) return false;
        return ng.rowTexts.some(t => t.trim() !== '') || ng.colTexts.some(t => t.trim() !== '');
    }
    if (state.gameMode === 'killer') {
        return state.cages.length >= 1 && state.cages.length <= 81;
    }
    return state.givenGrid.some(row => row.some(v => v > 0));
}

function buildShareUrlForCurrentPuzzle() {
    const mode = state.gameMode;
    const activeDailyKey = mode === 'nonogram'
        ? normalizeDailyKey(state.nonogram.dailyKey, 'nonogram')
        : normalizeDailyKey(state.dailyKey, mode);
    const routeMeta = MODE_SEO_META[mode];
    const routePath = routeMeta ? routeMeta.path : window.location.pathname;
    if (activeDailyKey && activeDailyKey.pack) {
        return {
            ok: true,
            mode,
            isDaily: false,
            isPack: true,
            key: activeDailyKey,
            url: `${window.location.origin}${routePath}#play=${activeDailyKey.pack}-${activeDailyKey.n}`,
        };
    }
    if (activeDailyKey && activeDailyKey.date) {
        return {
            ok: true,
            mode,
            isDaily: true,
            isPack: false,
            key: activeDailyKey,
            url: `${window.location.origin}${routePath}#daily=${activeDailyKey.date}`,
        };
    }
    const payload = serializePuzzleForShare(mode, state.givenGrid, state.cages, state.nonogram);
    if (!payload) return { ok: false, error: 'Cannot share this puzzle yet. Check that clues and cages are valid.' };
    const hash = encodePuzzleToHash(payload);
    if (hash.length > SHARE_HASH_MAX_LENGTH) {
        return { ok: false, error: 'This puzzle is too large to fit in a shareable link.' };
    }
    return { ok: true, mode, isDaily: false, isPack: false, key: activeDailyKey, url: `${window.location.origin}${routePath}${hash}` };
}

function buildShareMessageForCurrentPuzzle(built) {
    const mode = built.mode;
    const modeName = MODE_DISPLAY_NAME[mode] || 'puzzle';
    const isPlayerWin = mode === 'nonogram'
        ? Boolean(state.nonogram.isSolved && state.nonogram.statusText === 'Solved by Player')
        : Boolean(state.isPlayMode && !state.isSolvedView && isBoardSolvedByPlayer());

    if (isPlayerWin) {
        const elapsedMs = mode === 'nonogram' ? state.nonogram.playElapsedMs : state.playElapsedMs;
        const hintsUsed = mode === 'nonogram' ? state.nonogram.playHintsUsed : state.playHintsUsed;
        const summary = formatResultSummary(elapsedMs, hintsUsed);
        if (built.isDaily && built.key && built.key.date) {
            const dateLabel = formatDailyShortLabel(built.key.date);
            return {
                isPlayerWin: true,
                text: `I solved the daily ${modeName}${dateLabel ? ` (${dateLabel})` : ''} ${summary}. Can you beat that?`,
            };
        }
        if (built.isPack && built.key && built.key.pack) {
            const packLabel = formatPackPillLabel(built.key);
            return {
                isPlayerWin: true,
                text: `I solved ${modeName} ${packLabel} ${summary}. Can you beat that?`,
            };
        }
        const levelName = built.key && built.key.gen ? `${formatPackLevelLabel(built.key.gen)} ` : '';
        return {
            isPlayerWin: true,
            text: `I solved this ${levelName}${modeName} ${summary}. Can you beat that?`,
        };
    }

    const normalText = built.isDaily
        ? (DAILY_SHARE_TEXT_BY_MODE[mode] || 'Can you solve this daily puzzle?')
        : (SHARE_TEXT_BY_MODE[mode] || 'Can you solve this puzzle?');
    return { isPlayerWin: false, text: normalText };
}

async function handleSharePuzzleClick() {
    if (state.isLoading || state.isDrawingMode || !canShareCurrentPuzzle()) return;
    const built = buildShareUrlForCurrentPuzzle();
    if (!built.ok) {
        showBanner('warning', built.error, { forceInline: true });
        return;
    }
    const shareMsg = buildShareMessageForCurrentPuzzle(built);
    const isTouchDevice = Boolean(
        (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
        (navigator.maxTouchPoints && navigator.maxTouchPoints > 0)
    );
    if (isTouchDevice && typeof navigator.share === 'function') {
        try {
            await navigator.share({
                title: 'PuzzleSolver',
                text: shareMsg.text,
                url: built.url,
            });
            return;
        } catch (err) {
            if (err && err.name === 'AbortError') {
                return;
            }
        }
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            if (shareMsg.isPlayerWin) {
                await navigator.clipboard.writeText(`${shareMsg.text} ${built.url}`);
                showToast('success', 'Result copied');
            } else {
                await navigator.clipboard.writeText(built.url);
                showToast('success', 'Link copied', 'Anyone who opens it gets this puzzle.');
            }
            return;
        } catch (e) {
            // Fall through to manual copy notice
        }
    }
    showBanner('warning', 'Copy the link below to share this puzzle.', {
        title: 'Clipboard copy was blocked',
        detail: 'Select and copy the link below.',
        forceInline: true,
        shareUrl: built.url,
    });
}

function loadValidatedPuzzleIntoState(decoded, options = {}) {
    const dailyKey = options.dailyKey ? normalizeDailyKey(options.dailyKey, decoded.mode) : null;
    const updateSeoPath = options.updateSeoPath !== false;

    dropSpareJob();

    clearSudokuRevealAnimation();
    clearNonogramRevealAnimation();
    hideUploadError();
    if (state.isDrawingMode) {
        stopDrawMode();
    }

    const targetMode = decoded.mode;
    cancelPendingGuideClose();
    document.body.classList.remove('is-guide-open');
    _isRestoredHomeDraft = false;
    _completedInThisVisit[targetMode] = false;
    _solvedInThisVisit[targetMode] = false;
    closeAllPlayMore();
    const modeChanged = state.gameMode !== targetMode;
    if (modeChanged) {
        flushPlayTimerTick();
        saveDraftToStorage();
        state.gameMode = targetMode;
    }

    if (targetMode === 'nonogram') {
        const ng = state.nonogram;
        if (ng.rowTexts.some(Boolean) || ng.colTexts.some(Boolean)) {
            pushNonogramUndo();
        }
        ng.rows = decoded.rows;
        ng.cols = decoded.cols;
        ng.rowTexts = decoded.rowTexts.slice();
        ng.colTexts = decoded.colTexts.slice();
        ng.uncertainRows.clear();
        ng.uncertainCols.clear();
        ng.serverInvalidRows.clear();
        ng.serverInvalidCols.clear();
        ng.revealedCells.clear();
        ng.selectedPlayCell = null;
        ng.lastPlayCell = null;
        ng.isPlayMode = false;
        ng.playerGrid = [];
        ng.manualClueCross.clear();
        ng.playUndoStack = [];
        ng.hintState = null;
        ng.solutionGrid = null;
        ng.isSolved = false;
        ng.hideSolution = false;
        ng.dailyKey = dailyKey;
        ng.playElapsedMs = 0;
        ng.playHintsUsed = 0;
        ng.lastWinNewBest = false;
        ng.solveMs = null;
        ng.steps = null;
        ng.statusText = 'Input Ready';
        ng.statusKind = 'neutral';
        ng.resultMessage = (dailyKey && (dailyKey.pack || dailyKey.gen))
            ? 'Puzzle loaded. Play it yourself, or click Solve Puzzle.'
            : (dailyKey
                ? 'Daily puzzle loaded. Play it yourself, or click Solve Puzzle.'
                : 'Shared puzzle loaded. Play it yourself, or click Solve Puzzle.');
        renderNonogramAll();
    } else {
        if (modeChanged) {
            const saved = readDraftPayloadFromStorage();
            const slot = saved ? (targetMode === 'classic' ? saved.classic : saved.killer) : null;
            applySudokuDraftToState(slot);
        }
        const prevHasData = state.cages.length > 0 || state.givenGrid.some(row => row.some(v => v > 0));
        const prevSnap = prevHasData ? createSudokuSnapshot() : null;
        const prevUndoStack = state.sudokuUndoStack.slice();

        state.givenGrid = decoded.givenGrid.map(row => row.slice());
        state.cages = targetMode === 'killer' ? cloneCages(decoded.cages) : [];
        state.nextCageId = state.cages.reduce((m, c) => Math.max(m, c.id), 0) + 1;
        state.solutionGrid = null;
        state.selectedCell = null;
        state.selectedCageId = null;
        state.isDrawingMode = false;
        state.drawingCells = [];
        state.drawingSum = null;
        state.expandingCageId = null;
        state.cagesSnapshot = null;
        state.isSolvedView = false;
        state.hideSolvedCells = false;
        state.isPlayMode = false;
        state.playerGrid = createEmptyGrid();
        state.notesGrid = createEmptyNotesGrid();
        state.isNoteMode = false;
        state.wrongCell = null;
        clearActiveHint();
        state.playUndoStack = [];
        state.uncertainCells.clear();
        state.dailyKey = dailyKey;
        state.playElapsedMs = 0;
        state.playHintsUsed = 0;
        state.lastWinNewBest = false;
        state.sudokuUndoStack = prevUndoStack;
        if (prevSnap) {
            state.sudokuUndoStack.push(prevSnap);
            if (state.sudokuUndoStack.length > 40) {
                state.sudokuUndoStack.shift();
            }
        }
        if (cageSumInputEl) cageSumInputEl.value = '';
        if (solveMetaBadgeEl) solveMetaBadgeEl.textContent = '';
        renderAll();
    }

    const homeOverviewEl = getHomeOverviewEl();
    if (homeOverviewEl) homeOverviewEl.classList.add('hidden');
    showGuidePanel(targetMode);
    stripHashFromUrl();
    if (updateSeoPath) {
        syncSeoMetaForMode(targetMode, true);
    }
    saveDraftToStorage();
    return true;
}

function applySharedPuzzleFromHash(hashStr) {
    const decoded = decodeSharedPuzzleHash(hashStr);
    if (!decoded.valid) {
        showBanner('error', 'This link does not contain a valid puzzle.', { forceInline: true });
        return false;
    }

    loadValidatedPuzzleIntoState(decoded, { dailyKey: null, updateSeoPath: true });
    showBanner('info', 'Play it yourself, or let us solve it.', {
        title: 'A puzzle was shared with you',
        detail: 'Play it yourself, or let us solve it.',
        showActions: true,
        forceInline: true,
    });
    return true;
}

async function applyDailyPuzzleFromHash(hashStr) {
    const reqSeq = ++_dailyLoadSeq;
    const todayStr = getTodayLocalDateStr();
    let dateStr = '';
    if (hashStr === DAILY_HASH_TODAY) {
        dateStr = todayStr;
    } else if (hashStr.startsWith(DAILY_HASH_PREFIX)) {
        dateStr = hashStr.slice(DAILY_HASH_PREFIX.length);
    }

    if (!isValidCalendarDateStr(dateStr) || dateStr < DAILY_FIRST_DATE || dateStr > DAILY_LAST_DATE || dateStr > todayStr) {
        stripHashFromUrl();
        showBanner('warning', 'There is no daily puzzle for this date.', { forceInline: true });
        return false;
    }

    const curPath = (window.location.pathname || '/').replace(/\/+$/, '').toLowerCase() || '/';
    const routeMode = pathModeMap[curPath];
    const targetMode = routeMode || state.gameMode;
    const ym = dateStr.slice(0, 7);

    let monthData;
    try {
        monthData = await fetchDailyMonthData(ym);
    } catch (e) {
        if (reqSeq !== _dailyLoadSeq) return false;
        stripHashFromUrl();
        showBanner('error', "Couldn't load the daily puzzle. Please try again.", { forceInline: true });
        return false;
    }

    if (reqSeq !== _dailyLoadSeq) return false;

    const dayEntry = monthData[dateStr];
    const payload = buildDailyPayloadForMode(dayEntry, targetMode);
    const decoded = validateSharedPuzzlePayload(payload);
    if (!decoded.valid) {
        stripHashFromUrl();
        showBanner('error', "Couldn't load the daily puzzle. Please try again.", { forceInline: true });
        return false;
    }

    const rawSol = (dayEntry && dayEntry[targetMode]) ? dayEntry[targetMode].s : null;
    const presetSolution = parseValidatedPresetSolution(rawSol, targetMode, decoded);

    if (isSameDailyPuzzleLoaded(dateStr, targetMode, decoded)) {
        const alreadyActiveOrDone = targetMode === 'nonogram'
            ? (state.nonogram.isPlayMode || state.nonogram.isSolved)
            : (state.isPlayMode || state.isSolvedView);
        stripHashFromUrl();
        if (alreadyActiveOrDone) {
            return true;
        }
    } else {
        loadValidatedPuzzleIntoState(decoded, {
            dailyKey: { date: dateStr, mode: targetMode },
            updateSeoPath: false,
        });
    }

    let started = false;
    if (targetMode === 'nonogram') {
        if (presetSolution) {
            state.nonogram.solutionGrid = presetSolution;
        }
        started = await startNonogramPlayMode();
    } else {
        started = await startPlayMode(presetSolution ? { presetSolution } : {});
    }
    if (!started) {
        showBanner('warning', 'Play it yourself, or let us solve it.', {
            title: 'Daily puzzle loaded',
            detail: 'Play it yourself, or let us solve it.',
            showActions: true,
            forceInline: true,
        });
    }
    return true;
}

async function applyPackPuzzleFromHash(hashStr, options = {}) {
    const reqSeq = ++_dailyLoadSeq;
    const scrollBoard = Boolean(options && options.scrollBoard);
    const rawArg = hashStr.startsWith(PLAY_PACK_HASH_PREFIX)
        ? hashStr.slice(PLAY_PACK_HASH_PREFIX.length)
        : '';
    const match = /^([a-z0-9]+)-([1-9]\d{0,2})$/.exec(rawArg);
    const curPath = (window.location.pathname || '/').replace(/\/+$/, '').toLowerCase() || '/';
    const routeMode = pathModeMap[curPath];
    const targetMode = routeMode || state.gameMode;

    if (!match) {
        stripHashFromUrl();
        showBanner('warning', 'There is no such puzzle.', { forceInline: true });
        return false;
    }

    let level = match[1];
    let n = Number(match[2]);
    const isLegacy = isLegacyPackLevel(targetMode, level);
    if (!(isLegacy || isValidPackLevel(targetMode, level)) || !Number.isInteger(n) || n < 1 || n > 200) {
        stripHashFromUrl();
        showBanner('warning', 'There is no such puzzle.', { forceInline: true });
        return false;
    }

    let packData;
    try {
        packData = await fetchPlayPackData(targetMode);
    } catch (e) {
        if (reqSeq !== _dailyLoadSeq) return false;
        stripHashFromUrl();
        showBanner('error', "Couldn't load the puzzle. Please try again.", { forceInline: true });
        return false;
    }

    if (reqSeq !== _dailyLoadSeq) return false;

    if (isLegacy) {
        const target = resolveLegacyPackLevel(packData, level, n);
        if (target) {
            level = target.pack;
            n = target.n;
            window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${PLAY_PACK_HASH_PREFIX}${level}-${n}`);
        }
    }

    const list = packData.levels && packData.levels[level];
    if (!Array.isArray(list) || n < 1 || n > list.length) {
        stripHashFromUrl();
        showBanner('warning', 'There is no such puzzle.', { forceInline: true });
        return false;
    }

    const built = buildPackPayloadAndSolution(list[n - 1], targetMode);
    const decoded = built ? built.decoded : { valid: false };
    if (!decoded.valid || !built.solutionGrid) {
        stripHashFromUrl();
        showBanner('warning', 'There is no such puzzle.', { forceInline: true });
        return false;
    }

    if (isSamePackPuzzleLoaded(level, n, targetMode, decoded)) {
        const alreadyActiveOrDone = targetMode === 'nonogram'
            ? (state.nonogram.isPlayMode || state.nonogram.isSolved)
            : (state.isPlayMode || state.isSolvedView);
        stripHashFromUrl();
        if (alreadyActiveOrDone) {
            if (scrollBoard) {
                scrollBoardIntoViewIfPhone();
            }
            return true;
        }
    } else {
        loadValidatedPuzzleIntoState(decoded, {
            dailyKey: { pack: level, n, mode: targetMode },
            updateSeoPath: false,
        });
    }

    let started = false;
    if (targetMode === 'nonogram') {
        state.nonogram.solutionGrid = built.solutionGrid;
        started = await startNonogramPlayMode();
    } else {
        started = await startPlayMode({ presetSolution: built.solutionGrid });
    }
    if (!started) {
        showBanner('warning', 'Play it yourself, or let us solve it.', {
            title: 'Puzzle loaded',
            detail: 'Play it yourself, or let us solve it.',
            showActions: true,
            forceInline: true,
        });
    } else if (scrollBoard && reqSeq === _dailyLoadSeq) {
        scrollBoardIntoViewIfPhone();
    }
    return true;
}

// ======================== NEW PUZZLES MADE IN THE BROWSER ========================
// #new=LEVEL: web/gen-classic.js, gen-killer.js and gen-nonogram.js make a puzzle in Web Workers. Several workers start
// with different seeds and the first good puzzle wins. If none is ready in time, a pack puzzle of the level is turned
// into a different one of the same difficulty (makeFallbackPuzzle).
const NEW_PUZZLE_HASH_PREFIX = '#new=';
const GEN_STATS_STORAGE_KEY = 'puzzle_solver_gen_v1';
const GEN_SCRIPT_VERSION = '20261231';
const GEN_DIALOG_DELAY_MS = 300; // nothing is shown for a puzzle that is ready sooner
const GEN_DIALOG_MIN_MS = 400;
let _genRun = null; // the puzzle being made now: { mode, level, jobs, dialogTimer, shownAt, isInitialLink }
let _genSpare = null; // the next one, made after a win: { mode, level, entry, job }

function getNewPuzzleHref(mode, level) {
    const routeMeta = MODE_SEO_META[mode];
    return `${routeMeta ? routeMeta.path : '/'}${NEW_PUZZLE_HASH_PREFIX}${level}`;
}

function _randomUint32() {
    try {
        return window.crypto.getRandomValues(new Uint32Array(1))[0];
    } catch (e) {
        return Math.floor(Math.random() * 4294967296);
    }
}

function _shuffled(items) {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
        const j = _randomUint32() % (i + 1);
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

// The givens, cages and solution must agree with the rules, whoever made the puzzle
function isSolutionByRules(mode, decoded, solutionGrid) {
    if (mode === 'nonogram') return solutionGrid.some(row => row.some(v => v === 1)); // clues are counted from the picture
    const isFullSet = (values) => values.length === 9 && new Set(values).size === 9 && values.every(v => v >= 1 && v <= 9);
    for (const unit of _SUDOKU_UNITS) {
        if (!isFullSet(unit.cells.map(([r, c]) => solutionGrid[r][c]))) return false;
    }
    if (mode === 'classic') return true;
    let covered = 0;
    for (const cage of decoded.cages) {
        const digits = cage.cells.map(([r, c]) => solutionGrid[r][c]);
        if (!cage.sum || new Set(digits).size !== digits.length) return false;
        if (digits.reduce((a, b) => a + b, 0) !== cage.sum) return false;
        covered += digits.length;
    }
    return covered === 81;
}

function buildCheckedNewPuzzle(entry, mode) {
    const built = buildPackPayloadAndSolution(entry, mode);
    if (!built || !built.decoded.valid || !built.solutionGrid) return null;
    return isSolutionByRules(mode, built.decoded, built.solutionGrid) ? built : null;
}

// Runs workers until one returns a valid puzzle. The promise gives the pack-style entry, or null.
function startPuzzleJob(mode, level, workerCount, maxMs) {
    const workers = [];
    let running = 0;
    let isDone = false;
    let timer = null;
    let resolvePromise = null;
    const promise = new Promise(resolve => { resolvePromise = resolve; });
    const finish = (entry) => {
        if (isDone) return;
        isDone = true;
        clearTimeout(timer);
        workers.forEach(w => w.terminate());
        resolvePromise(entry);
    };
    for (let id = 1; id <= workerCount; id++) {
        let worker;
        try {
            worker = new Worker(`/gen-${mode}.js?v=${GEN_SCRIPT_VERSION}`);
        } catch (e) {
            break; // workers are not available
        }
        workers.push(worker);
        running++;
        let hasFailed = false;
        const fail = () => {
            if (hasFailed) return;
            hasFailed = true;
            worker.terminate();
            running--;
            if (running === 0) finish(null);
        };
        worker.onmessage = (e) => {
            const msg = e.data;
            if (!msg || msg.id !== id) return;
            if (msg.ok && buildCheckedNewPuzzle(msg.puzzle, mode)) finish(msg.puzzle);
            else fail();
        };
        worker.onerror = (e) => {
            if (e && e.preventDefault) e.preventDefault();
            fail();
        };
        worker.postMessage({ id, cmd: 'gen', level, seed: _randomUint32(), maxMs });
    }
    if (running === 0) finish(null);
    else timer = setTimeout(() => finish(null), maxMs + 500);
    return { promise, cancel: () => finish(null) };
}

function _firstPuzzleOf(promises) {
    return new Promise(resolve => {
        let left = promises.length;
        promises.forEach(p => p.then(entry => {
            left--;
            if (entry || left === 0) resolve(entry);
        }));
    });
}

function _swapAxisWords(text) {
    const swap = { row: 'column', rows: 'columns', column: 'row', columns: 'rows' };
    return typeof text === 'string' ? text.replace(/\b(rows?|columns?)\b/g, w => swap[w]) : text;
}

// A different puzzle with exactly the same logic: digits renamed, rows, columns and blocks moved, board turned or mirrored
function transformPuzzleEntry(entry, mode) {
    const isTurned = _randomUint32() % 2 === 1; // rows become columns
    if (mode === 'nonogram') {
        let rows = entry.p.map(row => row.split(''));
        const pick = 1 + _randomUint32() % 7; // 0 would leave the picture as it is
        if (pick & 1) rows = rows.map(row => row.slice().reverse());
        if (pick & 2) rows = rows.slice().reverse();
        if (pick & 4) rows = rows[0].map((_, c) => rows.map(row => row[c]));
        return { p: rows.map(row => row.join('')), k: (pick & 4) ? _swapAxisWords(entry.k) : entry.k, d: entry.d };
    }
    let rowOf;
    let colOf;
    let digitOf;
    let complement = false;
    if (mode === 'classic') {
        const lineOrder = () => _shuffled([0, 1, 2]).flatMap(band => _shuffled([0, 1, 2]).map(i => band * 3 + i));
        rowOf = lineOrder();
        colOf = lineOrder();
        digitOf = [0, ..._shuffled([1, 2, 3, 4, 5, 6, 7, 8, 9])];
    } else {
        // Cages keep their shape, so only turning, mirroring and d -> 10 - d are allowed
        const order = (flip) => Array.from({ length: 9 }, (_, i) => (flip ? 8 - i : i));
        rowOf = order(_randomUint32() % 2 === 1);
        colOf = order(_randomUint32() % 2 === 1);
        complement = _randomUint32() % 2 === 1 || (!isTurned && rowOf[0] === 0 && colOf[0] === 0);
        digitOf = Array.from({ length: 10 }, (_, d) => (d === 0 ? 0 : (complement ? 10 - d : d)));
    }
    const newIndex = new Array(81);
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            newIndex[r * 9 + c] = isTurned ? colOf[c] * 9 + rowOf[r] : rowOf[r] * 9 + colOf[c];
        }
    }
    const mapGrid = (text) => {
        const out = new Array(81);
        for (let i = 0; i < 81; i++) out[newIndex[i]] = digitOf[Number(text[i])];
        return out.join('');
    };
    const next = { g: entry.g ? mapGrid(entry.g) : '', s: mapGrid(entry.s), k: isTurned ? _swapAxisWords(entry.k) : entry.k, d: entry.d };
    if (mode === 'killer') {
        next.c = entry.c.map(([sum, ...cells]) => [
            complement ? 10 * cells.length - sum : sum,
            ...cells.map(i => newIndex[i]).sort((a, b) => a - b),
        ]);
    }
    return next;
}

async function makeFallbackPuzzle(mode, level) {
    try {
        const data = await fetchPlayPackData(mode);
        const list = data.levels[level];
        for (let attempt = 0; attempt < 10; attempt++) {
            const source = list[_randomUint32() % list.length];
            const entry = transformPuzzleEntry(source, mode);
            // A symmetric picture can come out unchanged
            const isSame = mode === 'nonogram' ? entry.p.join() === source.p.join() : entry.s === source.s;
            if (!isSame && buildCheckedNewPuzzle(entry, mode)) return entry;
        }
    } catch (e) {
        // No connection, or no pack for this level
    }
    return null;
}

function _closeDialog(dialogEl) {
    if (!dialogEl || !dialogEl.hasAttribute('open')) return;
    if (typeof dialogEl.close === 'function') dialogEl.close();
    else dialogEl.removeAttribute('open');
}

function _openDialog(dialogEl) {
    if (!dialogEl || dialogEl.hasAttribute('open')) return;
    if (typeof dialogEl.showModal === 'function') dialogEl.showModal();
    else dialogEl.setAttribute('open', '');
}

// Stops the puzzle being made, if any. The board on screen stays as it is.
function cancelNewPuzzle() {
    const run = _genRun;
    if (!run) return;
    _genRun = null;
    clearTimeout(run.dialogTimer);
    clearTimeout(run.slowTimer);
    run.jobs.forEach(job => job.cancel());
    _closeDialog(genWaitDialogEl);
}

function cancelNewPuzzleByUser() {
    const run = _genRun;
    if (!run) return;
    cancelNewPuzzle();
    if (window.location.hash.startsWith(NEW_PUZZLE_HASH_PREFIX)) {
        let cameFromSite = false;
        try {
            cameFromSite = run.isInitialLink && Boolean(document.referrer) && new URL(document.referrer).origin === window.location.origin;
        } catch (e) {
            // Unusable referrer
        }
        if (cameFromSite && window.history.length > 1) window.history.back(); // to the level page
        else stripHashFromUrl();
    }
}

function dropSpareJob() {
    if (_genSpare && _genSpare.job) {
        _genSpare.job.cancel();
        _genSpare = null;
    }
}

// After a win the next puzzle of the level is made in the background, with one worker
function prepareNextPuzzle(key) {
    if (!key || !key.gen) return;
    const { mode, gen: level } = key;
    setTimeout(() => {
        if (_genRun || document.visibilityState !== 'visible' || isCurrentGameInProgress() || state.gameMode !== mode) return;
        if (_genSpare && _genSpare.mode === mode && _genSpare.level === level) return;
        dropSpareJob();
        const spare = { mode, level, entry: null, job: startPuzzleJob(mode, level, 1, 20000) };
        _genSpare = spare;
        spare.job.promise.then(entry => {
            spare.entry = entry;
            spare.job = null;
            if (!entry && _genSpare === spare) _genSpare = null;
        });
    }, 1000);
}

async function _makeNewPuzzleEntry(run) {
    const { mode, level } = run;
    const spare = (_genSpare && _genSpare.mode === mode && _genSpare.level === level) ? _genSpare : null;
    if (!spare) dropSpareJob();
    _genSpare = null;
    if (spare && spare.entry) return spare.entry;
    const cores = Number(navigator.hardwareConcurrency) || 2;
    const isCoarse = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    const workerCount = Math.max(1, Math.min(4, cores - 1) - (spare ? 1 : 0));
    if (spare) run.jobs.push(spare.job);
    run.jobs.push(startPuzzleJob(mode, level, workerCount, isCoarse && cores <= 4 ? 12000 : 8000));
    const limit = isCoarse && cores <= 4 ? 12500 : 8500;
    const entry = await Promise.race([
        _firstPuzzleOf(run.jobs.map(job => job.promise)),
        new Promise(resolve => setTimeout(() => resolve(null), limit)),
    ]);
    run.jobs.forEach(job => job.cancel());
    if (entry || run !== _genRun) return entry;
    return makeFallbackPuzzle(mode, level);
}

function _showNewPuzzleWait(run) {
    if (run !== _genRun || !genWaitDialogEl) return;
    run.shownAt = Date.now();
    genWaitTitleEl.textContent = `Making a new ${formatPackLevelLabel(run.level)} puzzle\u2026`;
    genWaitTextEl.textContent = 'It is checked to have exactly one solution.';
    _openDialog(genWaitDialogEl);
    run.slowTimer = setTimeout(() => {
        if (run === _genRun) genWaitTextEl.textContent = 'Still looking for a good one. This can take a few seconds more.';
    }, 4000);
}

async function startNewPuzzle(mode, level, options = {}) {
    if (_genRun && _genRun.mode === mode && _genRun.level === level) return false; // double click
    cancelNewPuzzle();
    const reqSeq = ++_dailyLoadSeq;
    const modeAtStart = state.gameMode;
    const run = { mode, level, jobs: [], dialogTimer: null, slowTimer: null, shownAt: 0, isInitialLink: Boolean(options.isInitialLink) };
    _genRun = run;
    run.dialogTimer = setTimeout(() => _showNewPuzzleWait(run), GEN_DIALOG_DELAY_MS);

    const entry = await _makeNewPuzzleEntry(run);
    if (run !== _genRun) return false;
    clearTimeout(run.dialogTimer);
    if (run.shownAt) {
        const rest = GEN_DIALOG_MIN_MS - (Date.now() - run.shownAt);
        if (rest > 0) await new Promise(resolve => setTimeout(resolve, rest));
        if (run !== _genRun) return false;
    }
    cancelNewPuzzle();
    if (window.location.hash.startsWith(NEW_PUZZLE_HASH_PREFIX)) stripHashFromUrl();
    // Something else was opened in the meantime
    if (reqSeq !== _dailyLoadSeq || state.isLoading || state.gameMode !== modeAtStart) return false;

    const built = entry ? buildCheckedNewPuzzle(entry, mode) : null;
    if (!built) {
        showBanner('error', "Couldn't make a new puzzle. Check your connection and try again.", { forceInline: true });
        return false;
    }
    loadValidatedPuzzleIntoState(built.decoded, { dailyKey: { gen: level, mode, k: entry.k }, updateSeoPath: false });
    let started = false;
    if (mode === 'nonogram') {
        state.nonogram.solutionGrid = built.solutionGrid;
        started = await startNonogramPlayMode();
    } else {
        started = await startPlayMode({ presetSolution: built.solutionGrid });
    }
    if (started && options.scrollBoard && reqSeq === _dailyLoadSeq) scrollBoardIntoViewIfPhone();
    return started;
}

function applyNewPuzzleFromHash(hashStr, options = {}) {
    const level = hashStr.slice(NEW_PUZZLE_HASH_PREFIX.length);
    const curPath = (window.location.pathname || '/').replace(/\/+$/, '').toLowerCase() || '/';
    const mode = pathModeMap[curPath] || state.gameMode;
    if (!isValidPackLevel(mode, level)) {
        stripHashFromUrl();
        showBanner('warning', 'There is no such level.', { forceInline: true });
        return;
    }
    startNewPuzzle(mode, level, { scrollBoard: true, isInitialLink: options.isInitialLink });
}

function hasMovesOnBoard() {
    if (!isCurrentGameInProgress()) return false;
    if (state.gameMode === 'nonogram') return state.nonogram.playerGrid.some(row => row.some(v => v !== -1));
    return state.playerGrid.some(row => row.some(v => v > 0)) || state.notesGrid.some(row => row.some(s => s.size > 0));
}

// From a button on this page: asks first when moves would be lost
function requestNewPuzzle(mode, level) {
    if (state.isLoading || !isValidPackLevel(mode, level)) return;
    if (!hasMovesOnBoard() || !genConfirmDialogEl) {
        startNewPuzzle(mode, level, { scrollBoard: true });
        return;
    }
    genConfirmDialogEl.dataset.mode = mode;
    genConfirmDialogEl.dataset.level = level;
    btnGenConfirmEl.textContent = `New ${formatPackLevelLabel(level)} puzzle`;
    _openDialog(genConfirmDialogEl);
}

// One entry per level: { n: solved puzzles, t: best time in seconds, 0 when unknown }
function recordGeneratedCompletion(key, elapsedMs) {
    const seconds = (Number.isFinite(elapsedMs) && elapsedMs > 0) ? Math.floor(elapsedMs / 1000) : 0;
    try {
        const parsed = JSON.parse(localStorage.getItem(GEN_STATS_STORAGE_KEY) || '{}');
        const map = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
        const statKey = `${key.mode}:${key.gen}`;
        const prev = (map[statKey] && typeof map[statKey] === 'object') ? map[statKey] : {};
        const best = sanitizeNonNegInt(prev.t);
        map[statKey] = {
            n: sanitizeNonNegInt(prev.n) + 1,
            t: best > 0 && seconds > 0 ? Math.min(best, seconds) : (best || seconds),
        };
        localStorage.setItem(GEN_STATS_STORAGE_KEY, JSON.stringify(map));
        return best > 0 && seconds > 0 && seconds < best;
    } catch (e) {
        return false; // blocked storage or unreadable data
    }
}

// Level choice under the upload box, while the board is empty
function updateNewPuzzleRow() {
    if (!newPuzzleRowEl || newPuzzleRowEl.dataset.mode === state.gameMode) return;
    const mode = state.gameMode;
    const levels = PACK_LEVELS_BY_MODE[mode];
    newPuzzleRowEl.dataset.mode = mode;
    newPuzzleRowTitleEl.textContent = `New ${MODE_DISPLAY_NAME[mode]}`;
    newPuzzleRowLinksEl.dataset.count = String(levels.length);
    newPuzzleRowLinksEl.replaceChildren(...levels.map(level => {
        const link = document.createElement('a');
        link.href = getNewPuzzleHref(mode, level);
        link.textContent = formatPackLevelLabel(level);
        link.className = 'np-level';
        bindNextLevelLink(link);
        return link;
    }));
}

function renderHintStepper(stepperEl, level, maxLevel) {
    if (!stepperEl) return;
    if (maxLevel <= 1) {
        stepperEl.classList.add('hidden');
        stepperEl.textContent = '';
        stepperEl.removeAttribute('data-steps');
        stepperEl.setAttribute('aria-label', '');
        return;
    }
    const labels = maxLevel === 2 ? ['Where', 'Answer'] : ['Where', 'Why', 'Answer'];
    stepperEl.textContent = '';
    stepperEl.setAttribute('data-steps', String(maxLevel));
    stepperEl.setAttribute('aria-label', `Step ${level} of ${maxLevel}`);
    labels.forEach((lbl, idx) => {
        const stepNum = idx + 1;
        const item = document.createElement('div');
        item.className = stepNum < level
            ? 'hint-step-item is-done'
            : (stepNum === level ? 'hint-step-item is-current' : 'hint-step-item');
        const bar = document.createElement('div');
        bar.className = 'hint-step-bar';
        const label = document.createElement('span');
        label.className = 'hint-step-label';
        label.textContent = lbl;
        item.appendChild(bar);
        item.appendChild(label);
        stepperEl.appendChild(item);
    });
    stepperEl.classList.remove('hidden');
}

function renderHintLegend(legendEl, items) {
    if (!legendEl) return;
    if (!Array.isArray(items) || items.length === 0) {
        legendEl.classList.add('hidden');
        legendEl.textContent = '';
        return;
    }
    legendEl.textContent = '';
    items.forEach(({ dot, label }) => {
        const item = document.createElement('span');
        item.className = 'hint-legend-item';
        const dotEl = document.createElement('span');
        dotEl.className = 'hint-legend-dot';
        dotEl.setAttribute('data-dot', dot);
        const txtEl = document.createElement('span');
        txtEl.textContent = label;
        item.appendChild(dotEl);
        item.appendChild(txtEl);
        legendEl.appendChild(item);
    });
    legendEl.classList.remove('hidden');
}

// ---- Keep the cells of a hint in view ----
function isHintSheetOpen(panelEl) {
    return Boolean(panelEl && panelEl.classList.contains('is-active') && window.getComputedStyle(panelEl).position === 'fixed');
}

// On phones the open hint is a sheet at the bottom (see .hint-panel in index.html): leave room for it below the page,
// and keep the Nonogram scroller short enough to be fully visible above it.
function syncHintSheetLayout() {
    const panelEl = state.gameMode === 'nonogram' ? nonogramHintPanelEl : classicHintPanelEl;
    const isOpen = isHintSheetOpen(panelEl);
    document.body.classList.toggle('has-hint-sheet', isOpen);
    document.body.style.setProperty('--hint-sheet-space', isOpen ? `${Math.ceil(panelEl.getBoundingClientRect().height) + 16}px` : '0px');
    if (!nonogramBoardScrollEl) return;
    if (isOpen && state.gameMode === 'nonogram') {
        const room = panelEl.getBoundingClientRect().top - getStickyHeaderBottom() - 16;
        nonogramBoardScrollEl.style.maxHeight = `${Math.max(150, Math.floor(room))}px`;
    } else {
        nonogramBoardScrollEl.style.maxHeight = '';
    }
}

// Scroll offset for one axis that shows as many of the given [start, end] ranges as possible, moving as little as possible
function _bestHintScrollOffset(ranges, viewSize, current, maxOffset) {
    const clamp = (v) => Math.max(0, Math.min(maxOffset, v));
    // Number of ranges that are fully visible; when there is none, the visible part of them (always below 1)
    const visibleAt = (offset) => {
        const full = ranges.filter(([a, b]) => a >= offset - 0.5 && b <= offset + viewSize + 0.5).length;
        if (full > 0) return full;
        const shown = ranges.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, offset + viewSize) - Math.max(a, offset)), 0);
        return shown / (1 + ranges.reduce((sum, [a, b]) => sum + b - a, 0));
    };
    const pad = 6;
    let best = clamp(current);
    let bestCount = visibleAt(best);
    for (const [a, b] of ranges) {
        for (const candidate of [clamp(a - pad), clamp(b + pad - viewSize)]) {
            const count = visibleAt(candidate);
            if (count > bestCount || (count === bestCount && Math.abs(candidate - current) < Math.abs(best - current))) {
                best = candidate;
                bestCount = count;
            }
        }
    }
    return best;
}

function scrollHintIntoView(panelEl) {
    if (!panelEl) return;
    const isNonogram = state.gameMode === 'nonogram';
    const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
    const cellRects = [];
    let boardRect = null;
    let stickyToolbarTop = null;
    hideToast(); // the message about the previous hint would cover the top rows

    if (isNonogram) {
        const hint = state.nonogram.hintState ? state.nonogram.hintState.hint : null;
        const cells = (hint && Array.isArray(hint.cells) ? hint.cells : [])
            .map(({ r, c }) => nonogramPlayCells[r] && nonogramPlayCells[r][c])
            .filter(Boolean);
        boardRect = nonogramBoardScrollEl.getBoundingClientRect();
        let toolbarOverlap = 0;
        if (nonogramPlayToolbarEl && !nonogramPlayToolbarEl.classList.contains('hidden')) {
            const tbStyle = window.getComputedStyle(nonogramPlayToolbarEl);
            if (tbStyle.position === 'sticky' || tbStyle.position === 'fixed') {
                const tbRect = nonogramPlayToolbarEl.getBoundingClientRect();
                if (tbRect.top < boardRect.bottom && tbRect.bottom > boardRect.top) {
                    toolbarOverlap = Math.max(0, boardRect.bottom - tbRect.top);
                    stickyToolbarTop = tbRect.top;
                }
            }
        }
        const uncoveredBottom = boardRect.bottom - toolbarOverlap;
        if (cells.length > 0) {
            const gridRect = cells[0].parentElement.getBoundingClientRect();
            const stripW = gridRect.left + nonogramBoardScrollEl.scrollLeft - nonogramBoardGridEl.getBoundingClientRect().left - nonogramBoardScrollEl.scrollLeft;
            const stripH = gridRect.top + nonogramBoardScrollEl.scrollTop - nonogramBoardGridEl.getBoundingClientRect().top - nonogramBoardScrollEl.scrollTop;
            const local = cells.map(el => {
                const rect = el.getBoundingClientRect();
                return { x: rect.left - gridRect.left, y: rect.top - gridRect.top, w: rect.width, h: rect.height };
            });
            const maxX = nonogramBoardScrollEl.scrollWidth - nonogramBoardScrollEl.clientWidth;
            const maxY = nonogramBoardScrollEl.scrollHeight - nonogramBoardScrollEl.clientHeight;
            const visibleViewH = Math.max(24, nonogramBoardScrollEl.clientHeight - stripH - toolbarOverlap);
            const left = _bestHintScrollOffset(local.map(p => [p.x, p.x + p.w]), nonogramBoardScrollEl.clientWidth - stripW, nonogramBoardScrollEl.scrollLeft, maxX);
            const top = _bestHintScrollOffset(local.map(p => [p.y, p.y + p.h]), visibleViewH, nonogramBoardScrollEl.scrollTop, maxY);
            const moveY = top - nonogramBoardScrollEl.scrollTop;
            for (const p of local) {
                const y = gridRect.top + p.y - moveY;
                if (y >= boardRect.top + stripH - 1 && y + p.h <= uncoveredBottom + 1) cellRects.push({ top: y, bottom: y + p.h });
            }
            nonogramBoardScrollEl.scrollTo({ left, top, behavior });
        }
    } else {
        const hint = state.activeHint;
        if (hint) {
            const keys = new Set([
                ...(hint.causeSet || []), ...(hint.affectedSet || []), ...(hint.focusSet || []), ...(hint.errorCellSet || []),
            ]);
            if (hint.targetCell) keys.add(`${hint.targetCell.r},${hint.targetCell.c}`);
            for (const key of keys) {
                const [r, c] = key.split(',').map(Number);
                cellRects.push(cellElements[r][c].getBoundingClientRect());
            }
        }
        boardRect = boardFrameEl.getBoundingClientRect();
    }

    const isSheet = isHintSheetOpen(panelEl);
    const panelRect = panelEl.getBoundingClientRect();
    const topLimit = getStickyHeaderBottom() + 8;
    let bottomLimit = isSheet ? panelRect.top - 8 : (window.innerHeight || document.documentElement.clientHeight) - 10;
    if (isNonogram && stickyToolbarTop !== null && !isSheet) {
        bottomLimit = Math.min(bottomLimit, stickyToolbarTop - 8);
    }
    const room = bottomLimit - topLimit;
    const union = (rects) => rects.length === 0 ? null : {
        top: Math.min(...rects.map(p => p.top)),
        bottom: Math.max(...rects.map(p => p.bottom)),
    };
    // Widest group that fits: board + panel, then board, then cells + panel, then the cells alone
    const cellsRect = union(cellRects);
    const groups = isSheet
        ? [boardRect, cellsRect]
        : [union([boardRect, panelRect]), cellsRect && union([cellsRect, panelRect]), cellsRect || panelRect];
    if (isSheet && cellsRect && boardRect.bottom - boardRect.top > room) {
        // The board does not fit above the sheet: show as much of it as possible, with the hint's cells in view
        const coversRoom = boardRect.top <= topLimit && boardRect.bottom >= bottomLimit;
        const moves = [...(coversRoom ? [0] : []), boardRect.top - topLimit, boardRect.bottom - bottomLimit]
            .filter(d => cellsRect.top - d >= topLimit && cellsRect.bottom - d <= bottomLimit)
            .sort((a, b) => Math.abs(a) - Math.abs(b));
        if (moves.length > 0) {
            if (Math.abs(moves[0]) >= 1) window.scrollBy({ top: moves[0], behavior });
            return;
        }
    }
    const group = groups.find(g => g && g.bottom - g.top <= room) || cellsRect || panelRect;
    let deltaY = 0;
    if (group.top < topLimit || group.bottom - group.top > room) deltaY = group.top - topLimit;
    else if (group.bottom > bottomLimit) deltaY = group.bottom - bottomLimit;
    if (Math.abs(deltaY) >= 1) window.scrollBy({ top: deltaY, behavior });
}

function isPhoneViewport() {
    return getNonogramViewportMode() !== 'desktop'
        || Boolean(window.matchMedia && window.matchMedia('(max-width: 767px)').matches);
}

function isPageReloadNavigation() {
    try {
        if (window.performance && typeof window.performance.getEntriesByType === 'function') {
            const entries = window.performance.getEntriesByType('navigation');
            if (entries && entries.length > 0 && entries[0].type) {
                return entries[0].type === 'reload';
            }
        }
        if (window.performance && window.performance.navigation) {
            return window.performance.navigation.type === 1;
        }
    } catch (e) {
        // Ignore unavailable navigation timing
    }
    return false;
}

function scrollBoardIntoViewIfPhone() {
    if (!isPhoneViewport()) return;
    requestAnimationFrame(() => scrollBoardIntoView());
}

function scrollBoardIntoView() {
    const headerBottom = getStickyHeaderBottom();
    const viewportH = window.innerHeight || document.documentElement.clientHeight;
    const behavior = prefersReducedMotion() ? 'auto' : 'smooth';

    if (document.body.classList.contains('is-playing') && window.matchMedia && window.matchMedia('(max-width: 639px)').matches) {
        const cardEl = state.gameMode === 'nonogram' ? nonogramBoardCardEl : sudokuBoardCardEl;
        const bottomEl = state.gameMode === 'nonogram' ? nonogramPlayToolbarEl : sudokuInputToolsEl;
        if (cardEl && bottomEl) {
            const cardRect = cardEl.getBoundingClientRect();
            const bottomRect = bottomEl.getBoundingClientRect();
            const topLimit = headerBottom > 0 ? headerBottom + 4 : 0;
            if (cardRect.top >= topLimit && bottomRect.bottom <= viewportH) return;
            const deltaY = cardRect.top - topLimit;
            if (Math.abs(deltaY) >= 1) {
                window.scrollBy({ top: deltaY, behavior });
            }
            return;
        }
    }

    const targetEl = state.gameMode === 'nonogram' ? nonogramBoardScrollEl : boardFrameEl;
    if (!targetEl) return;
    const rect = targetEl.getBoundingClientRect();
    const pad = 12;
    const topLimit = headerBottom + pad;
    const bottomLimit = viewportH - pad;
    if (rect.top >= topLimit && rect.bottom <= bottomLimit) return;
    const availableH = bottomLimit - topLimit;
    let deltaY = 0;
    if (rect.height > availableH || rect.top < topLimit) {
        deltaY = rect.top - topLimit;
    } else {
        deltaY = rect.bottom - bottomLimit;
    }
    window.scrollBy({
        top: deltaY,
        behavior,
    });
}

function isCurrentModeEmptyForSample() {
    if (state.gameMode === 'nonogram') {
        const ng = state.nonogram;
        const hasNonogramClues = ng.rowTexts.some(t => t.trim() !== '') || ng.colTexts.some(t => t.trim() !== '');
        return !hasNonogramClues && !ng.isSolved && !ng.isPlayMode;
    }
    const givenCount = state.givenGrid.reduce((acc, row) => acc + row.filter(v => v > 0).length, 0);
    const hasSudokuData = state.gameMode === 'classic' ? (givenCount > 0) : (state.cages.length > 0 || givenCount > 0);
    return !hasSudokuData && !state.isSolvedView && !state.isPlayMode;
}

function showUploadError(message, suggestedMode = null) {
    uploadErrorTextEl.textContent = pointerText(message);
    state.suggestedMode = suggestedMode;
    if (suggestedMode && state.lastUploadedFile) {
        const labels = {
            killer: 'Switch to Killer Sudoku',
            classic: 'Switch to Classic Sudoku',
            nonogram: 'Switch to Nonogram',
        };
        btnSwitchSuggestedModeEl.textContent = labels[suggestedMode] || 'Switch Mode';
        btnSwitchSuggestedModeEl.classList.remove('hidden');
    } else {
        btnSwitchSuggestedModeEl.classList.add('hidden');
    }
    uploadErrorBannerEl.classList.remove('hidden');
    uploadErrorBannerEl.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
}

function hideUploadError() {
    state.suggestedMode = null;
    btnSwitchSuggestedModeEl.classList.add('hidden');
    uploadErrorBannerEl.classList.add('hidden');
}

function createSudokuSnapshot() {
    return {
        givenGrid: state.givenGrid.map(row => row.slice()),
        cages: cloneCages(state.cages),
        nextCageId: state.nextCageId,
        uncertainCells: Array.from(state.uncertainCells),
        dailyKey: normalizeDailyKey(state.dailyKey, state.gameMode),
    };
}

function pushSudokuUndo() {
    state.sudokuUndoStack.push(createSudokuSnapshot());
    if (state.sudokuUndoStack.length > 40) {
        state.sudokuUndoStack.shift();
    }
}

function pushPlayUndo() {
    state.playUndoStack.push({
        playerGrid: state.playerGrid.map(row => row.slice()),
        notesGrid: serializeNotesGrid(state.notesGrid),
    });
    if (state.playUndoStack.length > 40) {
        state.playUndoStack.shift();
    }
}

function findWrongCell() {
    if (!_checkMistakes || !state.isPlayMode || !state.solutionGrid) return null;
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            const v = state.playerGrid[r][c];
            if (v > 0 && v !== state.solutionGrid[r][c]) {
                return { r, c };
            }
        }
    }
    return null;
}

let _flashTimerId = null;
function triggerBoardErrorFlash() {
    if (!boardFrameEl) return;
    boardFrameEl.classList.remove('board-error-flash');
    void boardFrameEl.offsetWidth;
    boardFrameEl.classList.add('board-error-flash');
    if (_flashTimerId) clearTimeout(_flashTimerId);
    _flashTimerId = setTimeout(() => {
        boardFrameEl.classList.remove('board-error-flash');
    }, 680);
}

function clearActiveHint() {
    state.activeHint = null;
}

function isBoardSolvedByPlayer() {
    if (!state.solutionGrid) return false;
    for (let rr = 0; rr < 9; rr++) {
        for (let cc = 0; cc < 9; cc++) {
            const val = state.givenGrid[rr][cc] || state.playerGrid[rr][cc];
            if (val !== state.solutionGrid[rr][cc]) {
                return false;
            }
        }
    }
    return true;
}

function undoSudoku() {
    if (state.isLoading || state.isDrawingMode) return;
    if (state.isPlayMode) {
        if (state.playUndoStack.length === 0) return;
        clearActiveHint();
        const snap = state.playUndoStack.pop();
        state.playerGrid = snap.playerGrid.map(row => row.slice());
        state.notesGrid = deserializeNotesGrid(snap.notesGrid);
        state.wrongCell = findWrongCell();
        const solvedAll = !state.wrongCell && isBoardSolvedByPlayer();
        if (solvedAll) {
            finishSudokuPlayWin();
        } else {
            _completedInThisVisit[state.gameMode] = false;
            state.lastWinNewBest = false;
            solveMetaBadgeEl.textContent = '';
            if (!state.wrongCell) {
                hideBanner();
            } else {
                state.selectedCell = { r: state.wrongCell.r, c: state.wrongCell.c };
            }
        }
        saveDraftToStorage();
        renderAll();
        if (!state.wrongCell && !solvedAll) {
            showBanner('info', 'Move undone');
        }
        return;
    }
    if (state.sudokuUndoStack.length === 0) return;
    const snap = state.sudokuUndoStack.pop();
    state.givenGrid = snap.givenGrid;
    state.cages = snap.cages;
    state.nextCageId = snap.nextCageId;
    state.uncertainCells = new Set(snap.uncertainCells || []);
    state.dailyKey = normalizeDailyKey(snap.dailyKey, state.gameMode);
    state.solutionGrid = null;
    state.isSolvedView = false;
    state.hideSolvedCells = false;
    _solvedInThisVisit[state.gameMode] = false;
    saveDraftToStorage();
    renderAll();
    showBanner('info', 'Move undone');
}

function createNonogramSnapshot() {
    const ng = state.nonogram;
    return {
        rows: ng.rows,
        cols: ng.cols,
        rowTexts: ng.rowTexts.slice(),
        colTexts: ng.colTexts.slice(),
        uncertainRows: Array.from(ng.uncertainRows),
        uncertainCols: Array.from(ng.uncertainCols),
        revealedCells: Array.from(ng.revealedCells),
        dailyKey: normalizeDailyKey(ng.dailyKey, 'nonogram'),
    };
}

function pushNonogramUndo() {
    const ng = state.nonogram;
    const snap = createNonogramSnapshot();
    const top = ng.undoStack[ng.undoStack.length - 1];
    if (top && JSON.stringify(top) === JSON.stringify(snap)) return;
    ng.undoStack.push(snap);
    if (ng.undoStack.length > 40) {
        ng.undoStack.shift();
    }
}

function createEmptyNonogramPlayerGrid(rows, cols) {
    return Array.from({ length: rows }, () => Array(cols).fill(-1));
}

function pushNonogramPlayUndo() {
    const ng = state.nonogram;
    if (!ng.isPlayMode || !Array.isArray(ng.playerGrid)) return;
    const snap = {
        playerGrid: ng.playerGrid.map(row => row.slice()),
        lastPlayCell: ng.lastPlayCell ? { r: ng.lastPlayCell.r, c: ng.lastPlayCell.c } : null,
    };
    const top = ng.playUndoStack[ng.playUndoStack.length - 1];
    if (top && JSON.stringify(top.playerGrid) === JSON.stringify(snap.playerGrid)) return;
    ng.playUndoStack.push(snap);
    if (ng.playUndoStack.length > 80) {
        ng.playUndoStack.shift();
    }
}

function undoNonogram() {
    const ng = state.nonogram;
    _dropNonogramDrag();
    if (state.isLoading) return;
    if (ng.isPlayMode && !ng.isSolved) {
        if (ng.playUndoStack.length === 0) return;
        const snap = ng.playUndoStack.pop();
        ng.playerGrid = snap.playerGrid;
        ng.lastPlayCell = snap.lastPlayCell;
        ng.hintState = null;
        saveDraftToStorage();
        renderNonogramPlayGrid();
        validateNonogramState(false);
        updateControlsUI();
        showBanner('info', 'Move undone');
        return;
    }
    if (ng.undoStack.length === 0) return;
    const snap = ng.undoStack.pop();
    ng.rows = snap.rows;
    ng.cols = snap.cols;
    ng.rowTexts = snap.rowTexts;
    ng.colTexts = snap.colTexts;
    ng.uncertainRows = new Set(snap.uncertainRows || []);
    ng.uncertainCols = new Set(snap.uncertainCols || []);
    ng.revealedCells = new Set(snap.revealedCells || []);
    ng.dailyKey = normalizeDailyKey(snap.dailyKey, 'nonogram');
    ng.serverInvalidRows.clear();
    ng.serverInvalidCols.clear();
    ng.isPlayMode = false;
    ng.playerGrid = [];
    ng.manualClueCross.clear();
    ng.playUndoStack = [];
    ng.hintState = null;
    ng.lastPlayCell = null;
    ng.solutionGrid = null;
    ng.isSolved = false;
    ng.hideSolution = false;
    _solvedInThisVisit.nonogram = false;
    ng.solveMs = null;
    ng.steps = null;
    saveDraftToStorage();
    renderNonogramAll();
    showBanner('info', 'Move undone');
}

function readDraftPayloadFromStorage() {
    try {
        const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object') {
            localStorage.removeItem(DRAFT_STORAGE_KEY);
            return null;
        }
        const savedAt = Number(data.savedAt);
        if (!Number.isFinite(savedAt) || savedAt <= 0 || (Date.now() - savedAt) > DRAFT_TTL_MS) {
            localStorage.removeItem(DRAFT_STORAGE_KEY);
            return null;
        }
        return data;
    } catch (e) {
        return null;
    }
}

function serializeCurrentSudokuDraft() {
    const hasGivens = state.givenGrid.some(row => row.some(v => v > 0));
    const hasCages = state.cages.length > 0;
    const hasSolution = Boolean(state.solutionGrid);
    const hasPlayerActivity = state.isPlayMode && (
        state.playerGrid.some(row => row.some(v => v > 0)) ||
        state.notesGrid.some(row => row.some(s => s.size > 0))
    );
    if (!hasGivens && !hasCages && !hasSolution && !hasPlayerActivity && !state.isPlayMode) {
        return null;
    }
    return {
        givenGrid: state.givenGrid,
        cages: state.cages,
        nextCageId: state.nextCageId,
        uncertainCells: Array.from(state.uncertainCells),
        dailyKey: normalizeDailyKey(state.dailyKey, state.gameMode),
        playElapsedMs: sanitizeNonNegMs(state.playElapsedMs),
        playHintsUsed: sanitizeNonNegInt(state.playHintsUsed),
        lastWinNewBest: Boolean(state.lastWinNewBest && state.isPlayMode && !state.isSolvedView),
        solutionGrid: state.solutionGrid,
        isSolvedView: Boolean(state.isSolvedView && state.solutionGrid),
        hideSolvedCells: Boolean(state.isSolvedView && state.hideSolvedCells),
        solveMetaText: solveMetaBadgeEl ? String(solveMetaBadgeEl.textContent || '') : '',
        isPlayMode: Boolean(state.isPlayMode && !state.isSolvedView && state.solutionGrid),
        playerGrid: state.isPlayMode ? state.playerGrid : createEmptyGrid(),
        notesGrid: state.isPlayMode ? serializeNotesGrid(state.notesGrid) : serializeNotesGrid(createEmptyNotesGrid()),
        isNoteMode: Boolean(state.isPlayMode && state.isNoteMode),
    };
}

function applySudokuDraftToState(sk) {
    state.givenGrid = createEmptyGrid();
    state.solutionGrid = null;
    state.cages = [];
    state.nextCageId = 1;
    state.selectedCell = null;
    state.selectedCageId = null;
    state.isDrawingMode = false;
    state.drawingCells = [];
    state.drawingSum = null;
    state.expandingCageId = null;
    state.cagesSnapshot = null;
    state.isSolvedView = false;
    state.hideSolvedCells = false;
    state.isPlayMode = false;
    state.playerGrid = createEmptyGrid();
    state.notesGrid = createEmptyNotesGrid();
    state.isNoteMode = false;
    state.wrongCell = null;
    clearActiveHint();
    state.playUndoStack = [];
    state.sudokuUndoStack = [];
    state.uncertainCells = new Set();
    state.dailyKey = null;
    state.playElapsedMs = 0;
    state.playHintsUsed = 0;
    state.lastWinNewBest = false;
    if (cageSumInputEl) cageSumInputEl.value = '';
    if (solveMetaBadgeEl) solveMetaBadgeEl.textContent = '';

    if (!sk || typeof sk !== 'object') return;

    if (Array.isArray(sk.givenGrid) && sk.givenGrid.length === 9) {
        state.givenGrid = sk.givenGrid.map(row => Array.isArray(row) && row.length === 9 ? row.map(Number) : Array(9).fill(0));
    }
    if (state.gameMode !== 'classic') {
        if (Array.isArray(sk.cages)) state.cages = sk.cages;
        if (typeof sk.nextCageId === 'number') state.nextCageId = sk.nextCageId;
    }
    state.uncertainCells = new Set(Array.isArray(sk.uncertainCells) ? sk.uncertainCells : []);
    state.dailyKey = normalizeDailyKey(sk.dailyKey, state.gameMode);
    state.solutionGrid = (Array.isArray(sk.solutionGrid) && sk.solutionGrid.length === 9) ? sk.solutionGrid : null;
    state.isSolvedView = Boolean(sk.isSolvedView && state.solutionGrid);
    state.hideSolvedCells = Boolean(state.isSolvedView && sk.hideSolvedCells);
    state.isPlayMode = Boolean(!state.isSolvedView && sk.isPlayMode && state.solutionGrid);
    if (state.isPlayMode) {
        state.playerGrid = (Array.isArray(sk.playerGrid) && sk.playerGrid.length === 9)
            ? sk.playerGrid.map(row => Array.isArray(row) && row.length === 9 ? row.map(Number) : Array(9).fill(0))
            : createEmptyGrid();
        state.notesGrid = deserializeNotesGrid(sk.notesGrid);
        state.isNoteMode = Boolean(sk.isNoteMode);
        state.wrongCell = findWrongCell();
        state.playElapsedMs = sanitizeNonNegMs(sk.playElapsedMs);
        state.playHintsUsed = sanitizeNonNegInt(sk.playHintsUsed);
        state.lastWinNewBest = Boolean(sk.lastWinNewBest && isBoardSolvedByPlayer());
    }
    if (solveMetaBadgeEl) {
        const sanitizeSolveMeta = (raw, fallback) => {
            if (typeof raw !== 'string' || !raw) return fallback;
            if (/\d+(\.\d+)?\s*ms/i.test(raw) || /\b\d+\/405\b/.test(raw)) return fallback;
            return raw;
        };
        if (state.isSolvedView) {
            solveMetaBadgeEl.textContent = sanitizeSolveMeta(sk.solveMetaText, 'Full solution shown');
        } else if (state.isPlayMode && isBoardSolvedByPlayer()) {
            solveMetaBadgeEl.textContent = sanitizeSolveMeta(sk.solveMetaText, 'Solved by Player');
        }
    }
}

function saveDraftToStorage() {
    try {
        const ng = state.nonogram;
        const prev = readDraftPayloadFromStorage() || {};
        const ngSolvedByPlayer = typeof isNonogramSolvedByPlayer === 'function' ? isNonogramSolvedByPlayer() : false;
        const killerSnap = state.gameMode === 'killer' ? serializeCurrentSudokuDraft() : (prev.killer || null);
        const classicSnap = state.gameMode === 'classic' ? serializeCurrentSudokuDraft() : (prev.classic || null);
        const payload = {
            savedAt: Date.now(),
            gameMode: state.gameMode,
            killer: killerSnap,
            classic: classicSnap,
            nonogram: {
                rows: ng.rows,
                cols: ng.cols,
                rowTexts: ng.rowTexts,
                colTexts: ng.colTexts,
                uncertainRows: Array.from(ng.uncertainRows),
                uncertainCols: Array.from(ng.uncertainCols),
                revealedCells: Array.from(ng.revealedCells),
                solutionGrid: ng.solutionGrid,
                isSolved: ng.isSolved,
                dailyKey: normalizeDailyKey(ng.dailyKey, 'nonogram'),
                playElapsedMs: sanitizeNonNegMs(ng.playElapsedMs),
                playHintsUsed: sanitizeNonNegInt(ng.playHintsUsed),
                lastWinNewBest: Boolean(ng.lastWinNewBest && ng.isSolved && ng.statusText === 'Solved by Player'),
                hideSolution: ng.hideSolution,
                solveMs: ng.solveMs,
                steps: ng.steps,
                statusText: ng.statusText,
                isPlayMode: Boolean(ng.isPlayMode && !ng.isSolved && !ngSolvedByPlayer && ng.solutionGrid),
                playerGrid: (ng.isPlayMode && !ng.isSolved && !ngSolvedByPlayer) ? ng.playerGrid : [],
                playTool: ng.playTool || 'fill',
                autoCross: ng.autoCross !== false,
                manualClueCross: (ng.isPlayMode && !ng.isSolved && !ngSolvedByPlayer) ? Array.from(ng.manualClueCross || []) : [],
            },
        };
        localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
        // Ignore storage quota or private mode errors
    }
}

function loadDraftFromStorage(initialModeOverride = null) {
    try {
        const data = readDraftPayloadFromStorage();
        const savedMode = (data && (data.gameMode === 'killer' || data.gameMode === 'classic' || data.gameMode === 'nonogram'))
            ? data.gameMode
            : null;
        const targetMode = (initialModeOverride === 'killer' || initialModeOverride === 'classic' || initialModeOverride === 'nonogram')
            ? initialModeOverride
            : (savedMode || 'killer');
        state.gameMode = targetMode;

        if (!data) return;

        // Refresh inactivity timer on visit while keeping existing saved puzzles intact
        try {
            data.savedAt = Date.now();
            localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(data));
        } catch (e) {
            // Ignore storage quota or private mode errors
        }

        if (targetMode === 'killer') {
            applySudokuDraftToState(data.killer || null);
        } else if (targetMode === 'classic') {
            applySudokuDraftToState(data.classic || null);
        }

        if (data.nonogram) {
            const savedNg = data.nonogram;
            const ng = state.nonogram;
            if (Number.isInteger(savedNg.rows) && savedNg.rows >= 1 && savedNg.rows <= 55) ng.rows = savedNg.rows;
            if (Number.isInteger(savedNg.cols) && savedNg.cols >= 1 && savedNg.cols <= 55) ng.cols = savedNg.cols;
            if (Array.isArray(savedNg.rowTexts)) ng.rowTexts = Array.from({ length: ng.rows }, (_, i) => String(savedNg.rowTexts[i] || ''));
            if (Array.isArray(savedNg.colTexts)) ng.colTexts = Array.from({ length: ng.cols }, (_, i) => String(savedNg.colTexts[i] || ''));
            ng.uncertainRows = new Set(Array.isArray(savedNg.uncertainRows) ? savedNg.uncertainRows : []);
            ng.uncertainCols = new Set(Array.isArray(savedNg.uncertainCols) ? savedNg.uncertainCols : []);
            ng.revealedCells = new Set(Array.isArray(savedNg.revealedCells) ? savedNg.revealedCells : []);
            ng.solutionGrid = Array.isArray(savedNg.solutionGrid) ? savedNg.solutionGrid : null;
            ng.isSolved = Boolean(savedNg.isSolved && ng.solutionGrid);
            ng.dailyKey = normalizeDailyKey(savedNg.dailyKey, 'nonogram');
            ng.playElapsedMs = sanitizeNonNegMs(savedNg.playElapsedMs);
            ng.playHintsUsed = sanitizeNonNegInt(savedNg.playHintsUsed);
            ng.lastWinNewBest = Boolean(savedNg.lastWinNewBest && ng.isSolved && savedNg.statusText === 'Solved by Player');
            ng.hideSolution = Boolean(savedNg.hideSolution);
            ng.solveMs = savedNg.solveMs ?? null;
            ng.steps = savedNg.steps ?? null;
            ng.playTool = savedNg.playTool === 'cross' ? 'cross' : 'fill';
            ng.autoCross = savedNg.autoCross !== false;
            ng.manualClueCross = new Set(Array.isArray(savedNg.manualClueCross) ? savedNg.manualClueCross : []);
            if (savedNg.isPlayMode && !ng.isSolved && ng.solutionGrid) {
                ng.isPlayMode = true;
                ng.playerGrid = (Array.isArray(savedNg.playerGrid) && savedNg.playerGrid.length === ng.rows)
                    ? savedNg.playerGrid.map(row => Array.isArray(row) && row.length === ng.cols ? row.map(v => (v === 0 || v === 1) ? v : -1) : Array(ng.cols).fill(-1))
                    : createEmptyNonogramPlayerGrid(ng.rows, ng.cols);
                ng.statusText = 'Play Mode';
                ng.statusKind = 'neutral';
                ng.resultMessage = `Playing ${ng.rows}\u00d7${ng.cols} puzzle. Left-click/drag to fill, right-click for \u00d7, or click Hint.`;
            } else if (ng.isSolved) {
                ng.isPlayMode = false;
                ng.playerGrid = [];
                ng.statusText = savedNg.statusText === 'Solved by Player' ? 'Solved by Player' : 'Solved';
                ng.statusKind = 'success';
                if (ng.statusText === 'Solved by Player') {
                    ng.resultMessage = buildWinResultDetails('nonogram', ng.dailyKey, ng.playElapsedMs, ng.playHintsUsed, ng.lastWinNewBest).detail;
                } else {
                    ng.playElapsedMs = 0;
                    ng.playHintsUsed = 0;
                    ng.lastWinNewBest = false;
                    ng.resultMessage = (typeof savedNg.resultMessage === 'string' && savedNg.resultMessage && !/\d+(\.\d+)?\s*ms/i.test(savedNg.resultMessage))
                        ? savedNg.resultMessage
                        : `Solved ${ng.rows}\u00d7${ng.cols} puzzle.`;
                }
            } else {
                ng.playElapsedMs = 0;
                ng.playHintsUsed = 0;
                ng.lastWinNewBest = false;
            }
        }
    } catch (e) {
        // Ignore corrupted drafts
    }
}

const MODE_SEO_META = {
    killer: {
        path: '/killer-sudoku-solver',
        title: 'Killer Sudoku Solver from a Photo, Cages & Sums | PuzzleSolver',
        description: 'Upload a photo or screenshot of a Killer Sudoku: the solver reads the dashed cages, corner sums and digits, then solves it or gives step-by-step hints. Free.',
        h1: 'Killer Sudoku Solver: from photo to solution',
        intro: 'Upload a screenshot or photo. We read the cages, sums and digits, then solve the puzzle or guide you step by step.',
    },
    classic: {
        path: '/sudoku-solver',
        title: 'Sudoku Solver from Image or Photo, Step by Step | PuzzleSolver',
        description: 'Upload a Sudoku photo, screenshot or newspaper grid, or type the digits. Get the full solution or hints that explain each step. Free, no sign-up.',
        h1: 'Sudoku Solver: from photo to solution',
        intro: 'Upload a screenshot, a photo or a newspaper grid. We read the digits, then solve the puzzle or guide you step by step.',
    },
    nonogram: {
        path: '/nonogram-solver',
        title: 'Nonogram Solver from Image, Picross Too | PuzzleSolver',
        description: 'Upload a Nonogram or Picross screenshot and the solver reads the row and column clues. See the picture or get hints line by line. Grids up to 35x35.',
        h1: 'Nonogram Solver: from photo to picture',
        intro: 'Upload a Nonogram or Picross puzzle. We read the row and column clues, then reveal the picture or guide you line by line.',
    },
};

function syncSeoMetaForMode(mode, updatePath = false) {
    const meta = MODE_SEO_META[mode];
    if (!meta) return;
    const curPath = (window.location.pathname || '/').replace(/\/+$/, '').toLowerCase() || '/';
    // Preserve homepage canonical/title/H1 on initial load of "/" so "/" and "/killer-sudoku-solver" do not cross-canonicalize
    if (!updatePath && curPath === '/') {
        return;
    }
    const canonicalUrl = `https://puzzlesolver.xyz${meta.path}`;
    document.title = meta.title;
    const setMeta = (selector, attr, val) => {
        const el = document.querySelector(selector);
        if (el) el.setAttribute(attr, val);
    };
    setMeta('meta[name="description"]', 'content', meta.description);
    setMeta('link[rel="canonical"]', 'href', canonicalUrl);
    setMeta('meta[property="og:title"]', 'content', meta.title);
    setMeta('meta[property="og:description"]', 'content', meta.description);
    setMeta('meta[property="og:url"]', 'content', canonicalUrl);
    setMeta('meta[name="twitter:title"]', 'content', meta.title);
    setMeta('meta[name="twitter:description"]', 'content', meta.description);
    const h1El = document.getElementById('page-seo-h1');
    if (h1El && meta.h1) h1El.textContent = meta.h1;
    const introEl = document.getElementById('page-seo-intro');
    if (introEl && meta.intro) introEl.textContent = meta.intro;
    if (heroEl) heroEl.setAttribute('data-mode', mode);
    if (updatePath) {
        if (curPath === '/' || curPath === '/sudoku-solver' || curPath === '/killer-sudoku-solver' || curPath === '/nonogram-solver') {
            window.history.replaceState(null, '', meta.path);
        }
    }
}

function getGuidePanelEl(mode) {
    return document.getElementById(`guide-panel-${mode}`);
}

function getHomeOverviewEl() {
    return document.getElementById('home-overview');
}

function ensureGuidePanel(mode) {
    if (!MODE_SEO_META[mode]) return Promise.resolve(null);
    const existing = getGuidePanelEl(mode);
    if (existing) return Promise.resolve(existing);
    if (guidePanelPromises[mode]) return guidePanelPromises[mode];

    const container = document.getElementById('guide-panels');
    if (!container) return Promise.resolve(null);

    const promise = fetch(MODE_SEO_META[mode].path, { credentials: 'same-origin' })
        .then(res => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.text();
        })
        .then(html => {
            const already = getGuidePanelEl(mode);
            if (already) return already;
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const fetchedPanel = doc.getElementById(`guide-panel-${mode}`);
            if (!fetchedPanel) throw new Error(`Missing guide panel for ${mode}`);
            const imported = document.importNode(fetchedPanel, true);
            imported.className = 'hidden space-y-4';
            container.appendChild(imported);
            return imported;
        })
        .catch(() => {
            delete guidePanelPromises[mode];
            return null;
        });

    guidePanelPromises[mode] = promise;
    return promise;
}

async function showGuidePanel(mode) {
    const target = MODE_SEO_META[mode] ? mode : 'killer';
    GUIDE_MODES.forEach(k => {
        const panel = getGuidePanelEl(k);
        if (panel) panel.classList.add('hidden');
    });
    const loaded = await ensureGuidePanel(target);
    if (state.gameMode !== target) return null;
    GUIDE_MODES.forEach(k => {
        const panel = getGuidePanelEl(k);
        if (panel) panel.classList.toggle('hidden', k !== target || !loaded);
    });
    return loaded;
}

async function scrollToGameGuide(mode) {
    const panel = await showGuidePanel(mode);
    const targetEl = panel || puzzleGuidesEl;
    if (targetEl) {
        cancelPendingGuideClose();
        document.body.classList.add('is-guide-open');
        void targetEl.offsetHeight;
        const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        targetEl.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
        if (!isCurrentModeEmptyForSample()) {
            showBackToBoard();
        }
    }
}

function setGuideDemoStep(demoName, step) {
    const card = document.getElementById(`demo-${demoName}`);
    if (!card) return;
    const isStep2 = String(step) === '2';
    card.classList.toggle('is-step-2', isStep2);
    const activeStepCls = 'guide-step-btn px-2.5 py-1 rounded-md font-semibold bg-white text-indigo-700 shadow-sm';
    const inactiveStepCls = 'guide-step-btn px-2.5 py-1 rounded-md font-medium text-slate-600';
    card.querySelectorAll('.guide-step-btn').forEach(btn => {
        btn.className = btn.dataset.step === String(step) ? activeStepCls : inactiveStepCls;
    });
}

function switchGameMode(newMode, preserveBoard = false) {
    if (state.isLoading || state.gameMode === newMode) return;
    cancelNewPuzzle();
    cancelPendingGuideClose();
    document.body.classList.remove('is-guide-open');
    closeAllPlayMore();
    hideBackToBoard();
    flushPlayTimerTick();
    saveDraftToStorage();
    clearSudokuRevealAnimation();
    clearNonogramRevealAnimation();
    clearActiveHint();
    state.gameMode = newMode;
    hideBanner();
    hideUploadError();
    if (newMode === 'nonogram') {
        sudokuWorkspaceEl.classList.add('hidden');
        nonogramWorkspaceEl.classList.remove('hidden');
        renderNonogramAll();
    } else if (preserveBoard) {
        renderAll();
    } else {
        const saved = readDraftPayloadFromStorage();
        const slot = saved ? (newMode === 'classic' ? saved.classic : saved.killer) : null;
        applySudokuDraftToState(slot);
        renderAll();
    }
    const homeOverviewEl = getHomeOverviewEl();
    if (homeOverviewEl) homeOverviewEl.classList.add('hidden');
    showGuidePanel(newMode);
    syncSeoMetaForMode(newMode, true);
    saveDraftToStorage();
}

function setLoading(isLoading, label = 'Processing...') {
    state.isLoading = isLoading;
    if (state.gameMode === 'nonogram') {
        nonogramLoadingLabelEl.textContent = label;
        nonogramLoadingEl.classList.toggle('hidden', !isLoading);
        loadingOverlayEl.classList.add('hidden');
    } else {
        loadingLabelEl.textContent = label;
        loadingOverlayEl.classList.toggle('hidden', !isLoading);
        nonogramLoadingEl.classList.add('hidden');
    }
    updateControlsUI();
}

// ======================== KHỞI TẠO LƯỚI 9x9 ========================
function initBoardDOM() {
    boardEl.innerHTML = '';
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            const cell = document.createElement('div');
            cell.dataset.r = r;
            cell.dataset.c = c;

            let baseClass = 'relative flex items-center justify-center text-lg sm:text-2xl cursor-pointer transition-colors bg-white ';
            if (r % 3 === 2 && r !== 8) baseClass += 'border-b-2 border-b-slate-800 ';
            if (c % 3 === 2 && c !== 8) baseClass += 'border-r-2 border-r-slate-800 ';
            cell.className = baseClass;

            const digitSpan = document.createElement('span');
            digitSpan.className = 'z-10 leading-none select-none pointer-events-none';
            cell.appendChild(digitSpan);

            const notesGridEl = document.createElement('div');
            notesGridEl.className = 'notes-grid hidden absolute inset-0 grid grid-cols-3 grid-rows-3 p-0.5 pointer-events-none select-none z-10';
            for (let d = 1; d <= 9; d++) {
                const nSpan = document.createElement('span');
                nSpan.className = 'flex items-center justify-center text-[8px] sm:text-[10px] leading-none font-semibold text-slate-500';
                notesGridEl.appendChild(nSpan);
            }
            cell.appendChild(notesGridEl);

            cell.addEventListener('click', () => handleCellClick(r, c));
            boardEl.appendChild(cell);
            cellElements[r][c] = cell;
        }
    }
}

// ======================== VẼ GIAO DIỆN BẢNG & SVG NÉT ĐỨT ========================
function renderAll() {
    renderBoardCells();
    renderCagesSVG();
    updateControlsUI();
}

function renderBoardCells() {
    const drawingSet = new Set(state.drawingCells.map(([r, c]) => `${r},${c}`));
    const cageHeadKeys = new Set();
    if (state.gameMode === 'killer') {
        for (const cage of state.cages) {
            const head = getCageHead(cage.cells);
            if (head) cageHeadKeys.add(`${head[0]},${head[1]}`);
        }
    }
    const selectedCage = state.selectedCageId !== null ? findCageById(state.selectedCageId) : null;
    const selectedCageSet = new Set(selectedCage ? selectedCage.cells.map(([r, c]) => `${r},${c}`) : []);
    const selR = state.selectedCell ? state.selectedCell.r : -1;
    const selC = state.selectedCell ? state.selectedCell.c : -1;
    const selDigit = (selR >= 0 && selC >= 0)
        ? (state.givenGrid[selR][selC] || (state.isPlayMode ? state.playerGrid[selR][selC] : 0))
        : 0;
    const hint = ((state.gameMode === 'classic' || state.gameMode === 'killer') && state.isPlayMode && !state.isSolvedView) ? state.activeHint : null;
    const hintLvl = hint ? (hint.level || hint.maxLevel || 3) : 0;
    const hintMaxLvl = hint ? (hint.maxLevel || 3) : 3;
    const showHintTarget = Boolean(hint && hintLvl >= hintMaxLvl);
    const showHintCause = Boolean(hint && hintLvl >= 2);
    const showHintAffected = Boolean(hint && hintLvl >= hintMaxLvl);
    const showHintUnit = Boolean(hint && hintLvl >= 1);
    const showHintFocus = Boolean(hint && hintLvl === 1 && !hint.unitSet.size && !hint.highlightCageSet.size && hint.focusSet && hint.focusSet.size > 0);
    const isHintNoteStatusVisible = (st) => {
        if (!st || !hint) return false;
        if (st === 'cause') return hintLvl >= 2;
        return hintLvl >= hintMaxLvl;
    };

    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            const cellEl = cellElements[r][c];
            const span = cellEl.children[0];
            const notesEl = cellEl.children[1];
            const key = `${r},${c}`;

            // Reset các màu nền động
            cellEl.classList.remove(
                'bg-white', 'bg-indigo-100', 'bg-indigo-200', 'bg-emerald-100',
                'bg-amber-50', 'bg-amber-100', 'bg-rose-100', 'bg-rose-50', 'bg-slate-100',
                'bg-sky-50', 'bg-sky-100', 'hover:bg-indigo-50',
                'ring-2', 'ring-inset', 'ring-indigo-500', 'ring-emerald-500',
                'ring-amber-400', 'ring-rose-500', 'ring-rose-400', 'ring-sky-500'
            );

            const givenVal = state.givenGrid[r][c];
            const playerVal = state.isPlayMode ? state.playerGrid[r][c] : 0;
            const solvedVal = (state.solutionGrid && state.isSolvedView && !state.hideSolvedCells) ? state.solutionGrid[r][c] : 0;
            const isWrong = _checkMistakes && state.isPlayMode && playerVal > 0 && state.solutionGrid && playerVal !== state.solutionGrid[r][c];

            const isHintErrorCell = Boolean(hint && hint.errorCellSet && hint.errorCellSet.has(key));
            const isHintTarget = Boolean(showHintTarget && hint.targetCell && hint.targetCell.r === r && hint.targetCell.c === c);
            const isHintCause = Boolean(showHintCause && hint.causeSet && hint.causeSet.has(key));
            const isHintAffected = Boolean(showHintAffected && hint.affectedSet && hint.affectedSet.has(key));
            const isHintUnit = Boolean(showHintUnit && hint.unitSet && hint.unitSet.has(key));
            const isHintFocus = Boolean(showHintFocus && hint.focusSet.has(key));

            const isSelectedSingle = state.selectedCell && selR === r && selC === c && state.selectedCageId === null;
            const isInSelectedCage = selectedCageSet.has(key);
            const isDrawingCell = drawingSet.has(key);
            const isUncertainCell = state.uncertainCells.has(key);
            const cellDigit = givenVal || playerVal || solvedVal;
            const isSameDigit = state.isPlayMode && selDigit > 0 && cellDigit === selDigit && !(selR === r && selC === c);
            const isPeer = state.isPlayMode && selR >= 0 && selC >= 0 && !(selR === r && selC === c) && (
                r === selR || c === selC || (Math.floor(r / 3) === Math.floor(selR / 3) && Math.floor(c / 3) === Math.floor(selC / 3))
            );

            if (state.isDrawingMode && isDrawingCell) {
                cellEl.classList.add('bg-emerald-100', 'ring-2', 'ring-inset', 'ring-emerald-500');
            } else if (isWrong || isHintErrorCell) {
                cellEl.classList.add('bg-rose-100', 'ring-2', 'ring-inset', 'ring-rose-500');
            } else if (isHintTarget) {
                cellEl.classList.add('bg-emerald-100', 'ring-2', 'ring-inset', 'ring-emerald-500');
            } else if (isHintCause) {
                cellEl.classList.add('bg-sky-100', 'ring-2', 'ring-inset', 'ring-sky-500');
            } else if (isHintAffected) {
                cellEl.classList.add('bg-rose-50', 'ring-2', 'ring-inset', 'ring-rose-400');
            } else if (isHintFocus) {
                cellEl.classList.add('bg-amber-50', 'ring-2', 'ring-inset', 'ring-amber-400');
            } else if (isHintUnit) {
                cellEl.classList.add(hint && hint.isRule45 ? 'bg-amber-50' : 'bg-sky-50');
            } else if (isInSelectedCage) {
                cellEl.classList.add('bg-indigo-200');
            } else if (isSelectedSingle) {
                cellEl.classList.add('bg-indigo-100', 'ring-2', 'ring-inset', 'ring-indigo-500');
            } else if (isUncertainCell) {
                cellEl.classList.add('bg-amber-100', 'ring-2', 'ring-inset', 'ring-amber-400');
            } else if (isSameDigit) {
                cellEl.classList.add('bg-indigo-100');
            } else if (isPeer) {
                cellEl.classList.add('bg-slate-100');
            } else {
                cellEl.classList.add('bg-white', 'hover:bg-indigo-50');
            }

            span.classList.remove('text-slate-900', 'text-indigo-600', 'text-rose-600', 'font-extrabold', 'font-semibold', 'font-bold', 'hint-digit-preview');
            span.removeAttribute('aria-hidden');
            if (isWrong) {
                span.textContent = String(playerVal);
                span.classList.add('text-rose-600', 'font-extrabold');
                if (notesEl) notesEl.classList.add('hidden');
            } else if (givenVal > 0) {
                span.textContent = String(givenVal);
                span.classList.add('text-slate-900', 'font-extrabold');
                if (notesEl) notesEl.classList.add('hidden');
            } else if (playerVal > 0) {
                span.textContent = String(playerVal);
                span.classList.add('text-indigo-600', 'font-bold');
                if (notesEl) notesEl.classList.add('hidden');
            } else if (solvedVal > 0) {
                span.textContent = String(solvedVal);
                span.classList.add('text-indigo-600', 'font-semibold');
                if (notesEl) notesEl.classList.add('hidden');
            } else {
                span.textContent = '';
                const cellNotes = state.notesGrid[r][c];
                let hasVisibleHintNotes = false;
                if (hint && hint.cellsWithNoteHints && hint.cellsWithNoteHints.has(key)) {
                    for (let d = 1; d <= 9; d++) {
                        if (isHintNoteStatusVisible(hint.noteStatusMap[`${r},${c}:${d}`])) {
                            hasVisibleHintNotes = true;
                            break;
                        }
                    }
                }
                const hasNotesVisible = state.isPlayMode && ((cellNotes && cellNotes.size > 0) || hasVisibleHintNotes);
                if (notesEl && hasNotesVisible) {
                    notesEl.className = state.gameMode === 'killer'
                        ? `notes-grid killer-notes${cageHeadKeys.has(key) ? ' has-cage-sum' : ''} absolute inset-0 grid grid-cols-3 grid-rows-3 pointer-events-none select-none z-10`
                        : 'notes-grid absolute inset-0 grid grid-cols-3 grid-rows-3 p-0.5 pointer-events-none select-none z-10';
                    for (let d = 1; d <= 9; d++) {
                        const nSpan = notesEl.children[d - 1];
                        const rawStatus = hint && hint.noteStatusMap ? hint.noteStatusMap[`${r},${c}:${d}`] : null;
                        const status = isHintNoteStatusVisible(rawStatus) ? rawStatus : null;
                        const showDigit = Boolean(cellNotes && cellNotes.has(d)) || status === 'add';
                        if (status === 'target') {
                            nSpan.className = 'flex items-center justify-center text-[9px] sm:text-[10px] leading-none font-extrabold bg-emerald-200 text-emerald-900 rounded-sm';
                        } else if (status === 'add') {
                            nSpan.className = 'flex items-center justify-center text-[9px] sm:text-[10px] leading-none font-extrabold bg-emerald-100 text-emerald-700 rounded-sm';
                        } else if (status === 'cause') {
                            nSpan.className = 'flex items-center justify-center text-[9px] sm:text-[10px] leading-none font-extrabold bg-sky-200 text-sky-900 rounded-sm';
                        } else if (status === 'remove') {
                            nSpan.className = 'flex items-center justify-center text-[9px] sm:text-[10px] leading-none font-bold bg-rose-100 text-rose-600 line-through rounded-sm';
                        } else {
                            nSpan.className = 'flex items-center justify-center text-[9px] sm:text-[10px] leading-none font-semibold text-slate-500';
                        }
                        nSpan.textContent = showDigit ? String(d) : '';
                    }
                } else {
                    if (notesEl) notesEl.classList.add('hidden');
                    if (isHintTarget && hint.type === 'fill_digit' && hint.digit && hintMaxLvl === 3 && hintLvl === 3) {
                        span.textContent = String(hint.digit);
                        span.classList.add('hint-digit-preview');
                        span.setAttribute('aria-hidden', 'true');
                    }
                }
            }
        }
    }
}

function renderCagesSVG() {
    const S = 100;
    const d = 7.5; // Thụt vào bên trong mỗi vùng để 2 vùng chung biên có 2 đường nét đứt tách biệt

    if (state.gameMode === 'classic') {
        cageSvgEl.innerHTML = '';
        return;
    }

    // Xây dựng danh sách vùng cần vẽ (bao gồm vùng đang tô trực tiếp nếu có)
    const renderList = [];
    for (const cage of state.cages) {
        if (state.isDrawingMode && state.expandingCageId === cage.id) {
            continue; // Vùng đang mở rộng sẽ được vẽ bằng state.drawingCells
        }
        renderList.push({
            id: cage.id,
            sum: cage.sum,
            cells: cage.cells,
            isDrawing: false,
            isSelected: state.selectedCageId === cage.id,
        });
    }

    if (state.isDrawingMode && state.drawingCells.length > 0) {
        renderList.push({
            id: state.expandingCageId || -1,
            sum: state.drawingSum,
            cells: state.drawingCells,
            isDrawing: true,
            isSelected: false,
        });
    }

    const svgNS = 'http://www.w3.org/2000/svg';
    const isSmallBoard = boardFrameEl.clientWidth > 0 && boardFrameEl.clientWidth < 400; // phones: larger cage sums
    cageSvgEl.innerHTML = '';

    // Mask để số mini ở góc trên-trái chen giữa nét đứt, tự động ngắt đoạn đường nét đứt ngay chỗ con số
    const defs = document.createElementNS(svgNS, 'defs');
    const mask = document.createElementNS(svgNS, 'mask');
    mask.setAttribute('id', 'cage-line-mask');

    const maskBg = document.createElementNS(svgNS, 'rect');
    maskBg.setAttribute('x', '0');
    maskBg.setAttribute('y', '0');
    maskBg.setAttribute('width', '900');
    maskBg.setAttribute('height', '900');
    maskBg.setAttribute('fill', 'white');
    mask.appendChild(maskBg);

    const linesGroup = document.createElementNS(svgNS, 'g');
    linesGroup.setAttribute('mask', 'url(#cage-line-mask)');

    const labelsGroup = document.createElementNS(svgNS, 'g');
    const hint = (state.gameMode === 'killer' && state.isPlayMode && !state.isSolvedView) ? state.activeHint : null;

    for (const cage of renderList) {
        if (!cage.cells || cage.cells.length === 0) continue;

        const cellSet = new Set(cage.cells.map(([r, c]) => `${r},${c}`));
        const has = (r, c) => cellSet.has(`${r},${c}`);
        const isErrorCage = Boolean(!cage.isDrawing && hint && hint.errorCageSet && hint.errorCageSet.has(cage.id));
        const isHighlightCage = Boolean(!cage.isDrawing && hint && hint.highlightCageSet && hint.highlightCageSet.has(cage.id));

        let strokeColor = '#475569';
        let strokeWidth = '2.4';
        if (cage.isDrawing) {
            strokeColor = '#059669';
            strokeWidth = '3.2';
        } else if (isErrorCage) {
            strokeColor = '#e11d48';
            strokeWidth = '3.8';
        } else if (isHighlightCage) {
            strokeColor = '#0284c7';
            strokeWidth = '3.8';
        } else if (cage.isSelected) {
            strokeColor = '#4f46e5';
            strokeWidth = '3.2';
        }

        const pathParts = [];
        for (const [r, c] of cage.cells) {
            const x0 = c * S;
            const x1 = (c + 1) * S;
            const y0 = r * S;
            const y1 = (r + 1) * S;

            // Cạnh Trên
            if (!has(r - 1, c)) {
                const lx = has(r, c - 1) ? (has(r - 1, c - 1) ? x0 - d : x0) : (x0 + d);
                const rx = has(r, c + 1) ? (has(r - 1, c + 1) ? x1 + d : x1) : (x1 - d);
                pathParts.push(`M${lx},${y0 + d} L${rx},${y0 + d}`);
            }
            // Cạnh Dưới
            if (!has(r + 1, c)) {
                const lx = has(r, c - 1) ? (has(r + 1, c - 1) ? x0 - d : x0) : (x0 + d);
                const rx = has(r, c + 1) ? (has(r + 1, c + 1) ? x1 + d : x1) : (x1 - d);
                pathParts.push(`M${lx},${y1 - d} L${rx},${y1 - d}`);
            }
            // Cạnh Trái
            if (!has(r, c - 1)) {
                const ty = has(r - 1, c) ? (has(r - 1, c - 1) ? y0 - d : y0) : (y0 + d);
                const by = has(r + 1, c) ? (has(r + 1, c - 1) ? y1 + d : y1) : (y1 - d);
                pathParts.push(`M${x0 + d},${ty} L${x0 + d},${by}`);
            }
            // Cạnh Phải
            if (!has(r, c + 1)) {
                const ty = has(r - 1, c) ? (has(r - 1, c + 1) ? y0 - d : y0) : (y0 + d);
                const by = has(r + 1, c) ? (has(r + 1, c + 1) ? y1 + d : y1) : (y1 - d);
                pathParts.push(`M${x1 - d},${ty} L${x1 - d},${by}`);
            }
        }

        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', pathParts.join(' '));
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', strokeColor);
        path.setAttribute('stroke-width', strokeWidth);
        path.setAttribute('stroke-dasharray', '8,5');
        path.setAttribute('stroke-linecap', 'butt');
        linesGroup.appendChild(path);

        // Vẽ số mini chen giữa đường nét đứt tại góc trên-trái của ô đầu vùng (head)
        const head = getCageHead(cage.cells);
        if (head) {
            const [hr, hc] = head;
            const hasSum = cage.sum !== null && cage.sum !== undefined && cage.sum > 0;
            const labelStr = hasSum ? String(cage.sum) : '?';
            const cutWidth = isSmallBoard ? (labelStr.length >= 2 ? 39 : 24) : (labelStr.length >= 2 ? 34 : 22);
            const isUnreasonableSum = !cage.isDrawing && isCageSumUnreasonable(cage);

            // Khoét trống đường nét đứt ở góc trên-trái ô head
            const hole = document.createElementNS(svgNS, 'rect');
            hole.setAttribute('x', String(hc * S + 2));
            hole.setAttribute('y', String(hr * S + 2));
            hole.setAttribute('width', String(cutWidth));
            hole.setAttribute('height', '24');
            hole.setAttribute('rx', '3');
            hole.setAttribute('fill', 'black');
            mask.appendChild(hole);

            if (isUnreasonableSum) {
                const warnRect = document.createElementNS(svgNS, 'rect');
                warnRect.setAttribute('x', String(hc * S + 2));
                warnRect.setAttribute('y', String(hr * S + 2));
                warnRect.setAttribute('width', String(cutWidth));
                warnRect.setAttribute('height', '24');
                warnRect.setAttribute('rx', '4');
                warnRect.setAttribute('fill', '#fde047');
                warnRect.setAttribute('stroke', '#d97706');
                warnRect.setAttribute('stroke-width', '1.8');
                labelsGroup.appendChild(warnRect);
            }

            const textEl = document.createElementNS(svgNS, 'text');
            textEl.setAttribute('x', String(hc * S + 6));
            textEl.setAttribute('y', String(hr * S + (isSmallBoard ? 23 : 21)));
            textEl.setAttribute('font-family', 'Inter, sans-serif');
            textEl.setAttribute('font-size', isSmallBoard ? '25' : '21');
            textEl.setAttribute('font-weight', isUnreasonableSum ? '800' : '700');
            const labelColor = isUnreasonableSum
                ? '#78350f'
                : (!hasSum
                    ? '#94a3b8'
                    : (isErrorCage ? '#be123c' : (isHighlightCage ? '#0369a1' : (cage.isSelected ? '#3730a3' : '#1e293b'))));
            textEl.setAttribute('fill', labelColor);
            textEl.textContent = labelStr;
            labelsGroup.appendChild(textEl);
        }
    }

    defs.appendChild(mask);
    cageSvgEl.appendChild(defs);
    cageSvgEl.appendChild(linesGroup);
    cageSvgEl.appendChild(labelsGroup);
}

function updateControlsUI() {
    const locked = state.isLoading;
    const isClassic = state.gameMode === 'classic';
    const isNonogram = state.gameMode === 'nonogram';

    if (heroEl) heroEl.setAttribute('data-mode', state.gameMode);
    const hasPuzzleNow = !isCurrentModeEmptyForSample();
    document.body.classList.toggle('has-puzzle', hasPuzzleNow || Boolean(_manualEntry[state.gameMode]));
    if (!hasPuzzleNow) hideBackToBoard();
    updateNewPuzzleRow();

    // Header mode buttons
    const activeModeCls = 'px-2 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all bg-white text-indigo-700 shadow-sm whitespace-nowrap text-center';
    const inactiveModeCls = 'px-2 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all text-slate-600 hover:text-slate-900 whitespace-nowrap text-center';
    btnModeKillerEl.className = state.gameMode === 'killer' ? activeModeCls : inactiveModeCls;
    btnModeClassicEl.className = isClassic ? activeModeCls : inactiveModeCls;
    btnModeNonogramEl.className = isNonogram ? activeModeCls : inactiveModeCls;
    btnModeKillerEl.setAttribute('aria-selected', String(state.gameMode === 'killer'));
    btnModeClassicEl.setAttribute('aria-selected', String(isClassic));
    btnModeNonogramEl.setAttribute('aria-selected', String(isNonogram));

    sudokuWorkspaceEl.classList.toggle('hidden', isNonogram);
    nonogramWorkspaceEl.classList.toggle('hidden', !isNonogram);
    if (!isNonogram && nonogramBoardCardEl) {
        nonogramBoardCardEl.classList.remove('is-edge-board');
    }
    syncBodyPlayClasses();

    if (uploadSubtitleEl) {
        uploadSubtitleEl.innerHTML = 'Drop, paste (<kbd class="px-1.5 py-0.5 text-[11px] bg-slate-100 border border-slate-300 rounded">Ctrl+V</kbd>) or browse &middot; JPG, PNG, WEBP';
    }

    if (isNonogram) {
        uploadTitleEl.textContent = 'Upload a Nonogram Screenshot';
        const ng = state.nonogram;
        if (nonogramWorkspaceEl) {
            nonogramWorkspaceEl.classList.toggle('is-wide-board', ng.cols > 20);
        }
        const isPlay = Boolean(ng.isPlayMode && !ng.isSolved);
        const hasNonogramClues = ng.rowTexts.some(t => t.trim() !== '') || ng.colTexts.some(t => t.trim() !== '');
        const hasPlayerMarks = isPlay && Array.isArray(ng.playerGrid) && ng.playerGrid.some(row => row.some(v => v !== -1));

        if (nonogramToolsCardEl) {
            nonogramToolsCardEl.classList.toggle('is-solved-view', ng.isSolved);
        }
        const ngDk = normalizeDailyKey(ng.dailyKey, 'nonogram');
        const isNonogramDaily = Boolean(ngDk && ngDk.date);
        const ngLevel = ngDk ? (ngDk.pack || ngDk.gen || '') : '';
        const isNonogramPack = Boolean(ngLevel); // from the collection or made here
        const isNonogramLibrary = Boolean(ngDk);
        const isNonogramPlayerWin = Boolean(ng.isSolved && ng.statusText === 'Solved by Player');
        updateBoardBackLink(nonogramBackLinkEl, 'nonogram', ngDk, isPlay || ng.isSolved);
        if (nonogramDailyPillEl) {
            if (ngLevel) {
                nonogramDailyPillEl.textContent = formatPackPillLabel(ngDk);
                nonogramDailyPillEl.classList.remove('hidden');
            } else if (ngDk && ngDk.date) {
                nonogramDailyPillEl.textContent = `Daily \u00b7 ${formatDailyShortLabel(ngDk.date)}`;
                nonogramDailyPillEl.classList.remove('hidden');
            } else {
                nonogramDailyPillEl.textContent = '';
                nonogramDailyPillEl.classList.add('hidden');
            }
        }
        if (nonogramSumRowEl) {
            nonogramSumRowEl.classList.toggle('hidden', !hasNonogramClues);
        }
        if (nonogramStatusCardEl) {
            nonogramStatusCardEl.classList.toggle('hidden', !hasNonogramClues);
        }
        if (nonogramBoardHintEl) {
            nonogramBoardHintEl.classList.toggle('hidden', ng.isSolved || isPlay);
            nonogramBoardHintEl.textContent = pointerText(ng.isSolved
                ? (isNonogramPack
                    ? `Puzzle solved! ${ngDk.gen ? 'Start a new one' : 'Go to the next puzzle'} when you are ready.`
                    : (isNonogramDaily
                        ? 'Puzzle solved! Toggle Hide Solution to see the empty grid.'
                        : 'Puzzle solved! Toggle Hide Solution or click Solve another puzzle to start again.'))
                : (isPlay
                    ? ''
                    : 'Enter space-separated clues per row/column. Leave empty or enter 0 for blank lines.'));
        }
        if (nonogramToolsTitleEl) {
            nonogramToolsTitleEl.textContent = ng.isSolved
                ? (isNonogramPlayerWin ? 'Puzzle complete' : 'Solved')
                : (isPlay ? 'Play' : 'Play, Hint & Solve');
        }
        if (nonogramToolsSubtitleEl) {
            nonogramToolsSubtitleEl.classList.toggle('hidden', isPlay);
            if (ng.isSolved) {
                nonogramToolsSubtitleEl.textContent = isNonogramPlayerWin
                    ? buildWinResultDetails('nonogram', ngDk, ng.playElapsedMs, ng.playHintsUsed, ng.lastWinNewBest).detail
                    : 'Full picture shown';
            } else if (!isPlay) {
                nonogramToolsSubtitleEl.textContent = pointerText('Upload a screenshot above or enter clues, then click Play Puzzle or Solve Puzzle.');
            }
        }

        nonogramPlayToolbarEl.classList.toggle('hidden', !isPlay);
        nonogramSizeBarEl.classList.toggle('hidden', isPlay || ng.isSolved);
        btnNonogramExitPlayEl.classList.toggle('hidden', !isPlay || isNonogramLibrary);
        btnNonogramExitPlayEl.disabled = locked;
        btnNonogramResetPlayEl.classList.toggle('hidden', !isPlay);
        btnNonogramResetPlayEl.disabled = locked || !hasPlayerMarks;
        btnNonogramClearEl.classList.toggle('hidden', isPlay);
        btnNonogramClearEl.disabled = locked;

        const undoCount = isPlay ? ng.playUndoStack.length : ng.undoStack.length;
        btnNonogramUndoEl.disabled = locked || undoCount === 0;
        btnNonogramUndoSideEl.disabled = locked || !isPlay || ng.playUndoStack.length === 0;
        btnNonogramResetSideEl.disabled = locked || !isPlay || !hasPlayerMarks;

        // Fill vs Cross toolbar state
        if (ng.playTool === 'cross') {
            btnNonoToolCrossEl.className = 'px-3 py-1.5 rounded-md text-xs sm:text-sm font-semibold bg-indigo-600 text-white shadow-sm flex items-center gap-1.5 transition-all';
            btnNonoToolFillEl.className = 'px-3 py-1.5 rounded-md text-xs sm:text-sm font-medium text-slate-600 hover:text-slate-900 flex items-center gap-1.5 transition-all';
        } else {
            btnNonoToolFillEl.className = 'px-3 py-1.5 rounded-md text-xs sm:text-sm font-semibold bg-slate-800 text-white shadow-sm flex items-center gap-1.5 transition-all';
            btnNonoToolCrossEl.className = 'px-3 py-1.5 rounded-md text-xs sm:text-sm font-medium text-slate-600 hover:text-slate-900 flex items-center gap-1.5 transition-all';
        }
        if (btnNonoAutoCrossEl && nonoAutoCrossDotEl) {
            const isAutoOn = ng.autoCross !== false;
            btnNonoAutoCrossEl.setAttribute('aria-pressed', String(isAutoOn));
            btnNonoAutoCrossEl.className = isAutoOn
                ? 'px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 flex items-center gap-1.5 transition-all'
                : 'px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-300 bg-white text-slate-500 hover:text-slate-700 flex items-center gap-1.5 transition-all';
            nonoAutoCrossDotEl.className = isAutoOn
                ? 'inline-block w-2 h-2 rounded-full bg-emerald-500'
                : 'inline-block w-2 h-2 rounded-full bg-slate-300';
        }

        // Right-side action buttons
        nonogramHintPanelEl.classList.toggle('hidden', !isPlay);
        nonogramPlayQuickActionsEl.classList.toggle('hidden', !isPlay);
        btnNonogramHintEl.disabled = locked || !isPlay;
        if (btnNonoToolbarHintEl) btnNonoToolbarHintEl.disabled = btnNonogramHintEl.disabled;

        const showPlayStartBtn = !isPlay && !ng.isSolved;
        const canShareNono = canShareCurrentPuzzle();
        btnNonogramPlayEl.classList.toggle('hidden', !showPlayStartBtn);
        btnNonogramPlayEl.disabled = locked || !hasNonogramClues;
        btnNonogramPlayEl.classList.toggle('col-span-2', showPlayStartBtn && canShareNono);
        btnNonogramPlayEl.classList.toggle('col-span-1', !(showPlayStartBtn && canShareNono));
        if (btnNonogramGuideEl) {
            btnNonogramGuideEl.classList.toggle('col-span-2', false);
            btnNonogramGuideEl.classList.toggle('col-span-1', true);
        }
        if (btnNonogramPlayMoreEl) {
            btnNonogramPlayMoreEl.classList.toggle('hidden', !isPlay);
        }
        if (!isPlay && _playMoreOpen.nonogram) {
            setPlayMoreOpen('nonogram', false);
        }
        if (btnShareNonogramEl) {
            btnShareNonogramEl.classList.toggle('hidden', ng.isSolved || !canShareNono);
            btnShareNonogramEl.disabled = locked || !canShareNono;
        }
        if (btnShareNonogramSolvedEl) {
            btnShareNonogramSolvedEl.classList.toggle('hidden', !ng.isSolved || !canShareNono);
            btnShareNonogramSolvedEl.disabled = locked || !canShareNono;
        }
        if (btnShareNonogramSolvedLabelEl) {
            btnShareNonogramSolvedLabelEl.textContent = isNonogramPlayerWin ? 'Share result' : 'Share';
        }

        btnNonogramSolveEl.classList.toggle('hidden', ng.isSolved);
        btnNonogramSolveEl.disabled = locked || !hasNonogramClues;
        const nonoSolveLabelEl = btnNonogramSolveEl.querySelector('span');
        if (nonoSolveLabelEl) {
            nonoSolveLabelEl.textContent = isPlay ? 'Show the solution' : 'Solve Puzzle';
        }
        if (bannerActionsEl) {
            if (isPlay || ng.isSolved || !hasNonogramClues) {
                bannerActionsEl.classList.add('hidden');
            }
            if (btnBannerSolveEl) btnBannerSolveEl.disabled = btnNonogramSolveEl.disabled;
            if (btnBannerPlayEl) btnBannerPlayEl.disabled = btnNonogramPlayEl.disabled;
            if (btnBannerHintEl) btnBannerHintEl.disabled = btnNonogramPlayEl.disabled;
        }
        if (btnTrySampleEl) {
            const showSample = isCurrentModeEmptyForSample();
            btnTrySampleEl.classList.toggle('hidden', !showSample);
            btnTrySampleEl.disabled = locked || isFetchingSample;
        }
        btnNonogramResizeEl.disabled = locked || isPlay;
        btnNonogramNewEl.classList.toggle('hidden', !(ng.isSolved && !isNonogramDaily && !isNonogramPack));
        if (btnMoreDailyNonogramEl) {
            btnMoreDailyNonogramEl.classList.toggle('hidden', !(ng.isSolved && isNonogramDaily));
        }
        if (btnNextLevelNonogramEl) {
            btnNextLevelNonogramEl.classList.toggle('hidden', !(ng.isSolved && isNonogramPack));
            if (isNonogramPack) {
                updateNextLevelLink(btnNextLevelNonogramEl, btnNextLevelNonogramLabelEl, ngDk);
            }
        }
        if (linkAllLevelsNonogramEl) {
            const showAllLevels = isNonogramPack && (isPlay || ng.isSolved);
            linkAllLevelsNonogramEl.classList.toggle('hidden', !showAllLevels);
            if (showAllLevels) {
                linkAllLevelsNonogramEl.setAttribute('href', getPackPagePath('nonogram', ngLevel));
                linkAllLevelsNonogramEl.textContent = formatAllLevelLabel('nonogram', ngLevel);
            }
        }
        if (btnNewGeneratedNonogramEl) {
            const showNew = Boolean(ngDk && ngDk.gen && isPlay);
            btnNewGeneratedNonogramEl.classList.toggle('hidden', !showNew);
            btnNewGeneratedNonogramEl.disabled = locked;
            if (showNew) btnNewGeneratedNonogramEl.textContent = `New ${formatPackLevelLabel(ngDk.gen)} puzzle`;
        }
        if (btnOwnPuzzleNonogramEl) {
            btnOwnPuzzleNonogramEl.classList.toggle('hidden', !(isNonogramLibrary && (isPlay || ng.isSolved)));
        }
        btnNonogramNewTopEl.classList.add('hidden');
        btnNonogramToggleSolutionEl.classList.toggle('hidden', !ng.isSolved);
        btnNonogramToggleSolutionEl.textContent = ng.hideSolution ? 'Show Solution' : 'Hide Solution';
        if (btnNonogramCopyTextEl) {
            btnNonogramCopyTextEl.textContent = ng.isSolved ? 'Copy' : 'Copy Result';
        }
        const canExportNonogram = ng.isSolved || hasPlayerMarks;
        btnNonogramDownloadPngEl.classList.toggle('hidden', !canExportNonogram);
        btnNonogramCopyTextEl.classList.toggle('hidden', !canExportNonogram);
        if (btnPrintNonogramEl) {
            btnPrintNonogramEl.disabled = locked || !hasNonogramClues;
        }
        nonogramExportActionsEl.classList.add('grid-cols-3');
        nonogramExportActionsEl.classList.remove('grid-cols-2');
        nonogramExportActionsEl.classList.toggle('is-print-only', !canExportNonogram);
        nonogramExportActionsEl.classList.toggle('hidden', !(canExportNonogram || hasNonogramClues));

        // Active Hint UI (3 progressive levels)
        const hs = isPlay ? ng.hintState : null;
        if (hs && hs.hint) {
            const h = hs.hint;
            const lvl = hs.level || 1;
            const maxLvl = 3;
            const tone = h.isError ? 'rose' : ((h.isTrial || h.isLookahead) ? 'violet' : 'amber');
            const rawTitle = (lvl === 1 && h.level1Title) ? h.level1Title : h.title;
            const displayTitle = formatHintTitle(rawTitle);
            const rawText = lvl === 1 ? h.level1Msg : (lvl === 2 ? h.level2Msg : h.level3Msg);
            const detailText = lvl >= 2 ? (lvl === 3 && h.level3Detail ? h.level3Detail : h.level2Detail) : '';

            nonogramHintPanelEl.classList.add('is-active');
            nonogramHintPanelEl.setAttribute('data-tone', tone);
            nonogramHintCardEl.classList.remove('hidden');
            setIconElement(nonogramHintIconEl, tone === 'rose' ? 'warning' : 'bulb');
            nonogramHintTitleEl.textContent = displayTitle;
            nonogramHintLevelBadgeEl.textContent = `Step ${lvl} of ${maxLvl}`;
            renderHintStepper(nonogramHintStepperEl, lvl, maxLvl);
            nonogramHintMsgEl.textContent = formatHintText(rawText, rawTitle);

            if (detailText) {
                nonogramHintDetailEl.textContent = detailText;
                nonogramHintDetailEl.classList.remove('hidden');
            } else {
                nonogramHintDetailEl.textContent = '';
                nonogramHintDetailEl.classList.add('hidden');
            }

            if (lvl >= 3 && Array.isArray(h.cells) && h.cells.length > 0) {
                const legendItems = [];
                const hasClear = h.cells.some(c => c.action === 'clear' || h.isError);
                const hasFill = h.cells.some(c => c.action !== 'clear' && !h.isError && !(h.isTrial || h.isLookahead) && c.val === 1);
                const hasCross = h.cells.some(c => c.action !== 'clear' && !h.isError && !(h.isTrial || h.isLookahead) && c.val === 0);
                if (hasFill) legendItems.push({ dot: 'emerald', label: 'Fill' });
                if (hasCross) legendItems.push({ dot: 'amber', label: 'Cross' });
                if (hasClear) legendItems.push({ dot: 'rose', label: 'Clear' });
                renderHintLegend(nonogramHintLegendEl, legendItems);
            } else {
                renderHintLegend(nonogramHintLegendEl, []);
            }

            if (lvl < maxLvl) {
                btnNonogramHintLabelEl.textContent = lvl === 1 ? 'Show why' : 'Show the answer';
                btnNonogramHintEl.setAttribute('data-mode', 'step');
            } else {
                btnNonogramHintLabelEl.textContent = h.isError ? 'Apply fix' : 'Apply hint';
                btnNonogramHintEl.setAttribute('data-mode', 'apply');
            }
        } else {
            nonogramHintPanelEl.classList.remove('is-active');
            nonogramHintPanelEl.removeAttribute('data-tone');
            nonogramHintCardEl.classList.add('hidden');
            nonogramHintDetailEl.classList.add('hidden');
            nonogramHintLevelBadgeEl.textContent = '';
            renderHintStepper(nonogramHintStepperEl, 0, 0);
            renderHintLegend(nonogramHintLegendEl, []);
            btnNonogramHintLabelEl.textContent = 'Get a hint';
            btnNonogramHintEl.setAttribute('data-mode', 'idle');
        }
        syncHintSheetLayout();
        syncPlayTimerState();
        return;
    }

    const wonInPlayMode = state.isPlayMode && !state.isSolvedView && isBoardSolvedByPlayer();
    const showSudokuResultLayout = state.isSolvedView || wonInPlayMode;
    const skDk = normalizeDailyKey(state.dailyKey, state.gameMode);
    const isSudokuDaily = Boolean(skDk && skDk.date);
    const skLevel = skDk ? (skDk.pack || skDk.gen || '') : '';
    const isSudokuPack = Boolean(skLevel); // from the collection or made here
    const isSudokuLibrary = Boolean(skDk);
    updateBoardBackLink(sudokuBackLinkEl, state.gameMode, skDk, state.isPlayMode || showSudokuResultLayout);

    if (sudokuToolsCardEl) {
        sudokuToolsCardEl.classList.toggle('is-solved-view', showSudokuResultLayout);
        const hasCageSelected = !isClassic && !state.isPlayMode && (state.selectedCageId !== null || state.isDrawingMode);
        sudokuToolsCardEl.classList.toggle('has-cage-selected', hasCageSelected);
    }
    if (sudokuDailyPillEl) {
        if (skLevel) {
            sudokuDailyPillEl.textContent = formatPackPillLabel(skDk);
            sudokuDailyPillEl.classList.remove('hidden');
        } else if (skDk && skDk.date) {
            sudokuDailyPillEl.textContent = `Daily \u00b7 ${formatDailyShortLabel(skDk.date)}`;
            sudokuDailyPillEl.classList.remove('hidden');
        } else {
            sudokuDailyPillEl.textContent = '';
            sudokuDailyPillEl.classList.add('hidden');
        }
    }

    // Ẩn/hiện khu vực vùng (Cage Sum, Tô vùng, Xóa vùng) theo chế độ
    const showDrawActions = !isClassic && !state.isPlayMode && state.isDrawingMode;
    cageSumSectionEl.classList.toggle('hidden', isClassic || state.isPlayMode);
    btnDrawCageEl.classList.toggle('hidden', isClassic || state.isPlayMode);
    btnDeleteCageEl.classList.toggle('hidden', isClassic || state.isPlayMode);

    // Toggle number pad <-> Confirm / Cancel / Stop panel, and hide footer buttons during draw mode
    numpadGridEl.classList.toggle('hidden', showDrawActions);
    drawActionsPanelEl.classList.toggle('hidden', !showDrawActions);
    actionsFooterEl.classList.toggle('hidden', showDrawActions);
    sudokuInputToolsEl.classList.toggle('hidden', showDrawActions || showSudokuResultLayout);
    btnEraseDigitEl.disabled = locked || showSudokuResultLayout;
    if (btnNumpadEraseEl) btnNumpadEraseEl.disabled = btnEraseDigitEl.disabled;
    btnEraseDigitEl.classList.toggle('col-span-2', !state.isPlayMode);
    if (state.isPlayMode && state.isNoteMode) {
        btnToggleNoteEl.className = 'py-2.5 px-3 rounded-xl border-2 border-indigo-600 bg-indigo-50 text-indigo-700 font-semibold text-sm shadow-sm flex items-center justify-center gap-2 transition-all';
        noteModeBadgeEl.textContent = 'ON';
        noteModeBadgeEl.className = 'px-1.5 py-0.5 text-[10px] rounded bg-indigo-600 text-white font-bold';
    } else {
        btnToggleNoteEl.className = 'py-2.5 px-3 rounded-xl border border-slate-300 bg-white hover:border-indigo-400 hover:bg-indigo-50 disabled:opacity-45 disabled:cursor-not-allowed text-slate-700 font-semibold text-sm shadow-sm flex items-center justify-center gap-2 transition-all';
        noteModeBadgeEl.textContent = 'OFF';
        noteModeBadgeEl.className = 'px-1.5 py-0.5 text-[10px] rounded bg-slate-200 text-slate-600 font-bold';
    }
    btnToggleNoteEl.classList.toggle('hidden', !state.isPlayMode);
    btnToggleNoteEl.disabled = locked || !state.isPlayMode || showSudokuResultLayout;
    const hideKeypadLabel = !showDrawActions && state.isPlayMode && !state.isNoteMode;
    if (keypadLabelRowEl) {
        keypadLabelRowEl.classList.toggle('hidden', hideKeypadLabel);
    }
    keypadLabelEl.textContent = showDrawActions
        ? 'Cage Actions'
        : (state.isPlayMode && state.isNoteMode ? 'Note mode (1–9)' : 'Digits');
    if (numpadGridEl) {
        numpadGridEl.setAttribute('aria-label', state.isPlayMode && state.isNoteMode ? 'Note pad' : 'Digit pad');
    }
    updateNumpadDigitCounts();

    // Cage Sum is editable both when selecting a whole cage OR while actively drawing a cage
    const canAssignSum = !isClassic && !state.isPlayMode && !locked && !state.isSolvedView && (
        (state.isDrawingMode && state.drawingCells.length > 0) ||
        (!state.isDrawingMode && state.selectedCageId !== null)
    );
    cageSumInputEl.disabled = !canAssignSum;
    btnAssignSumEl.disabled = !canAssignSum;

    if (state.isDrawingMode) {
        const count = state.drawingCells.length;
        if (count > 0) {
            cageSelectionBadgeEl.textContent = `Drawing cage (${count} ${count === 1 ? 'cell' : 'cells'}) — enter sum`;
            cageSelectionBadgeEl.className = 'text-xs font-semibold text-emerald-700';
        } else {
            cageSelectionBadgeEl.textContent = 'Select cells to start a cage';
            cageSelectionBadgeEl.className = 'text-xs font-medium text-slate-500';
        }
    } else if (state.selectedCageId !== null) {
        const selectedCage = findCageById(state.selectedCageId);
        if (selectedCage) {
            const count = selectedCage.cells.length;
            cageSelectionBadgeEl.textContent = `Cage selected (${count} ${count === 1 ? 'cell' : 'cells'})`;
            cageSelectionBadgeEl.className = 'text-xs font-semibold text-indigo-600';
        }
    } else if (state.selectedCell) {
        cageSelectionBadgeEl.textContent = pointerText(`Cell (${state.selectedCell.r + 1}, ${state.selectedCell.c + 1}) — click again to select cage`);
        cageSelectionBadgeEl.className = 'text-xs font-medium text-slate-500';
    } else {
        cageSelectionBadgeEl.textContent = 'No cage selected';
        cageSelectionBadgeEl.className = 'text-xs font-medium text-slate-600';
    }

    // Delete Cage works when either a cage or a caged cell is selected
    const activeCageForDelete = state.selectedCageId !== null
        ? findCageById(state.selectedCageId)
        : (state.selectedCell ? findCageByCell(state.selectedCell.r, state.selectedCell.c) : null);

    const givenCount = state.givenGrid.reduce((acc, row) => acc + row.filter(v => v > 0).length, 0);
    const hasSudokuData = isClassic ? (givenCount > 0) : (state.cages.length > 0 || givenCount > 0);
    const hasPlayerActivity = state.isPlayMode && (
        state.playerGrid.some(row => row.some(v => v > 0)) ||
        state.notesGrid.some(row => row.some(s => s.size > 0))
    );
    const undoCount = state.isPlayMode ? state.playUndoStack.length : state.sudokuUndoStack.length;

    btnDrawCageEl.disabled = locked || state.isDrawingMode || state.isSolvedView || state.isPlayMode;
    boardEl.classList.toggle('drawing-active', !isClassic && state.isDrawingMode);
    btnDeleteCageEl.disabled = locked || state.isDrawingMode || state.isSolvedView || state.isPlayMode || !activeCageForDelete;
    btnUndoSudokuEl.disabled = locked || state.isDrawingMode || state.isSolvedView || undoCount === 0;
    btnUndoSudokuEl.classList.toggle('hidden', state.isSolvedView);
    btnUndoPlaySideEl.disabled = locked || state.isSolvedView || state.playUndoStack.length === 0;
    btnResetPlayEl.classList.toggle('hidden', !state.isPlayMode || state.isSolvedView);
    btnResetPlayEl.disabled = locked || !hasPlayerActivity;
    btnResetPlaySideEl.disabled = locked || !hasPlayerActivity;
    btnExitPlayEl.classList.toggle('hidden', !state.isPlayMode || state.isSolvedView || isSudokuLibrary);
    btnExitPlayEl.disabled = locked;
    playQuickActionsEl.classList.toggle('hidden', !state.isPlayMode || state.isSolvedView);

    const showSudokuHintPanel = (isClassic || state.gameMode === 'killer') && state.isPlayMode && !state.isSolvedView && !wonInPlayMode;
    classicHintPanelEl.classList.toggle('hidden', !showSudokuHintPanel);
    btnClassicHintEl.disabled = locked || !showSudokuHintPanel;
    if (showSudokuHintPanel && state.activeHint) {
        const ah = state.activeHint;
        const maxLvl = ah.maxLevel || 3;
        const lvl = Math.min(ah.level || maxLvl, maxLvl);
        const tone = ah.type === 'fix_wrong' ? 'rose' : (ah.isFallback ? 'violet' : 'amber');

        let activeTitle = ah.title;
        let activeMsg = ah.message;
        let activeFormula = ah.formula || '';
        if (maxLvl === 3) {
            if (lvl === 1) {
                activeTitle = ah.level1Title || 'Hint \u00b7 Where to Look';
                activeMsg = ah.level1Msg || ah.message;
                activeFormula = '';
            } else if (lvl === 2) {
                activeTitle = ah.level2Title || ah.title;
                activeMsg = ah.level2Msg || ah.message;
                activeFormula = ah.level2Formula || '';
            }
        } else if (maxLvl === 2 && lvl === 1) {
            activeTitle = ah.level1Title || ah.title;
            activeMsg = ah.level1Msg || ah.message;
            activeFormula = '';
        }

        classicHintPanelEl.classList.add('is-active');
        classicHintPanelEl.setAttribute('data-tone', tone);
        classicHintCardEl.classList.remove('hidden');
        setIconElement(classicHintIconEl, tone === 'rose' ? 'warning' : 'bulb');
        classicHintTitleEl.textContent = formatHintTitle(activeTitle);
        classicHintLevelBadgeEl.textContent = maxLvl > 1 ? `Step ${lvl} of ${maxLvl}` : '';
        renderHintStepper(classicHintStepperEl, lvl, maxLvl);
        classicHintMsgEl.textContent = formatHintText(activeMsg, activeTitle);

        const isFormulaTautology = /^\s*(\d+)\s*=\s*\1\s*$/.test(activeFormula);
        if (activeFormula && !isFormulaTautology) {
            classicHintFormulaEl.textContent = activeFormula;
            classicHintFormulaEl.classList.remove('hidden');
        } else {
            classicHintFormulaEl.textContent = '';
            classicHintFormulaEl.classList.add('hidden');
        }

        if (lvl >= 2) {
            const showTarget = lvl >= maxLvl;
            const showAffected = lvl >= maxLvl;
            const targetKey = (showTarget && ah.targetCell) ? `${ah.targetCell.r},${ah.targetCell.c}` : '';
            const isWrongAt = (r, c) => Boolean(
                _checkMistakes && state.playerGrid[r][c] > 0 && state.solutionGrid && state.playerGrid[r][c] !== state.solutionGrid[r][c]
            );
            const isErrorAt = (r, c, key) => Boolean(
                isWrongAt(r, c) || (ah.errorCellSet && ah.errorCellSet.has(key))
            );
            const isCellEmptyAt = (r, c) => state.givenGrid[r][c] === 0 && state.playerGrid[r][c] === 0;
            const parseKey = (key) => {
                const [rs, cs] = key.split(',');
                return [Number(rs), Number(cs)];
            };
            const isNoteVisible = (mapKey, st) => {
                const [cellKey, dStr] = mapKey.split(':');
                const [nr, nc] = parseKey(cellKey);
                if (!isCellEmptyAt(nr, nc)) return false;
                if (st === 'add') return true;
                return Boolean(state.notesGrid[nr][nc] && state.notesGrid[nr][nc].has(Number(dStr)));
            };

            let hasVisibleCauseCell = false;
            if (ah.causeSet && ah.causeSet.size > 0) {
                for (const key of ah.causeSet) {
                    const [cr, cc] = parseKey(key);
                    if (!isErrorAt(cr, cc, key) && key !== targetKey) {
                        hasVisibleCauseCell = true;
                        break;
                    }
                }
            }
            let hasVisibleUnitSkyCell = false;
            if (!hasVisibleCauseCell && !ah.isRule45 && ah.unitSet && ah.unitSet.size > 0) {
                for (const key of ah.unitSet) {
                    const [ur, uc] = parseKey(key);
                    const isAff = showAffected && ah.affectedSet && ah.affectedSet.has(key);
                    if (!isErrorAt(ur, uc, key) && key !== targetKey && !isAff) {
                        hasVisibleUnitSkyCell = true;
                        break;
                    }
                }
            }
            let hasVisibleCauseNote = false;
            let hasVisibleAnswerNote = false;
            let hasVisibleRemoveNote = false;
            if (ah.noteStatusMap) {
                for (const [mapKey, st] of Object.entries(ah.noteStatusMap)) {
                    if (!isNoteVisible(mapKey, st)) continue;
                    if (st === 'cause') {
                        hasVisibleCauseNote = true;
                    } else if (lvl >= maxLvl && (st === 'target' || st === 'add')) {
                        hasVisibleAnswerNote = true;
                    } else if (lvl >= maxLvl && st === 'remove') {
                        hasVisibleRemoveNote = true;
                    }
                }
            }
            const hasSkyCageOutline = Boolean(
                !isClassic && ah.highlightCageSet && ah.highlightCageSet.size > 0 &&
                state.cages.some(cage =>
                    cage.cells && cage.cells.length > 0 &&
                    ah.highlightCageSet.has(cage.id) &&
                    !(ah.errorCageSet && ah.errorCageSet.has(cage.id))
                )
            );
            const hasVisibleTargetCell = Boolean(
                showTarget && ah.targetCell && !isErrorAt(ah.targetCell.r, ah.targetCell.c, targetKey)
            );
            let hasVisibleAffectedCell = false;
            if (showAffected && ah.affectedSet && ah.affectedSet.size > 0) {
                for (const key of ah.affectedSet) {
                    const [ar, ac] = parseKey(key);
                    const isCause = ah.causeSet && ah.causeSet.has(key);
                    if (!isErrorAt(ar, ac, key) && key !== targetKey && !isCause) {
                        hasVisibleAffectedCell = true;
                        break;
                    }
                }
            }
            const hasVisibleErrorCell = Boolean(ah.errorCellSet && ah.errorCellSet.size > 0);
            const hasErrorCageOutline = Boolean(
                !isClassic && ah.errorCageSet && ah.errorCageSet.size > 0 &&
                state.cages.some(cage => cage.cells && cage.cells.length > 0 && ah.errorCageSet.has(cage.id))
            );

            const hasBlueReason = hasVisibleCauseCell || hasVisibleUnitSkyCell || hasVisibleCauseNote || hasSkyCageOutline;
            const hasGreenAnswer = hasVisibleTargetCell || hasVisibleAnswerNote;
            const hasRedRemove = hasVisibleAffectedCell || hasVisibleRemoveNote || hasVisibleErrorCell || hasErrorCageOutline;
            const legendItems = [];
            if (hasBlueReason) legendItems.push({ dot: 'sky', label: 'Reason' });
            if (hasGreenAnswer) legendItems.push({ dot: 'emerald', label: 'Answer' });
            if (hasRedRemove) legendItems.push({ dot: 'rose', label: 'Remove' });
            renderHintLegend(classicHintLegendEl, legendItems);
        } else {
            renderHintLegend(classicHintLegendEl, []);
        }

        if (lvl < maxLvl) {
            btnClassicHintLabelEl.textContent = (maxLvl === 3 && lvl === 1) ? 'Show why' : 'Show the answer';
            btnClassicHintEl.setAttribute('data-mode', 'step');
        } else {
            btnClassicHintLabelEl.textContent = ah.type === 'fix_wrong'
                ? 'Apply fix'
                : (ah.type === 'normalize_notes' ? 'Fill in notes' : 'Apply hint');
            btnClassicHintEl.setAttribute('data-mode', 'apply');
        }
    } else {
        classicHintPanelEl.classList.remove('is-active');
        classicHintPanelEl.removeAttribute('data-tone');
        classicHintCardEl.classList.add('hidden');
        classicHintLevelBadgeEl.textContent = '';
        classicHintFormulaEl.classList.add('hidden');
        renderHintStepper(classicHintStepperEl, 0, 0);
        renderHintLegend(classicHintLegendEl, []);
        btnClassicHintLabelEl.textContent = 'Get a hint';
        btnClassicHintEl.setAttribute('data-mode', 'idle');
    }
    syncHintSheetLayout();

    const hidePlayBtn = state.isPlayMode || state.isSolvedView;
    const canShareSudoku = canShareCurrentPuzzle();
    const showSudokuPlayMore = state.isPlayMode && !showSudokuResultLayout;
    btnPlayPuzzleEl.classList.toggle('hidden', hidePlayBtn);
    btnPlayPuzzleEl.disabled = locked || state.isDrawingMode || !hasSudokuData;
    btnPlayPuzzleEl.classList.toggle('col-span-2', !hidePlayBtn && canShareSudoku);
    btnPlayPuzzleEl.classList.toggle('col-span-1', !(!hidePlayBtn && canShareSudoku));
    if (btnSudokuGuideEl) {
        btnSudokuGuideEl.classList.toggle('col-span-2', false);
        btnSudokuGuideEl.classList.toggle('col-span-1', true);
    }
    if (btnPlayMoreEl) {
        btnPlayMoreEl.classList.toggle('hidden', !showSudokuPlayMore);
    }
    if (!showSudokuPlayMore && _playMoreOpen.sudoku) {
        setPlayMoreOpen('sudoku', false);
    }
    if (btnShareSudokuEl) {
        btnShareSudokuEl.classList.toggle('hidden', showSudokuResultLayout || !canShareSudoku);
        btnShareSudokuEl.disabled = locked || state.isDrawingMode || !canShareSudoku;
    }
    if (btnShareSudokuSolvedEl) {
        btnShareSudokuSolvedEl.classList.toggle('hidden', !showSudokuResultLayout || !canShareSudoku);
        btnShareSudokuSolvedEl.disabled = locked || !canShareSudoku;
    }
    if (btnShareSudokuSolvedLabelEl) {
        btnShareSudokuSolvedLabelEl.textContent = wonInPlayMode ? 'Share result' : 'Share';
    }

    btnToggleSolutionEl.classList.toggle('hidden', !state.isSolvedView);
    btnToggleSolutionEl.textContent = state.hideSolvedCells ? 'Show Solution' : 'Hide Solution';
    if (btnPlayAgainSudokuEl) {
        btnPlayAgainSudokuEl.classList.toggle('hidden', !wonInPlayMode);
        btnPlayAgainSudokuEl.disabled = locked;
    }
    if (btnCopySudokuTextEl) {
        btnCopySudokuTextEl.textContent = showSudokuResultLayout ? 'Copy' : 'Copy Grid';
    }

    const hasAnySudokuContent = showSudokuResultLayout || hasSudokuData || hasPlayerActivity;
    const hasSudokuPrintContent = givenCount > 0 || state.cages.length > 0;
    sudokuExportActionsEl.classList.add('grid-cols-3');
    sudokuExportActionsEl.classList.remove('grid-cols-2');
    sudokuExportActionsEl.classList.toggle('hidden', !hasAnySudokuContent);
    if (btnPrintSudokuEl) {
        btnPrintSudokuEl.disabled = locked || !hasSudokuPrintContent;
    }

    // Solve / Solve New visibility
    btnSolveManualEl.classList.toggle('hidden', state.isSolvedView);
    btnSolveManualEl.disabled = locked || state.isDrawingMode || !hasSudokuData;
    const skSolveLabelEl = btnSolveManualEl.querySelector('span');
    if (skSolveLabelEl) {
        skSolveLabelEl.textContent = showSudokuPlayMore ? 'Show the solution' : 'Solve Puzzle';
    }
    if (bannerActionsEl) {
        if (state.isPlayMode || state.isSolvedView || !hasSudokuData) {
            bannerActionsEl.classList.add('hidden');
        }
        if (btnBannerSolveEl) btnBannerSolveEl.disabled = btnSolveManualEl.disabled;
        if (btnBannerPlayEl) btnBannerPlayEl.disabled = btnPlayPuzzleEl.disabled;
        if (btnBannerHintEl) btnBannerHintEl.disabled = btnPlayPuzzleEl.disabled;
    }
    if (btnTrySampleEl) {
        const showSample = isCurrentModeEmptyForSample();
        btnTrySampleEl.classList.toggle('hidden', !showSample);
        btnTrySampleEl.disabled = locked || isFetchingSample;
    }
    btnNewPuzzleEl.classList.toggle('hidden', !(showSudokuResultLayout && !isSudokuDaily && !isSudokuPack));
    if (btnMoreDailySudokuEl) {
        btnMoreDailySudokuEl.classList.toggle('hidden', !(showSudokuResultLayout && isSudokuDaily));
    }
    if (btnNextLevelSudokuEl) {
        btnNextLevelSudokuEl.classList.toggle('hidden', !(showSudokuResultLayout && isSudokuPack));
        if (isSudokuPack) {
            updateNextLevelLink(btnNextLevelSudokuEl, btnNextLevelSudokuLabelEl, skDk);
        }
    }
    if (linkAllLevelsSudokuEl) {
        const showAllLevels = isSudokuPack && (state.isPlayMode || showSudokuResultLayout);
        linkAllLevelsSudokuEl.classList.toggle('hidden', !showAllLevels);
        if (showAllLevels) {
            linkAllLevelsSudokuEl.setAttribute('href', getPackPagePath(state.gameMode, skLevel));
            linkAllLevelsSudokuEl.textContent = formatAllLevelLabel(state.gameMode, skLevel);
        }
    }
    if (btnNewGeneratedSudokuEl) {
        const showNew = Boolean(skDk && skDk.gen && state.isPlayMode && !showSudokuResultLayout);
        btnNewGeneratedSudokuEl.classList.toggle('hidden', !showNew);
        btnNewGeneratedSudokuEl.disabled = locked;
        if (showNew) btnNewGeneratedSudokuEl.textContent = `New ${formatPackLevelLabel(skDk.gen)} puzzle`;
    }
    if (btnOwnPuzzleSudokuEl) {
        btnOwnPuzzleSudokuEl.classList.toggle('hidden', !(isSudokuLibrary && (state.isPlayMode || showSudokuResultLayout)));
    }
    if (btnToggleMistakesEl) {
        const showMistakesToggle = state.isPlayMode && !showSudokuResultLayout;
        btnToggleMistakesEl.classList.toggle('hidden', !showMistakesToggle);
        btnToggleMistakesEl.setAttribute('aria-pressed', String(_checkMistakes));
        btnToggleMistakesEl.textContent = _checkMistakes ? 'Show mistakes: On' : 'Show mistakes: Off';
    }
    btnNewPuzzleTopEl.classList.add('hidden');
    btnClearBoardEl.classList.toggle('hidden', state.isSolvedView || state.isPlayMode);

    const hasWrong = state.isPlayMode && state.wrongCell !== null;
    const hasPlayerEntries = state.isPlayMode && state.playerGrid.some(row => row.some(v => v > 0));
    const hasUnreasonableSum = state.gameMode === 'killer' && state.cages.some(c => isCageSumUnreasonable(c));
    const hasNeedsCheck = state.uncertainCells.size > 0 || hasUnreasonableSum;
    const showLegend = state.isSolvedView || state.isPlayMode || hasNeedsCheck;
    solutionLegendEl.classList.toggle('hidden', !showLegend);
    legendSolvedEl.classList.toggle('hidden', !(state.isSolvedView || hasPlayerEntries || state.isPlayMode));
    legendSolvedTextEl.textContent = state.isSolvedView ? 'Solved' : 'Player';
    legendWrongEl.classList.toggle('hidden', !hasWrong);
    legendNeedsCheckEl.classList.toggle('hidden', !hasNeedsCheck);
    solveMetaBadgeEl.classList.toggle('hidden', !solveMetaBadgeEl.textContent || state.isSolvedView);

    if (sudokuToolsHeadingEl) {
        const hideHeadingOnMobile = !state.isPlayMode && !state.isSolvedView;
        sudokuToolsHeadingEl.classList.toggle('hidden', hideHeadingOnMobile);
        sudokuToolsHeadingEl.classList.toggle('sm:block', hideHeadingOnMobile);
    }
    if (sudokuToolsTitleEl) {
        sudokuToolsTitleEl.textContent = wonInPlayMode
            ? 'Puzzle complete'
            : (state.isSolvedView ? 'Solved' : (state.isPlayMode ? 'Play' : 'Setup Tools'));
    }
    if (toolSubtitleEl) {
        if (wonInPlayMode) {
            toolSubtitleEl.classList.remove('hidden', 'sm:block');
            toolSubtitleEl.textContent = buildWinResultDetails(state.gameMode, skDk, state.playElapsedMs, state.playHintsUsed, state.lastWinNewBest).detail;
        } else if (state.isSolvedView) {
            toolSubtitleEl.classList.remove('hidden', 'sm:block');
            toolSubtitleEl.textContent = solveMetaBadgeEl && solveMetaBadgeEl.textContent
                ? solveMetaBadgeEl.textContent
                : 'Full solution shown';
        } else {
            toolSubtitleEl.classList.toggle('hidden', state.isPlayMode);
            toolSubtitleEl.classList.toggle('sm:block', !state.isPlayMode);
        }
    }

    if (boardHintEl) {
        boardHintEl.classList.toggle('hidden', showSudokuResultLayout || state.isPlayMode);
    }
    if (isClassic) {
        if (!state.isPlayMode && !state.isSolvedView) {
            toolSubtitleEl.textContent = pointerText('Enter given digits or upload a Classic Sudoku image, then click Play Puzzle or Solve Puzzle.');
        }
        uploadTitleEl.textContent = 'Upload a Classic Sudoku Screenshot';
        boardHintEl.textContent = pointerText(state.isPlayMode
            ? ''
            : (state.isSolvedView
                ? 'Full solution displayed. Click "Solve another puzzle" to enter or upload another puzzle.'
                : 'Select a cell to enter given digits, then click Play Puzzle or Solve Puzzle.'));
    } else {
        if (!state.isPlayMode && !state.isSolvedView) {
            toolSubtitleEl.textContent = pointerText('Enter digits, draw/select cages and sums, then click Play Puzzle or Solve Puzzle.');
        }
        uploadTitleEl.textContent = 'Upload a Killer Sudoku Screenshot';
        boardHintEl.textContent = pointerText(state.isPlayMode
            ? ''
            : (state.isDrawingMode
                ? 'Draw Cage mode: Tap or swipe adjacent cells to add, tap a selected cell to remove, then press ✓.'
                : (state.isSolvedView
                    ? 'Full solution displayed. Click "Solve another puzzle" to enter or upload another puzzle.'
                    : 'Click once to select a cell; click twice on a caged cell to select its cage and set sum.')));
    }
    syncPlayTimerState();
}

// ======================== TƯƠNG TÁC BẢNG & TÔ VÙNG ========================
let suppressDrawClickUntil = 0;
let drawSwipe = {
    active: false,
    pointerId: null,
    startR: -1,
    startC: -1,
    lastKey: '',
    didDrag: false,
    startedInDrawing: false,
};

function getBoardCellFromClientPoint(clientX, clientY) {
    const rect = boardEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    if (clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) {
        return null;
    }
    const c = Math.min(8, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * 9)));
    const r = Math.min(8, Math.max(0, Math.floor(((clientY - rect.top) / rect.height) * 9)));
    return { r, c };
}

function handleCellClick(r, c) {
    if (state.isLoading) return;

    if (state.isDrawingMode) {
        if (Date.now() < suppressDrawClickUntil) return;
        handleDrawModeCellClick(r, c);
        return;
    }

    if (state.isSolvedView) {
        return;
    }

    if (state.gameMode === 'classic' || state.isPlayMode) {
        state.selectedCell = { r, c };
        state.selectedCageId = null;
        renderAll();
        return;
    }

    const cage = findCageByCell(r, c);
    const clickedSameSingleCell =
        state.selectedCell &&
        state.selectedCell.r === r &&
        state.selectedCell.c === c &&
        state.selectedCageId === null;

    if (clickedSameSingleCell && cage) {
        // Nhấn lần 2 vào chính ô đó khi đang thuộc 1 vùng -> Chọn cả vùng
        state.selectedCageId = cage.id;
        cageSumInputEl.value = cage.sum !== null && cage.sum > 0 ? String(cage.sum) : '';
        renderAll();
        cageSumInputEl.focus();
        cageSumInputEl.select();
    } else {
        // Nhấn lần 1 -> Chọn 1 ô đơn lẻ (nút Gán tổng tự động bị khóa)
        state.selectedCell = { r, c };
        state.selectedCageId = null;
        cageSumInputEl.value = '';
        renderAll();
    }
}

function isCellsConnected(cells) {
    if (!cells || cells.length <= 1) return true;
    const cellMap = new Map(cells.map(([r, c]) => [`${r},${c}`, [r, c]]));
    const visited = new Set();
    const queue = [cells[0]];
    visited.add(`${cells[0][0]},${cells[0][1]}`);

    while (queue.length > 0) {
        const [cr, cc] = queue.shift();
        const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (const [dr, dc] of dirs) {
            const nKey = `${cr + dr},${cc + dc}`;
            if (cellMap.has(nKey) && !visited.has(nKey)) {
                visited.add(nKey);
                queue.push(cellMap.get(nKey));
            }
        }
    }
    return visited.size === cells.length;
}

function handleDrawModeCellClick(r, c) {
    // 1. First cell in this drawing session
    if (state.drawingCells.length === 0) {
        const existingCage = findCageByCell(r, c);
        if (existingCage) {
            // Start from an existing cage -> edit/expand it
            state.expandingCageId = existingCage.id;
            state.drawingCells = existingCage.cells.map(([cr, cc]) => [cr, cc]);
            state.drawingSum = (existingCage.sum !== null && existingCage.sum > 0) ? existingCage.sum : null;
            cageSumInputEl.value = state.drawingSum !== null ? String(state.drawingSum) : '';
            showBanner('info', `Editing existing cage (${state.drawingCells.length} ${state.drawingCells.length === 1 ? 'cell' : 'cells'}). Click adjacent cells to add, click a highlighted cell to remove, or enter Cage Sum.`, { persist: true });
        } else {
            state.expandingCageId = null;
            state.drawingCells = [[r, c]];
            state.drawingSum = null;
            cageSumInputEl.value = '';
            showBanner('info', 'Drawing a new cage. Click adjacent cells to add, enter Cage Sum anytime, then press ✓.', { persist: true });
        }
        renderAll();
        return;
    }

    // Clicking an already-selected cell removes it from the cage
    const alreadyInDrawing = state.drawingCells.some(([dr, dc]) => dr === r && dc === c);
    if (alreadyInDrawing) {
        const remaining = state.drawingCells.filter(([dr, dc]) => !(dr === r && dc === c));
        if (remaining.length === 0) {
            state.drawingCells = [];
            state.expandingCageId = null;
            state.drawingSum = null;
            cageSumInputEl.value = '';
            showBanner('info', 'Removed the last cell. Click any cell to start drawing a cage.', { persist: true });
            renderAll();
            return;
        }
        if (!isCellsConnected(remaining)) {
            const badEl = cellElements[r][c];
            badEl.classList.remove('cell-invalid-flash');
            void badEl.offsetWidth;
            badEl.classList.add('cell-invalid-flash');
            setTimeout(() => badEl.classList.remove('cell-invalid-flash'), 420);
            showBanner('warning', 'Cannot remove a bridge cell as it would split the cage! Remove from the outer ends instead.', { persist: true });
            return;
        }
        state.drawingCells = remaining;
        showBanner('info', `Removed R${r + 1}C${c + 1} from the cage (${remaining.length} ${remaining.length === 1 ? 'cell' : 'cells'} left).`, { persist: true });
        renderAll();
        return;
    }

    // 2. Check 4-way adjacency with the current cage cells
    const isAdjacent = state.drawingCells.some(
        ([dr, dc]) => Math.abs(dr - r) + Math.abs(dc - c) === 1
    );
    if (!isAdjacent) {
        const badEl = cellElements[r][c];
        badEl.classList.remove('cell-invalid-flash');
        void badEl.offsetWidth;
        badEl.classList.add('cell-invalid-flash');
        setTimeout(() => badEl.classList.remove('cell-invalid-flash'), 420);
        showBanner('warning', `R${r + 1}C${c + 1} is not adjacent to the current cage. It has been deselected — keep drawing.`, { persist: true });
        return;
    }

    // 3. Check overlap with any other existing cage (sharing a border is allowed)
    const overlappingCage = findCageByCell(r, c);
    if (overlappingCage && overlappingCage.id !== state.expandingCageId) {
        abortInvalidDraw('Invalid: The cage being drawn overlaps an existing cage. Reverted to previous state.');
        return;
    }

    // 4. Valid -> add cell and update dashed border
    state.drawingCells.push([r, c]);
    renderAll();
}

function handleDrawSwipeEnterCell(r, c) {
    if (!state.isDrawingMode) return;
    if (state.drawingCells.length === 0) {
        handleDrawModeCellClick(r, c);
        return;
    }

    // Swipe back over the previous cell undoes the last drawn cell cleanly
    const len = state.drawingCells.length;
    if (len >= 2 && state.drawingCells[len - 2][0] === r && state.drawingCells[len - 2][1] === c) {
        const candidate = state.drawingCells.slice(0, len - 1);
        if (isCellsConnected(candidate)) {
            state.drawingCells = candidate;
            renderAll();
        }
        return;
    }

    if (state.drawingCells.some(([dr, dc]) => dr === r && dc === c)) {
        return;
    }

    const isAdjacent = state.drawingCells.some(
        ([dr, dc]) => Math.abs(dr - r) + Math.abs(dc - c) === 1
    );
    if (!isAdjacent) return;

    const overlappingCage = findCageByCell(r, c);
    if (overlappingCage && overlappingCage.id !== state.expandingCageId) {
        return;
    }

    state.drawingCells.push([r, c]);
    renderAll();
}

boardEl.addEventListener('pointerdown', (e) => {
    if (state.gameMode !== 'killer' || !state.isDrawingMode || state.isLoading || e.button === 2) return;
    const cell = getBoardCellFromClientPoint(e.clientX, e.clientY);
    if (!cell) return;

    e.preventDefault();
    try {
        if (boardEl.setPointerCapture) boardEl.setPointerCapture(e.pointerId);
    } catch (_) {}

    const alreadyInDrawing = state.drawingCells.some(([dr, dc]) => dr === cell.r && dc === cell.c);
    drawSwipe = {
        active: true,
        pointerId: e.pointerId,
        startR: cell.r,
        startC: cell.c,
        lastKey: `${cell.r},${cell.c}`,
        didDrag: false,
        startedInDrawing: alreadyInDrawing,
    };

    if (!alreadyInDrawing) {
        handleDrawModeCellClick(cell.r, cell.c);
    }
});

boardEl.addEventListener('pointermove', (e) => {
    if (!drawSwipe.active || e.pointerId !== drawSwipe.pointerId || !state.isDrawingMode) return;
    e.preventDefault();
    const cell = getBoardCellFromClientPoint(e.clientX, e.clientY);
    if (!cell) return;

    const key = `${cell.r},${cell.c}`;
    if (key === drawSwipe.lastKey) return;
    drawSwipe.didDrag = true;
    drawSwipe.lastKey = key;
    handleDrawSwipeEnterCell(cell.r, cell.c);
});

function finishDrawSwipe(e) {
    if (!drawSwipe.active || e.pointerId !== drawSwipe.pointerId) return;
    const { didDrag, startedInDrawing, startR, startC } = drawSwipe;
    drawSwipe.active = false;
    drawSwipe.pointerId = null;
    try {
        if (boardEl.hasPointerCapture && boardEl.hasPointerCapture(e.pointerId)) {
            boardEl.releasePointerCapture(e.pointerId);
        }
    } catch (_) {}

    if (e.type === 'pointerup' && !didDrag && startedInDrawing && state.isDrawingMode) {
        handleDrawModeCellClick(startR, startC);
    }
    suppressDrawClickUntil = Date.now() + 400;
}

boardEl.addEventListener('pointerup', finishDrawSwipe);
boardEl.addEventListener('pointercancel', finishDrawSwipe);

function startDrawMode() {
    if (state.isLoading || state.isSolvedView) return;
    state.cagesSnapshot = cloneCages(state.cages);
    state.isDrawingMode = true;
    state.drawingCells = [];
    state.drawingSum = null;
    state.expandingCageId = null;
    state.selectedCell = null;
    state.selectedCageId = null;
    cageSumInputEl.value = '';
    showBanner('info', 'Draw Cage mode: Tap or swipe adjacent cells to form a cage, optionally enter Cage Sum, press ✓ to save, or Stop when done.', { persist: true });
    renderAll();
}

function confirmDrawMode() {
    if (!state.isDrawingMode) return;

    if (state.drawingCells.length === 0) {
        showBanner('info', 'Click cells on the board to draw a cage, or press Stop to exit.', { persist: true });
        return;
    }

    // Read & validate optional sum entered while drawing
    const rawSum = cageSumInputEl.value.trim();
    let finalSum = null;
    if (rawSum !== '') {
        const parsed = Number(rawSum);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 45) {
            showBanner('warning', 'Cage sum must be an integer between 1 and 45.', { persist: true });
            cageSumInputEl.focus();
            return;
        }
        finalSum = parsed;
    }

    // Final overlap safety check
    for (const [r, c] of state.drawingCells) {
        const existing = findCageByCell(r, c, state.cagesSnapshot || state.cages);
        if (existing && existing.id !== state.expandingCageId) {
            abortInvalidDraw('Invalid: The drawn cage overlaps an existing cage. Reverted to previous state.');
            return;
        }
    }

    let savedCount = state.drawingCells.length;
    pushSudokuUndo();
    if (state.expandingCageId !== null) {
        const target = findCageById(state.expandingCageId);
        if (target) {
            target.cells = state.drawingCells.map(([r, c]) => [r, c]);
            target.sum = finalSum;
            savedCount = target.cells.length;
        }
    } else {
        const newCage = {
            id: state.nextCageId++,
            sum: finalSum,
            cells: state.drawingCells.map(([r, c]) => [r, c]),
        };
        state.cages.push(newCage);
        savedCount = newCage.cells.length;
    }

    // Stay in Draw Cage mode so user can immediately draw the next cage
    state.cagesSnapshot = cloneCages(state.cages);
    state.drawingCells = [];
    state.drawingSum = null;
    state.expandingCageId = null;
    state.solutionGrid = null;
    state.dailyKey = null;
    cageSumInputEl.value = '';
    const sumInfo = finalSum !== null ? ` (sum = ${finalSum})` : '';
    showBanner('success', `Saved ${savedCount}-cell cage${sumInfo}. Click cells to draw the next cage, or press Stop.`, { persist: true });
    saveDraftToStorage();
    renderAll();
}

function abortInvalidDraw(message) {
    if (state.cagesSnapshot) {
        state.cages = cloneCages(state.cagesSnapshot);
    }
    state.drawingCells = [];
    state.drawingSum = null;
    state.expandingCageId = null;
    state.selectedCell = null;
    state.selectedCageId = null;
    cageSumInputEl.value = '';
    showBanner('error', message);
    renderAll();
}

function cancelDrawMode() {
    if (!state.isDrawingMode) return;
    if (state.cagesSnapshot) {
        state.cages = cloneCages(state.cagesSnapshot);
    }
    state.drawingCells = [];
    state.drawingSum = null;
    state.expandingCageId = null;
    cageSumInputEl.value = '';
    showBanner('info', 'Discarded current cage draft. Click cells to draw again, or press Stop to exit.', { persist: true });
    renderAll();
}

function stopDrawMode() {
    if (!state.isDrawingMode) return;
    if (state.cagesSnapshot) {
        state.cages = cloneCages(state.cagesSnapshot);
    }
    state.isDrawingMode = false;
    state.drawingCells = [];
    state.drawingSum = null;
    state.expandingCageId = null;
    state.cagesSnapshot = null;
    cageSumInputEl.value = '';
    hideBanner();
    renderAll();
}

function assignCageSum() {
    if (state.isSolvedView) return;

    const raw = cageSumInputEl.value.trim();
    const val = Number(raw);
    if (!Number.isInteger(val) || val < 1 || val > 45) {
        showBanner('warning', 'Cage sum must be an integer between 1 and 45.', state.isDrawingMode ? { persist: true } : {});
        cageSumInputEl.focus();
        return;
    }

    if (state.isDrawingMode) {
        if (state.drawingCells.length === 0) return;
        state.drawingSum = val;
        showBanner('success', `Set sum = ${val} for current cage. Click more cells or press ✓ to save.`, { persist: true });
        cageSumInputEl.blur();
        renderAll();
        return;
    }

    if (state.selectedCageId === null) return;
    const cage = findCageById(state.selectedCageId);
    if (!cage) return;

    pushSudokuUndo();
    cage.sum = val;
    const head = getCageHead(cage.cells);
    const sumRange = getCageSumRange(cage.cells.length);
    const isOutRange = !sumRange || val < sumRange.min || val > sumRange.max;
    if (head) state.uncertainCells.delete(`${head[0]},${head[1]}`);
    state.solutionGrid = null;
    state.dailyKey = null;
    if (isOutRange && sumRange) {
        showBanner(
            'warning',
            `Assigned sum = ${val} to the ${cage.cells.length}-cell cage (unreasonable: valid range is ${sumRange.min}–${sumRange.max}).`
        );
    } else {
        showBanner('success', `Assigned sum = ${val} to the ${cage.cells.length}-cell cage.`);
    }
    saveDraftToStorage();
    cageSumInputEl.blur();
    renderAll();
}

function deleteSelectedCage() {
    if (state.isDrawingMode || state.isSolvedView) return;
    let targetId = state.selectedCageId;
    if (targetId === null && state.selectedCell) {
        const c = findCageByCell(state.selectedCell.r, state.selectedCell.c);
        if (c) targetId = c.id;
    }
    if (targetId === null) return;

    pushSudokuUndo();
    state.cages = state.cages.filter(c => c.id !== targetId);
    state.selectedCageId = null;
    state.solutionGrid = null;
    state.dailyKey = null;
    cageSumInputEl.value = '';
    showBanner('info', 'Deleted the selected cage.');
    saveDraftToStorage();
    renderAll();
}

function toggleNoteMode() {
    if (!state.isPlayMode || state.isSolvedView || state.isLoading) return;
    state.isNoteMode = !state.isNoteMode;
    saveDraftToStorage();
    updateControlsUI();
}

function _clearPeerNotes(r, c, digit) {
    for (let idx = 0; idx < 9; idx++) {
        state.notesGrid[r][idx].delete(digit);
        state.notesGrid[idx][c].delete(digit);
    }
    const br = Math.floor(r / 3) * 3;
    const bc = Math.floor(c / 3) * 3;
    for (let rr = br; rr < br + 3; rr++) {
        for (let cc = bc; cc < bc + 3; cc++) {
            state.notesGrid[rr][cc].delete(digit);
        }
    }
    if (state.gameMode === 'killer') {
        const cage = findCageByCell(r, c);
        if (cage) {
            for (const [cr, cc] of cage.cells) {
                state.notesGrid[cr][cc].delete(digit);
            }
        }
    }
}

function setDigitOnSelectedCell(digit) {
    if (state.isDrawingMode || state.isSolvedView || !state.selectedCell) return;
    const { r, c } = state.selectedCell;

    if (state.isPlayMode) {
        state.wrongCell = findWrongCell();
        if (state.wrongCell && (state.wrongCell.r !== r || state.wrongCell.c !== c)) {
            const { r: wr, c: wc } = state.wrongCell;
            triggerBoardErrorFlash();
            state.selectedCell = { r: wr, c: wc };
            state.selectedCageId = null;
            renderAll();
            showBanner('error', 'Change or erase the red digit to continue.', {
                title: `Fix R${wr + 1}C${wc + 1} first`,
                detail: 'Change or erase the red digit to continue.',
            });
            return;
        }

        if (state.givenGrid[r][c] > 0) {
            showBanner('info', 'This cell contains an original puzzle given and cannot be edited in Play mode.');
            return;
        }

        if (digit === 0) {
            if (state.playerGrid[r][c] > 0) {
                clearActiveHint();
                pushPlayUndo();
                state.playerGrid[r][c] = 0;
                state.wrongCell = findWrongCell();
                _completedInThisVisit[state.gameMode] = false;
                state.lastWinNewBest = false;
                solveMetaBadgeEl.textContent = '';
                hideBanner();
                saveDraftToStorage();
                renderAll();
            } else if (state.notesGrid[r][c].size > 0) {
                clearActiveHint();
                pushPlayUndo();
                state.notesGrid[r][c].clear();
                saveDraftToStorage();
                renderAll();
            }
            return;
        }

        if (state.isNoteMode && state.playerGrid[r][c] === 0) {
            const wasPresent = state.notesGrid[r][c].has(digit);
            const activeElims = (state.activeHint && state.activeHint.type === 'eliminate_notes' && Array.isArray(state.activeHint.eliminations))
                ? state.activeHint.eliminations
                : null;
            const matchedElimIdx = (wasPresent && activeElims)
                ? activeElims.findIndex(e => e.r === r && e.c === c && e.digit === digit)
                : -1;

            pushPlayUndo();
            if (wasPresent) {
                state.notesGrid[r][c].delete(digit);
            } else {
                state.notesGrid[r][c].add(digit);
            }

            if (matchedElimIdx >= 0) {
                activeElims.splice(matchedElimIdx, 1);
                if (state.activeHint.noteStatusMap) {
                    delete state.activeHint.noteStatusMap[`${r},${c}:${digit}`];
                }
                if (activeElims.length === 0) {
                    clearActiveHint();
                } else {
                    state.activeHint.affectedSet = new Set(activeElims.map(e => `${e.r},${e.c}`));
                    state.activeHint.cellsWithNoteHints = new Set();
                    if (state.activeHint.noteStatusMap) {
                        for (const key of Object.keys(state.activeHint.noteStatusMap)) {
                            state.activeHint.cellsWithNoteHints.add(key.split(':')[0]);
                        }
                    }
                }
            } else {
                clearActiveHint();
            }

            saveDraftToStorage();
            renderAll();
            return;
        }

        if (state.playerGrid[r][c] === digit) return;
        clearActiveHint();
        pushPlayUndo();
        state.playerGrid[r][c] = digit;
        if (_checkMistakes && state.solutionGrid && digit !== state.solutionGrid[r][c]) {
            state.wrongCell = { r, c };
            _completedInThisVisit[state.gameMode] = false;
            state.lastWinNewBest = false;
            solveMetaBadgeEl.textContent = '';
            triggerBoardErrorFlash();
            showBanner('error', 'Change or erase it to continue.', {
                title: `${digit} does not fit at R${r + 1}C${c + 1}`,
                detail: 'Change or erase it to continue.',
            });
        } else {
            state.wrongCell = findWrongCell();
            state.notesGrid[r][c].clear();
            _clearPeerNotes(r, c, digit);
            if (isBoardSolvedByPlayer()) {
                finishSudokuPlayWin();
            } else if (!_checkMistakes && isSudokuBoardFull()) {
                showBanner('warning', 'At least one digit is wrong. Ask for a hint to find it.', {
                    title: 'Not quite right yet',
                    detail: 'At least one digit is wrong. Ask for a hint to find it.',
                });
            } else {
                hideBanner();
            }
        }
        saveDraftToStorage();
        renderAll();
        return;
    }

    if (state.givenGrid[r][c] === digit) return;
    clearActiveHint();
    pushSudokuUndo();
    state.givenGrid[r][c] = digit;
    state.uncertainCells.delete(`${r},${c}`);
    state.solutionGrid = null;
    state.dailyKey = null;
    saveDraftToStorage();
    renderAll();
}

function resetToNewPuzzle(pushHistory = false) {
    clearSudokuRevealAnimation();
    closeAllPlayMore();
    _isRestoredHomeDraft = false;
    _completedInThisVisit[state.gameMode] = false;
    _solvedInThisVisit[state.gameMode] = false;
    if (pushHistory && (state.cages.length > 0 || state.givenGrid.some(r => r.some(v => v > 0)))) {
        pushSudokuUndo();
    }
    state.givenGrid = createEmptyGrid();
    state.solutionGrid = null;
    state.cages = [];
    state.nextCageId = 1;
    state.selectedCell = null;
    state.selectedCageId = null;
    state.isDrawingMode = false;
    state.drawingCells = [];
    state.drawingSum = null;
    state.expandingCageId = null;
    state.cagesSnapshot = null;
    state.isSolvedView = false;
    state.hideSolvedCells = false;
    state.isPlayMode = false;
    state.playerGrid = createEmptyGrid();
    state.notesGrid = createEmptyNotesGrid();
    state.isNoteMode = false;
    state.wrongCell = null;
    clearActiveHint();
    state.playUndoStack = [];
    state.uncertainCells.clear();
    state.dailyKey = null;
    state.playElapsedMs = 0;
    state.playHintsUsed = 0;
    state.lastWinNewBest = false;
    cageSumInputEl.value = '';
    uploadInputEl.value = '';
    cameraInputEl.value = '';
    solveMetaBadgeEl.textContent = '';
    hideBanner();
    hideUploadError();
    saveDraftToStorage();
    renderAll();
}

async function startPlayMode(options = {}) {
    if (state.isLoading || state.isDrawingMode || state.isSolvedView || state.isPlayMode) return false;
    const suppressPlayTip = Boolean(
        options &&
        typeof options === 'object' &&
        !(options instanceof Event) &&
        options.suppressPlayTip
    );
    const presetSolution = (
        options &&
        typeof options === 'object' &&
        !(options instanceof Event) &&
        Array.isArray(options.presetSolution) &&
        options.presetSolution.length === 9 &&
        options.presetSolution.every(row => Array.isArray(row) && row.length === 9)
    ) ? options.presetSolution.map(row => row.map(Number)) : null;

    hideBanner();
    hideUploadError();
    setLoading(true, 'Validating puzzle for Play mode...');

    try {
        let solutionGrid = presetSolution;
        if (!solutionGrid) {
            const payload = {
                given_grid: state.givenGrid,
                cages: state.gameMode === 'classic'
                    ? []
                    : state.cages.map(c => ({ id: c.id, sum: c.sum, cells: c.cells })),
            };
            const res = await fetch(apiUrl('/api/solve-manual'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const data = await parseJsonSafe(res);
            if (!res.ok || !data.success || !data.solution_grid) {
                showBanner('error', data.error || 'Puzzle must be valid and solvable before starting Play mode.');
                return false;
            }
            solutionGrid = data.solution_grid;
        }

        state.solutionGrid = solutionGrid;
        cancelPendingGuideClose();
        document.body.classList.remove('is-guide-open');
        _isRestoredHomeDraft = false;
        _completedInThisVisit[state.gameMode] = false;
        _solvedInThisVisit[state.gameMode] = false;
        closeAllPlayMore();
        state.isPlayMode = true;
        state.isSolvedView = false;
        state.hideSolvedCells = false;
        state.playerGrid = createEmptyGrid();
        state.notesGrid = createEmptyNotesGrid();
        state.isNoteMode = false;
        state.wrongCell = null;
        clearActiveHint();
        state.playUndoStack = [];
        state.uncertainCells.clear();
        state.selectedCageId = null;
        state.playElapsedMs = 0;
        state.playHintsUsed = 0;
        state.lastWinNewBest = false;
        solveMetaBadgeEl.textContent = '';

        let firstEmpty = null;
        for (let r = 0; r < 9 && !firstEmpty; r++) {
            for (let c = 0; c < 9; c++) {
                if (state.givenGrid[r][c] === 0) {
                    firstEmpty = { r, c };
                    break;
                }
            }
        }
        state.selectedCell = firstEmpty;
        saveDraftToStorage();
        renderAll();
        if (!suppressPlayTip && !hasSeenPlayTip('sudoku')) {
            markPlayTipSeen('sudoku');
            const wrongTip = _checkMistakes ? ' A wrong digit turns red.' : '';
            const sudokuPlayDetail = isTouchPointer()
                ? `Tap a cell, then a digit.${wrongTip}`
                : `Press N for notes.${wrongTip}`;
            showBanner('info', sudokuPlayDetail, {
                title: 'Play mode is on',
                detail: sudokuPlayDetail,
            });
        }
        return true;
    } catch (err) {
        showBanner('error', 'Unable to validate the puzzle right now. Please try again.');
        return false;
    } finally {
        setLoading(false);
    }
}

function resetPlayBoard(options = {}) {
    if (!state.isPlayMode || state.isLoading) return;
    const shouldResetTimer = Boolean(
        options &&
        typeof options === 'object' &&
        !(options instanceof Event) &&
        options.resetTimer
    );
    clearActiveHint();
    const hasActivity = state.playerGrid.some(row => row.some(v => v > 0)) || state.notesGrid.some(row => row.some(s => s.size > 0));
    if (hasActivity) {
        pushPlayUndo();
    }
    state.playerGrid = createEmptyGrid();
    state.notesGrid = createEmptyNotesGrid();
    state.wrongCell = null;
    _completedInThisVisit[state.gameMode] = false;
    _solvedInThisVisit[state.gameMode] = false;
    state.lastWinNewBest = false;
    if (shouldResetTimer) {
        state.playElapsedMs = 0;
        state.playHintsUsed = 0;
    }
    solveMetaBadgeEl.textContent = '';
    saveDraftToStorage();
    renderAll();
    showBanner('info', 'Board reset');
}

function exitPlayModeToSetup() {
    if (!state.isPlayMode || state.isLoading) return;
    clearActiveHint();
    closeAllPlayMore();
    state.isPlayMode = false;
    state.playerGrid = createEmptyGrid();
    state.notesGrid = createEmptyNotesGrid();
    state.wrongCell = null;
    state.isNoteMode = false;
    state.playUndoStack = [];
    state.solutionGrid = null;
    _completedInThisVisit[state.gameMode] = false;
    _solvedInThisVisit[state.gameMode] = false;
    state.playElapsedMs = 0;
    state.playHintsUsed = 0;
    state.lastWinNewBest = false;
    solveMetaBadgeEl.textContent = '';
    saveDraftToStorage();
    renderAll();
    showBanner('info', 'You can change the clues again.', {
        title: 'Editing the puzzle',
        detail: 'You can change the clues again.',
    });
}

// ======================== CLASSIC SUDOKU HINT ENGINE ========================
const _SUDOKU_UNITS = (() => {
    const units = [];
    for (let r = 0; r < 9; r++) {
        const cells = [];
        for (let c = 0; c < 9; c++) cells.push([r, c]);
        units.push({ type: 'row', idx: r, name: `Row ${r + 1}`, cells, cellKeySet: new Set(cells.map(([ur, uc]) => `${ur},${uc}`)) });
    }
    for (let c = 0; c < 9; c++) {
        const cells = [];
        for (let r = 0; r < 9; r++) cells.push([r, c]);
        units.push({ type: 'col', idx: c, name: `Column ${c + 1}`, cells, cellKeySet: new Set(cells.map(([ur, uc]) => `${ur},${uc}`)) });
    }
    for (let b = 0; b < 9; b++) {
        const br = Math.floor(b / 3) * 3;
        const bc = (b % 3) * 3;
        const cells = [];
        for (let dr = 0; dr < 3; dr++) {
            for (let dc = 0; dc < 3; dc++) {
                cells.push([br + dr, bc + dc]);
            }
        }
        units.push({ type: 'box', idx: b, name: `Box ${b + 1}`, cells, cellKeySet: new Set(cells.map(([ur, uc]) => `${ur},${uc}`)) });
    }
    return units;
})();

const _RULE45_REGIONS = (() => {
    const regions = [];
    const addRegion = (k, name, cells) => {
        regions.push({
            k,
            name,
            cells,
            cellKeySet: new Set(cells.map(([r, c]) => `${r},${c}`)),
        });
    };
    // k = 1: Single rows, cols, boxes
    for (const u of _SUDOKU_UNITS) {
        addRegion(1, u.name, u.cells);
    }
    // k = 2: Adjacent row pairs, col pairs, horizontal/vertical box pairs
    for (let r = 0; r < 8; r++) {
        const cells = [];
        for (let c = 0; c < 9; c++) { cells.push([r, c], [r + 1, c]); }
        addRegion(2, `Rows ${r + 1}–${r + 2}`, cells);
    }
    for (let c = 0; c < 8; c++) {
        const cells = [];
        for (let r = 0; r < 9; r++) { cells.push([r, c], [r, c + 1]); }
        addRegion(2, `Columns ${c + 1}–${c + 2}`, cells);
    }
    const boxCells = (b) => {
        const br = Math.floor(b / 3) * 3;
        const bc = (b % 3) * 3;
        const res = [];
        for (let dr = 0; dr < 3; dr++) for (let dc = 0; dc < 3; dc++) res.push([br + dr, bc + dc]);
        return res;
    };
    for (const [b1, b2] of [[0, 1], [1, 2], [3, 4], [4, 5], [6, 7], [7, 8], [0, 3], [3, 6], [1, 4], [4, 7], [2, 5], [5, 8]]) {
        addRegion(2, `Boxes ${b1 + 1} & ${b2 + 1}`, [...boxCells(b1), ...boxCells(b2)]);
    }
    // k = 3: Adjacent row triples & col triples
    for (let r = 0; r < 7; r++) {
        const cells = [];
        for (let rr = r; rr < r + 3; rr++) for (let c = 0; c < 9; c++) cells.push([rr, c]);
        addRegion(3, `Rows ${r + 1}–${r + 3}`, cells);
    }
    for (let c = 0; c < 7; c++) {
        const cells = [];
        for (let cc = c; cc < c + 3; cc++) for (let r = 0; r < 9; r++) cells.push([r, cc]);
        addRegion(3, `Columns ${c + 1}–${c + 3}`, cells);
    }
    // k = 4: Adjacent row quadruples & col quadruples (covers 5-row/col complements too)
    for (let r = 0; r < 6; r++) {
        const cells = [];
        for (let rr = r; rr < r + 4; rr++) for (let c = 0; c < 9; c++) cells.push([rr, c]);
        addRegion(4, `Rows ${r + 1}–${r + 4}`, cells);
    }
    for (let c = 0; c < 6; c++) {
        const cells = [];
        for (let cc = c; cc < c + 4; cc++) for (let r = 0; r < 9; r++) cells.push([r, cc]);
        addRegion(4, `Columns ${c + 1}–${c + 4}`, cells);
    }
    return regions;
})();

function _boxIndex(r, c) {
    return Math.floor(r / 3) * 3 + Math.floor(c / 3);
}

function _cellsSeeEachOther(r1, c1, r2, c2) {
    if (r1 === r2 && c1 === c2) return false;
    return r1 === r2 || c1 === c2 || _boxIndex(r1, c1) === _boxIndex(r2, c2);
}

function _formatCellList(cells) {
    return cells.map(({ r, c }) => `(${r + 1},${c + 1})`).join(', ');
}

function _getCombinations(items, k) {
    const out = [];
    const n = items.length;
    if (k > n) return out;
    if (k === 2) {
        for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
                out.push([items[i], items[j]]);
            }
        }
        return out;
    }
    if (k === 3) {
        for (let i = 0; i < n; i++) {
            for (let j = i + 1; j < n; j++) {
                for (let l = j + 1; l < n; l++) {
                    out.push([items[i], items[j], items[l]]);
                }
            }
        }
        return out;
    }
    function backtrack(start, chosen) {
        if (chosen.length === k) {
            out.push(chosen.slice());
            return;
        }
        for (let i = start; i < n; i++) {
            chosen.push(items[i]);
            backtrack(i + 1, chosen);
            chosen.pop();
        }
    }
    backtrack(0, []);
    return out;
}

function _finalizeClassicHint(hint) {
    hint.causeSet = new Set((hint.causeCells || []).map(p => `${p.r},${p.c}`));
    hint.unitSet = new Set((hint.unitCells || []).map(p => `${p.r},${p.c}`));
    hint.focusSet = new Set((hint.focusCells || []).map(p => `${p.r},${p.c}`));
    hint.affectedSet = new Set((hint.eliminations || []).map(e => `${e.r},${e.c}`));
    if (!hint.errorCellSet) {
        hint.errorCellSet = new Set((hint.errorCells || []).map(p => `${p.r},${p.c}`));
    }
    hint.highlightCageSet = new Set(hint.highlightCageIds || []);
    hint.errorCageSet = new Set(hint.errorCageIds || []);
    hint.cellsWithNoteHints = new Set();
    if (hint.noteStatusMap) {
        for (const key of Object.keys(hint.noteStatusMap)) {
            hint.cellsWithNoteHints.add(key.split(':')[0]);
        }
    }
    if (hint.maxLevel === undefined) {
        if (hint.type === 'fix_wrong' || hint.type === 'normalize_notes') {
            hint.maxLevel = 1;
        } else if (hint.isFallback) {
            hint.maxLevel = 2;
        } else {
            hint.maxLevel = 3;
        }
    }
    if (hint.level === undefined) {
        hint.level = 1;
    }
    if (!hint.level1Title) {
        hint.level1Title = hint.isFallback ? 'Direct Hint \u00b7 Where to Look' : 'Hint \u00b7 Where to Look';
    }
    if (!hint.level2Title) {
        hint.level2Title = hint.title;
    }
    if (!hint.level1Msg) {
        hint.level1Msg = hint.message;
    }
    if (!hint.level2Msg) {
        hint.level2Msg = hint.message;
    }
    return hint;
}

function _buildEliminationHint(title, message, causeCells, eliminations, unitCells = [], causeDigits = null, extra = {}) {
    const noteStatusMap = {};
    for (const { r, c, digits } of causeCells) {
        const ds = digits || causeDigits || [];
        for (const d of ds) {
            noteStatusMap[`${r},${c}:${d}`] = 'cause';
        }
    }
    for (const { r, c, digit } of eliminations) {
        noteStatusMap[`${r},${c}:${digit}`] = 'remove';
    }
    return _finalizeClassicHint({
        type: 'eliminate_notes',
        title,
        message,
        causeCells: causeCells.map(({ r, c }) => ({ r, c })),
        unitCells,
        eliminations,
        noteStatusMap,
        ...extra,
    });
}

function _computeCageDigitUnion(m, targetSum, forbiddenSet) {
    const union = new Set();
    if (m <= 0 || targetSum <= 0) return union;
    const avail = [];
    for (let d = 1; d <= 9; d++) {
        if (!forbiddenSet.has(d)) avail.push(d);
    }
    if (avail.length < m) return union;

    const chosen = [];
    function dfs(startIdx, remCount, remSum) {
        if (remCount === 0) {
            if (remSum === 0) {
                for (const d of chosen) union.add(d);
            }
            return;
        }
        if (startIdx + remCount > avail.length) return;
        // Min possible sum using smallest remaining `remCount` digits
        let minSum = 0;
        let maxSum = 0;
        for (let k = 0; k < remCount; k++) {
            minSum += avail[startIdx + k];
            maxSum += avail[avail.length - 1 - k];
        }
        if (remSum < minSum || remSum > maxSum) return;

        for (let i = startIdx; i <= avail.length - remCount; i++) {
            chosen.push(avail[i]);
            dfs(i + 1, remCount - 1, remSum - avail[i]);
            chosen.pop();
        }
    }
    dfs(0, m, targetSum);
    return union;
}

function computeBasicCandidates(board) {
    const cand = Array.from({ length: 9 }, () => Array.from({ length: 9 }, () => new Set()));
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            if (board[r][c] > 0) continue;
            const used = new Set();
            for (let idx = 0; idx < 9; idx++) {
                if (board[r][idx] > 0) used.add(board[r][idx]);
                if (board[idx][c] > 0) used.add(board[idx][c]);
            }
            const br = Math.floor(r / 3) * 3;
            const bc = Math.floor(c / 3) * 3;
            for (let dr = 0; dr < 3; dr++) {
                for (let dc = 0; dc < 3; dc++) {
                    const v = board[br + dr][bc + dc];
                    if (v > 0) used.add(v);
                }
            }
            for (let d = 1; d <= 9; d++) {
                if (!used.has(d)) cand[r][c].add(d);
            }
        }
    }
    return cand;
}

function computeKillerBasicCandidates(board) {
    const cand = computeBasicCandidates(board);
    for (const cage of state.cages) {
        if (!cage.cells || cage.cells.length === 0 || cage.sum === null || cage.sum <= 0) continue;
        const filledSet = new Set();
        let filledSum = 0;
        const emptyCells = [];
        for (const [r, c] of cage.cells) {
            const v = board[r][c];
            if (v > 0) {
                filledSet.add(v);
                filledSum += v;
            } else {
                emptyCells.push({ r, c });
            }
        }
        if (emptyCells.length === 0) continue;
        const remSum = cage.sum - filledSum;
        const validCageDigits = _computeCageDigitUnion(emptyCells.length, remSum, filledSet);
        for (const { r, c } of emptyCells) {
            for (const d of Array.from(cand[r][c])) {
                if (!validCageDigits.has(d)) {
                    cand[r][c].delete(d);
                }
            }
        }
        if (emptyCells.length >= 2) {
            const analysis = _solveVirtualCageTuples(emptyCells, remSum, cand, filledSet, true);
            if (!analysis.aborted && analysis.tupleCount > 0) {
                for (let i = 0; i < emptyCells.length; i++) {
                    const { r, c } = emptyCells[i];
                    cand[r][c] = new Set(analysis.supportedPerCell[i]);
                }
            }
        }
    }
    return cand;
}

function _validateAndNormalizeNotesStep(emptyCells, basicCand, conflictDesc) {
    let emptyNotesCount = 0;
    let ruleViolationCount = 0;
    let missingSolutionCount = 0;
    const noteStatusMap = {};
    const mergedNotes = Array.from({ length: 9 }, () => Array.from({ length: 9 }, () => new Set()));

    for (const { r, c } of emptyCells) {
        const U = state.notesGrid[r][c];
        const C = basicCand[r][c];
        const sol = state.solutionGrid[r][c];

        if (U.size === 0) {
            emptyNotesCount++;
            mergedNotes[r][c] = new Set(C);
            for (const d of C) {
                noteStatusMap[`${r},${c}:${d}`] = 'add';
            }
        } else if (!U.has(sol)) {
            // Missing the true candidate in this cell -> restore legal C(r,c) here
            missingSolutionCount++;
            mergedNotes[r][c] = new Set(C);
            for (const d of U) {
                if (!C.has(d)) noteStatusMap[`${r},${c}:${d}`] = 'remove';
            }
            for (const d of C) {
                if (!U.has(d)) noteStatusMap[`${r},${c}:${d}`] = 'add';
            }
        } else {
            // True candidate is intact -> preserve manual eliminations, strip only rule violations
            let hasRuleViol = false;
            const kept = new Set();
            for (const d of U) {
                if (C.has(d)) {
                    kept.add(d);
                } else {
                    hasRuleViol = true;
                    noteStatusMap[`${r},${c}:${d}`] = 'remove';
                }
            }
            if (hasRuleViol) ruleViolationCount++;
            mergedNotes[r][c] = kept;
        }
    }

    if (emptyNotesCount > 0 || ruleViolationCount > 0 || missingSolutionCount > 0) {
        const reasons = [];
        if (emptyNotesCount > 0) reasons.push(`${emptyNotesCount} empty cell(s) have no notes`);
        if (ruleViolationCount > 0) reasons.push(`${ruleViolationCount} cell(s) contain ${conflictDesc}`);
        if (missingSolutionCount > 0) reasons.push(`${missingSolutionCount} cell(s) are missing their true candidate`);
        return _finalizeClassicHint({
            type: 'normalize_notes',
            maxLevel: 1,
            level: 1,
            applyLabel: 'Fill / Fix Notes',
            title: 'Candidate Notes Needed for Next Step',
            message: `No direct single remains without pencil marks (${reasons.join('; ')}). Green marks notes to fill; red strikethrough marks conflicts. Your valid manual eliminations are preserved.`,
            normalizedNotes: mergedNotes,
            causeCells: [],
            unitCells: [],
            noteStatusMap,
        });
    }
    return null;
}

function _findFullHouseHint(board, cand) {
    for (const unit of _SUDOKU_UNITS) {
        const empties = [];
        for (const [r, c] of unit.cells) {
            if (board[r][c] === 0) empties.push({ r, c });
        }
        if (empties.length === 1) {
            const target = empties[0];
            if (cand[target.r][target.c].size === 1) {
                const [digit] = Array.from(cand[target.r][target.c]);
                return _finalizeClassicHint({
                    type: 'fill_digit',
                    title: 'Full House',
                    level1Msg: `Look at ${unit.name} — only one empty cell remains in this unit.`,
                    level2Msg: `Full House: ${unit.name} has 8 digits already filled, so only one missing digit can go in its last open cell.`,
                    message: `In ${unit.name}, cell (${target.r + 1}, ${target.c + 1}) is the last empty cell and must be ${digit}. Click Apply Hint to place ${digit}.`,
                    targetCell: target,
                    digit,
                    causeCells: [target],
                    unitCells: unit.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                    noteStatusMap: state.notesGrid[target.r][target.c].has(digit)
                        ? { [`${target.r},${target.c}:${digit}`]: 'target' }
                        : {},
                });
            }
        }
    }
    return null;
}

function _findNakedSingleHint(emptyCells, cand) {
    for (const { r, c } of emptyCells) {
        if (cand[r][c].size === 1) {
            const [digit] = Array.from(cand[r][c]);
            return _finalizeClassicHint({
                type: 'fill_digit',
                title: 'Naked Single',
                level1Msg: `Check cell (${r + 1}, ${c + 1}) — look at all digits already seen in its row, column, and box.`,
                level2Msg: `Naked Single: cell (${r + 1}, ${c + 1}) is constrained down to a single valid candidate.`,
                message: `Cell (${r + 1}, ${c + 1}) has only one valid candidate left: ${digit}. Click Apply Hint to place ${digit}.`,
                targetCell: { r, c },
                digit,
                focusCells: [{ r, c }],
                causeCells: [{ r, c }],
                unitCells: [],
                noteStatusMap: state.notesGrid[r][c].has(digit)
                    ? { [`${r},${c}:${digit}`]: 'target' }
                    : {},
            });
        }
    }
    return null;
}

function _findHiddenSingleHint(board, cand) {
    for (const unit of _SUDOKU_UNITS) {
        for (let d = 1; d <= 9; d++) {
            const spots = [];
            for (const [r, c] of unit.cells) {
                if (board[r][c] === 0 && cand[r][c].has(d)) {
                    spots.push({ r, c });
                }
            }
            if (spots.length === 1) {
                const target = spots[0];
                return _finalizeClassicHint({
                    type: 'fill_digit',
                    title: 'Hidden Single',
                    level1Msg: `Focus on ${unit.name} — one missing digit has only a single valid spot left there.`,
                    level2Msg: `Hidden Single: in ${unit.name}, digit ${d} is blocked from every other empty cell.`,
                    message: `In ${unit.name}, digit ${d} can only go in cell (${target.r + 1}, ${target.c + 1}). Click Apply Hint to place ${d}.`,
                    targetCell: target,
                    digit: d,
                    causeCells: [target],
                    unitCells: unit.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                    noteStatusMap: state.notesGrid[target.r][target.c].has(d)
                        ? { [`${target.r},${target.c}:${d}`]: 'target' }
                        : {},
                });
            }
        }
    }
    return null;
}

function _findLockedCandidatesHint(board, cand) {
    // Pointing (Box -> Row/Col)
    for (let b = 0; b < 9; b++) {
        const br = Math.floor(b / 3) * 3;
        const bc = (b % 3) * 3;
        const boxUnitCells = [];
        for (let dr = 0; dr < 3; dr++) {
            for (let dc = 0; dc < 3; dc++) {
                boxUnitCells.push({ r: br + dr, c: bc + dc });
            }
        }
        for (let d = 1; d <= 9; d++) {
            const spots = [];
            for (const { r, c } of boxUnitCells) {
                if (board[r][c] === 0 && cand[r][c].has(d)) spots.push({ r, c });
            }
            if (spots.length < 2) continue;

            if (spots.every(p => p.r === spots[0].r)) {
                const targetRow = spots[0].r;
                const eliminations = [];
                for (let cc = 0; cc < 9; cc++) {
                    if (_boxIndex(targetRow, cc) !== b && board[targetRow][cc] === 0 && cand[targetRow][cc].has(d)) {
                        eliminations.push({ r: targetRow, c: cc, digit: d });
                    }
                }
                if (eliminations.length > 0) {
                    return _buildEliminationHint(
                        'Locked Candidates (Pointing)',
                        `In Box ${b + 1}, candidate ${d} is confined to Row ${targetRow + 1}, eliminating ${d} from the rest of Row ${targetRow + 1}.`,
                        spots,
                        eliminations,
                        boxUnitCells,
                        [d],
                        {
                            level1Msg: `Check Box ${b + 1} — one candidate aligns along a single line, letting you eliminate outside the box.`,
                            level2Msg: `Locked Candidates (Pointing): in Box ${b + 1}, candidate ${d} only appears in Row ${targetRow + 1} (blue), so it cannot appear elsewhere on Row ${targetRow + 1}.`,
                        }
                    );
                }
            }

            if (spots.every(p => p.c === spots[0].c)) {
                const targetCol = spots[0].c;
                const eliminations = [];
                for (let rr = 0; rr < 9; rr++) {
                    if (_boxIndex(rr, targetCol) !== b && board[rr][targetCol] === 0 && cand[rr][targetCol].has(d)) {
                        eliminations.push({ r: rr, c: targetCol, digit: d });
                    }
                }
                if (eliminations.length > 0) {
                    return _buildEliminationHint(
                        'Locked Candidates (Pointing)',
                        `In Box ${b + 1}, candidate ${d} is confined to Column ${targetCol + 1}, eliminating ${d} from the rest of Column ${targetCol + 1}.`,
                        spots,
                        eliminations,
                        boxUnitCells,
                        [d],
                        {
                            level1Msg: `Check Box ${b + 1} — one candidate aligns along a single column, letting you eliminate outside the box.`,
                            level2Msg: `Locked Candidates (Pointing): in Box ${b + 1}, candidate ${d} only appears in Column ${targetCol + 1} (blue), so it cannot appear elsewhere on Column ${targetCol + 1}.`,
                        }
                    );
                }
            }
        }
    }

    // Claiming (Row/Col -> Box)
    for (const unit of _SUDOKU_UNITS) {
        if (unit.type === 'box') continue;
        const unitCellObjs = unit.cells.map(([ur, uc]) => ({ r: ur, c: uc }));
        for (let d = 1; d <= 9; d++) {
            const spots = [];
            for (const [r, c] of unit.cells) {
                if (board[r][c] === 0 && cand[r][c].has(d)) spots.push({ r, c });
            }
            if (spots.length < 2) continue;
            const firstBox = _boxIndex(spots[0].r, spots[0].c);
            if (!spots.every(p => _boxIndex(p.r, p.c) === firstBox)) continue;

            const spotSet = new Set(spots.map(p => `${p.r},${p.c}`));
            const br = Math.floor(firstBox / 3) * 3;
            const bc = (firstBox % 3) * 3;
            const eliminations = [];
            for (let dr = 0; dr < 3; dr++) {
                for (let dc = 0; dc < 3; dc++) {
                    const rr = br + dr;
                    const cc = bc + dc;
                    if (!spotSet.has(`${rr},${cc}`) && board[rr][cc] === 0 && cand[rr][cc].has(d)) {
                        eliminations.push({ r: rr, c: cc, digit: d });
                    }
                }
            }
            if (eliminations.length > 0) {
                return _buildEliminationHint(
                    'Locked Candidates (Claiming)',
                    `In ${unit.name}, candidate ${d} sits solely inside Box ${firstBox + 1}, eliminating ${d} from other cells in Box ${firstBox + 1}.`,
                    spots,
                    eliminations,
                    unitCellObjs,
                    [d],
                    {
                        level1Msg: `Look at ${unit.name} — one candidate is trapped inside a single 3\u00d73 box.`,
                        level2Msg: `Locked Candidates (Claiming): in ${unit.name}, every spot for ${d} (blue) lies in Box ${firstBox + 1}, clearing ${d} from the rest of Box ${firstBox + 1}.`,
                    }
                );
            }
        }
    }
    return null;
}

function _findNakedSubsetHint(board, cand, allUnits, sizes = [2, 3]) {
    for (const k of sizes) {
        const label = k === 2 ? 'Naked Pair' : 'Naked Triple';
        for (const unit of allUnits) {
            const eligible = [];
            for (const [r, c] of unit.cells) {
                if (board[r][c] === 0 && cand[r][c].size >= 2 && cand[r][c].size <= k) {
                    eligible.push({ r, c });
                }
            }
            for (const combo of _getCombinations(eligible, k)) {
                const unionDigits = new Set();
                for (const { r, c } of combo) {
                    for (const d of cand[r][c]) unionDigits.add(d);
                }
                if (unionDigits.size !== k) continue;

                const comboKeys = combo.map(p => `${p.r},${p.c}`);
                const comboSet = new Set(comboKeys);
                const elimMap = new Map();
                const affectedUnitNames = [];
                const seenUnitNames = new Set();
                for (const peerUnit of allUnits) {
                    if (!comboKeys.every(ck => peerUnit.cellKeySet.has(ck))) continue;
                    let hitPeerUnit = false;
                    for (const [r, c] of peerUnit.cells) {
                        const cKey = `${r},${c}`;
                        if (board[r][c] !== 0 || comboSet.has(cKey)) continue;
                        for (const d of unionDigits) {
                            if (cand[r][c].has(d)) {
                                elimMap.set(`${cKey}:${d}`, { r, c, digit: d });
                                hitPeerUnit = true;
                            }
                        }
                    }
                    if (hitPeerUnit && !seenUnitNames.has(peerUnit.name)) {
                        seenUnitNames.add(peerUnit.name);
                        affectedUnitNames.push(peerUnit.name);
                    }
                }
                if (elimMap.size > 0) {
                    const sorted = Array.from(unionDigits).sort((a, b) => a - b);
                    const causeWithDigits = combo.map(({ r, c }) => ({ r, c, digits: Array.from(cand[r][c]) }));
                    const affectedScope = affectedUnitNames.length > 0 ? affectedUnitNames.join(' & ') : unit.name;
                    const unitCellObjs = unit.cells.map(([ur, uc]) => ({ r: ur, c: uc }));
                    return _buildEliminationHint(
                        label,
                        `Cells ${_formatCellList(combo)} in ${unit.name} form a ${label} {${sorted.join(', ')}}, eliminating those candidates from other cells in ${affectedScope}.`,
                        causeWithDigits,
                        Array.from(elimMap.values()),
                        unitCellObjs,
                        null,
                        {
                            ...(unit.type === 'cage' ? { highlightCageIds: [unit.cageId] } : {}),
                            level1Msg: `Inspect ${unit.name} — ${k} cells share a closed set of ${k} candidates.`,
                            level2Msg: `${label}: cells ${_formatCellList(combo)} (blue) can only contain {${sorted.join(', ')}}, blocking those digits from peer cells in ${affectedScope}.`,
                        }
                    );
                }
            }
        }
    }
    return null;
}

function _findHiddenSubsetHint(board, cand, allUnits, cageMandatoryMap = null, sizes = [2, 3]) {
    for (const k of sizes) {
        const label = k === 2 ? 'Hidden Pair' : 'Hidden Triple';
        for (const unit of allUnits) {
            const mandatorySet = (unit.type === 'cage' && cageMandatoryMap) ? cageMandatoryMap.get(unit.cageId) : null;
            const digitSpots = new Map();
            for (let d = 1; d <= 9; d++) {
                if (unit.type === 'cage' && (!mandatorySet || !mandatorySet.has(d))) continue;
                const cells = [];
                for (const [r, c] of unit.cells) {
                    if (board[r][c] === 0 && cand[r][c].has(d)) cells.push({ r, c });
                }
                if (cells.length >= 2 && cells.length <= k) {
                    digitSpots.set(d, cells);
                }
            }
            const digits = Array.from(digitSpots.keys());
            for (const dCombo of _getCombinations(digits, k)) {
                const unionMap = new Map();
                for (const d of dCombo) {
                    for (const p of digitSpots.get(d)) {
                        unionMap.set(`${p.r},${p.c}`, p);
                    }
                }
                if (unionMap.size !== k) continue;

                const dSet = new Set(dCombo);
                const unionCells = Array.from(unionMap.values());
                const eliminations = [];
                const causeWithDigits = [];
                for (const { r, c } of unionCells) {
                    const kept = [];
                    for (const d of cand[r][c]) {
                        if (dSet.has(d)) {
                            kept.push(d);
                        } else {
                            eliminations.push({ r, c, digit: d });
                        }
                    }
                    causeWithDigits.push({ r, c, digits: kept });
                }
                if (eliminations.length > 0) {
                    const unitCellObjs = unit.cells.map(([ur, uc]) => ({ r: ur, c: uc }));
                    const sortedDigits = dCombo.slice().sort((a, b) => a - b);
                    const fullMsg = unit.type === 'cage'
                        ? `Mandatory digits {${sortedDigits.join(', ')}} in ${unit.name} can appear only in cells ${_formatCellList(unionCells)}, removing other candidates from those cells.`
                        : `In ${unit.name}, digits {${sortedDigits.join(', ')}} appear only in cells ${_formatCellList(unionCells)}, removing other candidates from those cells.`;
                    return _buildEliminationHint(
                        label,
                        fullMsg,
                        causeWithDigits,
                        eliminations,
                        unitCellObjs,
                        null,
                        {
                            ...(unit.type === 'cage' ? { highlightCageIds: [unit.cageId] } : {}),
                            level1Msg: `Check ${unit.name} — ${k} required digits are restricted to the exact same ${k} cells.`,
                            level2Msg: `${label}: ${unit.type === 'cage' ? 'mandatory ' : ''}digits {${sortedDigits.join(', ')}} only fit inside ${_formatCellList(unionCells)} (blue), so extra notes in those cells can be cleared.`,
                        }
                    );
                }
            }
        }
    }
    return null;
}

function _findFishHint(board, cand, sizes = [2, 3]) {
    for (const k of sizes) {
        const label = k === 2 ? 'X-Wing' : 'Swordfish';
        for (let d = 1; d <= 9; d++) {
            // Row-based fish
            const rowEntries = [];
            for (let r = 0; r < 9; r++) {
                const cols = [];
                for (let c = 0; c < 9; c++) {
                    if (board[r][c] === 0 && cand[r][c].has(d)) cols.push(c);
                }
                if (cols.length >= 2 && cols.length <= k) rowEntries.push({ r, cols });
            }
            for (const rCombo of _getCombinations(rowEntries, k)) {
                const colSet = new Set();
                for (const entry of rCombo) {
                    for (const cc of entry.cols) colSet.add(cc);
                }
                if (colSet.size !== k) continue;

                const baseRows = new Set(rCombo.map(e => e.r));
                const eliminations = [];
                for (let rr = 0; rr < 9; rr++) {
                    if (baseRows.has(rr)) continue;
                    for (const cc of colSet) {
                        if (board[rr][cc] === 0 && cand[rr][cc].has(d)) {
                            eliminations.push({ r: rr, c: cc, digit: d });
                        }
                    }
                }
                if (eliminations.length > 0) {
                    const causeCells = [];
                    for (const entry of rCombo) {
                        for (const cc of entry.cols) causeCells.push({ r: entry.r, c: cc });
                    }
                    const rowsStr = rCombo.map(e => e.r + 1).join(', ');
                    const colsStr = Array.from(colSet).sort((a, b) => a - b).map(c => c + 1).join(', ');
                    return _buildEliminationHint(
                        label,
                        `${label} on digit ${d} across Rows ${rowsStr} and Columns ${colsStr} eliminates ${d} from other cells in Columns ${colsStr}.`,
                        causeCells,
                        eliminations,
                        [],
                        [d],
                        {
                            focusCells: causeCells,
                            level1Msg: `Look across Rows ${rowsStr} — one candidate aligns tightly within ${k} shared columns.`,
                            level2Msg: `${label}: digit ${d} in Rows ${rowsStr} is restricted to Columns ${colsStr} (blue), blocking ${d} from all other rows in those columns.`,
                        }
                    );
                }
            }

            // Column-based fish
            const colEntries = [];
            for (let c = 0; c < 9; c++) {
                const rows = [];
                for (let r = 0; r < 9; r++) {
                    if (board[r][c] === 0 && cand[r][c].has(d)) rows.push(r);
                }
                if (rows.length >= 2 && rows.length <= k) colEntries.push({ c, rows });
            }
            for (const cCombo of _getCombinations(colEntries, k)) {
                const rowSet = new Set();
                for (const entry of cCombo) {
                    for (const rr of entry.rows) rowSet.add(rr);
                }
                if (rowSet.size !== k) continue;

                const baseCols = new Set(cCombo.map(e => e.c));
                const eliminations = [];
                for (let cc = 0; cc < 9; cc++) {
                    if (baseCols.has(cc)) continue;
                    for (const rr of rowSet) {
                        if (board[rr][cc] === 0 && cand[rr][cc].has(d)) {
                            eliminations.push({ r: rr, c: cc, digit: d });
                        }
                    }
                }
                if (eliminations.length > 0) {
                    const causeCells = [];
                    for (const entry of cCombo) {
                        for (const rr of entry.rows) causeCells.push({ r: rr, c: entry.c });
                    }
                    const colsStr = cCombo.map(e => e.c + 1).join(', ');
                    const rowsStr = Array.from(rowSet).sort((a, b) => a - b).map(r => r + 1).join(', ');
                    return _buildEliminationHint(
                        label,
                        `${label} on digit ${d} across Columns ${colsStr} and Rows ${rowsStr} eliminates ${d} from other cells in Rows ${rowsStr}.`,
                        causeCells,
                        eliminations,
                        [],
                        [d],
                        {
                            focusCells: causeCells,
                            level1Msg: `Look across Columns ${colsStr} — one candidate aligns tightly within ${k} shared rows.`,
                            level2Msg: `${label}: digit ${d} in Columns ${colsStr} is restricted to Rows ${rowsStr} (blue), blocking ${d} from all other columns in those rows.`,
                        }
                    );
                }
            }
        }
    }
    return null;
}

function _findXYWingHint(emptyCells, cand) {
    const bivalues = [];
    for (const { r, c } of emptyCells) {
        if (cand[r][c].size === 2) {
            bivalues.push({ r, c, pair: Array.from(cand[r][c]).sort((a, b) => a - b) });
        }
    }

    for (const pivot of bivalues) {
        const [X, Y] = pivot.pair;
        const wXZ = [];
        const wYZ = [];
        for (const wing of bivalues) {
            if (!_cellsSeeEachOther(pivot.r, pivot.c, wing.r, wing.c)) continue;
            const [a, b] = wing.pair;
            const hasX = a === X || b === X;
            const hasY = a === Y || b === Y;
            if (hasX && !hasY) {
                wXZ.push({ r: wing.r, c: wing.c, pair: wing.pair, z: a === X ? b : a });
            } else if (hasY && !hasX) {
                wYZ.push({ r: wing.r, c: wing.c, pair: wing.pair, z: a === Y ? b : a });
            }
        }
        for (const w1 of wXZ) {
            for (const w2 of wYZ) {
                if (w1.z !== w2.z) continue;
                const Z = w1.z;
                const eliminations = [];
                for (const { r, c } of emptyCells) {
                    if ((r === pivot.r && c === pivot.c) || (r === w1.r && c === w1.c) || (r === w2.r && c === w2.c)) continue;
                    if (_cellsSeeEachOther(r, c, w1.r, w1.c) && _cellsSeeEachOther(r, c, w2.r, w2.c) && cand[r][c].has(Z)) {
                        eliminations.push({ r, c, digit: Z });
                    }
                }
                if (eliminations.length > 0) {
                    const causeList = [
                        { r: pivot.r, c: pivot.c, digits: pivot.pair },
                        { r: w1.r, c: w1.c, digits: w1.pair },
                        { r: w2.r, c: w2.c, digits: w2.pair },
                    ];
                    return _buildEliminationHint(
                        'XY-Wing',
                        `XY-Wing: pivot (${pivot.r + 1},${pivot.c + 1}) {${X},${Y}} with wings (${w1.r + 1},${w1.c + 1}) {${w1.pair.join(',')}} & (${w2.r + 1},${w2.c + 1}) {${w2.pair.join(',')}} eliminates ${Z} from common peers.`,
                        causeList,
                        eliminations,
                        [],
                        null,
                        {
                            focusCells: [{ r: pivot.r, c: pivot.c }, { r: w1.r, c: w1.c }, { r: w2.r, c: w2.c }],
                            level1Msg: `Inspect the 3 highlighted bi-value cells around pivot (${pivot.r + 1},${pivot.c + 1}).`,
                            level2Msg: `XY-Wing: whichever of {${X},${Y}} goes in pivot (${pivot.r + 1},${pivot.c + 1}), one of the two wings must hold ${Z}, eliminating ${Z} from cells seeing both wings.`,
                        }
                    );
                }
            }
        }
    }
    return null;
}

function _findSkyscraperHint(board, emptyCells, cand) {
    for (let d = 1; d <= 9; d++) {
        // Row conjugate pairs
        const rowPairs = [];
        for (let r = 0; r < 9; r++) {
            const cols = [];
            for (let c = 0; c < 9; c++) {
                if (board[r][c] === 0 && cand[r][c].has(d)) cols.push(c);
            }
            if (cols.length === 2) rowPairs.push({ r, cols });
        }
        for (const [p1, p2] of _getCombinations(rowPairs, 2)) {
            let sharedCol = -1;
            let roof1 = null;
            let roof2 = null;
            for (const c1 of p1.cols) {
                for (const c2 of p2.cols) {
                    if (c1 === c2) {
                        sharedCol = c1;
                        roof1 = { r: p1.r, c: p1.cols[0] === c1 ? p1.cols[1] : p1.cols[0] };
                        roof2 = { r: p2.r, c: p2.cols[0] === c2 ? p2.cols[1] : p2.cols[0] };
                    }
                }
            }
            if (sharedCol === -1 || roof1.c === roof2.c) continue;
            const causeCells = [{ r: p1.r, c: sharedCol }, roof1, { r: p2.r, c: sharedCol }, roof2];
            const causeKeys = new Set(causeCells.map(p => `${p.r},${p.c}`));
            const eliminations = [];
            for (const { r, c } of emptyCells) {
                if (causeKeys.has(`${r},${c}`)) continue;
                if (_cellsSeeEachOther(r, c, roof1.r, roof1.c) && _cellsSeeEachOther(r, c, roof2.r, roof2.c) && cand[r][c].has(d)) {
                    eliminations.push({ r, c, digit: d });
                }
            }
            if (eliminations.length > 0) {
                return _buildEliminationHint(
                    'Skyscraper',
                    `Skyscraper on digit ${d} in Rows ${p1.r + 1} & ${p2.r + 1} (linked at Column ${sharedCol + 1}) eliminates ${d} from cells seeing roofs (${roof1.r + 1},${roof1.c + 1}) and (${roof2.r + 1},${roof2.c + 1}).`,
                    causeCells,
                    eliminations,
                    [],
                    [d],
                    {
                        focusCells: causeCells,
                        level1Msg: `Look at the 4 highlighted cells in Rows ${p1.r + 1} & ${p2.r + 1} forming a single-digit chain.`,
                        level2Msg: `Skyscraper: digit ${d} has 2 spots in Row ${p1.r + 1} and Row ${p2.r + 1} aligned on Column ${sharedCol + 1}, so at least one roof (${roof1.r + 1},${roof1.c + 1}) or (${roof2.r + 1},${roof2.c + 1}) must be ${d}.`,
                    }
                );
            }
        }

        // Col conjugate pairs
        const colPairs = [];
        for (let c = 0; c < 9; c++) {
            const rows = [];
            for (let r = 0; r < 9; r++) {
                if (board[r][c] === 0 && cand[r][c].has(d)) rows.push(r);
            }
            if (rows.length === 2) colPairs.push({ c, rows });
        }
        for (const [p1, p2] of _getCombinations(colPairs, 2)) {
            let sharedRow = -1;
            let roof1 = null;
            let roof2 = null;
            for (const r1 of p1.rows) {
                for (const r2 of p2.rows) {
                    if (r1 === r2) {
                        sharedRow = r1;
                        roof1 = { r: p1.rows[0] === r1 ? p1.rows[1] : p1.rows[0], c: p1.c };
                        roof2 = { r: p2.rows[0] === r2 ? p2.rows[1] : p2.rows[0], c: p2.c };
                    }
                }
            }
            if (sharedRow === -1 || roof1.r === roof2.r) continue;
            const causeCells = [{ r: sharedRow, c: p1.c }, roof1, { r: sharedRow, c: p2.c }, roof2];
            const causeKeys = new Set(causeCells.map(p => `${p.r},${p.c}`));
            const eliminations = [];
            for (const { r, c } of emptyCells) {
                if (causeKeys.has(`${r},${c}`)) continue;
                if (_cellsSeeEachOther(r, c, roof1.r, roof1.c) && _cellsSeeEachOther(r, c, roof2.r, roof2.c) && cand[r][c].has(d)) {
                    eliminations.push({ r, c, digit: d });
                }
            }
            if (eliminations.length > 0) {
                return _buildEliminationHint(
                    'Skyscraper',
                    `Skyscraper on digit ${d} in Columns ${p1.c + 1} & ${p2.c + 1} (linked at Row ${sharedRow + 1}) eliminates ${d} from cells seeing roofs (${roof1.r + 1},${roof1.c + 1}) and (${roof2.r + 1},${roof2.c + 1}).`,
                    causeCells,
                    eliminations,
                    [],
                    [d],
                    {
                        focusCells: causeCells,
                        level1Msg: `Look at the 4 highlighted cells in Columns ${p1.c + 1} & ${p2.c + 1} forming a single-digit chain.`,
                        level2Msg: `Skyscraper: digit ${d} has 2 spots in Column ${p1.c + 1} and Column ${p2.c + 1} aligned on Row ${sharedRow + 1}, so at least one roof (${roof1.r + 1},${roof1.c + 1}) or (${roof2.r + 1},${roof2.c + 1}) must be ${d}.`,
                    }
                );
            }
        }
    }
    return null;
}

function _findXYZWingHint(emptyCells, cand) {
    const bivalues = [];
    for (const { r, c } of emptyCells) {
        if (cand[r][c].size === 2) bivalues.push({ r, c });
    }
    if (bivalues.length < 2) return null;
    for (const pivot of emptyCells) {
        const pc = cand[pivot.r][pivot.c];
        if (pc.size !== 3) continue;
        const wings = bivalues.filter(w =>
            _cellsSeeEachOther(pivot.r, pivot.c, w.r, w.c) && Array.from(cand[w.r][w.c]).every(d => pc.has(d))
        );
        for (const [w1, w2] of _getCombinations(wings, 2)) {
            const p1 = Array.from(cand[w1.r][w1.c]).sort((a, b) => a - b);
            const p2 = Array.from(cand[w2.r][w2.c]).sort((a, b) => a - b);
            const shared = p1.filter(d => p2.includes(d));
            if (shared.length !== 1) continue;
            const Z = shared[0];
            const eliminations = [];
            for (const { r, c } of emptyCells) {
                if (cand[r][c].has(Z)
                    && _cellsSeeEachOther(r, c, pivot.r, pivot.c)
                    && _cellsSeeEachOther(r, c, w1.r, w1.c)
                    && _cellsSeeEachOther(r, c, w2.r, w2.c)) {
                    eliminations.push({ r, c, digit: Z });
                }
            }
            if (eliminations.length === 0) continue;
            const pivotDigits = Array.from(pc).sort((a, b) => a - b);
            const pivotName = `(${pivot.r + 1},${pivot.c + 1})`;
            const w1Name = `(${w1.r + 1},${w1.c + 1})`;
            const w2Name = `(${w2.r + 1},${w2.c + 1})`;
            const o1 = p1.find(d => d !== Z);
            const o2 = p2.find(d => d !== Z);
            const focus = [pivot, w1, w2].map(({ r, c }) => ({ r, c }));
            return _buildEliminationHint(
                'XYZ-Wing',
                `XYZ-Wing: one of ${pivotName}, ${w1Name} and ${w2Name} must be ${Z}, so ${Z} can be removed from ${_formatCellList(eliminations)}, which ${eliminations.length === 1 ? 'sees' : 'see'} all three.`,
                [
                    { r: pivot.r, c: pivot.c, digits: pivotDigits },
                    { r: w1.r, c: w1.c, digits: p1 },
                    { r: w2.r, c: w2.c, digits: p2 },
                ],
                eliminations,
                [],
                null,
                {
                    focusCells: focus,
                    level1Msg: `Inspect the 3 highlighted cells: ${pivotName} has three notes, and the other two cells each hold two of them.`,
                    level2Msg: `XYZ-Wing: if ${pivotName} is ${o1}, then ${w1Name} is ${Z}. If ${pivotName} is ${o2}, then ${w2Name} is ${Z}. Otherwise ${pivotName} itself is ${Z}. In every case one of the three cells is ${Z}.`,
                }
            );
        }
    }
    return null;
}

// ---- Alternating inference chains (AIC) ----
// Node = (row * 9 + col) * 9 + (digit - 1). Strong link: at least one end is true. Weak link: at most one end is true.
function _chainNode(node) {
    const cell = Math.floor(node / 9);
    return { r: Math.floor(cell / 9), c: cell % 9, digit: (node % 9) + 1 };
}

function _chainCellName(node) {
    const { r, c } = _chainNode(node);
    return `(${r + 1},${c + 1})`;
}

function _buildChainGraph(board, emptyCells, cand) {
    const live = [];
    const strong = new Array(729).fill(null);
    const weak = new Array(729).fill(null);
    const addStrong = (a, b, unitName) => {
        if (!strong[a]) strong[a] = [];
        if (!strong[a].some(link => link.to === b)) strong[a].push({ to: b, unitName });
    };
    const spotsByDigit = Array.from({ length: 10 }, () => []);
    for (const { r, c } of emptyCells) {
        const digits = Array.from(cand[r][c]).sort((a, b) => a - b);
        const nodes = digits.map(d => (r * 9 + c) * 9 + d - 1);
        for (let i = 0; i < nodes.length; i++) {
            live.push(nodes[i]);
            weak[nodes[i]] = nodes.filter(n => n !== nodes[i]);
            spotsByDigit[digits[i]].push({ r, c, node: nodes[i] });
        }
        if (nodes.length === 2) {
            addStrong(nodes[0], nodes[1], '');
            addStrong(nodes[1], nodes[0], '');
        }
    }
    for (let d = 1; d <= 9; d++) {
        const spots = spotsByDigit[d];
        for (let i = 0; i < spots.length; i++) {
            for (let j = i + 1; j < spots.length; j++) {
                if (_cellsSeeEachOther(spots[i].r, spots[i].c, spots[j].r, spots[j].c)) {
                    weak[spots[i].node].push(spots[j].node);
                    weak[spots[j].node].push(spots[i].node);
                }
            }
        }
    }
    for (const unit of _SUDOKU_UNITS) {
        for (let d = 1; d <= 9; d++) {
            const nodes = [];
            for (const [r, c] of unit.cells) {
                if (board[r][c] === 0 && cand[r][c].has(d)) nodes.push((r * 9 + c) * 9 + d - 1);
            }
            if (nodes.length === 2) {
                addStrong(nodes[0], nodes[1], unit.name);
                addStrong(nodes[1], nodes[0], unit.name);
            }
        }
    }
    return { live, strong, weak };
}

function _classifyChain(path, cand) {
    const nodes = path.map(step => _chainNode(step.node));
    if (nodes.every(n => n.digit === nodes[0].digit)) return { title: 'X-Chain', rank: 0 };
    const isBivalueLink = (i) => nodes[i].r === nodes[i + 1].r && nodes[i].c === nodes[i + 1].c;
    let allBivalue = true;
    for (let i = 0; i < nodes.length; i += 2) {
        if (!isBivalueLink(i)) allBivalue = false;
    }
    if (allBivalue) return { title: 'XY-Chain', rank: 1 };
    if (nodes.length === 6 && isBivalueLink(0) && !isBivalueLink(2) && isBivalueLink(4)
        && nodes[0].digit === nodes[5].digit && nodes[1].digit === nodes[4].digit) {
        return { title: 'W-Wing', rank: 1 };
    }
    return { title: 'Chain (AIC)', rank: 2 };
}

function _formatEliminationGroups(eliminations) {
    const byDigit = new Map();
    for (const e of eliminations) {
        if (!byDigit.has(e.digit)) byDigit.set(e.digit, []);
        byDigit.get(e.digit).push(e);
    }
    return Array.from(byDigit.keys()).sort((a, b) => a - b)
        .map(d => `${d} from ${_formatCellList(byDigit.get(d))}`)
        .join(', and ');
}

function _buildChainHint(path, targets, cand) {
    // path[0] is assumed false, path[1] is then true, path[2] false, ... and the last node is true
    const { title } = _classifyChain(path, cand);
    const first = _chainNode(path[0].node);
    const last = _chainNode(path[path.length - 1].node);
    const firstName = _chainCellName(path[0].node);
    const lastName = _chainCellName(path[path.length - 1].node);
    const strongCount = path.length / 2;
    const isLong = strongCount > 5;
    const isLoop = path[0].node === path[path.length - 1].node;

    const trueClause = (i) => {
        const { digit } = _chainNode(path[i].node);
        const { unitName } = path[i];
        const name = unitName ? _chainCellName(path[i].node) : 'it';
        if (!unitName) return isLong ? `${name} is ${digit}` : `${name} is ${digit} (its only other note)`;
        return isLong
            ? `${name} is ${digit} (${unitName})`
            : `${name} is ${digit} (the only other place for ${digit} in ${unitName})`;
    };
    const sentences = [`If ${firstName} is not ${first.digit}, then ${trueClause(1)}.`];
    for (let i = 2; i < path.length; i += 2) {
        sentences.push(`So ${_chainCellName(path[i].node)} is not ${_chainNode(path[i].node).digit}, and ${trueClause(i + 1)}.`);
    }
    const either = isLoop
        ? `So ${firstName} is ${first.digit} in every case.`
        : (first.digit === last.digit
            ? `So one of the two ends, ${firstName} or ${lastName}, is ${first.digit}.`
            : `So ${firstName} is ${first.digit}, or ${lastName} is ${last.digit}.`);
    const legend = isLong
        ? ' A row, column or box in brackets has only one other place for the digit. No brackets: the cell has only two notes.'
        : '';

    const eliminations = targets.map(node => {
        const { r, c, digit } = _chainNode(node);
        return { r, c, digit };
    });
    const removeText = _formatEliminationGroups(eliminations);
    let message;
    if (isLoop) {
        message = `${title}: ${firstName} must be ${first.digit}, because assuming the opposite leads back to it. Remove ${removeText}.`;
    } else if (first.r === last.r && first.c === last.c) {
        message = `${title}: ${firstName} is ${first.digit} or ${last.digit}, whichever end of the chain is true. Remove ${removeText}.`;
    } else if (first.digit === last.digit) {
        const reason = eliminations.length === 1 ? 'which sees both ends' : 'which all see both ends';
        message = `${title}: one of the two ends, ${firstName} or ${lastName}, is ${first.digit}. Remove ${removeText}, ${reason}.`;
    } else {
        const reason = eliminations.length === 1 ? 'because that note would make both ends false' : 'because each of these notes would make both ends false';
        message = `${title}: ${firstName} is ${first.digit}, or ${lastName} is ${last.digit}. Remove ${removeText}, ${reason}.`;
    }

    const cellMap = new Map();
    for (const step of path) {
        const { r, c, digit } = _chainNode(step.node);
        const key = `${r},${c}`;
        if (!cellMap.has(key)) cellMap.set(key, { r, c, digits: [] });
        const entry = cellMap.get(key);
        if (!entry.digits.includes(digit)) entry.digits.push(digit);
    }
    const causeCells = Array.from(cellMap.values());
    const formula = path.map((step, i) => {
        const { r, c, digit } = _chainNode(step.node);
        return `R${r + 1}C${c + 1}${i % 2 === 0 ? '\u2260' : '='}${digit}`;
    }).join(' \u2192 ');

    return _buildEliminationHint(title, message, causeCells, eliminations, [], null, {
        focusCells: causeCells.map(({ r, c }) => ({ r, c })),
        formula,
        chainLength: strongCount,
        level1Msg: `Look at the ${causeCells.length} highlighted cells. Their notes are linked, so one digit decides the next.`,
        level2Msg: `${title}: ${sentences.join(' ')} ${either}${legend}`,
    });
}

function _findAICHint(board, emptyCells, cand, maxStrong = 12) {
    const { live, strong, weak } = _buildChainGraph(board, emptyCells, cand);
    const seenOn = new Int32Array(729);
    const seenOff = new Int32Array(729);
    const fromOff = new Int32Array(729);
    const fromOn = new Int32Array(729);
    const linkUnit = new Array(729).fill('');
    const nearStart = new Uint8Array(729);
    const seesNode = (a, b) => {
        const ca = Math.floor(a / 9);
        const cb = Math.floor(b / 9);
        if (ca === cb) return a !== b;
        return a % 9 === b % 9 && _cellsSeeEachOther(Math.floor(ca / 9), ca % 9, Math.floor(cb / 9), cb % 9);
    };
    // True nodes of one chain must be able to stand together, otherwise its text would contradict itself
    const fitsPath = (node, offNode, start) => {
        let off = offNode;
        while (off !== start) {
            const on = fromOn[off];
            if (off === node || on === node || seesNode(on, node)) return false;
            off = fromOff[on];
        }
        return true;
    };
    const pathTo = (node, offNode, unitName, start) => {
        const steps = [{ node, unitName }];
        let off = offNode;
        while (off !== start) {
            steps.push({ node: off, unitName: '' });
            const on = fromOn[off];
            steps.push({ node: on, unitName: linkUnit[on] });
            off = fromOff[on];
        }
        steps.push({ node: start, unitName: '' });
        return steps.reverse();
    };

    let best = null;
    const consider = (path, targets, len) => {
        const { rank } = _classifyChain(path, cand);
        if (!best || len < best.len || (len === best.len && (rank < best.rank || (rank === best.rank && targets.length > best.targets.length)))) {
            best = { path, targets, len, rank };
        }
    };

    let stamp = 0;
    for (const start of live) {
        if (!strong[start]) continue;
        stamp++;
        for (const n of weak[start]) nearStart[n] = 1;
        seenOff[start] = stamp;
        let offFrontier = [start];
        for (let len = 1; len <= (best ? best.len : maxStrong) && offFrontier.length > 0; len++) {
            const onFrontier = [];
            for (const off of offFrontier) {
                for (const { to, unitName } of strong[off]) {
                    if (to === start) {
                        if (len > 1) {
                            const cellMates = weak[start].filter(n => Math.floor(n / 9) === Math.floor(start / 9));
                            if (cellMates.length > 0) consider(pathTo(to, off, unitName, start), cellMates, len);
                        }
                        continue;
                    }
                    if (seenOn[to] === stamp || !fitsPath(to, off, start)) continue;
                    seenOn[to] = stamp;
                    fromOff[to] = off;
                    linkUnit[to] = unitName;
                    onFrontier.push(to);
                    if (weak[to].some(n => nearStart[n] === 1)) {
                        consider(pathTo(to, off, unitName, start), weak[to].filter(n => nearStart[n] === 1), len);
                    }
                }
            }
            const nextOff = [];
            for (const on of onFrontier) {
                for (const off of weak[on]) {
                    if (seenOff[off] === stamp || !strong[off]) continue;
                    seenOff[off] = stamp;
                    fromOn[off] = on;
                    nextOff.push(off);
                }
            }
            offFrontier = nextOff;
        }
        for (const n of weak[start]) nearStart[n] = 0;
    }
    return best ? _buildChainHint(best.path, best.targets.slice().sort((a, b) => a - b), cand) : null;
}

// ---- Contradiction chain: assume one note, follow singles only, stop at an impossibility ----
const _SUDOKU_PEER_INDEX = Array.from({ length: 81 }, (_, a) =>
    Array.from({ length: 81 }, (__, b) => b).filter(b => _cellsSeeEachOther(Math.floor(a / 9), a % 9, Math.floor(b / 9), b % 9))
);
// For each cell: its row, column and box as [unit index, position inside the unit]
const _SUDOKU_HOUSE_INDEX = Array.from({ length: 81 }, (_, cell) => {
    const houses = [];
    _SUDOKU_UNITS.forEach((unit, h) => {
        const pos = unit.cells.findIndex(([r, c]) => r * 9 + c === cell);
        if (pos >= 0) houses.push([h, pos]);
    });
    return houses;
});

function _bitCount(x) {
    let n = 0;
    for (let m = x; m; m &= m - 1) n++;
    return n;
}

function _lowBitIndex(mask) {
    return 31 - Math.clz32(mask & -mask);
}

function _runContradictionProbe(base, startNode, maxPlacements) {
    // The work arrays are shared by all probes of one hint and reset here
    const { cellMask, houseMask, houseDone, mask, spots, done, filled, queued, removedBy } = base;
    mask.set(cellMask);
    spots.set(houseMask);
    done.set(houseDone);
    filled.fill(0);
    queued.fill(0);
    // Each placement keeps the set of placements it needs (itself included) as three 27-bit words
    const placements = [];
    const pending = [{ node: startNode, unitName: '', need: [0, 0, 0], size: 0 }];
    queued[startNode] = 1;
    let best = null;

    const withSize = (need) => ({ need, size: _bitCount(need[0]) + _bitCount(need[1]) + _bitCount(need[2]) });
    const addNeed = (need, node) => {
        const other = placements[removedBy[node]].need;
        need[0] |= other[0];
        need[1] |= other[1];
        need[2] |= other[2];
    };
    const needOfCell = (cell, keepBit) => {
        const need = [0, 0, 0];
        for (let m = cellMask[cell] & ~keepBit; m; m &= m - 1) addNeed(need, cell * 9 + _lowBitIndex(m));
        return withSize(need);
    };
    const needOfHouse = (house, d, keepBit) => {
        const need = [0, 0, 0];
        for (let m = houseMask[house * 9 + d] & ~keepBit; m; m &= m - 1) {
            const spot = _SUDOKU_UNITS[house].cells[_lowBitIndex(m)];
            addNeed(need, (spot[0] * 9 + spot[1]) * 9 + d);
        }
        return withSize(need);
    };

    while (pending.length > 0) {
        let pick = 0;
        for (let i = 1; i < pending.length; i++) {
            if (pending[i].size < pending[pick].size) pick = i;
        }
        const next = pending.splice(pick, 1)[0];
        if (next.size + 1 >= (best ? best.size : maxPlacements)) break;
        const cell = Math.floor(next.node / 9);
        const d = next.node % 9;
        if (filled[cell] || !(mask[cell] & (1 << d))) continue;

        const idx = placements.length;
        next.need[Math.floor(idx / 27)] |= 1 << (idx % 27);
        placements.push(next);
        filled[cell] = 1;
        for (const [h] of _SUDOKU_HOUSE_INDEX[cell]) done[h * 9 + d] = 1;

        const touchedCells = [];
        const touchedHouses = [];
        const remove = (c2, d2) => {
            mask[c2] &= ~(1 << d2);
            removedBy[c2 * 9 + d2] = idx;
            for (const [h, pos] of _SUDOKU_HOUSE_INDEX[c2]) {
                spots[h * 9 + d2] &= ~(1 << pos);
                if (!done[h * 9 + d2]) touchedHouses.push(h * 9 + d2);
            }
        };
        for (let m = mask[cell] & ~(1 << d); m; m &= m - 1) remove(cell, _lowBitIndex(m));
        for (const p of _SUDOKU_PEER_INDEX[cell]) {
            if (!filled[p] && (mask[p] & (1 << d))) {
                remove(p, d);
                touchedCells.push(p);
            }
        }

        for (const p of touchedCells) {
            if (mask[p] === 0) {
                const fail = needOfCell(p, 0);
                if (fail.size < (best ? best.size : maxPlacements)) best = { ...fail, failCell: p };
            } else if ((mask[p] & (mask[p] - 1)) === 0) {
                const node = p * 9 + _lowBitIndex(mask[p]);
                if (!queued[node]) {
                    queued[node] = 1;
                    pending.push({ node, unitName: '', ...needOfCell(p, mask[p]) });
                }
            }
        }
        for (const key of touchedHouses) {
            const m = spots[key];
            if (m & (m - 1)) continue;
            const house = Math.floor(key / 9);
            const d2 = key % 9;
            if (m === 0) {
                const fail = needOfHouse(house, d2, 0);
                if (fail.size < (best ? best.size : maxPlacements)) best = { ...fail, failHouse: house, failDigit: d2 + 1 };
            } else {
                const [r, c] = _SUDOKU_UNITS[house].cells[_lowBitIndex(m)];
                const node = (r * 9 + c) * 9 + d2;
                if (!filled[r * 9 + c] && !queued[node]) {
                    queued[node] = 1;
                    pending.push({ node, unitName: _SUDOKU_UNITS[house].name, ...needOfHouse(house, d2, m) });
                }
            }
        }
    }
    if (!best) return null;
    return {
        failCell: best.failCell,
        failHouse: best.failHouse,
        failDigit: best.failDigit,
        count: best.size,
        steps: placements.filter((_, i) => best.need[Math.floor(i / 27)] & (1 << (i % 27))),
    };
}

function _findContradictionHint(board, emptyCells, cand) {
    const cellMask = new Int32Array(81);
    const houseMask = new Int32Array(27 * 9);
    const houseDone = new Uint8Array(27 * 9);
    for (const { r, c } of emptyCells) {
        for (const d of cand[r][c]) cellMask[r * 9 + c] |= 1 << (d - 1);
    }
    for (let cell = 0; cell < 81; cell++) {
        const digit = board[Math.floor(cell / 9)][cell % 9];
        for (const [h, pos] of _SUDOKU_HOUSE_INDEX[cell]) {
            if (digit > 0) houseDone[h * 9 + digit - 1] = 1;
            for (let m = cellMask[cell]; m; m &= m - 1) houseMask[h * 9 + _lowBitIndex(m)] |= 1 << pos;
        }
    }

    const base = {
        cellMask,
        houseMask,
        houseDone,
        mask: new Int32Array(81),
        spots: new Int32Array(27 * 9),
        done: new Uint8Array(27 * 9),
        filled: new Uint8Array(81),
        queued: new Uint8Array(729),
        removedBy: new Int16Array(729),
    };
    let best = null;
    for (const cap of [6, 12, 82]) { // Short chains first, so most boards need only the cheap pass
        for (const { r, c } of emptyCells) {
            for (const d of Array.from(cand[r][c]).sort((a, b) => a - b)) {
                const res = _runContradictionProbe(base, (r * 9 + c) * 9 + d - 1, best ? best.count : cap);
                if (res) best = { ...res, r, c, digit: d };
            }
        }
        if (best) break;
    }
    if (!best) return null;

    const name = `(${best.r + 1},${best.c + 1})`;
    const forced = best.steps.slice(1);
    const describe = (step, withReason) => {
        const { digit } = _chainNode(step.node);
        const text = `${_chainCellName(step.node)} is ${digit}`;
        if (!withReason) return text;
        return step.unitName ? `${text} (only place in ${step.unitName})` : `${text} (only note left)`;
    };
    let forcedText;
    if (forced.length <= 8) {
        forcedText = forced.map(s => describe(s, true)).join(', then ');
    } else if (forced.length <= 16) {
        forcedText = forced.map(s => describe(s, false)).join(', ');
    } else {
        forcedText = `${forced.slice(0, 9).map(s => describe(s, false)).join(', ')}, then ${forced.length - 14} more singles, then ${forced.slice(-5).map(s => describe(s, false)).join(', ')}`;
    }
    const failText = best.failCell === undefined
        ? `digit ${best.failDigit} has no place left in ${_SUDOKU_UNITS[best.failHouse].name}`
        : `(${Math.floor(best.failCell / 9) + 1},${best.failCell % 9 + 1}) has no note left`;
    const causeCells = best.steps.map(step => {
        const n = _chainNode(step.node);
        return { r: n.r, c: n.c, digits: [n.digit] };
    });
    if (best.failCell !== undefined) {
        causeCells.push({ r: Math.floor(best.failCell / 9), c: best.failCell % 9, digits: [] });
    }
    const forcedSentence = forced.length > 0 ? ` Singles then force, in this order: ${forcedText}.` : '';
    const stepWord = forced.length === 1 ? 'forced single' : 'forced singles';
    return _buildEliminationHint(
        'Contradiction Chain',
        `Contradiction Chain: with ${best.digit} in ${name}, ${failText} after ${forced.length} ${stepWord}. So ${name} is not ${best.digit}. Remove ${best.digit} from it.`,
        causeCells,
        [{ r: best.r, c: best.c, digit: best.digit }],
        [],
        null,
        {
            focusCells: [{ r: best.r, c: best.c }],
            chainLength: forced.length,
            level1Msg: `Test the notes of cell ${name}. One of them runs into a dead end after ${forced.length} ${stepWord}.`,
            level2Msg: `Contradiction Chain: suppose ${name} is ${best.digit}.${forcedSentence} Now ${failText}, so ${name} cannot be ${best.digit}.`,
        }
    );
}

function _findWingsAndChainsHint(board, emptyCells, cand) {
    return _findSkyscraperHint(board, emptyCells, cand) || _findXYWingHint(emptyCells, cand);
}

function computeClassicSudokuHint() {
    if (state.gameMode !== 'classic' || !state.isPlayMode || !state.solutionGrid) return null;

    // Step 0: Sanity check against solution
    const wrongCells = [];
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            const v = state.playerGrid[r][c];
            if (v > 0 && v !== state.solutionGrid[r][c]) {
                wrongCells.push({ r, c, entered: v });
            }
        }
    }
    if (wrongCells.length > 0) {
        const first = wrongCells[0];
        return _finalizeClassicHint({
            type: 'fix_wrong',
            maxLevel: 1,
            level: 1,
            title: 'Step 0 \u00b7 Wrong Digit Detected',
            message: `Cell (${first.r + 1}, ${first.c + 1}) has incorrect digit ${first.entered}. Notes cannot be trusted while errors remain. Click Apply Fix to erase it.`,
            targetCell: { r: first.r, c: first.c },
            wrongCells,
            errorCells: wrongCells,
            causeCells: [],
            unitCells: [],
            noteStatusMap: {},
        });
    }

    // Build current board & empty cell list
    const board = Array.from({ length: 9 }, (_, r) =>
        Array.from({ length: 9 }, (__, c) => state.givenGrid[r][c] || state.playerGrid[r][c])
    );
    const emptyCells = [];
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            if (board[r][c] === 0) emptyCells.push({ r, c });
        }
    }
    if (emptyCells.length === 0) return null;

    // Phase A: Notes-free direct deductions (Full House, Naked Single, Hidden Single)
    const basicCand = computeBasicCandidates(board);
    const directHint = _findFullHouseHint(board, basicCand)
        || _findNakedSingleHint(emptyCells, basicCand)
        || _findHiddenSingleHint(board, basicCand);
    if (directHint) return directHint;

    // Phase B: Non-destructive candidate note validation & normalization
    const normalizeHint = _validateAndNormalizeNotesStep(emptyCells, basicCand, 'row/col/box conflicts');
    if (normalizeHint) return normalizeHint;

    // Phase C: Human-like solver using valid narrowed player notes U(r,c)
    const cand = state.notesGrid.map(row => row.map(s => new Set(s)));

    let hint = _findNakedSingleHint(emptyCells, cand)
        || _findHiddenSingleHint(board, cand)
        || _findLockedCandidatesHint(board, cand)
        || _findNakedSubsetHint(board, cand, _SUDOKU_UNITS, [2])
        || _findHiddenSubsetHint(board, cand, _SUDOKU_UNITS, null, [2])
        || _findNakedSubsetHint(board, cand, _SUDOKU_UNITS, [3])
        || _findHiddenSubsetHint(board, cand, _SUDOKU_UNITS, null, [3])
        || _findFishHint(board, cand, [2])
        || _findSkyscraperHint(board, emptyCells, cand)
        || _findXYWingHint(emptyCells, cand)
        || _findFishHint(board, cand, [3])
        || _findXYZWingHint(emptyCells, cand)
        || _findAICHint(board, emptyCells, cand, 12)
        || _findContradictionHint(board, emptyCells, cand);
    if (hint) return hint;

    // Phase D: Fallback direct reveal on minimum-candidate empty cell
    let bestCell = emptyCells[0];
    for (const cell of emptyCells) {
        if (cand[cell.r][cell.c].size < cand[bestCell.r][bestCell.c].size) {
            bestCell = cell;
        }
    }
    const solDigit = state.solutionGrid[bestCell.r][bestCell.c];
    return _finalizeClassicHint({
        type: 'fill_digit',
        isFallback: true,
        maxLevel: 2,
        level: 1,
        title: 'Direct Hint (Fallback)',
        level1Title: 'Direct Hint \u00b7 Where to Look',
        level1Msg: `No standard pattern matched here — inspect cell (${bestCell.r + 1}, ${bestCell.c + 1}) (fewest candidates: ${cand[bestCell.r][bestCell.c].size}).`,
        message: `No basic/intermediate logic pattern matched. Direct hint: cell (${bestCell.r + 1}, ${bestCell.c + 1}) is ${solDigit}. Click Apply Hint to fill it.`,
        targetCell: bestCell,
        digit: solDigit,
        focusCells: [bestCell],
        causeCells: [bestCell],
        unitCells: [],
        noteStatusMap: cand[bestCell.r][bestCell.c].has(solDigit)
            ? { [`${bestCell.r},${bestCell.c}:${solDigit}`]: 'target' }
            : {},
    });
}

// ======================== KILLER SUDOKU HINT ENGINE ========================
function _solveVirtualCageTuples(cells, targetSum, cand, forbiddenDigitsSet, allDistinct = true, cellCageMap = null) {
    const m = cells.length;
    const supportedPerCell = Array.from({ length: m }, () => new Set());
    if (m === 0) {
        return { aborted: false, tupleCount: targetSum === 0 ? 1 : 0, supportedPerCell, mandatoryDigits: new Set() };
    }

    // Order cells by ascending candidate count (MRV) for speed
    const order = Array.from({ length: m }, (_, i) => i).sort((a, b) => cand[cells[a].r][cells[a].c].size - cand[cells[b].r][cells[b].c].size);
    const orderedCells = order.map(idx => cells[idx]);
    const availOpts = orderedCells.map(({ r, c }) =>
        Array.from(cand[r][c]).filter(d => !forbiddenDigitsSet.has(d)).sort((a, b) => a - b)
    );
    for (let i = 0; i < m; i++) {
        if (availOpts[i].length === 0) {
            return { aborted: false, tupleCount: 0, supportedPerCell, mandatoryDigits: new Set() };
        }
    }

    const suffixMin = new Array(m + 1).fill(0);
    const suffixMax = new Array(m + 1).fill(0);
    for (let i = m - 1; i >= 0; i--) {
        suffixMin[i] = suffixMin[i + 1] + availOpts[i][0];
        suffixMax[i] = suffixMax[i + 1] + availOpts[i][availOpts[i].length - 1];
    }

    const mustDiffer = Array.from({ length: m }, () => []);
    for (let i = 0; i < m; i++) {
        const ci = orderedCells[i];
        const cageI = cellCageMap ? cellCageMap.get(`${ci.r},${ci.c}`) : null;
        for (let j = 0; j < i; j++) {
            const cj = orderedCells[j];
            const cageJ = cellCageMap ? cellCageMap.get(`${cj.r},${cj.c}`) : null;
            if (allDistinct || _cellsSeeEachOther(ci.r, ci.c, cj.r, cj.c) || (cageI && cageJ && cageI === cageJ)) {
                mustDiffer[i].push(j);
            }
        }
    }

    const assigned = new Array(m).fill(0);
    const orderedSupported = Array.from({ length: m }, () => new Set());
    let mandatoryIntersection = null;
    const validDigitMasks = new Set();
    let tupleCount = 0;
    let nodeCount = 0;
    const NODE_LIMIT = 30000;
    let aborted = false;

    function dfs(depth, runningSum) {
        if (aborted) return;
        if (++nodeCount > NODE_LIMIT) {
            aborted = true;
            return;
        }
        if (depth === m) {
            if (runningSum === targetSum) {
                tupleCount++;
                let mask = 0;
                for (let i = 0; i < m; i++) {
                    orderedSupported[i].add(assigned[i]);
                    mask |= (1 << assigned[i]);
                }
                if (validDigitMasks.size <= 5) {
                    validDigitMasks.add(mask);
                }
                if (mandatoryIntersection === null) {
                    mandatoryIntersection = new Set(assigned);
                } else {
                    for (const d of Array.from(mandatoryIntersection)) {
                        if (!assigned.includes(d)) mandatoryIntersection.delete(d);
                    }
                }
            }
            return;
        }
        const remNeeded = targetSum - runningSum;
        if (remNeeded < suffixMin[depth] || remNeeded > suffixMax[depth]) return;

        const opts = availOpts[depth];
        const conflicts = mustDiffer[depth];
        for (let k = 0; k < opts.length; k++) {
            const val = opts[k];
            let ok = true;
            for (let p = 0; p < conflicts.length; p++) {
                if (assigned[conflicts[p]] === val) {
                    ok = false;
                    break;
                }
            }
            if (!ok) continue;
            assigned[depth] = val;
            dfs(depth + 1, runningSum + val);
            if (aborted) return;
        }
    }

    dfs(0, 0);
    if (aborted) {
        return { aborted: true, tupleCount: 0, supportedPerCell, mandatoryDigits: new Set(), validDigitSets: null };
    }
    for (let i = 0; i < m; i++) {
        supportedPerCell[order[i]] = orderedSupported[i];
    }
    let validDigitSets = null;
    if (validDigitMasks.size > 0 && validDigitMasks.size <= 5) {
        validDigitSets = Array.from(validDigitMasks).map(mask => {
            const ds = [];
            for (let d = 1; d <= 9; d++) {
                if (mask & (1 << d)) ds.push(d);
            }
            return ds;
        }).sort((a, b) => {
            for (let i = 0; i < Math.min(a.length, b.length); i++) {
                if (a[i] !== b[i]) return a[i] - b[i];
            }
            return a.length - b.length;
        });
    }
    return {
        aborted: false,
        tupleCount,
        supportedPerCell,
        mandatoryDigits: mandatoryIntersection || new Set(),
        validDigitSets,
    };
}

function _findRule45Deductions(board, cand, cellCageMap) {
    const realCageSignatures = new Set(
        state.cages
            .filter(c => c.cells && c.cells.length > 0 && c.sum > 0)
            .map(c => c.cells.map(([r, c]) => `${r},${c}`).sort().join('|'))
    );

    const singleHints = [];
    const virtualCages = [];
    const seenVirtualSigs = new Set();

    for (const region of _RULE45_REGIONS) {
        const regionSum = 45 * region.k;

        // 1) Innie analysis: cages wholly contained inside region
        const insideCages = [];
        const coveredByInside = new Set();
        let insideCageSum = 0;
        for (const cage of state.cages) {
            if (!cage.cells || cage.cells.length === 0 || cage.sum === null || cage.sum <= 0) continue;
            if (cage.cells.every(([r, c]) => region.cellKeySet.has(`${r},${c}`))) {
                insideCages.push(cage);
                insideCageSum += cage.sum;
                for (const [r, c] of cage.cells) coveredByInside.add(`${r},${c}`);
            }
        }
        if (insideCages.length > 0 && coveredByInside.size < region.cells.length) {
            const unfilledInnie = [];
            const filledInnie = [];
            let filledInnieSum = 0;
            for (const [r, c] of region.cells) {
                if (coveredByInside.has(`${r},${c}`)) continue;
                if (board[r][c] > 0) {
                    filledInnie.push({ r, c, val: board[r][c] });
                    filledInnieSum += board[r][c];
                } else {
                    unfilledInnie.push({ r, c });
                }
            }
            if (unfilledInnie.length === 1) {
                const target = unfilledInnie[0];
                const digit = regionSum - insideCageSum - filledInnieSum;
                if (digit >= 1 && digit <= 9 && cand[target.r][target.c].has(digit)) {
                    const sumTerms = insideCages.map(c => c.sum).concat(filledInnie.map(p => p.val));
                    const sumExpr = sumTerms.length > 1 ? `(${sumTerms.join(' + ')})` : String(sumTerms[0] || 0);
                    singleHints.push({
                        pureCount: filledInnie.length === 0 ? 0 : 1,
                        k: region.k,
                        hint: _finalizeClassicHint({
                            type: 'fill_digit',
                            isRule45: true,
                            title: 'Rule of 45 (Single Innie)',
                            level1Title: 'Killer Hint \u00b7 Where to Look',
                            level1Msg: `Apply the Rule of 45 in ${region.name} (total ${regionSum}) — look at the cages wholly inside it.`,
                            level2Msg: `Rule of 45 (Single Innie): ${region.name} ${region.k > 1 ? 'sum' : 'sums'} to ${regionSum}, and its enclosed cages${filledInnie.length > 0 ? ' and filled cells' : ''} leave just 1 single-cell innie.`,
                            level2Formula: `${regionSum} - ${sumExpr} = ?`,
                            formula: `${regionSum} - ${sumExpr} = ${digit}`,
                            message: `In ${region.name} (total ${regionSum}), the enclosed cages${filledInnie.length > 0 ? ' and filled cells' : ''} sum to ${insideCageSum + filledInnieSum}, leaving (${target.r + 1}, ${target.c + 1}) = ${digit}. Click Apply Hint to fill it.`,
                            targetCell: target,
                            digit,
                            causeCells: [target],
                            unitCells: region.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                            highlightCageIds: insideCages.map(c => c.id),
                            noteStatusMap: state.notesGrid[target.r][target.c].has(digit)
                                ? { [`${target.r},${target.c}:${digit}`]: 'target' }
                                : {},
                        }),
                    });
                }
            } else if (unfilledInnie.length >= 2 && unfilledInnie.length <= 3) {
                const vSum = regionSum - insideCageSum - filledInnieSum;
                const sig = unfilledInnie.map(p => `${p.r},${p.c}`).sort().join('|');
                if (vSum >= 3 && !realCageSignatures.has(sig) && !seenVirtualSigs.has(sig)) {
                    seenVirtualSigs.add(sig);
                    const sumTerms = insideCages.map(c => c.sum).concat(filledInnie.map(p => p.val));
                    const sumExpr = sumTerms.length > 1 ? `(${sumTerms.join(' + ')})` : String(sumTerms[0] || 0);
                    virtualCages.push({
                        kind: 'Innie',
                        region,
                        regionSum,
                        cells: unfilledInnie,
                        sum: vSum,
                        cageIds: insideCages.map(c => c.id),
                        formula: `${regionSum} - ${sumExpr} = ${vSum}`,
                    });
                }
            }
        }

        // 2) Outie analysis: cages intersecting region
        const overlappingCages = [];
        const coveredByOverlap = new Set();
        let overlapCageSum = 0;
        for (const cage of state.cages) {
            if (!cage.cells || cage.cells.length === 0 || cage.sum === null || cage.sum <= 0) continue;
            if (cage.cells.some(([r, c]) => region.cellKeySet.has(`${r},${c}`))) {
                overlappingCages.push(cage);
                overlapCageSum += cage.sum;
                for (const [r, c] of cage.cells) coveredByOverlap.add(`${r},${c}`);
            }
        }
        if (overlappingCages.length > 0) {
            let hasEmptyUncovered = false;
            let uncoveredFilledSum = 0;
            for (const [r, c] of region.cells) {
                if (!coveredByOverlap.has(`${r},${c}`)) {
                    if (board[r][c] === 0) {
                        hasEmptyUncovered = true;
                        break;
                    }
                    uncoveredFilledSum += board[r][c];
                }
            }
            if (!hasEmptyUncovered) {
                const unfilledOutie = [];
                const filledOutie = [];
                let filledOutieSum = 0;
                for (const cage of overlappingCages) {
                    for (const [r, c] of cage.cells) {
                        if (region.cellKeySet.has(`${r},${c}`)) continue;
                        if (board[r][c] > 0) {
                            filledOutie.push({ r, c, val: board[r][c] });
                            filledOutieSum += board[r][c];
                        } else {
                            unfilledOutie.push({ r, c });
                        }
                    }
                }
                const buildOutieBaseExpr = () => {
                    const cageTerms = overlappingCages.length > 1
                        ? `(${overlappingCages.map(c => c.sum).join(' + ')})`
                        : String(overlappingCages[0].sum);
                    const regionTerm = uncoveredFilledSum > 0 ? `(${regionSum} - ${uncoveredFilledSum})` : String(regionSum);
                    const filledOutieTerm = filledOutie.length > 1
                        ? ` - (${filledOutie.map(p => p.val).join(' + ')})`
                        : (filledOutie.length === 1 ? ` - ${filledOutie[0].val}` : '');
                    return `${cageTerms} - ${regionTerm}${filledOutieTerm}`;
                };

                if (unfilledOutie.length === 1) {
                    const target = unfilledOutie[0];
                    const effectiveRegionSum = regionSum - uncoveredFilledSum;
                    const digit = overlapCageSum - effectiveRegionSum - filledOutieSum;
                    if (digit >= 1 && digit <= 9 && cand[target.r][target.c].has(digit)) {
                        const baseExpr = buildOutieBaseExpr();
                        singleHints.push({
                            pureCount: (filledOutie.length === 0 && uncoveredFilledSum === 0) ? 0 : 1,
                            k: region.k,
                            hint: _finalizeClassicHint({
                                type: 'fill_digit',
                                isRule45: true,
                                title: 'Rule of 45 (Single Outie)',
                                level1Title: 'Killer Hint \u00b7 Where to Look',
                                level1Msg: `Apply the Rule of 45 on ${region.name} (total ${regionSum}) — look at the cages spilling outside it.`,
                                level2Msg: `Rule of 45 (Single Outie): the cages covering ${region.name} total ${overlapCageSum}, leaving just 1 outie cell outside ${region.name}.`,
                                level2Formula: `${baseExpr} = ?`,
                                formula: `${baseExpr} = ${digit}`,
                                message: `Cages covering ${region.name} sum to ${overlapCageSum}; subtracting ${region.name} (${effectiveRegionSum})${filledOutieSum > 0 ? ` and filled outies (${filledOutieSum})` : ''} leaves (${target.r + 1}, ${target.c + 1}) = ${digit}. Click Apply Hint to fill it.`,
                                targetCell: target,
                                digit,
                                causeCells: [target],
                                unitCells: region.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                                highlightCageIds: overlappingCages.map(c => c.id),
                                noteStatusMap: state.notesGrid[target.r][target.c].has(digit)
                                    ? { [`${target.r},${target.c}:${digit}`]: 'target' }
                                    : {},
                            }),
                        });
                    }
                } else if (unfilledOutie.length >= 2 && unfilledOutie.length <= 3) {
                    const effectiveRegionSum = regionSum - uncoveredFilledSum;
                    const vSum = overlapCageSum - effectiveRegionSum - filledOutieSum;
                    const sig = unfilledOutie.map(p => `${p.r},${p.c}`).sort().join('|');
                    if (vSum >= 3 && !realCageSignatures.has(sig) && !seenVirtualSigs.has(sig)) {
                        seenVirtualSigs.add(sig);
                        virtualCages.push({
                            kind: 'Outie',
                            region,
                            regionSum,
                            cells: unfilledOutie,
                            sum: vSum,
                            cageIds: overlappingCages.map(c => c.id),
                            formula: `${buildOutieBaseExpr()} = ${vSum}`,
                        });
                    }
                }
            }
        }
    }

    singleHints.sort((a, b) => (a.pureCount - b.pureCount) || (a.k - b.k));
    return {
        singleHint: singleHints.length > 0 ? singleHints[0].hint : null,
        virtualCages,
    };
}

function _findLastCellInCageHint(board) {
    for (const cage of state.cages) {
        if (!cage.cells || cage.cells.length === 0 || cage.sum === null || cage.sum <= 0) continue;
        let filledSum = 0;
        const filledVals = [];
        const cageEmpties = [];
        for (const [r, c] of cage.cells) {
            const v = board[r][c];
            if (v > 0) {
                filledSum += v;
                filledVals.push(v);
            } else {
                cageEmpties.push({ r, c });
            }
        }
        if (cageEmpties.length === 1) {
            const target = cageEmpties[0];
            const digit = cage.sum - filledSum;
            if (digit >= 1 && digit <= 9) {
                const subExpr = filledVals.length > 1 ? `(${filledVals.join(' + ')})` : String(filledVals[0] || 0);
                const formula = filledVals.length > 0 ? `${cage.sum} - ${subExpr} = ${digit}` : `Single-cell cage = ${cage.sum}`;
                const level2Formula = filledVals.length > 0 ? `${cage.sum} - ${subExpr} = ?` : `Single-cell cage = ${cage.sum}`;
                const alreadyClause = filledVals.length === 1
                    ? ` already has ${filledVals[0]}`
                    : (filledVals.length > 1 ? ` already has ${filledVals.join(' + ')} = ${filledSum}` : ' has just 1 cell');
                const filledMsgClause = filledVals.length === 1
                    ? ` and it already has ${filledVals[0]}`
                    : (filledVals.length > 1 ? ` and filled cells sum to ${filledSum}` : '');
                return _finalizeClassicHint({
                    type: 'fill_digit',
                    title: 'Last Cell in Cage',
                    level1Title: 'Killer Hint \u00b7 Where to Look',
                    level1Msg: `Check the highlighted Cage ${cage.sum} — only one empty cell remains inside it.`,
                    level2Msg: `Last Cell in Cage: Cage ${cage.sum}${alreadyClause}, so ${filledVals.length > 0 ? 'the last cell must make up the rest' : 'that cell holds the whole sum'}.`,
                    level2Formula,
                    formula,
                    message: `Cage sum is ${cage.sum}${filledMsgClause}, so the last cell (${target.r + 1}, ${target.c + 1}) must be ${digit}. Click Apply Hint to place ${digit}.`,
                    targetCell: target,
                    digit,
                    causeCells: [target],
                    unitCells: cage.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                    highlightCageIds: [cage.id],
                    noteStatusMap: state.notesGrid[target.r][target.c].has(digit)
                        ? { [`${target.r},${target.c}:${digit}`]: 'target' }
                        : {},
                });
            }
        }
    }
    return null;
}

function computeKillerSudokuHint() {
    if (state.gameMode !== 'killer' || !state.isPlayMode || !state.solutionGrid) return null;

    const cellCageMap = new Map();
    for (const cage of state.cages) {
        if (!cage.cells) continue;
        for (const [r, c] of cage.cells) {
            cellCageMap.set(`${r},${c}`, cage);
        }
    }

    // Build current board state
    const board = Array.from({ length: 9 }, (_, r) =>
        Array.from({ length: 9 }, (__, c) => state.givenGrid[r][c] || state.playerGrid[r][c])
    );

    // Step 0a: Duplicate digits inside any cage
    for (const cage of state.cages) {
        if (!cage.cells || cage.cells.length === 0) continue;
        const digitLocs = new Map();
        for (const [r, c] of cage.cells) {
            const v = board[r][c];
            if (v > 0) {
                if (!digitLocs.has(v)) digitLocs.set(v, []);
                digitLocs.get(v).push({ r, c });
            }
        }
        for (const [dupDigit, locs] of digitLocs.entries()) {
            if (locs.length < 2) continue;
            let wrongCells = locs
                .filter(({ r, c }) => state.playerGrid[r][c] > 0 && state.playerGrid[r][c] !== state.solutionGrid[r][c])
                .map(({ r, c }) => ({ r, c, entered: dupDigit }));
            if (wrongCells.length === 0) {
                wrongCells = locs
                    .filter(({ r, c }) => state.playerGrid[r][c] > 0)
                    .map(({ r, c }) => ({ r, c, entered: dupDigit }));
            }
            if (wrongCells.length === 0) continue;
            const first = wrongCells[0];
            return _finalizeClassicHint({
                type: 'fix_wrong',
                maxLevel: 1,
                level: 1,
                title: 'Step 0 \u00b7 Duplicate Digit in Cage',
                formula: `Cage ${cage.sum || '?'}: duplicate digit ${dupDigit}`,
                message: `Cage ${cage.sum || '?'} contains duplicate digit ${dupDigit} at ${_formatCellList(locs)}. Digits cannot repeat within a cage. Click Apply Fix to erase the wrong entry.`,
                targetCell: { r: first.r, c: first.c },
                wrongCells,
                errorCells: locs,
                errorCageIds: [cage.id],
                causeCells: [],
                unitCells: [],
                noteStatusMap: {},
            });
        }
    }

    // Step 0b: Cage sum violations (exceeds T_K, filled sum != T_K, or impossible remaining sum)
    for (const cage of state.cages) {
        if (!cage.cells || cage.cells.length === 0 || cage.sum === null || cage.sum <= 0) continue;
        const filledDigits = [];
        const playerCellsInCage = [];
        let filledSum = 0;
        let emptyCount = 0;
        for (const [r, c] of cage.cells) {
            const v = board[r][c];
            if (v > 0) {
                filledDigits.push(v);
                filledSum += v;
                if (state.playerGrid[r][c] > 0) {
                    playerCellsInCage.push({ r, c, entered: state.playerGrid[r][c] });
                }
            } else {
                emptyCount++;
            }
        }
        if (playerCellsInCage.length === 0) continue;

        const remSum = cage.sum - filledSum;
        const impossibleRemaining = emptyCount > 0 && (
            remSum <= 0 || _computeCageDigitUnion(emptyCount, remSum, new Set(filledDigits)).size === 0
        );
        const isSumInvalid = (filledSum > cage.sum)
            || (emptyCount === 0 && filledSum !== cage.sum)
            || impossibleRemaining;

        if (isSumInvalid) {
            let wrongCells = playerCellsInCage.filter(({ r, c, entered }) => entered !== state.solutionGrid[r][c]);
            if (wrongCells.length === 0) wrongCells = playerCellsInCage;
            const first = wrongCells[0];
            const formulaStr = emptyCount === 0
                ? `Cage ${cage.sum}: filled sum ${filledSum} \u2260 ${cage.sum}`
                : (remSum <= 0
                    ? `Cage ${cage.sum}: filled sum ${filledSum} leaves ${remSum} for ${emptyCount} cell(s)`
                    : `Cage ${cage.sum}: remaining ${remSum} impossible in ${emptyCount} cell(s)`);
            return _finalizeClassicHint({
                type: 'fix_wrong',
                maxLevel: 1,
                level: 1,
                title: 'Step 0 \u00b7 Cage Sum Violation',
                formula: formulaStr,
                message: `Cage ${cage.sum} violates its target sum (${formulaStr}). Notes cannot be trusted until fixed. Click Apply Fix to erase wrong digit(s).`,
                targetCell: { r: first.r, c: first.c },
                wrongCells,
                errorCells: cage.cells.map(([r, c]) => ({ r, c })),
                errorCageIds: [cage.id],
                causeCells: [],
                unitCells: [],
                noteStatusMap: {},
            });
        }
    }

    // Step 0c: General solution / Sudoku conflict check
    const wrongCells = [];
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            const v = state.playerGrid[r][c];
            if (v > 0 && v !== state.solutionGrid[r][c]) {
                wrongCells.push({ r, c, entered: v });
            }
        }
    }
    if (wrongCells.length > 0) {
        const first = wrongCells[0];
        const badCage = cellCageMap.get(`${first.r},${first.c}`);
        return _finalizeClassicHint({
            type: 'fix_wrong',
            maxLevel: 1,
            level: 1,
            title: 'Step 0 \u00b7 Wrong Digit Detected',
            formula: `Cell (${first.r + 1}, ${first.c + 1}) = ${first.entered} conflicts with solution`,
            message: `Cell (${first.r + 1}, ${first.c + 1}) has incorrect digit ${first.entered}. Notes cannot be trusted while errors remain. Click Apply Fix to erase it.`,
            targetCell: { r: first.r, c: first.c },
            wrongCells,
            errorCells: wrongCells,
            errorCageIds: badCage ? [badCage.id] : [],
            causeCells: [],
            unitCells: [],
            noteStatusMap: {},
        });
    }

    const emptyCells = [];
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            if (board[r][c] === 0) emptyCells.push({ r, c });
        }
    }
    if (emptyCells.length === 0) return null;

    // Phase A: Notes-free direct Killer & Sudoku deductions (BEFORE forcing candidate notes)
    const sudokuBasicCand = computeBasicCandidates(board);
    const killerBasicCand = computeKillerBasicCandidates(board);
    const phaseADirectHint = _findLastCellInCageHint(board)
        || _findFullHouseHint(board, sudokuBasicCand)
        || _findNakedSingleHint(emptyCells, sudokuBasicCand)
        || _findHiddenSingleHint(board, sudokuBasicCand)
        || _findRule45Deductions(board, killerBasicCand, cellCageMap).singleHint
        || _findNakedSingleHint(emptyCells, killerBasicCand)
        || _findHiddenSingleHint(board, killerBasicCand);
    if (phaseADirectHint) return phaseADirectHint;

    // Phase B: Non-destructive Killer candidates validation & normalization
    const normalizeHint = _validateAndNormalizeNotesStep(emptyCells, killerBasicCand, 'Sudoku or cage sum conflicts');
    if (normalizeHint) return normalizeHint;

    // Phase C: Killer human-like solver using valid player notes U(r,c)
    const cand = state.notesGrid.map(row => row.map(s => new Set(s)));

    // C.1 Last Cell in Cage, Naked/Hidden Single, Rule of 45 Single Innie/Outie
    const quickHint = _findLastCellInCageHint(board)
        || _findNakedSingleHint(emptyCells, cand)
        || _findHiddenSingleHint(board, cand);
    if (quickHint) return quickHint;

    const rule45Data = _findRule45Deductions(board, cand, cellCageMap);
    if (rule45Data.singleHint) return rule45Data.singleHint;

    // Precompute valid tuple analyses for active multi-cell cages
    const cageAnalyses = new Map();
    const cageMandatoryMap = new Map();
    const allUnitsForSubsets = [..._SUDOKU_UNITS];
    for (const cage of state.cages) {
        if (!cage.cells || cage.cells.length < 2 || cage.sum === null || cage.sum <= 0) continue;
        const filledSet = new Set();
        let filledSum = 0;
        const cageEmpties = [];
        for (const [r, c] of cage.cells) {
            const v = board[r][c];
            if (v > 0) {
                filledSet.add(v);
                filledSum += v;
            } else {
                cageEmpties.push({ r, c });
            }
        }
        if (cageEmpties.length < 2) continue;
        const remSum = cage.sum - filledSum;
        const analysis = _solveVirtualCageTuples(cageEmpties, remSum, cand, filledSet, true, cellCageMap);
        cageAnalyses.set(cage.id, { cage, filledSet, filledSum, remSum, emptyCells: cageEmpties, analysis });
        if (!analysis.aborted) {
            cageMandatoryMap.set(cage.id, analysis.mandatoryDigits);
        }
        if (cageEmpties.length >= 3) {
            allUnitsForSubsets.push({
                type: 'cage',
                cageId: cage.id,
                name: `Cage ${cage.sum}`,
                cells: cage.cells,
                cellKeySet: new Set(cage.cells.map(([ur, uc]) => `${ur},${uc}`)),
            });
        }
    }

    const findCageSplittingHint = (onlySingleFill) => {
        for (const info of cageAnalyses.values()) {
            const { cage, filledSet, remSum, emptyCells: cageEmpties } = info;
            if (cageEmpties.length < 3) continue;
            const cageEmptyKeySet = new Set(cageEmpties.map(p => `${p.r},${p.c}`));

            const subCandidates = [];
            for (const k of [2, 3]) {
                if (k >= cageEmpties.length) break;
                const eligible = cageEmpties.filter(({ r, c }) => cand[r][c].size >= 2 && cand[r][c].size <= k);
                for (const combo of _getCombinations(eligible, k)) {
                    const unionDigits = new Set();
                    for (const { r, c } of combo) {
                        for (const d of cand[r][c]) unionDigits.add(d);
                    }
                    if (unionDigits.size === k) {
                        let subSum = 0;
                        for (const d of unionDigits) subSum += d;
                        const labelList = Array.from(unionDigits).sort((a, b) => a - b).join(',');
                        subCandidates.push({
                            subCells: combo,
                            subSum,
                            extraForbidden: unionDigits,
                            sourceDesc: `subset {${labelList}} at ${_formatCellList(combo)} (sum ${subSum})`,
                        });
                    }
                }
            }
            for (const vc of rule45Data.virtualCages) {
                if (vc.cells.length < cageEmpties.length && vc.cells.every(p => cageEmptyKeySet.has(`${p.r},${p.c}`))) {
                    subCandidates.push({
                        subCells: vc.cells,
                        subSum: vc.sum,
                        extraForbidden: new Set(),
                        sourceDesc: `virtual cage ${_formatCellList(vc.cells)} (sum ${vc.sum})`,
                    });
                }
            }

            for (const sub of subCandidates) {
                const subKeySet = new Set(sub.subCells.map(p => `${p.r},${p.c}`));
                const remCells = cageEmpties.filter(p => !subKeySet.has(`${p.r},${p.c}`));
                if (remCells.length === 0 || remCells.length > 4) continue;
                const remTarget = remSum - sub.subSum;
                if (remTarget <= 0) continue;

                if (onlySingleFill && remCells.length === 1) {
                    const tCell = remCells[0];
                    if (remTarget >= 1 && remTarget <= 9 && cand[tCell.r][tCell.c].has(remTarget) && cand[tCell.r][tCell.c].size > 1) {
                        const causeWithDigits = sub.subCells.map(({ r, c }) => ({ r, c, digits: Array.from(cand[r][c]) }));
                        return _finalizeClassicHint({
                            type: 'fill_digit',
                            title: 'Cage Splitting',
                            level1Title: 'Killer Hint \u00b7 Where to Look',
                            level1Msg: `Inspect Cage ${cage.sum} — a subset or sub-cage inside it pins down its partial sum.`,
                            level2Msg: `Cage Splitting: inside Cage ${cage.sum}, ${sub.sourceDesc} leaves just 1 cell (${tCell.r + 1}, ${tCell.c + 1}) to absorb the remainder.`,
                            level2Formula: `Cage ${cage.sum}: ${remSum} - ${sub.subSum} = ?`,
                            formula: `Cage ${cage.sum}: ${remSum} - ${sub.subSum} = ${remTarget}`,
                            message: `Inside Cage ${cage.sum}, ${sub.sourceDesc} leaves (${tCell.r + 1}, ${tCell.c + 1}) = ${remSum} - ${sub.subSum} = ${remTarget}. Click Apply Hint to place ${remTarget}.`,
                            targetCell: tCell,
                            digit: remTarget,
                            causeCells: causeWithDigits,
                            unitCells: cage.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                            highlightCageIds: [cage.id],
                            noteStatusMap: {
                                ...Object.fromEntries(causeWithDigits.flatMap(({ r, c, digits }) => digits.map(d => [`${r},${c}:${d}`, 'cause']))),
                                [`${tCell.r},${tCell.c}:${remTarget}`]: 'target',
                            },
                        });
                    }
                } else if (!onlySingleFill && remCells.length > 1) {
                    const combinedForbidden = new Set([...filledSet, ...sub.extraForbidden]);
                    const splitAnalysis = _solveVirtualCageTuples(remCells, remTarget, cand, combinedForbidden, true, cellCageMap);
                    if (splitAnalysis.aborted || splitAnalysis.tupleCount === 0) continue;
                    const eliminations = [];
                    for (let i = 0; i < remCells.length; i++) {
                        const { r, c } = remCells[i];
                        for (const d of cand[r][c]) {
                            if (!splitAnalysis.supportedPerCell[i].has(d)) {
                                eliminations.push({ r, c, digit: d });
                            }
                        }
                    }
                    if (eliminations.length > 0) {
                        const causeWithDigits = sub.subCells.map(({ r, c }) => ({ r, c, digits: Array.from(cand[r][c]) }));
                        return _buildEliminationHint(
                            'Cage Splitting',
                            `In Cage ${cage.sum}, ${sub.sourceDesc} leaves remaining cells ${_formatCellList(remCells)} with sum ${remTarget}, eliminating impossible candidates.`,
                            causeWithDigits,
                            eliminations,
                            cage.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                            null,
                            {
                                highlightCageIds: [cage.id],
                                level1Msg: `Inspect Cage ${cage.sum} — a subset or virtual cage inside it narrows the remaining cells' sum.`,
                                level2Msg: `Cage Splitting: in Cage ${cage.sum}, ${sub.sourceDesc} forces the remaining ${remCells.length} cell(s) to sum to ${remTarget}.`,
                                level2Formula: `Cage ${cage.sum}: ${remSum} - ${sub.subSum} = ${remTarget}`,
                                formula: `Cage ${cage.sum}: ${remSum} - ${sub.subSum} = ${remTarget}`,
                            }
                        );
                    }
                }
            }
        }
        return null;
    };

    // Prefer clear arithmetic 1-cell Cage Splitting fill before opaque multi-cell combination filtering
    const singleSplitHint = findCageSplittingHint(true);
    if (singleSplitHint) return singleSplitHint;

    // C.2 Cage Combination Filtering (orphan note pruning inside cage)
    for (const info of cageAnalyses.values()) {
        const { cage, remSum, emptyCells: cageEmpties, analysis } = info;
        if (analysis.aborted || analysis.tupleCount === 0) continue;
        const eliminations = [];
        const causeCells = [];
        for (let i = 0; i < cageEmpties.length; i++) {
            const { r, c } = cageEmpties[i];
            const kept = [];
            let removedAny = false;
            for (const d of cand[r][c]) {
                if (analysis.supportedPerCell[i].has(d)) {
                    kept.push(d);
                } else {
                    eliminations.push({ r, c, digit: d });
                    removedAny = true;
                }
            }
            if (!removedAny || kept.length > 0) {
                causeCells.push({ r, c, digits: kept });
            }
        }
        if (eliminations.length > 0) {
            const elimDesc = eliminations.slice(0, 6).map(e => `${e.digit} at (${e.r + 1},${e.c + 1})`).join(', ');
            const validSetsStr = (analysis.validDigitSets && analysis.validDigitSets.length <= 4)
                ? analysis.validDigitSets.map(ds => `{${ds.join(',')}}`).join(', ')
                : '';
            const formulaStr = validSetsStr
                ? `Cage ${cage.sum} (rem ${remSum}): valid sets ${validSetsStr}`
                : `Cage ${cage.sum}: ${cageEmpties.length} cells need sum ${remSum}`;
            const setsSentence = validSetsStr ? ` Valid combinations: ${validSetsStr}.` : '';
            return _buildEliminationHint(
                'Cage Combination Filtering',
                `In Cage ${cage.sum} (${cageEmpties.length} empty cell(s) remaining sum = ${remSum}), no valid combination supports ${elimDesc}${eliminations.length > 6 ? ', ...' : ''}.${setsSentence}`,
                causeCells,
                eliminations,
                cage.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                null,
                {
                    highlightCageIds: [cage.id],
                    level1Msg: `Check the highlighted Cage ${cage.sum} — its remaining sum (${remSum}) restricts which digits can fit.`,
                    level2Msg: `Cage Combination Filtering: only valid sum-${remSum} combinations${validSetsStr ? ` (${validSetsStr})` : ''} work in Cage ${cage.sum}, ruling out unsupported notes.`,
                    level2Formula: formulaStr,
                    formula: formulaStr,
                }
            );
        }
    }

    // C.3 Mandatory Digits in Cage
    for (const info of cageAnalyses.values()) {
        const { cage, remSum, emptyCells: cageEmpties, analysis } = info;
        if (analysis.aborted || analysis.mandatoryDigits.size === 0) continue;
        const cageKeySet = new Set(cage.cells.map(([ur, uc]) => `${ur},${uc}`));
        for (const X of Array.from(analysis.mandatoryDigits).sort((a, b) => a - b)) {
            const xCells = [];
            for (let i = 0; i < cageEmpties.length; i++) {
                if (analysis.supportedPerCell[i].has(X)) xCells.push(cageEmpties[i]);
            }
            if (xCells.length === 0) continue;
            for (const unit of _SUDOKU_UNITS) {
                if (!xCells.every(({ r, c }) => unit.cellKeySet.has(`${r},${c}`))) continue;
                const eliminations = [];
                for (const [ur, uc] of unit.cells) {
                    if (!cageKeySet.has(`${ur},${uc}`) && board[ur][uc] === 0 && cand[ur][uc].has(X)) {
                        eliminations.push({ r: ur, c: uc, digit: X });
                    }
                }
                if (eliminations.length > 0) {
                    return _buildEliminationHint(
                        'Mandatory Digit in Cage',
                        `Every valid combination for Cage ${cage.sum} must include ${X}, and those cells lie entirely in ${unit.name}, eliminating ${X} from the rest of ${unit.name}.`,
                        xCells.map(({ r, c }) => ({ r, c, digits: [X] })),
                        eliminations,
                        unit.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                        [X],
                        {
                            highlightCageIds: [cage.id],
                            level1Msg: `Look at Cage ${cage.sum} inside ${unit.name} — one digit is mandatory for the cage and locked inside ${unit.name}.`,
                            level2Msg: `Mandatory Digit in Cage: every valid sum for Cage ${cage.sum} requires ${X}, and its possible spots (blue) all sit inside ${unit.name}.`,
                            level2Formula: `Cage ${cage.sum} (rem ${remSum}) \u21d2 ${X} locked in ${unit.name}`,
                            formula: `Cage ${cage.sum} (rem ${remSum}) \u21d2 ${X} locked in ${unit.name}`,
                        }
                    );
                }
            }
        }
    }

    // C.4 Locked Candidates & Subsets (including cages)
    const midSudokuHint = _findLockedCandidatesHint(board, cand)
        || _findNakedSubsetHint(board, cand, allUnitsForSubsets, [2])
        || _findHiddenSubsetHint(board, cand, allUnitsForSubsets, cageMandatoryMap, [2])
        || _findNakedSubsetHint(board, cand, allUnitsForSubsets, [3])
        || _findHiddenSubsetHint(board, cand, allUnitsForSubsets, cageMandatoryMap, [3]);
    if (midSudokuHint) return midSudokuHint;

    // C.5 Virtual Cage — Multi-cell Innie / Outie
    for (const vc of rule45Data.virtualCages) {
        const vcAnalysis = _solveVirtualCageTuples(vc.cells, vc.sum, cand, new Set(), false, cellCageMap);
        if (vcAnalysis.aborted || vcAnalysis.tupleCount === 0) continue;

        const eliminations = [];
        const causeCells = [];
        for (let i = 0; i < vc.cells.length; i++) {
            const { r, c } = vc.cells[i];
            const kept = [];
            for (const d of cand[r][c]) {
                if (vcAnalysis.supportedPerCell[i].has(d)) kept.push(d);
                else eliminations.push({ r, c, digit: d });
            }
            causeCells.push({ r, c, digits: kept });
        }
        if (eliminations.length > 0) {
            return _buildEliminationHint(
                `Virtual Cage (${vc.kind} Rule of 45)`,
                `Cells ${_formatCellList(vc.cells)} form a virtual ${vc.kind.toLowerCase()} cage with sum ${vc.sum} from ${vc.region.name}, eliminating impossible candidates.`,
                causeCells,
                eliminations,
                vc.region.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                null,
                {
                    isRule45: true,
                    highlightCageIds: vc.cageIds,
                    level1Msg: `Apply the Rule of 45 in ${vc.region.name} — the leftover ${vc.cells.length} ${vc.kind.toLowerCase()} cells form a virtual cage.`,
                    level2Msg: `Virtual Cage (${vc.kind}): subtracting cages in ${vc.region.name} forces ${_formatCellList(vc.cells)} (blue) to sum to ${vc.sum}.`,
                    level2Formula: vc.formula,
                    formula: vc.formula,
                }
            );
        }

        const vcKeySet = new Set(vc.cells.map(p => `${p.r},${p.c}`));
        for (const X of Array.from(vcAnalysis.mandatoryDigits).sort((a, b) => a - b)) {
            const xCells = [];
            for (let i = 0; i < vc.cells.length; i++) {
                if (vcAnalysis.supportedPerCell[i].has(X)) xCells.push(vc.cells[i]);
            }
            if (xCells.length === 0) continue;
            for (const unit of allUnitsForSubsets) {
                if (!xCells.every(({ r, c }) => unit.cellKeySet.has(`${r},${c}`))) continue;
                const mandatoryElims = [];
                for (const [ur, uc] of unit.cells) {
                    if (!vcKeySet.has(`${ur},${uc}`) && board[ur][uc] === 0 && cand[ur][uc].has(X)) {
                        mandatoryElims.push({ r: ur, c: uc, digit: X });
                    }
                }
                if (mandatoryElims.length > 0) {
                    return _buildEliminationHint(
                        'Virtual Cage Mandatory Digit',
                        `Virtual cage ${_formatCellList(vc.cells)} (sum ${vc.sum}) requires digit ${X} inside ${unit.name}, eliminating ${X} from other cells in ${unit.name}.`,
                        xCells.map(({ r, c }) => ({ r, c, digits: [X] })),
                        mandatoryElims,
                        vc.region.cells.map(([ur, uc]) => ({ r: ur, c: uc })),
                        [X],
                        {
                            isRule45: true,
                            highlightCageIds: vc.cageIds,
                            level1Msg: `Use the Rule of 45 in ${vc.region.name} — its virtual cage locks one required digit inside ${unit.name}.`,
                            level2Msg: `Virtual Cage Mandatory Digit: ${_formatCellList(vc.cells)} (sum ${vc.sum}) always contains ${X} inside ${unit.name}.`,
                            level2Formula: `${vc.formula} \u21d2 ${X} locked in ${unit.name}`,
                            formula: `${vc.formula} \u21d2 ${X} locked in ${unit.name}`,
                        }
                    );
                }
            }
        }
    }

    // C.6 Multi-cell Cage Splitting
    const multiSplitHint = findCageSplittingHint(false);
    if (multiSplitHint) return multiSplitHint;

    // C.7 Advanced Sudoku (X-Wing, Skyscraper, XY-Wing, Swordfish, XYZ-Wing, chains)
    const advHint = _findFishHint(board, cand, [2])
        || _findSkyscraperHint(board, emptyCells, cand)
        || _findXYWingHint(emptyCells, cand)
        || _findFishHint(board, cand, [3])
        || _findXYZWingHint(emptyCells, cand)
        || _findAICHint(board, emptyCells, cand, 12)
        || _findContradictionHint(board, emptyCells, cand);
    if (advHint) return advHint;

    // C.8 Fallback: prefer empty cell in smallest incomplete cage, then fewest candidates
    let bestCell = emptyCells[0];
    let bestCageLen = Infinity;
    for (const cell of emptyCells) {
        const cObj = cellCageMap.get(`${cell.r},${cell.c}`);
        const cEmpty = cObj ? cObj.cells.filter(([cr, cc]) => board[cr][cc] === 0).length : 9;
        const candCount = cand[cell.r][cell.c].size;
        const curCand = cand[bestCell.r][bestCell.c].size;
        if (cEmpty < bestCageLen || (cEmpty === bestCageLen && candCount < curCand)) {
            bestCell = cell;
            bestCageLen = cEmpty;
        }
    }
    const bestCage = cellCageMap.get(`${bestCell.r},${bestCell.c}`);
    const solDigit = state.solutionGrid[bestCell.r][bestCell.c];
    return _finalizeClassicHint({
        type: 'fill_digit',
        isFallback: true,
        maxLevel: 2,
        level: 1,
        title: 'Direct Hint (Fallback)',
        level1Title: 'Direct Hint \u00b7 Where to Look',
        level1Msg: `No standard sum or Sudoku pattern matched — inspect cell (${bestCell.r + 1}, ${bestCell.c + 1})${bestCage ? ` in Cage ${bestCage.sum}` : ''}.`,
        formula: bestCage ? `Cage ${bestCage.sum} \u00b7 Cell (${bestCell.r + 1}, ${bestCell.c + 1}) = ${solDigit}` : `Cell (${bestCell.r + 1}, ${bestCell.c + 1}) = ${solDigit}`,
        message: `No sum or Sudoku pattern matched. Direct hint: cell (${bestCell.r + 1}, ${bestCell.c + 1}) is ${solDigit}. Click Apply Hint to place it.`,
        targetCell: bestCell,
        digit: solDigit,
        focusCells: [bestCell],
        causeCells: [bestCell],
        unitCells: [],
        highlightCageIds: bestCage ? [bestCage.id] : [],
        noteStatusMap: cand[bestCell.r][bestCell.c].has(solDigit)
            ? { [`${bestCell.r},${bestCell.c}:${solDigit}`]: 'target' }
            : {},
    });
}

function applyClassicSudokuHint(hint) {
    if (!hint) return;
    pushPlayUndo();
    let bannerTitle = '';
    let bannerDetail = '';
    let bannerType = 'info';
    let didWin = false;

    if (hint.type === 'fix_wrong') {
        for (const { r, c } of hint.wrongCells) {
            state.playerGrid[r][c] = 0;
        }
        state.wrongCell = findWrongCell();
        if (hint.targetCell) {
            state.selectedCell = { r: hint.targetCell.r, c: hint.targetCell.c };
        }
        bannerTitle = formatHintTitle(hint.title);
        bannerDetail = hint.wrongCells.length > 1
            ? `Removed ${hint.wrongCells.length} wrong digits.`
            : `Removed wrong digit at R${hint.targetCell.r + 1}C${hint.targetCell.c + 1}.`;
    } else if (hint.type === 'normalize_notes') {
        for (let r = 0; r < 9; r++) {
            for (let c = 0; c < 9; c++) {
                if (state.givenGrid[r][c] === 0 && state.playerGrid[r][c] === 0) {
                    state.notesGrid[r][c] = new Set(hint.normalizedNotes[r][c]);
                }
            }
        }
        bannerTitle = formatHintTitle(hint.title);
        bannerDetail = 'Filled missing notes while keeping your valid eliminations.';
    } else if (hint.type === 'fill_digit') {
        const { r, c } = hint.targetCell;
        state.playerGrid[r][c] = hint.digit;
        state.notesGrid[r][c].clear();
        _clearPeerNotes(r, c, hint.digit);
        state.wrongCell = findWrongCell();
        state.selectedCell = { r, c };
        if (isBoardSolvedByPlayer()) {
            didWin = true;
            finishSudokuPlayWin();
        } else if (!_checkMistakes && isSudokuBoardFull()) {
            bannerType = 'warning';
            bannerTitle = 'Not quite right yet';
            bannerDetail = 'At least one digit is wrong. Ask for a hint to find it.';
        } else {
            bannerTitle = formatHintTitle(hint.title);
            bannerDetail = `Placed ${hint.digit} at R${r + 1}C${c + 1}.`;
        }
    } else if (hint.type === 'eliminate_notes') {
        for (const { r, c, digit } of hint.eliminations) {
            state.notesGrid[r][c].delete(digit);
        }
        const nElim = hint.eliminations.length;
        bannerTitle = formatHintTitle(hint.title);
        bannerDetail = `Removed ${nElim} ${nElim === 1 ? 'note' : 'notes'}.`;
    }

    clearActiveHint();
    saveDraftToStorage();
    renderAll();
    if (!didWin && (bannerTitle || bannerDetail)) {
        showBanner(bannerType, bannerDetail, { title: bannerTitle, detail: bannerDetail });
    }
}

function handleClassicHintClick() {
    if (state.isLoading || (state.gameMode !== 'classic' && state.gameMode !== 'killer') || !state.isPlayMode || state.isSolvedView) return;
    if (state.activeHint) {
        const maxLvl = state.activeHint.maxLevel || 3;
        if ((state.activeHint.level || maxLvl) < maxLvl) {
            state.activeHint.level = (state.activeHint.level || 1) + 1;
            if (state.activeHint.level >= maxLvl && state.activeHint.targetCell) {
                state.selectedCell = { r: state.activeHint.targetCell.r, c: state.activeHint.targetCell.c };
            }
            renderAll();
            requestAnimationFrame(() => scrollHintIntoView(classicHintPanelEl));
            return;
        }
        applyClassicSudokuHint(state.activeHint);
        return;
    }
    const hint = state.gameMode === 'killer' ? computeKillerSudokuHint() : computeClassicSudokuHint();
    if (!hint) {
        showBanner('info', 'Puzzle is already solved!');
        return;
    }
    state.activeHint = hint;
    state.playHintsUsed = (state.playHintsUsed || 0) + 1;
    if ((hint.level || 1) >= (hint.maxLevel || 3) && hint.targetCell) {
        state.selectedCell = { r: state.activeHint.targetCell.r, c: state.activeHint.targetCell.c };
    }
    saveDraftToStorage();
    renderAll();
    requestAnimationFrame(() => scrollHintIntoView(classicHintPanelEl));
}

function toggleSudokuSolutionVisibility() {
    if (!state.isSolvedView) return;
    clearSudokuRevealAnimation();
    state.hideSolvedCells = !state.hideSolvedCells;
    saveDraftToStorage();
    renderAll();
}

function renderSudokuCanvas({ blank = false, solution = false, scale = 1 } = {}) {
    const isPrint = blank || solution;
    const margin = isPrint ? 4 : 0;
    const total = 900 + margin * 2;
    const canvas = document.createElement('canvas');
    canvas.width = total * scale;
    canvas.height = total * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    const S = 100;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, total, total);
    if (margin) ctx.translate(margin, margin);

    // Thin & bold grid lines
    const thinGridColor = isPrint ? '#94a3b8' : '#cbd5e1';
    for (let i = 0; i <= 9; i++) {
        ctx.beginPath();
        ctx.lineWidth = (i % 3 === 0) ? 4 : 1.5;
        ctx.strokeStyle = (i % 3 === 0) ? '#1e293b' : thinGridColor;
        ctx.moveTo(i * S, 0);
        ctx.lineTo(i * S, 900);
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(0, i * S);
        ctx.lineTo(900, i * S);
        ctx.stroke();
    }

    // Killer Sudoku dashed cages & corner sums
    if (state.gameMode === 'killer') {
        const d = 7.5;
        ctx.save();
        for (const cage of state.cages) {
            const cellSet = new Set(cage.cells.map(([r, c]) => `${r},${c}`));
            const has = (r, c) => cellSet.has(`${r},${c}`);
            ctx.beginPath();
            ctx.setLineDash([8, 5]);
            ctx.lineWidth = 2.4;
            ctx.strokeStyle = '#475569';
            for (const [r, c] of cage.cells) {
                const x0 = c * S, x1 = (c + 1) * S, y0 = r * S, y1 = (r + 1) * S;
                if (!has(r - 1, c)) { ctx.moveTo(has(r, c - 1) ? (has(r - 1, c - 1) ? x0 - d : x0) : x0 + d, y0 + d); ctx.lineTo(has(r, c + 1) ? (has(r - 1, c + 1) ? x1 + d : x1) : x1 - d, y0 + d); }
                if (!has(r + 1, c)) { ctx.moveTo(has(r, c - 1) ? (has(r + 1, c - 1) ? x0 - d : x0) : x0 + d, y1 - d); ctx.lineTo(has(r, c + 1) ? (has(r + 1, c + 1) ? x1 + d : x1) : x1 - d, y1 - d); }
                if (!has(r, c - 1)) { ctx.moveTo(x0 + d, has(r - 1, c) ? (has(r - 1, c - 1) ? y0 - d : y0) : y0 + d); ctx.lineTo(x0 + d, has(r + 1, c) ? (has(r + 1, c - 1) ? y1 + d : y1) : y1 - d); }
                if (!has(r, c + 1)) { ctx.moveTo(x1 - d, has(r - 1, c) ? (has(r - 1, c + 1) ? y0 - d : y0) : y0 + d); ctx.lineTo(x1 - d, has(r + 1, c) ? (has(r + 1, c + 1) ? y1 + d : y1) : y1 - d); }
            }
            ctx.stroke();
            const head = getCageHead(cage.cells);
            if (head && cage.sum > 0) {
                const [hr, hc] = head;
                const label = String(cage.sum);
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(hc * S + 3, hr * S + 3, label.length >= 2 ? 32 : 20, 22);
                ctx.setLineDash([]);
                ctx.fillStyle = '#1e293b';
                ctx.font = 'bold 20px Inter, sans-serif';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'top';
                ctx.fillText(label, hc * S + 6, hr * S + 5);
            }
        }
        ctx.restore();
    }

    // Digits
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let r = 0; r < 9; r++) {
        for (let c = 0; c < 9; c++) {
            const g = state.givenGrid[r][c];
            let val = 0;
            let isWrong = false;
            if (solution) {
                const s = (state.solutionGrid && state.solutionGrid[r]) ? state.solutionGrid[r][c] : 0;
                val = g > 0 ? g : s;
            } else if (blank) {
                val = g > 0 ? g : 0;
            } else {
                const p = state.isPlayMode ? state.playerGrid[r][c] : 0;
                const s = (state.solutionGrid && state.isSolvedView && !state.hideSolvedCells) ? state.solutionGrid[r][c] : 0;
                val = g > 0 ? g : (p > 0 ? p : s);
                isWrong = _checkMistakes && state.isPlayMode && p > 0 && state.solutionGrid && p !== state.solutionGrid[r][c];
            }
            if (!val) continue;
            ctx.fillStyle = isWrong ? '#e11d48' : (g > 0 ? '#0f172a' : '#4f46e5');
            ctx.font = (g > 0 || isWrong) ? 'bold 46px Inter, sans-serif' : '600 44px Inter, sans-serif';
            ctx.fillText(String(val), c * S + 50, r * S + 54);
        }
    }

    return canvas;
}

function downloadSudokuPNG() {
    const canvas = renderSudokuCanvas();
    const a = document.createElement('a');
    a.download = `${state.gameMode}-sudoku.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
}

async function copySudokuText() {
    const lines = [];
    for (let r = 0; r < 9; r++) {
        const row = [];
        for (let c = 0; c < 9; c++) {
            const g = state.givenGrid[r][c];
            const p = state.isPlayMode ? state.playerGrid[r][c] : 0;
            const s = (state.solutionGrid && state.isSolvedView && !state.hideSolvedCells) ? state.solutionGrid[r][c] : 0;
            const val = g > 0 ? g : (p > 0 ? p : s);
            row.push(String(val > 0 ? val : '.'));
        }
        lines.push(row.join(' '));
    }
    const text = lines.join('\n');
    try {
        await navigator.clipboard.writeText(text);
        showBanner('success', 'Copied 9\u00d79 grid to clipboard!');
    } catch (e) {
        showBanner('warning', 'Clipboard copy was blocked by the browser.');
    }
}

// ======================== NONOGRAM LOGIC & UI ========================
function parseNonogramLineText(rawText) {
    const tokens = String(rawText || '').trim().split(/[\s,]+/).filter(Boolean);
    if (tokens.length === 0) {
        return { validFormat: true, clues: [] };
    }
    for (const tok of tokens) {
        if (!/^\d+$/.test(tok)) {
            return { validFormat: false, clues: [] };
        }
    }
    const clues = tokens.map(Number).filter(n => n > 0);
    return { validFormat: true, clues };
}

function getNonogramViewportMode() {
    if (window.innerHeight <= 540 && window.innerWidth > window.innerHeight) {
        return 'mobile-landscape';
    }
    if (window.innerWidth < 640) {
        return 'mobile-portrait';
    }
    return 'desktop';
}

function getNonogramCellSizePx(rows, cols) {
    const maxDim = Math.max(rows, cols);
    const vpMode = getNonogramViewportMode();
    if (vpMode === 'mobile-portrait') {
        if (maxDim <= 5) return { cell: window.innerWidth < 360 ? 33 : 38, rowHdr: 92, colHdr: 90, fontCls: 'text-sm' };
        if (maxDim <= 10) return { cell: 24, rowHdr: 92, colHdr: 90, fontCls: 'text-[11px]' };
        if (maxDim <= 15) return { cell: 21, rowHdr: 110, colHdr: 98, fontCls: 'text-[10px]' };
        if (maxDim <= 25) return { cell: 18, rowHdr: 140, colHdr: 106, fontCls: 'text-[9px]' };
        return { cell: 16, rowHdr: 168, colHdr: 112, fontCls: 'text-[9px]' };
    }
    if (vpMode === 'mobile-landscape') {
        if (maxDim <= 5) return { cell: 34, rowHdr: 86, colHdr: 82, fontCls: 'text-xs' };
        if (maxDim <= 10) return { cell: 22, rowHdr: 92, colHdr: 84, fontCls: 'text-[10px]' };
        if (maxDim <= 15) return { cell: 20, rowHdr: 106, colHdr: 92, fontCls: 'text-[10px]' };
        if (maxDim <= 25) return { cell: 17, rowHdr: 140, colHdr: 100, fontCls: 'text-[9px]' };
        return { cell: 15, rowHdr: 168, colHdr: 106, fontCls: 'text-[9px]' };
    }
    if (maxDim <= 5) return { cell: 46, rowHdr: 120, colHdr: 112, fontCls: 'text-sm' };
    if (maxDim <= 10) return { cell: 34, rowHdr: 132, colHdr: 118, fontCls: 'text-xs' };
    if (maxDim <= 15) return { cell: 26, rowHdr: 146, colHdr: 126, fontCls: 'text-[11px]' };
    if (maxDim <= 25) return { cell: 20, rowHdr: 168, colHdr: 132, fontCls: 'text-[10px]' };
    return { cell: 17, rowHdr: 180, colHdr: 136, fontCls: 'text-[9px]' };
}

// Clue strips: wide enough for the longest clue, and on phones no wider, because they stay in view while the grid scrolls
function getNonogramHeaderSizesPx(rowTexts, colTexts, metrics, maxDim, isEditing, cols = 0) {
    const { rowHdr, colHdr, fontCls } = metrics;
    const fontMatch = /\[(\d+)px\]/.exec(fontCls);
    const font = fontMatch ? Number(fontMatch[1]) : (fontCls === 'text-sm' ? 14 : 12);
    const cluesOf = (text) => {
        const { clues } = parseNonogramLineText(text);
        return clues.length > 0 ? clues : [0];
    };
    let rowNeed = 0;
    let rowTight = 0;
    for (const text of rowTexts) {
        const clues = cluesOf(text);
        const digits = clues.reduce((sum, v) => sum + String(v).length, 0);
        rowNeed = Math.max(rowNeed, digits * font * 0.65 + clues.length * 2 + (clues.length - 1) * font * 0.57 + 16);
        rowTight = Math.max(rowTight, digits * font * 0.65 + clues.length * 2 + (clues.length - 1) * 1.5 + 9);
    }
    let colNeed = 0;
    const lineHeight = maxDim >= 15 ? font * 1.12 + 1 : font * 1.25 + 2;
    for (const text of colTexts) colNeed = Math.max(colNeed, cluesOf(text).length * lineHeight);
    rowNeed = Math.ceil(rowNeed);
    colNeed = Math.ceil(colNeed) + 8;
    const hasClues = rowTexts.some(t => String(t).trim());
    const vpMode = getNonogramViewportMode();
    if (vpMode === 'desktop') {
        return { rowHdr: Math.max(hasClues && maxDim > 15 ? 110 : rowHdr, rowNeed), colHdr: Math.max(colHdr, colNeed), isTight: false };
    }
    const scrollW = nonogramBoardScrollEl.clientWidth || window.innerWidth - 64;
    const roomForRows = 0.4 * scrollW - 4;
    const maxRowForFit = (!isEditing && vpMode === 'mobile-portrait' && cols >= 11 && cols <= 15)
        ? scrollW - 8 - cols * 18
        : Infinity;
    const isTight = rowNeed > roomForRows || rowNeed > maxRowForFit;
    // While the clues are being edited there must be room for longer ones
    const minRow = isEditing ? Math.min(rowHdr, Math.floor(roomForRows)) : 48;
    const minCol = isEditing ? colHdr : 48;
    return { rowHdr: Math.max(minRow, isTight ? Math.ceil(rowTight) : rowNeed), colHdr: Math.max(minCol, colNeed), isTight };
}

function autoSizeColTextarea(ta, maxH) {
    if (!ta) return;
    ta.style.height = 'auto';
    const h = Math.max(18, Math.min(maxH, ta.scrollHeight));
    ta.style.height = h + 'px';
}

function applyNonogramClueStyle(el, isInvalid, isUncertain, isDimmed = false, hintTone = null, isCrosshair = false) {
    const isTokenBox = Boolean(el && el.dataset && el.dataset.clueBox);
    el.classList.remove(
        'border-slate-300', 'bg-white', 'text-slate-800', 'text-slate-400', 'line-through', 'bg-slate-100/70', 'bg-indigo-50/70',
        'border-rose-500', 'bg-rose-50', 'bg-rose-100', 'text-rose-900', 'ring-1', 'ring-2', 'ring-rose-300', 'ring-rose-500',
        'border-amber-400', 'bg-amber-50', 'bg-amber-100', 'text-amber-900', 'ring-amber-300', 'ring-amber-500',
        'border-violet-400', 'bg-violet-50', 'bg-violet-100', 'text-violet-900', 'ring-violet-500'
    );
    if (isInvalid || hintTone === 'rose') {
        el.classList.add('border-rose-500', hintTone ? 'bg-rose-100' : 'bg-rose-50', 'text-rose-900', hintTone ? 'ring-2' : 'ring-1', hintTone ? 'ring-rose-500' : 'ring-rose-300');
    } else if (hintTone === 'amber') {
        el.classList.add('border-amber-400', 'bg-amber-100', 'text-amber-900', 'ring-2', 'ring-amber-500');
    } else if (hintTone === 'violet') {
        el.classList.add('border-violet-400', 'bg-violet-100', 'text-violet-900', 'ring-2', 'ring-violet-500');
    } else if (isUncertain) {
        el.classList.add('border-amber-400', 'bg-amber-50', 'text-amber-900', 'ring-1', 'ring-amber-300');
    } else if (isDimmed) {
        el.classList.add('border-slate-300', 'bg-slate-100/70', 'text-slate-400');
        if (!isTokenBox) el.classList.add('line-through');
    } else if (isCrosshair) {
        el.classList.add('border-slate-300', 'bg-indigo-50/70', 'text-slate-800');
    } else {
        el.classList.add('border-slate-300', 'bg-white', 'text-slate-800');
    }
}

function updateNonogramHeaderCrosshair() {
    const ng = state.nonogram;
    const isPlay = Boolean(ng.isPlayMode && !ng.isSolved);
    const selR = (isPlay && ng.selectedPlayCell) ? ng.selectedPlayCell.r : -1;
    const selC = (isPlay && ng.selectedPlayCell) ? ng.selectedPlayCell.c : -1;
    const activeTarget = (isPlay && ng.hintState && ng.hintState.hint) ? ng.hintState.hint.targetLine : null;

    for (let r = 0; r < ng.rows; r++) {
        const el = nonogramRowInputs[r];
        if (!el) continue;
        const lockedStyle = (
            el.classList.contains('bg-slate-100/70') ||
            el.classList.contains('bg-rose-50') || el.classList.contains('bg-rose-100') ||
            el.classList.contains('bg-amber-50') || el.classList.contains('bg-amber-100') ||
            el.classList.contains('bg-violet-100') ||
            (activeTarget && activeTarget.axis === 'row' && activeTarget.index === r)
        );
        if (lockedStyle) continue;
        el.classList.remove('bg-white', 'bg-indigo-50/70');
        el.classList.add(r === selR ? 'bg-indigo-50/70' : 'bg-white');
    }
    for (let c = 0; c < ng.cols; c++) {
        const wrap = nonogramColInputs[c] && nonogramColInputs[c].parentElement;
        if (!wrap) continue;
        const lockedStyle = (
            wrap.classList.contains('bg-slate-100/70') ||
            wrap.classList.contains('bg-rose-50') || wrap.classList.contains('bg-rose-100') ||
            wrap.classList.contains('bg-amber-50') || wrap.classList.contains('bg-amber-100') ||
            wrap.classList.contains('bg-violet-100') ||
            (activeTarget && activeTarget.axis === 'col' && activeTarget.index === c)
        );
        if (lockedStyle) continue;
        wrap.classList.remove('bg-white', 'bg-indigo-50/70');
        wrap.classList.add(c === selC ? 'bg-indigo-50/70' : 'bg-white');
    }
}

function getNonogramLineClueDoneMask(line, clues) {
    const L = line.length;
    const K = clues.length;
    if (K === 0) {
        let hasOne = false;
        let hasBlank = false;
        for (let i = 0; i < L; i++) {
            if (line[i] === 1) { hasOne = true; break; }
            if (line[i] === -1) hasBlank = true;
        }
        return [!hasOne && !hasBlank];
    }

    const mask = new Array(K).fill(false);
    let hasOne = false;
    for (let i = 0; i < L; i++) {
        if (line[i] === 1) { hasOne = true; break; }
    }
    if (!hasOne) return mask;

    const runs = getNonogramRuns(line);
    if (runs.length === K && runs.every((v, i) => v === clues[i])) {
        return new Array(K).fill(true);
    }

    const dp = solveNonogramLineDP(line, clues);
    if (!dp.possible || !dp.valid) return mask;

    const oneCnt = new Int32Array(L + 1);
    for (let i = 0; i < L; i++) {
        oneCnt[i + 1] = oneCnt[i] + (line[i] === 1 ? 1 : 0);
    }

    for (let j = 0; j < K; j++) {
        const cj = clues[j];
        let hasValid = false;
        let allClosed = true;
        for (let s = 0; s <= L - cj; s++) {
            if (dp.valid[j][s]) {
                hasValid = true;
                const filled = (oneCnt[s + cj] - oneCnt[s]) === cj;
                const leftClosed = (s === 0 || line[s - 1] === 0);
                const rightClosed = (s + cj === L || line[s + cj] === 0);
                if (!filled || !leftClosed || !rightClosed) {
                    allClosed = false;
                    break;
                }
            }
        }
        mask[j] = hasValid && allClosed;
    }
    return mask;
}

function _styleNonogramClueTokens(tokenEls, doneMask, axis, lineIdx) {
    if (!Array.isArray(tokenEls) || tokenEls.length === 0) return;
    const ng = state.nonogram;
    for (let j = 0; j < tokenEls.length; j++) {
        const sp = tokenEls[j];
        if (!sp) continue;
        const isAuto = Boolean(doneMask[j]);
        const isManual = !isAuto && ng.manualClueCross.has(`${axis}:${lineIdx}:${j}`);
        sp.classList.remove('line-through', 'text-slate-400', 'text-indigo-400', 'opacity-75');
        if (isAuto) {
            sp.classList.add('line-through', 'text-slate-400');
        } else if (isManual) {
            sp.classList.add('line-through', 'text-indigo-400', 'opacity-75');
        }
    }
}

function toggleNonogramManualClue(axis, lineIdx, clueIdx) {
    const ng = state.nonogram;
    if (!ng.isPlayMode || ng.isSolved || state.isLoading) return;
    const rawText = axis === 'row' ? ng.rowTexts[lineIdx] : ng.colTexts[lineIdx];
    const clues = parseNonogramLineText(rawText).clues;
    const line = axis === 'row'
        ? (ng.playerGrid[lineIdx] || [])
        : Array.from({ length: ng.rows }, (_, r) => (ng.playerGrid[r] ? ng.playerGrid[r][lineIdx] : -1));
    const doneMask = getNonogramLineClueDoneMask(line, clues);
    if (doneMask[clueIdx]) return; // Already auto-crossed from completed X-wrapped block

    const key = `${axis}:${lineIdx}:${clueIdx}`;
    if (ng.manualClueCross.has(key)) {
        ng.manualClueCross.delete(key);
    } else {
        ng.manualClueCross.add(key);
    }
    const els = axis === 'row' ? nonogramRowClueEls[lineIdx] : nonogramColClueEls[lineIdx];
    _styleNonogramClueTokens(els, doneMask, axis, lineIdx);
    saveDraftToStorage();
}

function validateNonogramState(updateStatusMessage = true) {
    const ng = state.nonogram;
    const invalidRows = new Set(ng.serverInvalidRows);
    const invalidCols = new Set(ng.serverInvalidCols);
    const parsedRows = [];
    const parsedCols = [];
    let rowTotal = 0;
    let colTotal = 0;

    for (let r = 0; r < ng.rows; r++) {
        const parsed = parseNonogramLineText(ng.rowTexts[r]);
        parsedRows.push(parsed.clues);
        if (!parsed.validFormat) {
            invalidRows.add(r);
        } else {
            const sum = parsed.clues.reduce((a, b) => a + b, 0);
            rowTotal += sum;
            const minSpan = parsed.clues.length > 0 ? sum + parsed.clues.length - 1 : 0;
            if (minSpan > ng.cols) {
                invalidRows.add(r);
            }
        }
    }

    for (let c = 0; c < ng.cols; c++) {
        const parsed = parseNonogramLineText(ng.colTexts[c]);
        parsedCols.push(parsed.clues);
        if (!parsed.validFormat) {
            invalidCols.add(c);
        } else {
            const sum = parsed.clues.reduce((a, b) => a + b, 0);
            colTotal += sum;
            const minSpan = parsed.clues.length > 0 ? sum + parsed.clues.length - 1 : 0;
            if (minSpan > ng.rows) {
                invalidCols.add(c);
            }
        }
    }

    // Apply real-time visual borders (errors, hints, or auto-dimmed completed clues in Play Mode)
    const isPlay = Boolean(ng.isPlayMode && !ng.isSolved);
    const activeTarget = (isPlay && ng.hintState && ng.hintState.hint) ? ng.hintState.hint.targetLine : null;
    const activeHintTone = (isPlay && ng.hintState && ng.hintState.hint)
        ? (ng.hintState.hint.isError ? 'rose' : ((ng.hintState.hint.isTrial || ng.hintState.hint.isLookahead) ? 'violet' : 'amber'))
        : null;

    const selR = (isPlay && ng.selectedPlayCell) ? ng.selectedPlayCell.r : -1;
    const selC = (isPlay && ng.selectedPlayCell) ? ng.selectedPlayCell.c : -1;

    for (let r = 0; r < ng.rows; r++) {
        const inp = nonogramRowInputs[r];
        if (!inp) continue;
        const isDimmed = isPlay && isNonogramLineCompleted(r, true, parsedRows[r]);
        const hTone = (activeTarget && activeTarget.axis === 'row' && activeTarget.index === r) ? activeHintTone : null;
        applyNonogramClueStyle(inp, invalidRows.has(r), ng.uncertainRows.has(r), isDimmed, hTone, r === selR);
        if (isPlay && Array.isArray(ng.playerGrid) && ng.playerGrid[r]) {
            const doneMask = getNonogramLineClueDoneMask(ng.playerGrid[r], parsedRows[r]);
            _styleNonogramClueTokens(nonogramRowClueEls[r], doneMask, 'row', r);
        }
    }
    for (let c = 0; c < ng.cols; c++) {
        const wrap = nonogramColInputs[c] && nonogramColInputs[c].parentElement;
        if (!wrap) continue;
        const isDimmed = isPlay && isNonogramLineCompleted(c, false, parsedCols[c]);
        const hTone = (activeTarget && activeTarget.axis === 'col' && activeTarget.index === c) ? activeHintTone : null;
        applyNonogramClueStyle(wrap, invalidCols.has(c), ng.uncertainCols.has(c), isDimmed, hTone, c === selC);
        if (isPlay && Array.isArray(ng.playerGrid) && ng.playerGrid.length === ng.rows) {
            const colArr = Array.from({ length: ng.rows }, (_, r) => ng.playerGrid[r][c]);
            const doneMask = getNonogramLineClueDoneMask(colArr, parsedCols[c]);
            _styleNonogramClueTokens(nonogramColClueEls[c], doneMask, 'col', c);
        }
    }

    // Update sum comparison UI
    const hasAnyClues = ng.rowTexts.some(t => t.trim() !== '') || ng.colTexts.some(t => t.trim() !== '');
    if (nonogramSumRowEl) {
        nonogramSumRowEl.classList.toggle('hidden', !hasAnyClues);
    }
    if (nonogramStatusCardEl) {
        nonogramStatusCardEl.classList.toggle('hidden', !hasAnyClues);
    }
    nonogramSumTextEl.textContent = `${rowTotal} / ${colTotal}`;
    const sumsMatch = rowTotal === colTotal;
    nonogramSumBadgeEl.textContent = sumsMatch ? 'Matched' : 'Mismatch';
    nonogramSumBadgeEl.className = sumsMatch
        ? 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200'
        : 'px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200';

    if (updateStatusMessage && !ng.isSolved && !ng.isPlayMode) {
        if (invalidRows.size > 0 || invalidCols.size > 0) {
            ng.statusText = 'Invalid Clues';
            ng.statusKind = 'error';
            ng.resultMessage = 'One or more rows/columns have clues whose sum + minimum gaps exceed the board size (highlighted in red).';
        } else if (ng.uncertainRows.size > 0 || ng.uncertainCols.size > 0) {
            ng.statusText = 'Needs Review';
            ng.statusKind = 'warning';
            ng.resultMessage = 'Some clues were hard to read (marked in yellow). Please check them before playing or solving.';
        } else if (!sumsMatch) {
            ng.statusText = 'Sum Mismatch';
            ng.statusKind = 'warning';
            ng.resultMessage = `Total black cells in rows (${rowTotal}) must equal total in columns (${colTotal}).`;
        } else {
            ng.statusText = 'Input Ready';
            ng.statusKind = 'neutral';
            ng.resultMessage = rowTotal > 0
                ? 'Clues look valid and sums match. Click Play Puzzle to solve step-by-step or Solve Puzzle.'
                : 'Enter clues for each row and column, then click Play Puzzle or Solve Puzzle.';
        }
        renderNonogramResultPanel();
    }

    return {
        isValid: invalidRows.size === 0 && invalidCols.size === 0 && sumsMatch,
        parsedRows,
        parsedCols,
        invalidRows,
        invalidCols,
        rowTotal,
        colTotal,
    };
}

function getNonogramRuns(arr) {
    const runs = [];
    let cur = 0;
    for (let i = 0; i < arr.length; i++) {
        if (arr[i] === 1) {
            cur++;
        } else if (cur > 0) {
            runs.push(cur);
            cur = 0;
        }
    }
    if (cur > 0) runs.push(cur);
    return runs;
}

function isNonogramLineCompleted(index, isRow, clues) {
    const ng = state.nonogram;
    if (!Array.isArray(ng.playerGrid) || ng.playerGrid.length !== ng.rows) return false;
    const len = isRow ? ng.cols : ng.rows;
    const arr = new Array(len);
    let hasBlank = false;
    for (let i = 0; i < len; i++) {
        const v = isRow ? ng.playerGrid[index][i] : ng.playerGrid[i][index];
        arr[i] = v;
        if (v === -1) hasBlank = true;
    }
    const runs = getNonogramRuns(arr);
    if (clues.length === 0) {
        return runs.length === 0 && !hasBlank;
    }
    if (runs.length !== clues.length) return false;
    for (let i = 0; i < runs.length; i++) {
        if (runs[i] !== clues[i]) return false;
    }
    return true;
}

function isNonogramSolvedByPlayer() {
    const ng = state.nonogram;
    if (!ng.isPlayMode || !Array.isArray(ng.playerGrid) || ng.playerGrid.length !== ng.rows) return false;
    for (let r = 0; r < ng.rows; r++) {
        const clues = parseNonogramLineText(ng.rowTexts[r]).clues;
        const runs = getNonogramRuns(ng.playerGrid[r]);
        if (runs.length !== clues.length) return false;
        for (let i = 0; i < runs.length; i++) {
            if (runs[i] !== clues[i]) return false;
        }
    }
    for (let c = 0; c < ng.cols; c++) {
        const clues = parseNonogramLineText(ng.colTexts[c]).clues;
        const colArr = Array.from({ length: ng.rows }, (_, r) => ng.playerGrid[r][c]);
        const runs = getNonogramRuns(colArr);
        if (runs.length !== clues.length) return false;
        for (let i = 0; i < runs.length; i++) {
            if (runs[i] !== clues[i]) return false;
        }
    }
    return true;
}

function renderNonogramResultPanel() {
    const ng = state.nonogram;
    nonogramResultMsgEl.textContent = pointerText(ng.resultMessage);

    const badgeStyles = {
        neutral: 'bg-slate-200 text-slate-700',
        success: 'bg-emerald-100 text-emerald-800',
        warning: 'bg-amber-100 text-amber-800',
        error: 'bg-rose-100 text-rose-800',
    };
    nonogramStatusBadgeEl.className = `px-2.5 py-0.5 rounded-full text-xs font-semibold ${badgeStyles[ng.statusKind] || badgeStyles.neutral}`;
    nonogramStatusBadgeEl.textContent = ng.statusText;
}

function renderNonogramPlayGrid() {
    const ng = state.nonogram;
    const isPlay = Boolean(ng.isPlayMode && !ng.isSolved);
    const hs = (isPlay && ng.hintState && ng.hintState.hint) ? ng.hintState : null;
    const hObj = hs ? hs.hint : null;
    const targetCellMap = new Map();
    if (hs && hs.level >= 3 && hObj && Array.isArray(hObj.cells)) {
        for (const item of hObj.cells) {
            targetCellMap.set(`${item.r},${item.c}`, item);
        }
    }
    const clearAllCellCls = [
        'bg-white', 'bg-slate-800', 'bg-emerald-700', 'bg-indigo-50/45',
        'bg-amber-50/85', 'bg-rose-50/85', 'bg-violet-50/85',
        'bg-rose-100', 'bg-emerald-200/80', 'bg-amber-100/90', 'bg-violet-100/90',
        'text-slate-300', 'text-slate-400', 'text-emerald-600', 'text-emerald-800', 'text-amber-700', 'text-rose-700', 'text-violet-700',
        'ring-2', 'ring-inset', 'ring-indigo-500', 'ring-emerald-600', 'ring-amber-600', 'ring-rose-600', 'ring-violet-600'
    ];

    for (let r = 0; r < ng.rows; r++) {
        for (let c = 0; c < ng.cols; c++) {
            const cell = nonogramPlayCells[r] && nonogramPlayCells[r][c];
            if (!cell) continue;
            const key = `${r},${c}`;
            let val = null;
            if (ng.isSolved && !ng.hideSolution) {
                val = ng.solutionGrid && ng.solutionGrid[r] ? ng.solutionGrid[r][c] : null;
            } else if (isPlay && Array.isArray(ng.playerGrid) && ng.playerGrid[r]) {
                val = ng.playerGrid[r][c];
            } else if (ng.revealedCells.has(key) && ng.solutionGrid && ng.solutionGrid[r]) {
                val = ng.solutionGrid[r][c];
            }

            const isSel = ng.selectedPlayCell && ng.selectedPlayCell.r === r && ng.selectedPlayCell.c === c;
            const isCrosshair = !isSel && isPlay && ng.selectedPlayCell && (ng.selectedPlayCell.r === r || ng.selectedPlayCell.c === c);
            const inHintLine = Boolean(
                hObj && hObj.targetLine && (
                    (hObj.targetLine.axis === 'row' && hObj.targetLine.index === r) ||
                    (hObj.targetLine.axis === 'col' && hObj.targetLine.index === c)
                )
            );
            const targetInfo = targetCellMap.get(key) || null;

            cell.classList.remove(...clearAllCellCls);

            if (targetInfo) {
                if (targetInfo.action === 'clear' || hObj.isError) {
                    cell.classList.add('ring-2', 'ring-inset', 'ring-rose-600', 'bg-rose-100');
                } else if (hObj.isTrial || hObj.isLookahead) {
                    cell.classList.add('ring-2', 'ring-inset', 'ring-violet-600', 'bg-violet-100/90');
                } else if (targetInfo.val === 1) {
                    cell.classList.add('ring-2', 'ring-inset', 'ring-emerald-600', 'bg-emerald-200/80');
                } else {
                    cell.classList.add('ring-2', 'ring-inset', 'ring-amber-600', 'bg-amber-100/90');
                }
            } else if (isSel) {
                cell.classList.add('ring-2', 'ring-inset', 'ring-indigo-500');
            }

            if (val === 1) {
                cell.classList.add(ng.revealedCells.has(key) && !ng.isSolved && !isPlay ? 'bg-emerald-700' : 'bg-slate-800');
                cell.textContent = '';
            } else if (val === 0) {
                if (!targetInfo) {
                    if (inHintLine) {
                        cell.classList.add(hObj.isError ? 'bg-rose-50/85' : ((hObj.isTrial || hObj.isLookahead) ? 'bg-violet-50/85' : 'bg-amber-50/85'));
                    } else if (isCrosshair) {
                        cell.classList.add('bg-indigo-50/45');
                    } else {
                        cell.classList.add('bg-white');
                    }
                }
                cell.classList.add(isPlay ? 'text-slate-400' : 'text-slate-300');
                cell.textContent = isPlay ? '\u00d7' : '\u00b7';
            } else {
                if (!targetInfo) {
                    if (inHintLine) {
                        cell.classList.add(hObj.isError ? 'bg-rose-50/85' : ((hObj.isTrial || hObj.isLookahead) ? 'bg-violet-50/85' : 'bg-amber-50/85'));
                    } else if (isCrosshair) {
                        cell.classList.add('bg-indigo-50/45');
                    } else {
                        cell.classList.add('bg-white');
                    }
                }
                if (targetInfo && targetInfo.val === 0) {
                    cell.classList.add((hObj.isTrial || hObj.isLookahead) ? 'text-violet-700' : 'text-amber-700');
                    cell.textContent = '\u00d7';
                } else if (targetInfo && targetInfo.val === 1 && (hObj.isTrial || hObj.isLookahead)) {
                    cell.classList.add('text-violet-700');
                    cell.textContent = '\u25a0';
                } else if (targetInfo && targetInfo.val === 1) {
                    cell.classList.add('text-emerald-800');
                    cell.textContent = '\u25a0';
                } else {
                    cell.textContent = '';
                }
            }
        }
    }
    updateNonogramHeaderCrosshair();
}

function handleNonogramClueKeydown(e, axis, index) {
    const ng = state.nonogram;
    if (ng.isPlayMode && !ng.isSolved) return;
    const el = e.currentTarget;

    if (axis === 'col' && e.key === ' ') {
        e.preventDefault();
        const start = el.selectionStart || 0;
        const end = el.selectionEnd || 0;
        const before = el.value.slice(0, start);
        const after = el.value.slice(end);
        if (before.length > 0 && !before.endsWith('\n')) {
            el.value = before + '\n' + after;
            el.selectionStart = el.selectionEnd = start + 1;
            el.dispatchEvent(new Event('input'));
        }
        return;
    }

    if (e.key === 'Enter') {
        e.preventDefault();
        if (axis === 'col') {
            if (index + 1 < ng.cols && nonogramColInputs[index + 1]) {
                nonogramColInputs[index + 1].focus();
            } else if (nonogramRowInputs[0]) {
                nonogramRowInputs[0].focus();
            }
        } else {
            if (index + 1 < ng.rows && nonogramRowInputs[index + 1]) {
                nonogramRowInputs[index + 1].focus();
            } else if (nonogramColInputs[0]) {
                nonogramColInputs[0].focus();
            }
        }
        return;
    }

    if (axis === 'row') {
        if (e.key === 'ArrowUp') {
            e.preventDefault();
            if (index > 0 && nonogramRowInputs[index - 1]) {
                nonogramRowInputs[index - 1].focus();
            } else if (nonogramColInputs[0]) {
                nonogramColInputs[0].focus();
            }
        } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (index + 1 < ng.rows && nonogramRowInputs[index + 1]) {
                nonogramRowInputs[index + 1].focus();
            }
        } else if (e.key === 'ArrowRight') {
            if (el.selectionStart === el.value.length && el.selectionEnd === el.value.length && nonogramColInputs[0]) {
                e.preventDefault();
                nonogramColInputs[0].focus();
            }
        }
    } else {
        const pos = el.selectionStart || 0;
        const endPos = el.selectionEnd || 0;
        if (e.key === 'ArrowLeft' && pos === 0 && endPos === 0) {
            e.preventDefault();
            if (index > 0 && nonogramColInputs[index - 1]) {
                nonogramColInputs[index - 1].focus();
            } else if (nonogramRowInputs[0]) {
                nonogramRowInputs[0].focus();
            }
        } else if (e.key === 'ArrowRight' && pos === el.value.length && endPos === el.value.length) {
            e.preventDefault();
            if (index + 1 < ng.cols && nonogramColInputs[index + 1]) {
                nonogramColInputs[index + 1].focus();
            }
        } else if (e.key === 'ArrowDown' && el.value.indexOf('\n', pos) === -1) {
            e.preventDefault();
            if (nonogramRowInputs[0]) {
                nonogramRowInputs[0].focus();
            }
        } else if (e.key === 'ArrowUp' && el.value.lastIndexOf('\n', Math.max(0, pos - 1)) === -1) {
            e.preventDefault();
            if (nonogramRowInputs[ng.rows - 1]) {
                nonogramRowInputs[ng.rows - 1].focus();
            }
        }
    }
}

let _nonoDrag = null;

function _syncNonogramHintAfterMoves(touchedCoords) {
    const ng = state.nonogram;
    if (!ng.hintState || !ng.hintState.hint || !Array.isArray(touchedCoords) || touchedCoords.length === 0) {
        return;
    }
    const h = ng.hintState.hint;
    if (!Array.isArray(h.cells) || h.cells.length === 0) {
        ng.hintState = null;
        return;
    }
    const targetMap = new Map();
    for (const item of h.cells) {
        targetMap.set(`${item.r},${item.c}`, item);
    }
    // Keep active hint if every touched cell accurately fulfilled a target cell of the current hint;
    // reset if the user touched any cell outside the hint or marked a different value.
    for (const [tr, tc] of touchedCoords) {
        const item = targetMap.get(`${tr},${tc}`);
        if (!item) {
            ng.hintState = null;
            return;
        }
        const expectedVal = item.action === 'clear' ? -1 : item.val;
        if (ng.playerGrid[tr][tc] !== expectedVal) {
            ng.hintState = null;
            return;
        }
    }
    const remaining = h.cells.filter(item => {
        const expectedVal = item.action === 'clear' ? -1 : item.val;
        return ng.playerGrid[item.r][item.c] !== expectedVal;
    });
    if (remaining.length === 0) {
        ng.hintState = null;
        return;
    }
    h.cells = remaining;
    if (typeof refreshNonogramHintCopy === 'function') {
        refreshNonogramHintCopy(h, true);
    }
    ng.hintState.boardHash = computeNonogramBoardHash();
}

function setNonogramCellValue(r, c, val, pushUndo = true) {
    const ng = state.nonogram;
    if (!ng.isPlayMode || ng.isSolved) return false;
    if (r < 0 || r >= ng.rows || c < 0 || c >= ng.cols) return false;
    if (!Array.isArray(ng.playerGrid) || ng.playerGrid.length !== ng.rows) {
        ng.playerGrid = createEmptyNonogramPlayerGrid(ng.rows, ng.cols);
    }
    if (ng.playerGrid[r][c] === val) return false;
    if (pushUndo) {
        pushNonogramPlayUndo();
    }
    ng.playerGrid[r][c] = val;
    ng.selectedPlayCell = { r, c };
    ng.lastPlayCell = { r, c };
    _syncNonogramHintAfterMoves([[r, c]]);
    return true;
}

function applyNonogramAutoCrossOnLines(rowSet, colSet, allowZeroClue = false) {
    const ng = state.nonogram;
    if (!ng.autoCross || !ng.isPlayMode || ng.isSolved || !Array.isArray(ng.playerGrid)) return false;
    const autoCoords = [];

    if (rowSet) {
        for (const r of rowSet) {
            if (r < 0 || r >= ng.rows || !ng.playerGrid[r]) continue;
            const clues = parseNonogramLineText(ng.rowTexts[r]).clues;
            if (clues.length === 0) {
                if (!allowZeroClue || ng.playerGrid[r].some(v => v === 1)) continue;
            } else {
                const runs = getNonogramRuns(ng.playerGrid[r]);
                if (runs.length !== clues.length || !runs.every((v, i) => v === clues[i])) continue;
            }
            for (let c = 0; c < ng.cols; c++) {
                if (ng.playerGrid[r][c] === -1) {
                    ng.playerGrid[r][c] = 0;
                    autoCoords.push([r, c]);
                }
            }
        }
    }

    if (colSet) {
        for (const c of colSet) {
            if (c < 0 || c >= ng.cols) continue;
            const clues = parseNonogramLineText(ng.colTexts[c]).clues;
            const colArr = Array.from({ length: ng.rows }, (_, r) => ng.playerGrid[r][c]);
            if (clues.length === 0) {
                if (!allowZeroClue || colArr.some(v => v === 1)) continue;
            } else {
                const runs = getNonogramRuns(colArr);
                if (runs.length !== clues.length || !runs.every((v, i) => v === clues[i])) continue;
            }
            for (let r = 0; r < ng.rows; r++) {
                if (ng.playerGrid[r][c] === -1) {
                    ng.playerGrid[r][c] = 0;
                    autoCoords.push([r, c]);
                }
            }
        }
    }

    if (autoCoords.length > 0) {
        _syncNonogramHintAfterMoves(autoCoords);
        return true;
    }
    return false;
}

function toggleNonogramAutoCross() {
    const ng = state.nonogram;
    ng.autoCross = !(ng.autoCross !== false);
    if (ng.autoCross && ng.isPlayMode && !ng.isSolved && Array.isArray(ng.playerGrid)) {
        // Sweep all satisfied non-zero lines if enabled mid-game (with undo)
        const allRows = new Set(Array.from({ length: ng.rows }, (_, i) => i));
        const allCols = new Set(Array.from({ length: ng.cols }, (_, i) => i));
        const prevSnap = ng.playerGrid.map(row => row.slice());
        const changed = applyNonogramAutoCrossOnLines(allRows, allCols, false);
        if (changed) {
            const nextGrid = ng.playerGrid;
            ng.playerGrid = prevSnap;
            pushNonogramPlayUndo();
            ng.playerGrid = nextGrid;
            _finishNonogramStrokeCheck();
            return;
        }
    }
    saveDraftToStorage();
    updateControlsUI();
}

function _finishNonogramStrokeCheck() {
    const ng = state.nonogram;
    if (isNonogramSolvedByPlayer()) {
        flushPlayTimerTick();
        stopPlayTimer();
        closeAllPlayMore();
        _completedInThisVisit.nonogram = true;
        _solvedInThisVisit.nonogram = false;
        const dk = normalizeDailyKey(ng.dailyKey, 'nonogram');
        let isNewBest = false;
        if (dk && dk.pack) {
            const res = recordPackCompletion(dk, ng.playElapsedMs, ng.playHintsUsed);
            isNewBest = res.isNewBest;
        } else if (dk && dk.gen) {
            if (!dk.done) isNewBest = recordGeneratedCompletion(dk, ng.playElapsedMs);
            ng.dailyKey = { ...dk, done: true };
            prepareNextPuzzle(dk);
        }
        ng.lastWinNewBest = isNewBest;
        ng.solutionGrid = ng.playerGrid.map(row => row.map(v => (v === 1 ? 1 : 0)));
        ng.isSolved = true;
        ng.isPlayMode = false;
        ng.hideSolution = false;
        ng.manualClueCross.clear();
        ng.hintState = null;
        ng.statusText = 'Solved by Player';
        ng.statusKind = 'success';
        const winInfo = buildWinResultDetails('nonogram', dk, ng.playElapsedMs, ng.playHintsUsed, isNewBest);
        ng.resultMessage = winInfo.detail;
        saveDraftToStorage();
        buildNonogramBoardDOM();
        renderNonogramPlayGrid();
        validateNonogramState(false);
        renderNonogramResultPanel();
        updateControlsUI();
        showPlayWinNotice(dk, {
            elapsedMs: ng.playElapsedMs,
            hintsUsed: ng.playHintsUsed,
            isNewBest,
        });
        if (dk && dk.pack && !winInfo.pictureName && !_playPackCache.nonogram) {
            fetchPlayPackData('nonogram')
                .then(() => {
                    const curDk = normalizeDailyKey(state.nonogram.dailyKey, 'nonogram');
                    if (curDk && curDk.pack === dk.pack && curDk.n === dk.n && state.nonogram.isSolved && state.nonogram.statusText === 'Solved by Player') {
                        const updated = buildWinResultDetails('nonogram', curDk, state.nonogram.playElapsedMs, state.nonogram.playHintsUsed, state.nonogram.lastWinNewBest);
                        state.nonogram.resultMessage = updated.detail;
                        renderNonogramResultPanel();
                        updateControlsUI();
                        showBanner('success', updated.detail, {
                            title: updated.title,
                            detail: updated.detail,
                        });
                    }
                })
                .catch(() => {});
        }
        return true;
    }
    saveDraftToStorage();
    renderNonogramPlayGrid();
    validateNonogramState(false);
    updateControlsUI();
    return false;
}

function _applyDragToCell(r, c) {
    if (!_nonoDrag) return;
    const ng = state.nonogram;
    if (!ng.isPlayMode || ng.isSolved) return;

    let tr = r;
    let tc = c;
    if (_nonoDrag.axisLock === 'row') {
        tr = _nonoDrag.startR;
    } else if (_nonoDrag.axisLock === 'col') {
        tc = _nonoDrag.startC;
    }
    if (tr < 0 || tr >= ng.rows || tc < 0 || tc >= ng.cols) return;

    // Interpolate skipped intermediate cells along locked axis for fast swipes
    const targets = [];
    if (_nonoDrag.axisLock === 'row') {
        const step = tc >= _nonoDrag.lastC ? 1 : -1;
        for (let cc = _nonoDrag.lastC; cc !== tc + step; cc += step) {
            targets.push([tr, cc]);
        }
    } else if (_nonoDrag.axisLock === 'col') {
        const step = tr >= _nonoDrag.lastR ? 1 : -1;
        for (let rr = _nonoDrag.lastR; rr !== tr + step; rr += step) {
            targets.push([rr, tc]);
        }
    } else {
        targets.push([tr, tc]);
    }

    const touchedCoords = [];
    for (const [rr, cc] of targets) {
        if (ng.playerGrid[rr] && ng.playerGrid[rr][cc] !== _nonoDrag.paintVal) {
            if (!_nonoDrag.didPushUndo) {
                pushNonogramPlayUndo();
                _nonoDrag.didPushUndo = true;
                _nonoDrag.undoSnap = ng.playUndoStack[ng.playUndoStack.length - 1];
            }
            ng.playerGrid[rr][cc] = _nonoDrag.paintVal;
            ng.lastPlayCell = { r: rr, c: cc };
            _nonoDrag.touchedRows.add(rr);
            _nonoDrag.touchedCols.add(cc);
            touchedCoords.push([rr, cc]);
        }
    }
    ng.selectedPlayCell = { r: tr, c: tc };
    _nonoDrag.lastR = tr;
    _nonoDrag.lastC = tc;

    if (touchedCoords.length > 0) {
        _syncNonogramHintAfterMoves(touchedCoords);
        if (!_finishNonogramStrokeCheck()) return;
        _nonoDrag = null;
    } else {
        renderNonogramPlayGrid();
    }
}

function _createNonogramDrag(r, c, e) {
    const ng = state.nonogram;
    const baseVal = (e.button === 2) ? 0 : (ng.playTool === 'cross' ? 0 : 1);
    const curVal = (ng.playerGrid[r] && ng.playerGrid[r][c] !== undefined) ? ng.playerGrid[r][c] : -1;
    return {
        paintVal: (curVal === baseVal) ? -1 : baseVal,
        startX: e.clientX,
        startY: e.clientY,
        startR: r,
        startC: c,
        lastR: r,
        lastC: c,
        axisLock: null,
        didPushUndo: false,
        undoSnap: null,
        touchedRows: new Set(),
        touchedCols: new Set(),
        hintStateBefore: ng.hintState ? { ...ng.hintState, hint: { ...ng.hintState.hint } } : null,
        isWaiting: e.pointerType === 'touch', // nothing painted yet: a second finger may turn this into a pan
        waitTimer: null,
    };
}

function _startWaitingNonogramDrag() {
    if (!_nonoDrag || !_nonoDrag.isWaiting) return;
    clearTimeout(_nonoDrag.waitTimer);
    _nonoDrag.isWaiting = false;
    _applyDragToCell(_nonoDrag.startR, _nonoDrag.startC);
}

// Takes back what a stroke has painted, as long as it is still the last change on the board
function _takeBackNonogramDrag(drag) {
    if (!drag) return;
    clearTimeout(drag.waitTimer);
    const ng = state.nonogram;
    if (!drag.didPushUndo || !ng.isPlayMode || ng.isSolved) return;
    if (ng.playUndoStack.length === 0 || ng.playUndoStack[ng.playUndoStack.length - 1] !== drag.undoSnap) return;
    const snap = ng.playUndoStack.pop();
    ng.playerGrid = snap.playerGrid;
    ng.lastPlayCell = snap.lastPlayCell;
    ng.hintState = drag.hintStateBefore;
    saveDraftToStorage();
    renderNonogramPlayGrid();
    validateNonogramState(false);
    updateControlsUI();
}

// Ends every held stroke without painting any more (undo, reset, new board)
function _dropNonogramDrag() {
    if (_nonoDrag) clearTimeout(_nonoDrag.waitTimer);
    _nonoDrag = null;
    for (const touch of _nonoTouches.values()) {
        if (touch.drag) clearTimeout(touch.drag.waitTimer);
        touch.drag = null;
    }
}

// ---- Touches on the play grid: one finger paints, two fingers pan ----
// Two fingers that do not move are two taps (fast typing with both thumbs). They become a pan only after some distance.
const NONOGRAM_PAN_START_PX = 8;
const _nonoTouches = new Map(); // pointerId -> { x, y, startX, startY, drag }
let _isNonogramPan = false; // stays on until the last finger is lifted

function _nonogramTouchCenter() {
    let x = 0;
    let y = 0;
    for (const p of _nonoTouches.values()) {
        x += p.x;
        y += p.y;
    }
    return { x: x / _nonoTouches.size, y: y / _nonoTouches.size };
}

function _panNonogramBoard(dx, dy) {
    const beforeTop = nonogramBoardScrollEl.scrollTop;
    nonogramBoardScrollEl.scrollLeft -= dx;
    nonogramBoardScrollEl.scrollTop -= dy;
    const rest = -dy - (nonogramBoardScrollEl.scrollTop - beforeTop);
    if (Math.abs(rest) >= 1) window.scrollBy(0, rest);
}

function _restartNonogramTouchDistance() {
    for (const touch of _nonoTouches.values()) {
        touch.startX = touch.x;
        touch.startY = touch.y;
    }
}

function _hasNonogramPanStarted() {
    let dx = 0;
    let dy = 0;
    for (const touch of _nonoTouches.values()) {
        const mx = touch.x - touch.startX;
        const my = touch.y - touch.startY;
        if (Math.hypot(mx, my) >= NONOGRAM_PAN_START_PX * 2) return true; // also a pinch, where the centre stays
        dx += mx;
        dy += my;
    }
    return Math.hypot(dx, dy) / _nonoTouches.size >= NONOGRAM_PAN_START_PX;
}

nonogramBoardScrollEl.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || !state.nonogram.isPlayMode || state.nonogram.isSolved) return;
    if (!(e.target.closest && e.target.closest('.nono-play-grid'))) return;
    if (e.isPrimary) {
        _dropNonogramDrag();
        _nonoTouches.clear();
        _isNonogramPan = false;
    }
    const touch = { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, drag: null };
    _nonoTouches.set(e.pointerId, touch);
    if (_nonoTouches.size < 2) return; // the cell's own handler starts the stroke
    e.preventDefault();
    e.stopPropagation();
    if (_isNonogramPan) return;
    if (_nonoDrag) clearTimeout(_nonoDrag.waitTimer);
    _nonoDrag = null;
    const cellEl = e.target.closest('[data-nono-r][data-nono-c]');
    if (cellEl) touch.drag = _createNonogramDrag(Number(cellEl.dataset.nonoR), Number(cellEl.dataset.nonoC), e);
    _restartNonogramTouchDistance();
}, true);

window.addEventListener('pointermove', (e) => {
    const touch = _nonoTouches.get(e.pointerId);
    if (!touch) return;
    const before = _nonogramTouchCenter();
    touch.x = e.clientX;
    touch.y = e.clientY;
    if (_nonoTouches.size < 2) return;
    if (_isNonogramPan) {
        const after = _nonogramTouchCenter();
        _panNonogramBoard(after.x - before.x, after.y - before.y);
    } else if (_hasNonogramPanStarted()) {
        _isNonogramPan = true;
        for (const other of _nonoTouches.values()) {
            _takeBackNonogramDrag(other.drag);
            other.drag = null;
        }
    }
});

function _handleNonogramPointerEnd(e) {
    const isCancel = e.type === 'pointercancel';
    const touch = _nonoTouches.get(e.pointerId);
    if (!touch) {
        if (e.pointerType === 'touch') return;
        if (!isCancel) {
            _endNonogramDrag();
            return;
        }
        const drag = _nonoDrag;
        _nonoDrag = null;
        _takeBackNonogramDrag(drag);
        return;
    }
    _nonoTouches.delete(e.pointerId);
    if (_isNonogramPan) {
        if (_nonoTouches.size === 0) _isNonogramPan = false;
        return;
    }
    if (_nonoDrag === touch.drag) _nonoDrag = null;
    if (isCancel) {
        _takeBackNonogramDrag(touch.drag);
    } else if (touch.drag) {
        _nonoDrag = touch.drag;
        _endNonogramDrag();
    }
    if (_nonoTouches.size === 1) {
        // The other finger goes on as a normal one-finger stroke
        const [rest] = _nonoTouches.values();
        _restartNonogramTouchDistance();
        _nonoDrag = rest.drag;
        if (_nonoDrag && _nonoDrag.isWaiting) _nonoDrag.waitTimer = setTimeout(_startWaitingNonogramDrag, 90);
    }
}

function _endNonogramDrag() {
    if (!_nonoDrag) return;
    _startWaitingNonogramDrag();
    if (!_nonoDrag) return;
    const drag = _nonoDrag;
    _nonoDrag = null;
    const ng = state.nonogram;
    if (!ng.isPlayMode || ng.isSolved) return;
    if (drag.didPushUndo && drag.paintVal !== -1 && ng.autoCross) {
        const autoChanged = applyNonogramAutoCrossOnLines(
            drag.touchedRows,
            drag.touchedCols,
            drag.paintVal === 0
        );
        if (autoChanged) {
            _finishNonogramStrokeCheck();
        }
    }
}

window.addEventListener('pointermove', (e) => {
    if (!_nonoDrag) return;
    const target = document.elementFromPoint(e.clientX, e.clientY);
    const cellEl = target && target.closest ? target.closest('[data-nono-r][data-nono-c]') : null;
    if (!cellEl) return;
    const r = Number(cellEl.dataset.nonoR);
    const c = Number(cellEl.dataset.nonoC);
    if (!Number.isInteger(r) || !Number.isInteger(c)) return;
    if (!_nonoDrag.axisLock && (r !== _nonoDrag.startR || c !== _nonoDrag.startC)) {
        const dx = Math.abs(e.clientX - _nonoDrag.startX);
        const dy = Math.abs(e.clientY - _nonoDrag.startY);
        _nonoDrag.axisLock = dx >= dy ? 'row' : 'col';
        _startWaitingNonogramDrag();
        if (!_nonoDrag) return;
    }
    if (_nonoDrag.isWaiting) return;
    _applyDragToCell(r, c);
});

window.addEventListener('pointerup', _handleNonogramPointerEnd);
window.addEventListener('pointercancel', _handleNonogramPointerEnd);
window.addEventListener('blur', _endNonogramDrag);

function buildNonogramBoardDOM() {
    const ng = state.nonogram;
    _dropNonogramDrag();
    syncBodyPlayClasses();
    const vpMode = getNonogramViewportMode();
    if (nonogramBoardCardEl) {
        nonogramBoardCardEl.classList.toggle('is-edge-board', vpMode === 'mobile-portrait' && ng.cols >= 11 && ng.cols <= 15);
    }
    const metrics = getNonogramCellSizePx(ng.rows, ng.cols);
    let { cell, fontCls } = metrics;
    const isEditing = !ng.isPlayMode && !ng.isSolved;
    const { rowHdr, colHdr, isTight } = getNonogramHeaderSizesPx(ng.rowTexts, ng.colTexts, metrics, Math.max(ng.rows, ng.cols), isEditing, ng.cols);
    if (vpMode === 'mobile-portrait' && ng.cols <= 15 && nonogramBoardScrollEl.clientWidth > 0) {
        const avail = nonogramBoardScrollEl.clientWidth - (rowHdr + 4) - 4;
        const fit = Math.floor(avail / ng.cols);
        if (isEditing) {
            if (ng.cols <= 10) {
                cell = Math.max(18, Math.min(24, fit));
            }
        } else if (ng.cols <= 10) {
            cell = Math.max(window.innerWidth < 350 ? 18 : 21, Math.min(34, fit));
        } else if (fit >= 18) {
            cell = Math.min(26, fit);
        }
    }
    const isPlay = Boolean(ng.isPlayMode && !ng.isSolved);

    nonogramBoardTitleEl.textContent = `Nonogram Board (${ng.rows}\u00d7${ng.cols})`;
    nonogramRowsInputEl.value = String(ng.rows);
    nonogramColsInputEl.value = String(ng.cols);

    document.querySelectorAll('.nono-preset-btn').forEach(btn => {
        const isCur = btn.dataset.size === `${ng.rows}x${ng.cols}`;
        btn.className = isCur
            ? 'nono-preset-btn px-2.5 py-1 text-xs font-semibold rounded-lg border border-indigo-600 bg-indigo-50 text-indigo-700 transition-colors'
            : 'nono-preset-btn px-2.5 py-1 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 hover:border-indigo-500 hover:text-indigo-700 transition-colors';
    });

    nonogramBoardGridEl.innerHTML = '';
    nonogramRowInputs = [];
    nonogramColInputs = [];
    nonogramRowClueEls = Array.from({ length: ng.rows }, () => []);
    nonogramColClueEls = Array.from({ length: ng.cols }, () => []);
    nonogramPlayCells = Array.from({ length: ng.rows }, () => Array(ng.cols).fill(null));

    // Two bands: [corner | column clues] sticks to the top, and in the second band the row clues stick to the left
    const outerGrid = document.createElement('div');
    outerGrid.classList.toggle('nono-tight-clues', isTight);
    const topBand = document.createElement('div');
    topBand.className = 'nono-top-band';
    topBand.style.height = `${colHdr + 4}px`;
    const bodyBand = document.createElement('div');
    bodyBand.className = 'nono-body-band';

    // 1) Top-left corner info box
    const corner = document.createElement('div');
    corner.className = 'flex items-end justify-end p-2 text-xs font-bold text-slate-400 bg-slate-100/70 rounded-lg border border-slate-200';
    corner.textContent = `${ng.rows}\u00d7${ng.cols}`;
    corner.style.width = `${rowHdr}px`;
    corner.style.height = `${colHdr}px`;
    const cornerWrap = document.createElement('div');
    cornerWrap.className = 'nono-corner-strip';
    cornerWrap.appendChild(corner);
    topBand.appendChild(cornerWrap);

    // 2) Column clue headers row (aligned at bottom)
    const colHdrRow = document.createElement('div');
    colHdrRow.style.display = 'grid';
    colHdrRow.style.gridTemplateColumns = `repeat(${ng.cols}, ${cell}px)`;
    colHdrRow.style.paddingLeft = '2px';
    colHdrRow.style.paddingRight = '2px';
    colHdrRow.style.height = `${colHdr}px`;
    const maxDim = Math.max(ng.rows, ng.cols);

    for (let c = 0; c < ng.cols; c++) {
        const wrap = document.createElement('div');
        const borderRightCls = ((c + 1) % 5 === 0 && c < ng.cols - 1) ? 'border-r-2 border-r-slate-400' : '';
        wrap.className = `h-full flex flex-col justify-end border border-slate-300 bg-white rounded-t-sm overflow-hidden transition-colors ${borderRightCls}`;

        if (isPlay) {
            wrap.dataset.clueBox = 'col';
            const parsed = parseNonogramLineText(ng.colTexts[c]);
            const clues = parsed.clues.length > 0 ? parsed.clues : [0];
            const box = document.createElement('div');
            box.className = `w-full flex flex-col items-center justify-end px-0.5 py-0.5 mt-auto font-bold select-none ${maxDim >= 15 ? 'leading-[1.12] gap-[1px]' : 'leading-tight gap-0.5'} ${fontCls}`;
            clues.forEach((val, j) => {
                const sp = document.createElement('span');
                sp.textContent = String(val);
                sp.className = 'inline-block w-full text-center rounded-[2px] cursor-pointer transition-colors hover:bg-indigo-100/70';
                sp.title = pointerText('Click to cross/uncross clue');
                sp.addEventListener('click', (e) => {
                    e.stopPropagation();
                    toggleNonogramManualClue('col', c, j);
                });
                box.appendChild(sp);
                nonogramColClueEls[c].push(sp);
            });
            wrap.appendChild(box);
            colHdrRow.appendChild(wrap);
            nonogramColInputs.push(box);
        } else {
            const ta = document.createElement('textarea');
            ta.rows = 1;
            ta.enterKeyHint = 'next';
            ta.value = ng.colTexts[c] || '';
            ta.tabIndex = 0;
            ta.dataset.clueAxis = 'col';
            ta.dataset.clueIndex = String(c);
            ta.placeholder = '';
            ta.className = `w-full bg-transparent text-center font-bold leading-tight resize-none overflow-hidden outline-none px-0.5 py-0.5 mt-auto ${fontCls}`;
            ta.addEventListener('focus', () => {
                ta.dataset.prevVal = ta.value;
            });
            ta.addEventListener('input', () => {
                if (ng.isPlayMode && !ng.isSolved) return;
                if (ta.dataset.prevVal !== undefined && ta.dataset.prevVal !== ta.value) {
                    pushNonogramUndo();
                    ta.dataset.prevVal = ta.value;
                }
                ng.colTexts[c] = ta.value;
                ng.uncertainCols.delete(c);
                ng.serverInvalidCols.delete(c);
                ng.revealedCells.clear();
                ng.hintState = null;
                ng.solutionGrid = null;
                ng.dailyKey = null;
                if (ng.isSolved) {
                    ng.isSolved = false;
                    ng.hideSolution = false;
                    renderNonogramPlayGrid();
                }
                autoSizeColTextarea(ta, colHdr - 4);
                validateNonogramState(true);
                updateControlsUI();
                saveDraftToStorage();
            });
            ta.addEventListener('paste', (e) => {
                if (ng.isPlayMode && !ng.isSolved) return;
                e.preventDefault();
                const text = (e.clipboardData || window.clipboardData).getData('text') || '';
                ta.value = text.trim().split(/[\s,]+/).filter(Boolean).join('\n');
                ta.dispatchEvent(new Event('input'));
            });
            ta.addEventListener('keydown', (e) => handleNonogramClueKeydown(e, 'col', c));

            wrap.appendChild(ta);
            colHdrRow.appendChild(wrap);
            nonogramColInputs.push(ta);
        }
    }
    topBand.appendChild(colHdrRow);
    outerGrid.appendChild(topBand);

    // 3) Row clue headers column (horizontal, right-aligned)
    const rowHdrCol = document.createElement('div');
    rowHdrCol.className = 'nono-row-strip';
    rowHdrCol.style.display = 'grid';
    rowHdrCol.style.gridTemplateColumns = `${rowHdr}px`;
    rowHdrCol.style.gridTemplateRows = `repeat(${ng.rows}, ${cell}px)`;
    rowHdrCol.style.paddingTop = '2px';
    rowHdrCol.style.paddingBottom = '2px';

    for (let r = 0; r < ng.rows; r++) {
        const borderBotCls = ((r + 1) % 5 === 0 && r < ng.rows - 1) ? 'border-b-2 border-b-slate-400' : '';
        if (isPlay) {
            const parsed = parseNonogramLineText(ng.rowTexts[r]);
            const clues = parsed.clues.length > 0 ? parsed.clues : [0];
            const box = document.createElement('div');
            box.dataset.clueBox = 'row';
            const gapCls = maxDim >= 20 ? 'gap-[3px]' : 'gap-1';
            box.className = `w-full h-full border border-slate-300 bg-white rounded-l-sm flex items-center justify-end flex-nowrap overflow-hidden px-1.5 font-bold select-none transition-colors ${gapCls} ${fontCls} ${borderBotCls}`;
            clues.forEach((val, j) => {
                const sp = document.createElement('span');
                sp.textContent = String(val);
                sp.className = 'inline-block px-[1px] rounded-[2px] cursor-pointer transition-colors hover:bg-indigo-100/70 whitespace-nowrap';
                sp.title = pointerText('Click to cross/uncross clue');
                sp.addEventListener('click', (e) => {
                    e.stopPropagation();
                    toggleNonogramManualClue('row', r, j);
                });
                box.appendChild(sp);
                nonogramRowClueEls[r].push(sp);
            });
            rowHdrCol.appendChild(box);
            nonogramRowInputs.push(box);
        } else {
            const inp = document.createElement('input');
            inp.type = 'text';
            inp.enterKeyHint = 'next';
            inp.value = ng.rowTexts[r] || '';
            inp.tabIndex = 0;
            inp.dataset.clueAxis = 'row';
            inp.dataset.clueIndex = String(r);
            inp.className = `w-full h-full border border-slate-300 bg-white rounded-l-sm text-right font-bold px-1.5 outline-none transition-colors focus:ring-2 focus:ring-indigo-400 ${fontCls} ${borderBotCls}`;
            inp.addEventListener('focus', () => {
                inp.dataset.prevVal = inp.value;
            });
            inp.addEventListener('input', () => {
                if (ng.isPlayMode && !ng.isSolved) return;
                if (inp.dataset.prevVal !== undefined && inp.dataset.prevVal !== inp.value) {
                    pushNonogramUndo();
                    inp.dataset.prevVal = inp.value;
                }
                ng.rowTexts[r] = inp.value;
                ng.uncertainRows.delete(r);
                ng.serverInvalidRows.delete(r);
                ng.revealedCells.clear();
                ng.hintState = null;
                ng.solutionGrid = null;
                ng.dailyKey = null;
                if (ng.isSolved) {
                    ng.isSolved = false;
                    ng.hideSolution = false;
                    renderNonogramPlayGrid();
                }
                validateNonogramState(true);
                updateControlsUI();
                saveDraftToStorage();
            });
            inp.addEventListener('keydown', (e) => handleNonogramClueKeydown(e, 'row', r));
            rowHdrCol.appendChild(inp);
            nonogramRowInputs.push(inp);
        }
    }
    bodyBand.appendChild(rowHdrCol);

    // 4) Play grid (R x C) with bold 5x5 divider lines
    const playGrid = document.createElement('div');
    playGrid.className = 'nono-play-grid border-2 border-slate-800 bg-white';
    playGrid.style.display = 'grid';
    playGrid.style.gridTemplateColumns = `repeat(${ng.cols}, ${cell}px)`;
    playGrid.style.gridTemplateRows = `repeat(${ng.rows}, ${cell}px)`;
    if (isPlay) {
        playGrid.style.touchAction = 'none';
    }
    playGrid.addEventListener('contextmenu', (e) => {
        if (ng.isPlayMode && !ng.isSolved) e.preventDefault();
    });

    for (let r = 0; r < ng.rows; r++) {
        for (let c = 0; c < ng.cols; c++) {
            const div = document.createElement('div');
            let cls = `flex items-center justify-center font-bold cursor-pointer transition-colors select-none ${fontCls} `;
            if (c < ng.cols - 1) {
                cls += ((c + 1) % 5 === 0) ? 'border-r-2 border-r-slate-800 ' : 'border-r border-r-slate-300 ';
            }
            if (r < ng.rows - 1) {
                cls += ((r + 1) % 5 === 0) ? 'border-b-2 border-b-slate-800 ' : 'border-b border-b-slate-300 ';
            }
            div.className = cls;
            div.dataset.nonoR = String(r);
            div.dataset.nonoC = String(c);
            div.addEventListener('pointerdown', (e) => {
                if (ng.isPlayMode && !ng.isSolved) {
                    if (e.button !== 0 && e.button !== 2) return;
                    e.preventDefault();
                    _nonoDrag = _createNonogramDrag(r, c, e);
                    const touch = _nonoTouches.get(e.pointerId);
                    if (touch) touch.drag = _nonoDrag;
                    if (_nonoDrag.isWaiting) {
                        _nonoDrag.waitTimer = setTimeout(_startWaitingNonogramDrag, 90);
                    } else {
                        _applyDragToCell(r, c);
                    }
                } else {
                    ng.selectedPlayCell = { r, c };
                    renderNonogramPlayGrid();
                }
            });
            playGrid.appendChild(div);
            nonogramPlayCells[r][c] = div;
        }
    }
    bodyBand.appendChild(playGrid);
    outerGrid.appendChild(bodyBand);
    nonogramBoardGridEl.appendChild(outerGrid);

    if (!isPlay) {
        requestAnimationFrame(() => {
            nonogramColInputs.forEach(ta => autoSizeColTextarea(ta, colHdr - 4));
        });
    }
}

function renderNonogramAll() {
    buildNonogramBoardDOM();
    renderNonogramPlayGrid();
    validateNonogramState(!(state.nonogram.isSolved || state.nonogram.isPlayMode));
    renderNonogramResultPanel();
    updateControlsUI();
}

function resizeNonogramGrid(newRows, newCols) {
    const ng = state.nonogram;
    if (ng.isPlayMode && !ng.isSolved) return;
    clearNonogramRevealAnimation();
    const r = Number(newRows);
    const c = Number(newCols);
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 1 || r > 50 || c < 1 || c > 50) {
        showBanner('warning', 'Grid dimensions must be between 1 and 50 for both rows and columns.');
        return;
    }
    pushNonogramUndo();
    const nextRows = Array.from({ length: r }, (_, i) => ng.rowTexts[i] || '');
    const nextCols = Array.from({ length: c }, (_, i) => ng.colTexts[i] || '');
    ng.rows = r;
    ng.cols = c;
    ng.rowTexts = nextRows;
    ng.colTexts = nextCols;
    ng.uncertainRows.clear();
    ng.uncertainCols.clear();
    ng.serverInvalidRows.clear();
    ng.serverInvalidCols.clear();
    ng.revealedCells.clear();
    ng.selectedPlayCell = null;
    ng.lastPlayCell = null;
    ng.isPlayMode = false;
    ng.playerGrid = [];
    ng.manualClueCross.clear();
    ng.playUndoStack = [];
    ng.hintState = null;
    ng.solutionGrid = null;
    ng.isSolved = false;
    ng.hideSolution = false;
    _solvedInThisVisit.nonogram = false;
    ng.dailyKey = null;
    ng.playElapsedMs = 0;
    ng.playHintsUsed = 0;
    ng.lastWinNewBest = false;
    ng.solveMs = null;
    ng.steps = null;
    hideBanner();
    saveDraftToStorage();
    renderNonogramAll();
}

function resetNonogramBoard(pushHistory = false) {
    clearNonogramRevealAnimation();
    closeAllPlayMore();
    _isRestoredHomeDraft = false;
    _completedInThisVisit.nonogram = false;
    _solvedInThisVisit.nonogram = false;
    const ng = state.nonogram;
    if (pushHistory && (ng.rowTexts.some(Boolean) || ng.colTexts.some(Boolean))) {
        pushNonogramUndo();
    }
    ng.rowTexts = Array(ng.rows).fill('');
    ng.colTexts = Array(ng.cols).fill('');
    ng.uncertainRows.clear();
    ng.uncertainCols.clear();
    ng.serverInvalidRows.clear();
    ng.serverInvalidCols.clear();
    ng.revealedCells.clear();
    ng.selectedPlayCell = null;
    ng.lastPlayCell = null;
    ng.isPlayMode = false;
    ng.playerGrid = [];
    ng.manualClueCross.clear();
    ng.playUndoStack = [];
    ng.hintState = null;
    ng.solutionGrid = null;
    ng.isSolved = false;
    ng.hideSolution = false;
    ng.dailyKey = null;
    ng.playElapsedMs = 0;
    ng.playHintsUsed = 0;
    ng.lastWinNewBest = false;
    ng.solveMs = null;
    ng.steps = null;
    ng.statusText = 'Input Ready';
    ng.statusKind = 'neutral';
    ng.resultMessage = 'Enter clues for each row and column, then click Play Puzzle or Solve Puzzle.';
    uploadInputEl.value = '';
    cameraInputEl.value = '';
    hideBanner();
    hideUploadError();
    saveDraftToStorage();
    renderNonogramAll();
}

// ======================== NONOGRAM PLAY MODE & HINT ENGINE ========================
function setNonogramPlayTool(tool) {
    const ng = state.nonogram;
    ng.playTool = tool === 'cross' ? 'cross' : 'fill';
    saveDraftToStorage();
    updateControlsUI();
}

async function startNonogramPlayMode(options = {}) {
    const ng = state.nonogram;
    if (state.isLoading || ng.isSolved || ng.isPlayMode) return false;
    const suppressPlayTip = Boolean(
        options &&
        typeof options === 'object' &&
        !(options instanceof Event) &&
        options.suppressPlayTip
    );
    const check = validateNonogramState(false);
    if (!check.isValid) {
        const msg = check.invalidRows.size > 0 || check.invalidCols.size > 0
            ? 'Cannot start Play mode: one or more clues exceed their line length (highlighted in red).'
            : `Cannot start Play mode: row clue total (${check.rowTotal}) does not match column clue total (${check.colTotal}).`;
        showBanner('error', msg);
        return false;
    }
    if (check.rowTotal === 0) {
        showBanner('warning', 'Please enter Nonogram clues before starting Play mode.');
        return false;
    }

    hideBanner();
    hideUploadError();
    setLoading(true, 'Validating Nonogram puzzle for Play mode...');
    try {
        if (!ng.solutionGrid) {
            const res = await fetch(apiUrl('/api/nonogram/solve-manual'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    rows: ng.rows,
                    cols: ng.cols,
                    row_clues: check.parsedRows,
                    col_clues: check.parsedCols,
                }),
            });
            const data = await parseJsonSafe(res);
            if (!res.ok || !data.success || !data.solution_grid) {
                ng.serverInvalidRows = new Set(data.invalid_rows || []);
                ng.serverInvalidCols = new Set(data.invalid_cols || []);
                validateNonogramState(false);
                showBanner('error', data.error || 'Puzzle must be valid and solvable before starting Play mode.');
                return false;
            }
            ng.solutionGrid = data.solution_grid;
            ng.solveMs = data.solve_ms ?? ng.solveMs;
            ng.steps = data.steps ?? ng.steps;
        }

        if (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA')) {
            document.activeElement.blur();
        }
        ng.isPlayMode = true;
        cancelPendingGuideClose();
        document.body.classList.remove('is-guide-open');
        _isRestoredHomeDraft = false;
        _completedInThisVisit.nonogram = false;
        _solvedInThisVisit.nonogram = false;
        closeAllPlayMore();
        ng.isSolved = false;
        ng.hideSolution = false;
        ng.uncertainRows.clear();
        ng.uncertainCols.clear();
        ng.serverInvalidRows.clear();
        ng.serverInvalidCols.clear();
        ng.revealedCells.clear();
        ng.playerGrid = createEmptyNonogramPlayerGrid(ng.rows, ng.cols);
        ng.manualClueCross.clear();
        ng.playUndoStack = [];
        ng.hintState = null;
        ng.selectedPlayCell = { r: 0, c: 0 };
        ng.lastPlayCell = null;
        ng.playElapsedMs = 0;
        ng.playHintsUsed = 0;
        ng.lastWinNewBest = false;
        ng.statusText = 'Play Mode';
        ng.statusKind = 'neutral';
        ng.resultMessage = `Playing ${ng.rows}\u00d7${ng.cols} puzzle. Left-click/drag to fill, right-click for \u00d7, or click Hint.`;
        saveDraftToStorage();
        renderNonogramAll();
        if (!suppressPlayTip && !hasSeenPlayTip('nonogram')) {
            markPlayTipSeen('nonogram');
            const nonoPlayDetail = isTouchPointer()
                ? 'Tap or drag to fill, and switch to Cross for \u00d7.'
                : 'Click or drag to fill, right-click for \u00d7.';
            showBanner('info', nonoPlayDetail, {
                title: 'Play mode is on',
                detail: nonoPlayDetail,
            });
        }
        return true;
    } catch (err) {
        showBanner('error', 'Unable to validate the puzzle right now. Please try again.');
        return false;
    } finally {
        setLoading(false);
    }
}

function resetNonogramPlayBoard() {
    const ng = state.nonogram;
    _dropNonogramDrag();
    if (!ng.isPlayMode || ng.isSolved || state.isLoading) return;
    const hasMarks = Array.isArray(ng.playerGrid) && ng.playerGrid.some(row => row.some(v => v !== -1));
    if (hasMarks) {
        pushNonogramPlayUndo();
    }
    ng.playerGrid = createEmptyNonogramPlayerGrid(ng.rows, ng.cols);
    ng.manualClueCross.clear();
    ng.hintState = null;
    ng.lastPlayCell = null;
    ng.statusText = 'Play Mode';
    ng.statusKind = 'neutral';
    ng.resultMessage = 'Board reset to blank. Ready to continue solving!';
    saveDraftToStorage();
    renderNonogramPlayGrid();
    validateNonogramState(false);
    renderNonogramResultPanel();
    updateControlsUI();
    showBanner('info', 'Board reset');
}

function exitNonogramPlayToSetup() {
    const ng = state.nonogram;
    if (!ng.isPlayMode || state.isLoading) return;
    clearNonogramRevealAnimation();
    closeAllPlayMore();
    ng.isPlayMode = false;
    ng.playerGrid = [];
    ng.manualClueCross.clear();
    ng.playUndoStack = [];
    ng.hintState = null;
    ng.lastPlayCell = null;
    ng.solutionGrid = null;
    _completedInThisVisit.nonogram = false;
    _solvedInThisVisit.nonogram = false;
    ng.playElapsedMs = 0;
    ng.playHintsUsed = 0;
    ng.lastWinNewBest = false;
    ng.solveMs = null;
    ng.steps = null;
    saveDraftToStorage();
    renderNonogramAll();
    showBanner('info', 'You can change the clues again.', {
        title: 'Editing the puzzle',
        detail: 'You can change the clues again.',
    });
}

function computeNonogramBoardHash() {
    const ng = state.nonogram;
    const gridStr = Array.isArray(ng.playerGrid)
        ? ng.playerGrid.map(row => row.map(v => (v === 1 ? '1' : (v === 0 ? '0' : '.'))).join('')).join('/')
        : '';
    return `${ng.rows}x${ng.cols}|${ng.rowTexts.join(',')}|${ng.colTexts.join(',')}|${gridStr}`;
}

function solveNonogramLineDP(line, clues) {
    const L = line.length;
    const K = clues.length;
    const oneCnt = new Int32Array(L + 1);
    const zeroCnt = new Int32Array(L + 1);
    for (let i = 0; i < L; i++) {
        oneCnt[i + 1] = oneCnt[i] + (line[i] === 1 ? 1 : 0);
        zeroCnt[i + 1] = zeroCnt[i] + (line[i] === 0 ? 1 : 0);
    }
    if (K === 0) {
        if (oneCnt[L] > 0) return { possible: false, forced: [] };
        const forced = [];
        for (let p = 0; p < L; p++) {
            if (line[p] === -1) forced.push({ pos: p, val: 0 });
        }
        return { possible: true, forced, valid: [] };
    }

    const lastOneBefore = new Int32Array(L + 1);
    let lastIdx = 0;
    for (let p = 1; p <= L; p++) {
        if (line[p - 1] === 1) lastIdx = p;
        lastOneBefore[p] = lastIdx;
    }
    const firstOneAtOrAfter = new Int32Array(L + 1);
    let nxt = L;
    for (let p = L - 1; p >= 0; p--) {
        if (line[p] === 1) nxt = p;
        firstOneAtOrAfter[p] = nxt;
    }
    firstOneAtOrAfter[L] = L;

    const leftOk = Array.from({ length: K }, () => new Uint8Array(L));
    for (let s = 0; s <= L - clues[0]; s++) {
        if (zeroCnt[s + clues[0]] - zeroCnt[s] === 0 && oneCnt[s] === 0) {
            leftOk[0][s] = 1;
        }
    }
    const prefBuf = new Int32Array(L + 1);
    for (let j = 1; j < K; j++) {
        const cPrev = clues[j - 1];
        const cj = clues[j];
        prefBuf.fill(0);
        for (let e = 1; e <= L; e++) {
            const add = (e - cPrev >= 0) ? leftOk[j - 1][e - cPrev] : 0;
            prefBuf[e] = prefBuf[e - 1] + add;
        }
        for (let s = 0; s <= L - cj; s++) {
            if (zeroCnt[s + cj] - zeroCnt[s] !== 0) continue;
            const loEnd = lastOneBefore[s];
            const hiEnd = s - 1;
            if (hiEnd >= loEnd) {
                const cnt = prefBuf[hiEnd] - (loEnd > 0 ? prefBuf[loEnd - 1] : 0);
                if (cnt > 0) leftOk[j][s] = 1;
            }
        }
    }

    const rightOk = Array.from({ length: K }, () => new Uint8Array(L));
    const cLast = clues[K - 1];
    for (let s = 0; s <= L - cLast; s++) {
        if (zeroCnt[s + cLast] - zeroCnt[s] === 0 && (oneCnt[L] - oneCnt[s + cLast]) === 0) {
            rightOk[K - 1][s] = 1;
        }
    }
    for (let j = K - 2; j >= 0; j--) {
        const cj = clues[j];
        const cn = clues[j + 1];
        prefBuf.fill(0);
        for (let t = 0; t < L; t++) {
            prefBuf[t] = (t > 0 ? prefBuf[t - 1] : 0) + rightOk[j + 1][t];
        }
        prefBuf[L] = L > 0 ? prefBuf[L - 1] : 0;
        for (let s = 0; s <= L - cj; s++) {
            if (zeroCnt[s + cj] - zeroCnt[s] !== 0) continue;
            const loS = s + cj + 1;
            const hiS = Math.min(L - cn, firstOneAtOrAfter[s + cj]);
            if (hiS >= loS && (prefBuf[hiS] - prefBuf[loS - 1]) > 0) {
                rightOk[j][s] = 1;
            }
        }
    }

    const valid = Array.from({ length: K }, (_, j) => {
        const arr = new Uint8Array(L);
        for (let s = 0; s <= L - clues[j]; s++) {
            arr[s] = leftOk[j][s] & rightOk[j][s];
        }
        return arr;
    });

    let possible = false;
    for (let s = 0; s < L; s++) {
        if (valid[0][s]) { possible = true; break; }
    }
    if (!possible) return { possible: false, forced: [] };

    const diffOne = new Int32Array(L + 1);
    const prefValidEnd = Array.from({ length: K }, () => new Int32Array(L + 1));
    const prefValidStart = Array.from({ length: K }, () => new Int32Array(L + 1));
    let maxValidS0 = -1;
    let minValidEndLast = L + 1;

    for (let j = 0; j < K; j++) {
        const cj = clues[j];
        for (let s = 0; s <= L - cj; s++) {
            if (valid[j][s]) {
                diffOne[s] += 1;
                diffOne[s + cj] -= 1;
                if (j === 0 && s > maxValidS0) maxValidS0 = s;
                if (j === K - 1 && s + cj < minValidEndLast) minValidEndLast = s + cj;
            }
        }
        for (let e = 1; e <= L; e++) {
            prefValidEnd[j][e] = prefValidEnd[j][e - 1] + (e - cj >= 0 ? valid[j][e - cj] : 0);
        }
        for (let t = 0; t < L; t++) {
            prefValidStart[j][t] = (t > 0 ? prefValidStart[j][t - 1] : 0) + valid[j][t];
        }
        prefValidStart[j][L] = L > 0 ? prefValidStart[j][L - 1] : 0;
    }

    const forced = [];
    let curOne = 0;
    for (let p = 0; p < L; p++) {
        curOne += diffOne[p];
        if (line[p] !== -1) continue;
        if (curOne <= 0) {
            forced.push({ pos: p, val: 0 });
            continue;
        }
        let canZ = false;
        if (p < maxValidS0 && oneCnt[p + 1] === 0) {
            canZ = true;
        } else if (p >= minValidEndLast && (oneCnt[L] - oneCnt[p]) === 0) {
            canZ = true;
        } else {
            const loEnd = lastOneBefore[p + 1];
            const hiEnd = p;
            const loNext = p + 1;
            for (let j = 0; j < K - 1; j++) {
                const hiNext = Math.min(L - clues[j + 1], firstOneAtOrAfter[p]);
                if (loEnd <= hiEnd && loNext <= hiNext) {
                    const leftCount = prefValidEnd[j][hiEnd] - (loEnd > 0 ? prefValidEnd[j][loEnd - 1] : 0);
                    const rightCount = prefValidStart[j + 1][hiNext] - prefValidStart[j + 1][loNext - 1];
                    if (leftCount > 0 && rightCount > 0) {
                        canZ = true;
                        break;
                    }
                }
            }
        }
        if (!canZ) {
            forced.push({ pos: p, val: 1 });
        }
    }
    return { possible: true, forced, valid };
}

function _computeBlankLineOverlapPositions(L, clues) {
    if (!clues.length) return new Set();
    const K = clues.length;
    const leftStarts = new Array(K);
    const rightStarts = new Array(K);
    let p = 0;
    for (let j = 0; j < K; j++) {
        leftStarts[j] = p;
        p += clues[j] + 1;
    }
    p = L;
    for (let j = K - 1; j >= 0; j--) {
        p -= clues[j];
        rightStarts[j] = p;
        p -= 1;
    }
    const overlap = new Set();
    for (let j = 0; j < K; j++) {
        if (rightStarts[j] < leftStarts[j] + clues[j]) {
            for (let x = rightStarts[j]; x < leftStarts[j] + clues[j]; x++) {
                overlap.add(x);
            }
        }
    }
    return overlap;
}

function _computeConstrainedOverlapPositions(L, clues, valid) {
    const overlap = new Set();
    if (!clues.length || !Array.isArray(valid) || valid.length !== clues.length) return overlap;
    for (let j = 0; j < clues.length; j++) {
        const cj = clues[j];
        let minS = L;
        let maxS = -1;
        for (let s = 0; s <= L - cj; s++) {
            if (valid[j][s]) {
                if (s < minS) minS = s;
                if (s > maxS) maxS = s;
            }
        }
        if (maxS >= 0 && maxS < minS + cj) {
            for (let x = maxS; x < minS + cj; x++) {
                overlap.add(x);
            }
        }
    }
    return overlap;
}

function _probeNonogramAssumption(grid, rows, cols, rowClues, colClues, r, c, assumeVal, maxSteps = 14) {
    const g = grid.map(row => row.slice());
    g[r][c] = assumeVal;
    const queue = [
        { axis: 'row', idx: r },
        { axis: 'col', idx: c },
    ];
    const inQueue = new Set([`row:${r}`, `col:${c}`]);
    let steps = 0;
    let unlockedCount = 0;

    while (queue.length > 0 && steps < maxSteps) {
        const item = queue.shift();
        inQueue.delete(`${item.axis}:${item.idx}`);
        steps++;
        const line = item.axis === 'row'
            ? g[item.idx]
            : Array.from({ length: rows }, (_, rr) => g[rr][item.idx]);
        const clues = item.axis === 'row' ? rowClues[item.idx] : colClues[item.idx];
        const dp = solveNonogramLineDP(line, clues);
        if (!dp.possible) {
            return { contradiction: true, contraAxis: item.axis, contraIndex: item.idx, steps };
        }
        if (dp.forced.length > 0) {
            unlockedCount += dp.forced.length;
            for (const f of dp.forced) {
                const rr = item.axis === 'row' ? item.idx : f.pos;
                const cc = item.axis === 'row' ? f.pos : item.idx;
                g[rr][cc] = f.val;
                const oppAxis = item.axis === 'row' ? 'col' : 'row';
                const oppIdx = item.axis === 'row' ? cc : rr;
                const qKey = `${oppAxis}:${oppIdx}`;
                if (!inQueue.has(qKey)) {
                    inQueue.add(qKey);
                    queue.push({ axis: oppAxis, idx: oppIdx });
                }
            }
        }
    }
    return { contradiction: false, unlockedCount };
}

// ---- Fast lookahead scan for grids up to 30x30: one line = two bit masks (filled, empty) ----
const NONOGRAM_FAST_MAX_SIDE = 30;
const _nonoPrefix = new Int32Array(NONOGRAM_FAST_MAX_SIDE + 2);
const _nonoSuffix = new Int32Array(NONOGRAM_FAST_MAX_SIDE + 2);
const _nonoStarts = new Int32Array(NONOGRAM_FAST_MAX_SIDE + 2);
const _nonoLineOut = { fill: 0, empty: 0 };

// Same result as solveNonogramLineDP: false when no arrangement fits, otherwise the newly forced cells in _nonoLineOut
function _solveNonogramLineBits(n, clues, filled, empty) {
    const full = (1 << n) - 1;
    const notFilled = ~filled & full;
    const notEmpty = ~empty & full;
    const k = clues.length;
    const fits = (len) => {
        let x = notEmpty;
        for (let have = 1; have < len;) {
            const shift = Math.min(have, len - have);
            x &= x >> shift;
            have += shift;
        }
        return x;
    };
    // Spread over neighbouring cells that are not filled
    const spreadUp = (x) => {
        for (let shift = 1, open = notFilled; shift < 32; shift *= 2) {
            x |= (x & open) << shift;
            open &= open >> shift;
        }
        return x;
    };
    const spreadDown = (x) => {
        for (let shift = 1, open = notFilled; shift < 32; shift *= 2) {
            x |= (x >> shift) & open;
            open &= open >> shift;
        }
        return x;
    };

    // _nonoPrefix[j] bit i: the first j blocks fit in cells 0..i-1. _nonoSuffix[j] bit i: blocks j.. fit in cells i..n-1.
    _nonoPrefix[0] = spreadUp(1);
    for (let j = 0; j < k; j++) {
        _nonoStarts[j] = fits(clues[j]) & (j === 0 ? _nonoPrefix[0] : (_nonoPrefix[j] & notFilled) << 1);
        _nonoPrefix[j + 1] = spreadUp(_nonoStarts[j] << clues[j]);
    }
    if (!(_nonoPrefix[k] & (1 << n))) return false;
    _nonoSuffix[k] = spreadDown(1 << n);
    let canFill = 0;
    for (let j = k - 1; j >= 0; j--) {
        const len = clues[j];
        const after = j === k - 1 ? _nonoSuffix[k] : (_nonoSuffix[j + 1] >> 1) & notFilled;
        const starts = fits(len) & (after >> len);
        _nonoSuffix[j] = spreadDown(starts);
        let cover = starts & _nonoStarts[j];
        for (let have = 1; have < len;) {
            const shift = Math.min(have, len - have);
            cover |= cover << shift;
            have += shift;
        }
        canFill |= cover;
    }
    let canEmpty = 0;
    for (let j = 0; j <= k; j++) canEmpty |= _nonoPrefix[j] & (_nonoSuffix[j] >> 1);
    canEmpty &= notFilled;
    _nonoLineOut.fill = canFill & ~canEmpty & notFilled;
    _nonoLineOut.empty = canEmpty & ~canFill & notEmpty;
    return true;
}

// Shortest contradiction over all blank cells; follows lines in the same order as _probeNonogramAssumption
function _findShortestNonogramLookahead(grid, rows, cols, rowClues, colClues, cells) {
    const base = new Int32Array(2 * (rows + cols));
    const lines = rows + cols;
    const mark = (masks, r, c, val) => {
        const shift = val === 1 ? 0 : lines;
        masks[shift + r] |= 1 << c;
        masks[shift + rows + c] |= 1 << r;
    };
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            if (grid[r][c] !== -1) mark(base, r, c, grid[r][c]);
        }
    }
    const masks = new Int32Array(base.length);
    const inQueue = new Uint8Array(lines);

    const probe = (r, c, assumedVal, maxSteps) => {
        masks.set(base);
        inQueue.fill(0);
        mark(masks, r, c, assumedVal);
        const queue = [r, rows + c];
        inQueue[r] = 1;
        inQueue[rows + c] = 1;
        for (let steps = 1; steps <= maxSteps && steps <= queue.length; steps++) {
            const line = queue[steps - 1];
            inQueue[line] = 0;
            const isRow = line < rows;
            const possible = _solveNonogramLineBits(
                isRow ? cols : rows, isRow ? rowClues[line] : colClues[line - rows], masks[line], masks[lines + line]
            );
            if (!possible) return { steps, line };
            const { fill, empty } = _nonoLineOut;
            for (let m = fill | empty; m; m &= m - 1) {
                const pos = 31 - Math.clz32(m & -m);
                const val = fill & (1 << pos) ? 1 : 0;
                if (isRow) mark(masks, line, pos, val);
                else mark(masks, pos, line - rows, val);
                const crossing = isRow ? rows + pos : pos;
                if (!inQueue[crossing]) {
                    inQueue[crossing] = 1;
                    queue.push(crossing);
                }
            }
        }
        return null;
    };

    let best = null;
    for (const maxSteps of [14, 60]) {
        for (const cell of cells) {
            for (const assumedVal of [1, 0]) {
                const res = probe(cell.r, cell.c, assumedVal, best ? best.steps : maxSteps);
                if (!res) continue;
                if (!best || res.steps < best.steps || cell.isEdge < best.isEdge || (cell.isEdge === best.isEdge && cell.d < best.d)) {
                    const isRow = res.line < rows;
                    best = {
                        ...cell,
                        assumedVal,
                        val: 1 - assumedVal,
                        contraAxis: isRow ? 'row' : 'col',
                        contraIndex: isRow ? res.line : res.line - rows,
                        steps: res.steps,
                    };
                }
            }
        }
        if (best) break;
    }
    return best;
}

function refreshNonogramHintCopy(h, isPartialUpdate = false) {
    if (!h || !Array.isArray(h.cells)) return;
    const coordStr = (r, c) => `R${r + 1}C${c + 1}`;
    const lineLabel = h.targetLine
        ? `${h.targetLine.axis === 'row' ? 'Row' : 'Column'} ${h.targetLine.index + 1}`
        : 'this line';
    const cells = h.cells;

    if (h.isError) {
        const preview = cells.slice(0, 6).map(w => coordStr(w.r, w.c)).join(', ');
        const more = cells.length > 6 ? ` (+${cells.length - 6} more)` : '';
        if (h.isCrossConflict && cells.length === 1) {
            const m = cells[0];
            h.level3Msg = `Remove the conflicting ${m.prevVal === 1 ? 'filled block (\u25a0)' : 'cross (\u00d7)'} at ${coordStr(m.r, m.c)}.`;
            h.level3Detail = `Clear cell: ${coordStr(m.r, m.c)}`;
        } else {
            h.level3Msg = `Clear ${cells.length === 1 ? 'this conflicting cell' : `these ${cells.length} conflicting cells`} in ${lineLabel}.`;
            h.level3Detail = `Clear: ${preview}${more}`;
        }
        return;
    }

    if (h.isLookahead) {
        const pick = cells[0];
        const sym = pick.val === 1 ? '\u25a0 (Filled)' : '\u00d7 (Empty)';
        h.level3Msg = `Mark ${coordStr(pick.r, pick.c)} as ${sym}.`;
        h.level3Detail = `Lookahead deduction: ${coordStr(pick.r, pick.c)} = ${sym}`;
        return;
    }

    if (h.isTrial) {
        const pick = cells[0];
        const sym = pick.val === 1 ? '\u25a0 (Filled)' : '\u00d7 (Empty)';
        h.level3Msg = `Lookahead hint (not pure line logic): ${coordStr(pick.r, pick.c)} must be ${sym}.`;
        h.level3Detail = `Solution cell: ${coordStr(pick.r, pick.c)} = ${sym}`;
        return;
    }

    const nOnes = cells.filter(x => x.val === 1).length;
    const nZeros = cells.filter(x => x.val === 0).length;
    const previewList = cells.slice(0, 6).map(x => `${coordStr(x.r, x.c)}${x.val === 1 ? '(\u25a0)' : '(\u00d7)'}`).join(', ');
    const moreSuffix = cells.length > 6 ? ` (+${cells.length - 6} more)` : '';
    const countPhrase = [
        nOnes > 0 ? `${nOnes} \u25a0` : '',
        nZeros > 0 ? `${nZeros} \u00d7` : '',
    ].filter(Boolean).join(' and ');

    if (isPartialUpdate) {
        const clueSuffix = h.clueText ? ` (clues: ${h.clueText})` : '';
        h.level1Msg = `Finish ${lineLabel}${clueSuffix} \u2014 ${cells.length} remaining cell${cells.length === 1 ? '' : 's'} still follow from this step.`;
        h.level3Msg = `Finish the remaining ${countPhrase} on ${lineLabel} (or click Apply Hint).`;
    } else {
        h.level3Msg = `Mark ${countPhrase} on ${lineLabel}.`;
    }
    h.level3Detail = `${previewList}${moreSuffix}`;
}

function computeBestNonogramHint() {
    const ng = state.nonogram;
    const check = validateNonogramState(false);
    if (!check.isValid) return null;

    const lastCell = ng.lastPlayCell || ng.selectedPlayCell;
    const lineDist = (axis, index) => {
        if (!lastCell) return 0;
        return axis === 'row' ? Math.abs(index - lastCell.r) : Math.abs(index - lastCell.c);
    };
    const axisName = (axis, idx) => `${axis === 'row' ? 'Row' : 'Column'} ${idx + 1}`;
    const coordStr = (r, c) => `R${r + 1}C${c + 1}`;

    const getLineArr = (axis, idx) => axis === 'row'
        ? ng.playerGrid[idx].slice()
        : Array.from({ length: ng.rows }, (_, r) => ng.playerGrid[r][idx]);

    const makeCells = (axis, idx, forcedList) => forcedList.map(f => ({
        r: axis === 'row' ? idx : f.pos,
        c: axis === 'row' ? f.pos : idx,
        val: f.val,
        action: 'set',
    }));

    // 1) Priority 0a: Any line with NO valid placements (guaranteed contradiction)
    const lineErrors = [];
    for (const [axis, count, parsedList] of [
        ['row', ng.rows, check.parsedRows],
        ['col', ng.cols, check.parsedCols],
    ]) {
        for (let idx = 0; idx < count; idx++) {
            const line = getLineArr(axis, idx);
            const dp = solveNonogramLineDP(line, parsedList[idx]);
            if (!dp.possible) {
                const wrongOnLine = [];
                for (let p = 0; p < line.length; p++) {
                    if (line[p] === -1) continue;
                    const rr = axis === 'row' ? idx : p;
                    const cc = axis === 'row' ? p : idx;
                    if (!ng.solutionGrid || line[p] !== ng.solutionGrid[rr][cc]) {
                        wrongOnLine.push({ r: rr, c: cc, val: -1, action: 'clear', prevVal: line[p] });
                    }
                }
                if (wrongOnLine.length === 0) {
                    for (let p = 0; p < line.length; p++) {
                        if (line[p] !== -1) {
                            wrongOnLine.push({ r: axis === 'row' ? idx : p, c: axis === 'row' ? p : idx, val: -1, action: 'clear', prevVal: line[p] });
                        }
                    }
                }
                const clueStr = parsedList[idx].length ? parsedList[idx].join(' ') : '0';
                const hintObj = {
                    tier: 0,
                    dist: lineDist(axis, idx),
                    countScore: wrongOnLine.length,
                    isError: true,
                    isCrossConflict: false,
                    isTrial: false,
                    isLookahead: false,
                    clueText: clueStr,
                    targetLine: { axis, index: idx },
                    cells: wrongOnLine,
                    level1Title: `Check \u00b7 ${axisName(axis, idx)}`,
                    title: `Contradiction \u00b7 ${axisName(axis, idx)}`,
                    level1Msg: `Pause here \u2014 ${axisName(axis, idx)} has marks that violate its clues (${clueStr}).`,
                    level2Msg: `No valid placement of [${clueStr}] fits your current \u25a0 and \u00d7 marks on ${axisName(axis, idx)}.`,
                    level2Detail: `Fix or undo the error in ${axisName(axis, idx)} before continuing.`,
                    level3Msg: '',
                    level3Detail: '',
                };
                refreshNonogramHintCopy(hintObj, false);
                lineErrors.push(hintObj);
            }
        }
    }
    if (lineErrors.length > 0) {
        lineErrors.sort((a, b) => a.dist - b.dist || a.countScore - b.countScore);
        return lineErrors[0];
    }

    // Priority 0b: Marked cell contradicting the solved grid (even if locally line-consistent)
    if (ng.solutionGrid) {
        const mismatches = [];
        for (let r = 0; r < ng.rows; r++) {
            for (let c = 0; c < ng.cols; c++) {
                const v = ng.playerGrid[r][c];
                if (v !== -1 && v !== ng.solutionGrid[r][c]) {
                    const dRow = lineDist('row', r);
                    const dCol = lineDist('col', c);
                    const useRow = dRow <= dCol;
                    mismatches.push({
                        r,
                        c,
                        v,
                        axis: useRow ? 'row' : 'col',
                        index: useRow ? r : c,
                        dist: Math.min(dRow, dCol),
                    });
                }
            }
        }
        if (mismatches.length > 0) {
            mismatches.sort((a, b) => a.dist - b.dist);
            const m = mismatches[0];
            const hintObj = {
                isError: true,
                isCrossConflict: true,
                isTrial: false,
                isLookahead: false,
                clueText: '',
                targetLine: { axis: m.axis, index: m.index },
                cells: [{ r: m.r, c: m.c, val: -1, action: 'clear', prevVal: m.v }],
                level1Title: `Check \u00b7 ${axisName(m.axis, m.index)}`,
                title: `Conflict \u00b7 ${axisName(m.axis, m.index)}`,
                level1Msg: `Double-check ${axisName(m.axis, m.index)} \u2014 one mark clashes with the rest of the board.`,
                level2Msg: `${axisName(m.axis, m.index)} still matches its own clue, but ${coordStr(m.r, m.c)} conflicts with intersecting lines in our solution.`,
                level2Detail: `Clear or undo ${coordStr(m.r, m.c)} (unless you are following an alternate valid solution).`,
                level3Msg: '',
                level3Detail: '',
            };
            refreshNonogramHintCopy(hintObj, false);
            return hintObj;
        }
    }

    // 2) Priority 1: Pure line deductions sorted by simplest technique tier -> closest to last move -> most cells deduced
    const candidates = [];
    for (const [axis, count, parsedList] of [
        ['row', ng.rows, check.parsedRows],
        ['col', ng.cols, check.parsedCols],
    ]) {
        for (let idx = 0; idx < count; idx++) {
            const line = getLineArr(axis, idx);
            const clues = parsedList[idx];
            const L = line.length;
            const dp = solveNonogramLineDP(line, clues);
            if (!dp.possible || dp.forced.length === 0) continue;

            const cluesSum = clues.reduce((a, b) => a + b, 0);
            const clueStr = clues.length ? clues.join(' ') : '0';
            const forcedOnes = dp.forced.filter(f => f.val === 1);
            const forcedZeros = dp.forced.filter(f => f.val === 0);
            const minSpan = clues.length > 0 ? cluesSum + clues.length - 1 : 0;
            const runsNow = getNonogramRuns(line);
            const runsComplete = runsNow.length === clues.length && runsNow.every((x, i) => x === clues[i]);
            const totalNew = dp.forced.length;

            let tier = 4;
            let techTitle = 'Line Deduction';
            let level1Msg = `Take a closer look at ${axisName(axis, idx)} (clues: ${clueStr}) \u2014 your marks narrow down ${totalNew} cell${totalNew === 1 ? '' : 's'}.`;
            let level2Msg = `Combining clues [${clueStr}] with your existing \u25a0 and \u00d7 marks leaves only one option for ${totalNew} cell${totalNew === 1 ? '' : 's'} on ${axisName(axis, idx)}.`;
            let level2Detail = `Clues [${clueStr}] on ${L} cells \u2192 ${totalNew} forced cell(s)`;

            if (clues.length === 0) {
                tier = 1;
                techTitle = 'Empty Line';
                level1Msg = `Check ${axisName(axis, idx)} \u2014 its clue is 0, so the entire line is easy to close.`;
                level2Msg = `${axisName(axis, idx)} has no filled blocks at all (clue 0), so every remaining blank cell must be \u00d7.`;
                level2Detail = `Empty line \u2192 cross out all ${forcedZeros.length} remaining cell(s)`;
            } else if (forcedOnes.length === 0 && runsComplete) {
                tier = ng.autoCross ? 1 : 4;
                techTitle = 'Line Complete';
                level1Msg = `Check ${axisName(axis, idx)} \u2014 all its dark blocks are already complete.`;
                level2Msg = `Every clue in [${clueStr}] is already placed on ${axisName(axis, idx)}, so all remaining blank squares must be \u00d7.`;
                level2Detail = `All blocks placed \u2192 close ${forcedZeros.length} remaining blank cell(s) with \u00d7`;
            } else if (minSpan === L) {
                tier = 2;
                techTitle = 'Full Line Fit';
                level1Msg = `Look at ${axisName(axis, idx)} (clues: ${clueStr}) \u2014 it fills the whole line with zero wiggle room.`;
                level2Msg = `With 1-cell \u00d7 gaps between blocks, [${clueStr}] spans all ${L} cells (${cluesSum} filled + ${clues.length - 1} gaps), locking all remaining cells.`;
                level2Detail = `Exact span: ${cluesSum} + ${clues.length - 1} gap(s) = ${L} cells`;
            } else {
                const blankOverlap = _computeBlankLineOverlapPositions(L, clues);
                const constrainedOverlap = _computeConstrainedOverlapPositions(L, clues, dp.valid);
                const hitsBlankOverlap = forcedOnes.some(f => blankOverlap.has(f.pos));
                const hitsConstrainedOverlap = !hitsBlankOverlap && forcedOnes.some(f => constrainedOverlap.has(f.pos));

                let firstOpen = 0;
                while (firstOpen < L && line[firstOpen] === 0) firstOpen++;
                let lastOpen = L - 1;
                while (lastOpen >= 0 && line[lastOpen] === 0) lastOpen--;
                const leftAnchored = firstOpen < L && line[firstOpen] === 1 &&
                    dp.forced.some(f => f.pos >= firstOpen && f.pos <= Math.min(L - 1, firstOpen + (clues[0] || 0)));
                const rightAnchored = lastOpen >= 0 && line[lastOpen] === 1 &&
                    dp.forced.some(f => f.pos <= lastOpen && f.pos >= Math.max(0, lastOpen - (clues[clues.length - 1] || 0)));

                if (hitsBlankOverlap) {
                    tier = 3;
                    const maxClue = Math.max(...clues);
                    techTitle = 'Overlap';
                    level1Msg = `Focus on ${axisName(axis, idx)} (clues: ${clueStr}) \u2014 a large clue forces guaranteed \u25a0 cells.`;
                    if (clues.length === 1) {
                        const baseOverlap = 2 * maxClue - L;
                        const extraMarkNote = (totalNew > baseOverlap)
                            ? ` Combined with your existing marks, ${totalNew} total cell(s) are now forced.`
                            : '';
                        level2Msg = `Clue ${maxClue} on a ${L}-cell line can only shift by ${L - maxClue} space(s), forcing at least ${baseOverlap} central \u25a0 cell(s).${extraMarkNote}`;
                        level2Detail = `Overlap = ${maxClue} \u2212 (${L} \u2212 ${maxClue}) = ${baseOverlap} core \u25a0 (${totalNew} forced total)`;
                    } else {
                        level2Msg = `Shifting [${clueStr}] as far left and as far right as possible forces overlapping \u25a0 blocks in ${axisName(axis, idx)}.`;
                        level2Detail = `Slack = ${L} \u2212 ${minSpan} = ${L - minSpan} cell(s) across ${clues.length} clues \u2192 ${totalNew} forced`;
                    }
                } else if (hitsConstrainedOverlap) {
                    tier = 3;
                    techTitle = 'Bounded Overlap';
                    level1Msg = `Focus on ${axisName(axis, idx)} (clues: ${clueStr}) \u2014 your marks squeeze a clue into guaranteed \u25a0 overlap.`;
                    level2Msg = `Existing \u25a0 and \u00d7 marks restrict where [${clueStr}] can sit, so its leftmost and rightmost valid placements overlap on ${axisName(axis, idx)}.`;
                    level2Detail = `Bounded span \u2192 ${forcedOnes.length} forced \u25a0${forcedZeros.length > 0 ? ` and ${forcedZeros.length} \u00d7` : ''}`;
                } else if (leftAnchored || rightAnchored) {
                    tier = 3;
                    techTitle = 'Edge Anchor';
                    level1Msg = `Look near the open edge of ${axisName(axis, idx)} (clues: ${clueStr}) \u2014 an anchored \u25a0 pins down an end clue.`;
                    level2Msg = `A \u25a0 at the ${leftAnchored && rightAnchored ? 'edges' : (leftAnchored ? 'start' : 'end')} of the open span anchors the end clue of [${clueStr}], extending it inward and capping it with \u00d7.`;
                    level2Detail = `Anchored clues: start=${clues[0]}, end=${clues[clues.length - 1]}`;
                } else if (forcedOnes.length === 0) {
                    tier = 3;
                    techTitle = 'Reach Elimination';
                    level1Msg = `Check ${axisName(axis, idx)} (clues: ${clueStr}) \u2014 some blank spots can be crossed out (\u00d7).`;
                    level2Msg = `No block from [${clueStr}] can reach or fit into certain segments of ${axisName(axis, idx)}, so those squares must be \u00d7.`;
                    level2Detail = `Unreachable or too-narrow gaps \u2192 mark ${forcedZeros.length} \u00d7`;
                }
            }

            const cells = makeCells(axis, idx, dp.forced);
            const hintObj = {
                tier,
                dist: lineDist(axis, idx),
                countScore: cells.length,
                isError: false,
                isTrial: false,
                isLookahead: false,
                clueText: clueStr,
                targetLine: { axis, index: idx },
                cells,
                level1Title: `Spotlight \u00b7 ${axisName(axis, idx)}`,
                title: `${techTitle} \u00b7 ${axisName(axis, idx)}`,
                level1Msg,
                level2Msg,
                level2Detail,
                level3Msg: '',
                level3Detail: '',
            };
            refreshNonogramHintCopy(hintObj, false);
            candidates.push(hintObj);
        }
    }

    if (candidates.length > 0) {
        candidates.sort((a, b) => a.tier - b.tier || a.dist - b.dist || b.countScore - a.countScore);
        return candidates[0];
    }

    // 3) Priority 1.5: 1-Step Lookahead (FP1 / Edge Logic) when single-line DP is stuck
    const rowBlanks = Array.from({ length: ng.rows }, (_, r) => ng.playerGrid[r].filter(v => v === -1).length);
    const colBlanks = Array.from({ length: ng.cols }, (_, c) => ng.playerGrid.reduce((acc, row) => acc + (row[c] === -1 ? 1 : 0), 0));
    const blankCells = [];
    for (let r = 0; r < ng.rows; r++) {
        for (let c = 0; c < ng.cols; c++) {
            if (ng.playerGrid[r][c] === -1) {
                const isEdge = (r === 0 || r === ng.rows - 1 || c === 0 || c === ng.cols - 1) ? 0 : 1;
                const tightness = rowBlanks[r] + colBlanks[c];
                const d = lastCell ? (Math.abs(r - lastCell.r) + Math.abs(c - lastCell.c)) : 0;
                blankCells.push({ r, c, isEdge, tightness, d });
            }
        }
    }

    if (blankCells.length > 0) {
        const probeOrder = blankCells.slice().sort((a, b) => a.isEdge - b.isEdge || a.tightness - b.tightness || a.d - b.d);
        const startTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const nowMs = () => ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());
        const MAX_PROBE_CELLS = Math.min(40, probeOrder.length);
        const canScanAll = ng.rows <= NONOGRAM_FAST_MAX_SIDE && ng.cols <= NONOGRAM_FAST_MAX_SIDE;
        let bestLookahead = canScanAll
            ? _findShortestNonogramLookahead(ng.playerGrid, ng.rows, ng.cols, check.parsedRows, check.parsedCols, probeOrder)
            : null;

        // Larger grids: only the likeliest cells, within a short time
        for (let i = 0; i < MAX_PROBE_CELLS && !canScanAll; i++) {
            if (nowMs() - startTime > 15) break;
            const cell = probeOrder[i];
            const p1 = _probeNonogramAssumption(ng.playerGrid, ng.rows, ng.cols, check.parsedRows, check.parsedCols, cell.r, cell.c, 1, 14);
            const p0 = _probeNonogramAssumption(ng.playerGrid, ng.rows, ng.cols, check.parsedRows, check.parsedCols, cell.r, cell.c, 0, 14);

            let deduced = null;
            if (p1.contradiction && !p0.contradiction) {
                deduced = { ...cell, assumedVal: 1, val: 0, contraAxis: p1.contraAxis, contraIndex: p1.contraIndex, steps: p1.steps };
            } else if (p0.contradiction && !p1.contradiction) {
                deduced = { ...cell, assumedVal: 0, val: 1, contraAxis: p0.contraAxis, contraIndex: p0.contraIndex, steps: p0.steps };
            }
            if (deduced) {
                if (!bestLookahead
                    || deduced.steps < bestLookahead.steps
                    || (deduced.steps === bestLookahead.steps && (deduced.isEdge < bestLookahead.isEdge || (deduced.isEdge === bestLookahead.isEdge && deduced.d < bestLookahead.d)))) {
                    bestLookahead = deduced;
                    if (deduced.steps <= 2 && deduced.isEdge === 0) break;
                }
            }
        }

        if (bestLookahead) {
            const assumedSym = bestLookahead.assumedVal === 1 ? '\u25a0' : '\u00d7';
            const deducedSym = bestLookahead.val === 1 ? '\u25a0' : '\u00d7';
            const contraName = axisName(bestLookahead.contraAxis, bestLookahead.contraIndex);
            const isEdgeLogic = bestLookahead.steps <= 2 && bestLookahead.isEdge === 0;
            const targetAxis = bestLookahead.contraAxis || 'row';
            const targetIdx = bestLookahead.contraAxis ? bestLookahead.contraIndex : bestLookahead.r;
            const hintObj = {
                isError: false,
                isTrial: false,
                isLookahead: true,
                clueText: '',
                targetLine: { axis: targetAxis, index: targetIdx },
                cells: [{ r: bestLookahead.r, c: bestLookahead.c, val: bestLookahead.val, action: 'set' }],
                level1Title: `Lookahead \u00b7 ${axisName('row', bestLookahead.r)}`,
                title: `${isEdgeLogic ? 'Lookahead (Edge Logic)' : 'Lookahead (Contradiction)'} \u00b7 ${coordStr(bestLookahead.r, bestLookahead.c)}`,
                level1Msg: `Single-line logic is stuck \u2014 test ${coordStr(bestLookahead.r, bestLookahead.c)} and watch how ${contraName} reacts.`,
                level2Msg: `Assuming ${coordStr(bestLookahead.r, bestLookahead.c)} = ${assumedSym} forces ${contraName} into a contradiction (${bestLookahead.steps} step${bestLookahead.steps === 1 ? '' : 's'}), so ${coordStr(bestLookahead.r, bestLookahead.c)} must be ${deducedSym}.`,
                level2Detail: `${bestLookahead.steps}-step contradiction in ${contraName} \u2192 ${coordStr(bestLookahead.r, bestLookahead.c)} = ${deducedSym}`,
                level3Msg: '',
                level3Detail: '',
            };
            refreshNonogramHintCopy(hintObj, false);
            return hintObj;
        }
    }

    // 4) Priority 2: Smart Max-Unlock Trial / Bifurcation Fallback (only when FP1 also finds nothing)
    if (ng.solutionGrid && blankCells.length > 0) {
        const rankedPool = blankCells.slice().sort((a, b) => a.tightness - b.tightness || a.d - b.d).slice(0, 30);
        for (const item of rankedPool) {
            const solVal = ng.solutionGrid[item.r][item.c];
            item.val = solVal;
            const rowLine = getLineArr('row', item.r);
            rowLine[item.c] = solVal;
            const colLine = getLineArr('col', item.c);
            colLine[item.r] = solVal;
            const rDp = solveNonogramLineDP(rowLine, check.parsedRows[item.r]);
            const cDp = solveNonogramLineDP(colLine, check.parsedCols[item.c]);
            item.unlocks = (rDp.possible ? rDp.forced.length : 0) + (cDp.possible ? cDp.forced.length : 0);
        }
        rankedPool.sort((a, b) => b.unlocks - a.unlocks || b.val - a.val || a.d - b.d);
        const pick = rankedPool[0];
        const hintObj = {
            isError: false,
            isTrial: true,
            isLookahead: false,
            clueText: '',
            targetLine: { axis: 'row', index: pick.r },
            cells: [{ r: pick.r, c: pick.c, val: pick.val, action: 'set' }],
            level1Title: `Trial Needed \u00b7 ${axisName('row', pick.r)}`,
            title: 'Trial Needed (Beyond Line Logic)',
            level1Msg: `Single-line logic is stuck \u2014 look near ${axisName('row', pick.r)} (requires deeper lookahead).`,
            level2Msg: `No individual row or column yields any forced cell by pure line logic or short lookahead. Breaking this step requires bifurcation (trial & error across lines).`,
            level2Detail: `Not pure line logic: Step 3 reveals 1 high-impact cell${pick.unlocks > 0 ? ` (unlocks ${pick.unlocks} follow-up cell(s))` : ''}.`,
            level3Msg: '',
            level3Detail: '',
        };
        refreshNonogramHintCopy(hintObj, false);
        return hintObj;
    }
    return null;
}

function applyNonogramHint(hintObj) {
    const ng = state.nonogram;
    if (!ng.isPlayMode || ng.isSolved || !hintObj || !Array.isArray(hintObj.cells) || hintObj.cells.length === 0) return;

    pushNonogramPlayUndo();
    const touchedRows = new Set();
    const touchedCols = new Set();
    let hasZeroSet = false;
    let hasNonClear = false;
    for (const item of hintObj.cells) {
        const val = item.action === 'clear' ? -1 : item.val;
        ng.playerGrid[item.r][item.c] = val;
        ng.selectedPlayCell = { r: item.r, c: item.c };
        ng.lastPlayCell = { r: item.r, c: item.c };
        if (val !== -1) {
            hasNonClear = true;
            touchedRows.add(item.r);
            touchedCols.add(item.c);
            if (val === 0) hasZeroSet = true;
        }
    }
    ng.hintState = null;
    if (hasNonClear && ng.autoCross) {
        applyNonogramAutoCrossOnLines(touchedRows, touchedCols, hasZeroSet);
    }

    const hintTitle = formatHintTitle(hintObj.title);
    const nCells = hintObj.cells.length;
    const hintDetail = hintObj.isError
        ? `Cleared ${nCells} conflicting ${nCells === 1 ? 'cell' : 'cells'}.`
        : `Applied ${nCells} ${nCells === 1 ? 'cell' : 'cells'}.`;

    if (!_finishNonogramStrokeCheck()) {
        showBanner('info', hintDetail, { title: hintTitle, detail: hintDetail });
    }
}

async function handleNonogramHintClick() {
    const ng = state.nonogram;
    if (state.isLoading || ng.isSolved || !ng.isPlayMode) return;
    const check = validateNonogramState(false);
    if (!check.isValid) {
        showBanner('error', 'Please fix invalid clues before requesting a hint.');
        return;
    }
    if (isNonogramSolvedByPlayer()) {
        _finishNonogramStrokeCheck();
        return;
    }

    if (!ng.solutionGrid) {
        setLoading(true, 'Validating puzzle for hint...');
        try {
            const res = await fetch(apiUrl('/api/nonogram/solve-manual'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    rows: ng.rows,
                    cols: ng.cols,
                    row_clues: check.parsedRows,
                    col_clues: check.parsedCols,
                }),
            });
            const data = await parseJsonSafe(res);
            if (res.ok && data.success && data.solution_grid) {
                ng.solutionGrid = data.solution_grid;
            }
        } catch (err) {
            // Proceed with pure line logic even if server lookup fails
        } finally {
            setLoading(false);
        }
    }

    const curHash = computeNonogramBoardHash();
    if (ng.hintState && ng.hintState.boardHash === curHash) {
        if (ng.hintState.level < 3) {
            ng.hintState.level += 1;
            renderNonogramPlayGrid();
            validateNonogramState(false);
            updateControlsUI();
            requestAnimationFrame(() => scrollHintIntoView(nonogramHintPanelEl));
            return;
        }
        applyNonogramHint(ng.hintState.hint);
        return;
    }

    const hint = computeBestNonogramHint();
    if (!hint) {
        showBanner('info', 'No further hints available on the board.');
        return;
    }

    ng.hintState = {
        boardHash: curHash,
        targetLine: hint.targetLine,
        level: 1,
        hint,
    };
    ng.playHintsUsed = (ng.playHintsUsed || 0) + 1;
    saveDraftToStorage();
    renderNonogramPlayGrid();
    validateNonogramState(false);
    updateControlsUI();
    requestAnimationFrame(() => scrollHintIntoView(nonogramHintPanelEl));
}

function toggleNonogramSolutionVisibility() {
    const ng = state.nonogram;
    if (!ng.isSolved) return;
    clearNonogramRevealAnimation();
    ng.hideSolution = !ng.hideSolution;
    saveDraftToStorage();
    renderNonogramPlayGrid();
    updateControlsUI();
}

function renderNonogramCanvas({ blank = false, solution = false, scale = 1 } = {}) {
    const ng = state.nonogram;
    const isPrint = blank || solution;
    const cell = Math.max(16, Math.min(34, Math.floor(680 / Math.max(ng.rows, ng.cols))));
    const fontSpec = `bold ${Math.max(10, Math.floor(cell * 0.48))}px Inter, sans-serif`;
    const lineH = Math.max(12, Math.floor(cell * 0.54));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = fontSpec;

    // Wide gaps: with one normal space "1 1 11" reads like "1111"
    const rowLabel = (r) => ((ng.rowTexts[r] || '').trim() || '0').split(/\s+/).join('\u2002\u200a');

    let maxRowW = 0;
    for (let r = 0; r < ng.rows; r++) {
        const txt = rowLabel(r);
        const mw = ctx.measureText(txt).width;
        if (mw > maxRowW) maxRowW = mw;
    }
    let maxColCount = 1;
    for (let c = 0; c < ng.cols; c++) {
        const nums = parseNonogramLineText(ng.colTexts[c]).clues;
        const cnt = nums.length ? nums.length : 1;
        if (cnt > maxColCount) maxColCount = cnt;
    }

    const padL = Math.max(130, Math.ceil(maxRowW) + 16);
    const padT = Math.max(120, maxColCount * lineH + 14);
    const padR = 20;
    const padB = 20;
    const w = padL + ng.cols * cell + padR;
    const h = padT + ng.rows * cell + padB;

    canvas.width = w * scale;
    canvas.height = h * scale;
    ctx.scale(scale, scale);

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = '#334155';
    ctx.font = fontSpec;

    // Row clues
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let r = 0; r < ng.rows; r++) {
        const txt = rowLabel(r);
        ctx.fillText(txt, padL - 8, padT + r * cell + cell * 0.5);
    }

    // Col clues (stacked bottom-up)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (let c = 0; c < ng.cols; c++) {
        const nums = parseNonogramLineText(ng.colTexts[c]).clues;
        const drawList = nums.length ? nums : [0];
        for (let idx = 0; idx < drawList.length; idx++) {
            const y = padT - 6 - (drawList.length - 1 - idx) * lineH;
            ctx.fillText(String(drawList[idx]), padL + c * cell + cell * 0.5, y);
        }
    }

    // Play cells
    if (!blank) {
        const isPlay = Boolean(ng.isPlayMode && !ng.isSolved);
        for (let r = 0; r < ng.rows; r++) {
            for (let c = 0; c < ng.cols; c++) {
                let val = null;
                if (solution) {
                    val = ng.solutionGrid && ng.solutionGrid[r] ? ng.solutionGrid[r][c] : null;
                } else {
                    const key = `${r},${c}`;
                    if (ng.isSolved && !ng.hideSolution) {
                        val = ng.solutionGrid && ng.solutionGrid[r] ? ng.solutionGrid[r][c] : null;
                    } else if (isPlay && Array.isArray(ng.playerGrid) && ng.playerGrid[r]) {
                        val = ng.playerGrid[r][c];
                    } else if (ng.revealedCells.has(key) && ng.solutionGrid && ng.solutionGrid[r]) {
                        val = ng.solutionGrid[r][c];
                    }
                }
                const x = padL + c * cell;
                const y = padT + r * cell;
                if (val === 1) {
                    ctx.fillStyle = '#1e293b';
                    ctx.fillRect(x, y, cell, cell);
                } else if (!solution && val === 0) {
                    ctx.fillStyle = '#cbd5e1';
                    ctx.beginPath();
                    ctx.arc(x + cell * 0.5, y + cell * 0.5, Math.max(1.5, cell * 0.1), 0, Math.PI * 2);
                    ctx.fill();
                }
            }
        }
    }

    // Grid borders
    const thinGridColor = isPrint ? '#94a3b8' : '#cbd5e1';
    for (let r = 0; r <= ng.rows; r++) {
        ctx.beginPath();
        ctx.lineWidth = (r === 0 || r === ng.rows || r % 5 === 0) ? 2 : 0.8;
        ctx.strokeStyle = (r === 0 || r === ng.rows || r % 5 === 0) ? '#1e293b' : thinGridColor;
        ctx.moveTo(padL, padT + r * cell);
        ctx.lineTo(padL + ng.cols * cell, padT + r * cell);
        ctx.stroke();
    }
    for (let c = 0; c <= ng.cols; c++) {
        ctx.beginPath();
        ctx.lineWidth = (c === 0 || c === ng.cols || c % 5 === 0) ? 2 : 0.8;
        ctx.strokeStyle = (c === 0 || c === ng.cols || c % 5 === 0) ? '#1e293b' : thinGridColor;
        ctx.moveTo(padL + c * cell, padT);
        ctx.lineTo(padL + c * cell, padT + ng.rows * cell);
        ctx.stroke();
    }

    return canvas;
}

function downloadNonogramPNG() {
    const ng = state.nonogram;
    const canvas = renderNonogramCanvas();
    const a = document.createElement('a');
    a.download = `nonogram-${ng.rows}x${ng.cols}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
}

function clearPrintSheet() {
    document.body.classList.remove('is-printing-puzzle');
    if (printSheetEl) {
        printSheetEl.textContent = '';
    }
}

async function printCurrentPuzzle() {
    if (state.isLoading || !printSheetEl) return;
    const isNonogram = state.gameMode === 'nonogram';
    const ng = state.nonogram;

    if (isNonogram) {
        const hasClues = ng.rowTexts.some(t => t.trim() !== '') || ng.colTexts.some(t => t.trim() !== '');
        if (!hasClues) return;
    } else {
        const givenCount = state.givenGrid.reduce((acc, row) => acc + row.filter(v => v > 0).length, 0);
        if (givenCount === 0 && state.cages.length === 0) return;
    }

    const baseTitle = isNonogram
        ? `Nonogram ${ng.rows}\u00d7${ng.cols}`
        : (state.gameMode === 'killer' ? 'Killer Sudoku' : 'Classic Sudoku');
    const pillEl = isNonogram ? nonogramDailyPillEl : sudokuDailyPillEl;
    const pillText = (pillEl && !pillEl.classList.contains('hidden')) ? pillEl.textContent.trim() : '';
    const headingText = pillText ? `${baseTitle} \u00b7 ${pillText}` : baseTitle;

    const blankCanvas = isNonogram
        ? renderNonogramCanvas({ blank: true, scale: 2 })
        : renderSudokuCanvas({ blank: true, scale: 2 });

    const includeSolution = isNonogram
        ? Boolean(ng.isSolved && ng.solutionGrid && !ng.hideSolution)
        : Boolean(state.solutionGrid && ((state.isSolvedView && !state.hideSolvedCells) || (state.isPlayMode && isBoardSolvedByPlayer())));

    const buildPage = (title, dataUrl, altText) => {
        const section = document.createElement('section');
        section.className = 'print-page';
        const h = document.createElement('h1');
        h.className = 'print-heading';
        h.textContent = title;
        const img = document.createElement('img');
        img.src = dataUrl;
        img.alt = altText;
        const footer = document.createElement('p');
        footer.className = 'print-footer';
        footer.textContent = 'puzzlesolver.xyz';
        section.appendChild(h);
        section.appendChild(img);
        section.appendChild(footer);
        return { section, img };
    };

    const pages = [];
    const imgs = [];
    const blankPage = buildPage(headingText, blankCanvas.toDataURL('image/png'), `${headingText} blank puzzle`);
    pages.push(blankPage.section);
    imgs.push(blankPage.img);

    if (includeSolution) {
        const solCanvas = isNonogram
            ? renderNonogramCanvas({ solution: true, scale: 2 })
            : renderSudokuCanvas({ solution: true, scale: 2 });
        const solPage = buildPage('Solution', solCanvas.toDataURL('image/png'), `${baseTitle} solution`);
        pages.push(solPage.section);
        imgs.push(solPage.img);
    }

    printSheetEl.replaceChildren(...pages);
    document.body.classList.add('is-printing-puzzle');

    await Promise.all(imgs.map(img => (typeof img.decode === 'function' ? img.decode().catch(() => {}) : Promise.resolve())));
    window.print();
}

async function copyNonogramText() {
    const ng = state.nonogram;
    const isPlay = Boolean(ng.isPlayMode && !ng.isSolved);
    const lines = [];
    for (let r = 0; r < ng.rows; r++) {
        let rowStr = '';
        for (let c = 0; c < ng.cols; c++) {
            const key = `${r},${c}`;
            let val = null;
            if (ng.isSolved && !ng.hideSolution) {
                val = ng.solutionGrid && ng.solutionGrid[r] ? ng.solutionGrid[r][c] : null;
            } else if (isPlay && Array.isArray(ng.playerGrid) && ng.playerGrid[r]) {
                val = ng.playerGrid[r][c];
            } else if (ng.revealedCells.has(key) && ng.solutionGrid && ng.solutionGrid[r]) {
                val = ng.solutionGrid[r][c];
            }
            rowStr += val === 1 ? '\u2588' : (val === 0 ? '\u00d7' : '\u00b7');
        }
        lines.push(rowStr);
    }
    try {
        await navigator.clipboard.writeText(lines.join('\n'));
        showBanner('success', 'Copied Nonogram result to clipboard!');
    } catch (e) {
        showBanner('warning', 'Clipboard copy was blocked by the browser.');
    }
}

async function handleNonogramImageFile(file, options = {}) {
    const autoSwitchedFrom = (options && options.autoSwitchedFrom) || null;
    const switchedPrefix = (autoSwitchedFrom && AUTO_SWITCH_LABELS.nonogram)
        ? `We switched to ${AUTO_SWITCH_LABELS.nonogram.name} for you. `
        : '';
    const loadingMsg = (autoSwitchedFrom && AUTO_SWITCH_LABELS.nonogram)
        ? `This looks like ${AUTO_SWITCH_LABELS.nonogram.a}. Switching\u2026`
        : 'Reading your puzzle\u2026';

    hideBanner();
    hideUploadError();
    setLoading(true, loadingMsg);

    try {
        const base64 = await prepareImageDataUrl(file);
        if (base64.length > 14 * 1024 * 1024) {
            showUploadError('Compressed image still exceeds upload limit. Please crop the puzzle closer and try again.');
            return null;
        }

        const res = await fetch(apiUrl('/api/nonogram/solve-image'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image_base64: base64, extract_only: true }),
        });
        const data = await parseJsonSafe(res);

        if (!res.ok || !data.success) {
            if (canAutoSwitchMode(data.suggested_mode, 'nonogram', autoSwitchedFrom)) {
                return data.suggested_mode;
            }
            showUploadError(data.error || 'Could not detect a Nonogram puzzle in this image.', data.suggested_mode || null);
            return null;
        }

        const ng = state.nonogram;
        _isRestoredHomeDraft = false;
        _completedInThisVisit.nonogram = false;
        _solvedInThisVisit.nonogram = false;
        closeAllPlayMore();
        pushNonogramUndo();
        ng.rows = data.rows;
        ng.cols = data.cols;
        ng.rowTexts = (data.row_clues || []).map(arr => arr.join(' '));
        ng.colTexts = (data.col_clues || []).map(arr => arr.join('\n'));
        ng.uncertainRows = new Set(data.uncertain_rows || []);
        ng.uncertainCols = new Set(data.uncertain_cols || []);
        ng.serverInvalidRows = new Set(data.invalid_rows || []);
        ng.serverInvalidCols = new Set(data.invalid_cols || []);
        ng.revealedCells.clear();
        ng.isPlayMode = false;
        ng.playerGrid = [];
        ng.playUndoStack = [];
        ng.hintState = null;
        ng.selectedPlayCell = null;
        ng.lastPlayCell = null;
        ng.hideSolution = false;
        ng.dailyKey = null;
        ng.playElapsedMs = 0;
        ng.playHintsUsed = 0;
        ng.lastWinNewBest = false;

        if (data.auto_solved && data.solution_grid) {
            ng.solutionGrid = data.solution_grid;
            ng.isSolved = true;
            _solvedInThisVisit.nonogram = true;
            ng.solveMs = data.solve_ms;
            ng.steps = data.steps;
            ng.statusText = 'Solved';
            ng.statusKind = 'success';
            ng.resultMessage = `Solved ${ng.rows}\u00d7${ng.cols} puzzle.`;
            hideBanner();
        } else {
            ng.solutionGrid = null;
            ng.isSolved = false;
            ng.solveMs = data.solve_ms ? data.solve_ms : null;
            ng.steps = data.steps ? data.steps : null;
            const uncertainCount = ng.uncertainRows.size + ng.uncertainCols.size;
            const hasIssues = Boolean(
                data.warning ||
                uncertainCount > 0 ||
                ng.serverInvalidRows.size ||
                ng.serverInvalidCols.size
            );
            const cleanTitle = `${ng.rows}\u00d7${ng.cols} clues found`;
            if (hasIssues) {
                ng.statusText = uncertainCount > 0 ? 'Needs Review' : 'Check Clues';
                ng.statusKind = (ng.serverInvalidRows.size || ng.serverInvalidCols.size) ? 'error' : 'warning';
                if (data.warning) {
                    const detail = `${switchedPrefix}${data.warning}`;
                    ng.resultMessage = data.warning;
                    showBanner('warning', detail, {
                        title: 'Check the highlighted parts',
                        detail,
                        showActions: true,
                    });
                } else if (uncertainCount > 0) {
                    const baseDetail = `${uncertainCount} ${uncertainCount === 1 ? 'cell is' : 'cells are'} highlighted in yellow. Check ${uncertainCount === 1 ? 'it' : 'them'} first.`;
                    const detail = `${switchedPrefix}${baseDetail}`;
                    ng.resultMessage = baseDetail;
                    showBanner('warning', detail, {
                        title: cleanTitle,
                        detail,
                        showActions: true,
                    });
                } else {
                    const baseDetail = 'Check the highlighted clues, then solve it or play it yourself.';
                    const detail = `${switchedPrefix}${baseDetail}`;
                    ng.resultMessage = baseDetail;
                    showBanner('warning', detail, {
                        title: 'Check the highlighted parts',
                        detail,
                        showActions: true,
                    });
                }
            } else {
                ng.statusText = 'Clues Ready';
                ng.statusKind = 'neutral';
                const detail = `${switchedPrefix}Compare the board with your picture, then solve it or play it yourself.`;
                ng.resultMessage = `Extracted ${ng.rows}\u00d7${ng.cols} clues. Click Play Puzzle to solve yourself with Hints, or click Solve Puzzle.`;
                showBanner('info', detail, {
                    title: cleanTitle,
                    detail,
                    showActions: true,
                });
            }
        }
        saveDraftToStorage();
        renderNonogramAll();
        if (data.auto_solved && data.solution_grid) {
            triggerNonogramRevealAnimation();
        }
        return null;
    } catch (err) {
        showUploadError((err && err.message && err.message.includes('HEIC')) ? err.message : 'Unable to process the Nonogram image right now. Please try again.');
        return null;
    } finally {
        uploadInputEl.value = '';
        cameraInputEl.value = '';
        setLoading(false);
    }
}

async function solveNonogramManual() {
    if (state.isLoading) return;
    const ng = state.nonogram;
    if (ng.isPlayMode && !ng.isSolved) {
        const hasEntries = Array.isArray(ng.playerGrid) && ng.playerGrid.some(row => row.some(v => v !== -1));
        if (hasEntries && !window.confirm('Show the full solution? This ends your game.')) return;
    }
    const check = validateNonogramState(false);

    if (!check.isValid) {
        const msg = check.invalidRows.size > 0 || check.invalidCols.size > 0
            ? 'Cannot solve: one or more clue inputs exceed their row/column length (highlighted in red).'
            : `Cannot solve: row clue total (${check.rowTotal}) does not match column clue total (${check.colTotal}).`;
        ng.statusText = 'Validation Error';
        ng.statusKind = 'error';
        ng.resultMessage = msg;
        renderNonogramResultPanel();
        showBanner('error', msg);
        return;
    }

    hideBanner();
    hideUploadError();
    setLoading(true, 'Solving Nonogram puzzle...');

    try {
        let solutionGrid = ng.solutionGrid;
        let solveMs = ng.solveMs;
        let steps = ng.steps;
        let serverInvalidRows = [];
        let serverInvalidCols = [];

        if (!solutionGrid) {
            const res = await fetch(apiUrl('/api/nonogram/solve-manual'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    rows: ng.rows,
                    cols: ng.cols,
                    row_clues: check.parsedRows,
                    col_clues: check.parsedCols,
                }),
            });
            const data = await parseJsonSafe(res);

            if (!res.ok || !data.success || !data.solution_grid) {
                serverInvalidRows = data.invalid_rows || [];
                serverInvalidCols = data.invalid_cols || [];
                ng.serverInvalidRows = new Set(serverInvalidRows);
                ng.serverInvalidCols = new Set(serverInvalidCols);
                ng.solutionGrid = null;
                ng.isSolved = false;
                ng.solveMs = data.solve_ms ?? null;
                ng.steps = data.steps ?? null;
                ng.statusText = 'No Solution';
                ng.statusKind = 'error';
                ng.resultMessage = data.error || 'No valid solution exists for the current clues.';
                validateNonogramState(false);
                renderNonogramResultPanel();
                updateControlsUI();
                showBanner('error', ng.resultMessage);
                return;
            }
            solutionGrid = data.solution_grid;
            solveMs = data.solve_ms;
            steps = data.steps;
        }

        ng.uncertainRows.clear();
        ng.uncertainCols.clear();
        ng.serverInvalidRows.clear();
        ng.serverInvalidCols.clear();
        ng.revealedCells.clear();
        ng.isPlayMode = false;
        _isRestoredHomeDraft = false;
        _completedInThisVisit.nonogram = false;
        _solvedInThisVisit.nonogram = true;
        closeAllPlayMore();
        ng.hintState = null;
        ng.solutionGrid = solutionGrid;
        ng.isSolved = true;
        ng.hideSolution = false;
        ng.playElapsedMs = 0;
        ng.playHintsUsed = 0;
        ng.lastWinNewBest = false;
        ng.solveMs = solveMs ?? 0;
        ng.steps = steps ?? 0;
        ng.statusText = 'Solved';
        ng.statusKind = 'success';
        ng.resultMessage = `Solved ${ng.rows}\u00d7${ng.cols} puzzle.`;

        saveDraftToStorage();
        buildNonogramBoardDOM();
        renderNonogramPlayGrid();
        validateNonogramState(false);
        renderNonogramResultPanel();
        updateControlsUI();
        triggerNonogramRevealAnimation();
        hideBanner();
    } catch (err) {
        showBanner('error', 'Unable to solve the Nonogram puzzle right now. Please try again.');
    } finally {
        setLoading(false);
    }
}

const META_API_BASE = ((document.querySelector('meta[name="api-base"]') || {}).content || '').trim().replace(/\/+$/, '');
const API_BASE = META_API_BASE || ((location.hostname === 'puzzlesolver.xyz' || location.hostname === 'www.puzzlesolver.xyz') ? 'https://api.puzzlesolver.xyz' : '');
function apiUrl(path) {
    return API_BASE ? `${API_BASE}${path}` : path;
}

async function parseJsonSafe(res) {
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('application/json')) {
        return await res.json();
    }
    const text = await res.text();
    return { success: false, error: res.status >= 500 ? 'Server error while processing the request.' : (text.slice(0, 140) || `HTTP ${res.status}`) };
}

function isSupportedImageFile(file) {
    if (!file) return false;
    const mime = (file.type || '').toLowerCase();
    if (mime.startsWith('image/')) return true;
    if (!mime) {
        return /\.(jpe?g|png|webp|bmp|gif|heic|heif|avif)$/i.test(file.name || '');
    }
    return false;
}

function isHeicLikeFile(file) {
    if (!file) return false;
    const mime = (file.type || '').toLowerCase();
    return mime.includes('heic') || mime.includes('heif') || /\.(heic|heif)$/i.test(file.name || '');
}

function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

async function prepareImageDataUrl(file, maxDim = 2200) {
    const mime = (file.type || '').toLowerCase();
    const isStandardWebFormat = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/bmp'].includes(mime);
    const objUrl = URL.createObjectURL(file);
    try {
        const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = reject;
            el.src = objUrl;
        });
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        const needsResize = w > 0 && h > 0 && Math.max(w, h) > maxDim;
        const needsConvert = w > 0 && h > 0 && (!isStandardWebFormat || file.size > 9 * 1024 * 1024);
        if (needsResize || needsConvert) {
            const scale = needsResize ? (maxDim / Math.max(w, h)) : 1;
            const nw = Math.max(1, Math.round(w * scale));
            const nh = Math.max(1, Math.round(h * scale));
            const canvas = document.createElement('canvas');
            canvas.width = nw;
            canvas.height = nh;
            const ctx = canvas.getContext('2d');
            if (ctx) {
                ctx.drawImage(img, 0, 0, nw, nh);
                const resizedUrl = canvas.toDataURL('image/jpeg', 0.91);
                if (resizedUrl) {
                    if (!isStandardWebFormat || file.size > 9 * 1024 * 1024) {
                        return resizedUrl;
                    }
                    const rawDataUrl = await readFileAsDataUrl(file);
                    return resizedUrl.length < rawDataUrl.length ? resizedUrl : rawDataUrl;
                }
            }
        }
    } catch (e) {
        if (isHeicLikeFile(file)) {
            throw new Error('HEIC/HEIF photos are not supported by this browser. Please switch your camera format to JPG or upload a screenshot.');
        }
        // Fall back to original DataURL if canvas decode/resize fails
    } finally {
        URL.revokeObjectURL(objUrl);
    }
    return await readFileAsDataUrl(file);
}

async function loadSamplePuzzle() {
    if (state.isLoading || isFetchingSample) return;
    const targetMode = state.gameMode;
    const samplePath = SAMPLE_PUZZLE_PATHS[targetMode];
    if (!samplePath || !isCurrentModeEmptyForSample()) return;

    isFetchingSample = true;
    updateControlsUI();
    let file = null;
    try {
        const res = await fetch(samplePath);
        if (state.gameMode !== targetMode || state.isLoading || !isCurrentModeEmptyForSample()) {
            return;
        }
        if (!res.ok) {
            showUploadError("Couldn't load the sample puzzle. Please try again.");
            return;
        }
        const blob = await res.blob();
        if (state.gameMode !== targetMode || state.isLoading || !isCurrentModeEmptyForSample()) {
            return;
        }
        file = new File([blob], `${targetMode}.png`, { type: 'image/png' });
    } catch (err) {
        if (state.gameMode === targetMode && !state.isLoading && isCurrentModeEmptyForSample()) {
            showUploadError("Couldn't load the sample puzzle. Please try again.");
        }
        return;
    } finally {
        isFetchingSample = false;
        updateControlsUI();
    }

    if (file && state.gameMode === targetMode && !state.isLoading && isCurrentModeEmptyForSample()) {
        await handleImageFile(file);
    }
}

// ======================== API CALLS: IMAGE & MANUAL SOLVING ========================
async function handleImageFile(file, options = {}) {
    if (!file) return;
    if (!isSupportedImageFile(file)) {
        showUploadError('Please select a valid image file (PNG, JPG, or WEBP).');
        return;
    }
    if (file.size > 25 * 1024 * 1024) {
        showUploadError('Image file exceeds the 25 MB limit. Please choose or crop a smaller image.');
        return;
    }
    const autoSwitchedFrom = (options && options.autoSwitchedFrom) || null;
    const modeLabelInfo = AUTO_SWITCH_LABELS[state.gameMode];
    const switchedPrefix = (autoSwitchedFrom && modeLabelInfo)
        ? `We switched to ${modeLabelInfo.name} for you. `
        : '';
    const startMsg = (autoSwitchedFrom && modeLabelInfo)
        ? `This looks like ${modeLabelInfo.a}. Switching\u2026`
        : 'Reading your puzzle\u2026';

    state.lastUploadedFile = file;
    let pendingAutoSwitchMode = null;
    startUploadProgress(startMsg);

    try {
        if (state.gameMode === 'nonogram') {
            pendingAutoSwitchMode = await handleNonogramImageFile(file, options);
        } else {
            if (state.isDrawingMode) {
                stopDrawMode();
            }

            hideBanner();
            hideUploadError();
            setLoading(true, startMsg);

            try {
                const base64 = await prepareImageDataUrl(file);
                if (base64.length > 14 * 1024 * 1024) {
                    showUploadError('Compressed image still exceeds upload limit. Please crop the puzzle closer and try again.');
                    return;
                }

                const res = await fetch(apiUrl('/api/solve-image'), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ image_base64: base64, mode: state.gameMode, extract_only: true }),
                });

                const data = await parseJsonSafe(res);

                if (!res.ok || !data.success) {
                    if (canAutoSwitchMode(data.suggested_mode, state.gameMode, autoSwitchedFrom)) {
                        pendingAutoSwitchMode = data.suggested_mode;
                        return;
                    }
                    if (data.given_grid) {
                        _isRestoredHomeDraft = false;
                        _completedInThisVisit[state.gameMode] = false;
                        _solvedInThisVisit[state.gameMode] = false;
                        pushSudokuUndo();
                        state.givenGrid = data.given_grid;
                        state.cages = Array.isArray(data.cages)
                            ? data.cages.map((c, idx) => ({
                                id: c.id ?? idx + 1,
                                sum: c.sum ?? null,
                                cells: c.cells,
                            }))
                            : [];
                        state.nextCageId = state.cages.reduce((m, c) => Math.max(m, c.id), 0) + 1;
                        state.solutionGrid = null;
                        state.isSolvedView = false;
                        state.hideSolvedCells = false;
                        state.isPlayMode = false;
                        state.playerGrid = createEmptyGrid();
                        state.notesGrid = createEmptyNotesGrid();
                        state.isNoteMode = false;
                        state.wrongCell = null;
                        clearActiveHint();
                        state.playUndoStack = [];
                        state.uncertainCells = new Set((data.uncertain_cells || []).map(([r, c]) => `${r},${c}`));
                        state.dailyKey = null;
                        state.playElapsedMs = 0;
                        state.playHintsUsed = 0;
                        state.lastWinNewBest = false;
                        saveDraftToStorage();
                        renderAll();
                    }
                    showUploadError(data.error || 'Could not extract the puzzle from this image.', data.suggested_mode || null);
                    return;
                }

                _isRestoredHomeDraft = false;
                _completedInThisVisit[state.gameMode] = false;
                _solvedInThisVisit[state.gameMode] = false;
                closeAllPlayMore();
                pushSudokuUndo();
                state.givenGrid = data.given_grid;
                state.cages = Array.isArray(data.cages)
                    ? data.cages.map((c, idx) => ({
                        id: c.id ?? idx + 1,
                        sum: c.sum ?? null,
                        cells: c.cells,
                    }))
                    : [];
                state.nextCageId = state.cages.reduce((m, c) => Math.max(m, c.id), 0) + 1;
                state.selectedCell = null;
                state.selectedCageId = null;
                state.hideSolvedCells = false;
                state.isPlayMode = false;
                state.playerGrid = createEmptyGrid();
                state.notesGrid = createEmptyNotesGrid();
                state.isNoteMode = false;
                state.wrongCell = null;
                clearActiveHint();
                state.playUndoStack = [];
                state.uncertainCells = new Set((data.uncertain_cells || []).map(([r, c]) => `${r},${c}`));
                state.dailyKey = null;
                state.playElapsedMs = 0;
                state.playHintsUsed = 0;
                state.lastWinNewBest = false;

                if (data.extracted_only || !data.solution_grid) {
                    state.solutionGrid = null;
                    state.isSolvedView = false;
                    solveMetaBadgeEl.textContent = '';
                    hideUploadError();
                    const cageCount = state.cages.length;
                    const numGivens = Number(data.num_givens) || 0;
                    const hasTotalSum = data.total_cage_sum !== null && data.total_cage_sum !== undefined && Number.isFinite(Number(data.total_cage_sum));
                    const totalSum = hasTotalSum ? Number(data.total_cage_sum) : NaN;
                    const cageWord = cageCount === 1 ? 'cage' : 'cages';
                    const digitWord = numGivens === 1 ? 'digit' : 'digits';
                    const summaryTitle = state.gameMode === 'classic'
                        ? `${numGivens} ${digitWord} found`
                        : (numGivens > 0
                            ? `${cageCount} ${cageWord} and ${numGivens} ${digitWord} found`
                            : `${cageCount} ${cageWord} found`);
                    if (data.warning) {
                        const detail = `${switchedPrefix}${data.warning}`;
                        showBanner('warning', detail, {
                            title: 'Check the highlighted parts',
                            detail,
                            showActions: true,
                        });
                    } else if (state.gameMode === 'killer' && hasTotalSum && totalSum !== 405) {
                        const k = state.uncertainCells.size;
                        const uncertainSuffix = k > 0
                            ? ` ${k} ${k === 1 ? 'cell is' : 'cells are'} highlighted in yellow. Check ${k === 1 ? 'it' : 'them'} first.`
                            : '';
                        const detail = `${switchedPrefix}The cage sums add up to ${totalSum}, but a full board always makes 405. Check the small corner numbers.${uncertainSuffix}`;
                        showBanner('warning', detail, {
                            title: summaryTitle,
                            detail,
                            showActions: true,
                        });
                    } else if (state.uncertainCells.size > 0) {
                        const k = state.uncertainCells.size;
                        const detail = `${switchedPrefix}${k} ${k === 1 ? 'cell is' : 'cells are'} highlighted in yellow. Check ${k === 1 ? 'it' : 'them'} first.`;
                        showBanner('warning', detail, {
                            title: summaryTitle,
                            detail,
                            showActions: true,
                        });
                    } else {
                        const baseDetail = state.gameMode === 'killer'
                            ? 'All cage sums add up. Compare the board with your picture, then solve it or play it yourself.'
                            : 'Compare the board with your picture, then solve it or play it yourself.';
                        const detail = `${switchedPrefix}${baseDetail}`;
                        showBanner('info', detail, {
                            title: summaryTitle,
                            detail,
                            showActions: true,
                        });
                    }
                } else {
                    state.solutionGrid = data.solution_grid;
                    state.isSolvedView = true;
                    _solvedInThisVisit[state.gameMode] = true;
                    const metaText = 'Full solution shown';
                    solveMetaBadgeEl.textContent = metaText;
                    hideUploadError();
                    hideBanner();
                }
                saveDraftToStorage();
                renderAll();
                if (!data.extracted_only && data.solution_grid) {
                    triggerSudokuRevealAnimation();
                }
            } catch (err) {
                showUploadError((err && err.message && err.message.includes('HEIC')) ? err.message : 'Unable to process the image right now. Please try again.');
            } finally {
                uploadInputEl.value = '';
                cameraInputEl.value = '';
                setLoading(false);
            }
        }
    } finally {
        // The handlers above leave with "return", so the second read has to start here
        if (pendingAutoSwitchMode) {
            const prevMode = state.gameMode;
            switchGameMode(pendingAutoSwitchMode, false);
            await handleImageFile(file, { autoSwitchedFrom: prevMode });
        } else {
            stopUploadProgress();
        }
    }
}

async function solveManualPuzzle() {
    if (state.isLoading || state.isDrawingMode) return;
    if (state.isPlayMode && !state.isSolvedView) {
        const hasEntries = state.playerGrid.some(row => row.some(v => v > 0))
            || state.notesGrid.some(row => row.some(s => s.size > 0));
        if (hasEntries && !window.confirm('Show the full solution? This ends your game.')) return;
    }

    hideBanner();
    hideUploadError();
    setLoading(true, 'Finding solution...');

    try {
        const payload = {
            given_grid: state.givenGrid,
            cages: state.gameMode === 'classic'
                ? []
                : state.cages.map(c => ({
                    id: c.id,
                    sum: c.sum,
                    cells: c.cells,
                })),
        };

        const res = await fetch(apiUrl('/api/solve-manual'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });

        const data = await parseJsonSafe(res);
        if (!res.ok || !data.success) {
            showBanner('error', data.error || 'The current puzzle has no valid solution.');
            return;
        }

        state.solutionGrid = data.solution_grid;
        state.selectedCell = null;
        state.selectedCageId = null;
        state.uncertainCells.clear();
        state.isPlayMode = false;
        _isRestoredHomeDraft = false;
        _completedInThisVisit[state.gameMode] = false;
        _solvedInThisVisit[state.gameMode] = true;
        closeAllPlayMore();
        state.playerGrid = createEmptyGrid();
        state.notesGrid = createEmptyNotesGrid();
        state.isNoteMode = false;
        state.wrongCell = null;
        clearActiveHint();
        state.playUndoStack = [];
        state.isSolvedView = true;
        state.hideSolvedCells = false;
        state.playElapsedMs = 0;
        state.playHintsUsed = 0;
        state.lastWinNewBest = false;

        const metaText = 'Full solution shown';
        solveMetaBadgeEl.textContent = metaText;
        saveDraftToStorage();
        hideBanner();
        renderAll();
        triggerSudokuRevealAnimation();
    } catch (err) {
        showBanner('error', 'Unable to solve the puzzle right now. Please try again.');
    } finally {
        setLoading(false);
    }
}

function syncDrawingSumFromInput() {
    const raw = cageSumInputEl.value.trim();
    if (raw === '') {
        state.drawingSum = null;
    } else {
        const val = Number(raw);
        state.drawingSum = (Number.isInteger(val) && val >= 1 && val <= 45) ? val : null;
    }
    renderCagesSVG();
}

// ======================== GÁN SỰ KIỆN ========================
function bindModeNavLink(el, mode) {
    if (!el) return;
    el.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        switchGameMode(mode);
    });
}
bindModeNavLink(btnModeKillerEl, 'killer');
bindModeNavLink(btnModeClassicEl, 'classic');
bindModeNavLink(btnModeNonogramEl, 'nonogram');
if (btnSudokuGuideEl) {
    btnSudokuGuideEl.addEventListener('click', () => scrollToGameGuide(state.gameMode));
}
if (btnPlayMoreEl) {
    btnPlayMoreEl.addEventListener('click', () => {
        setPlayMoreOpen('sudoku', !_playMoreOpen.sudoku);
    });
}
if (btnNonogramGuideEl) {
    btnNonogramGuideEl.addEventListener('click', () => scrollToGameGuide('nonogram'));
}
if (btnNonogramPlayMoreEl) {
    btnNonogramPlayMoreEl.addEventListener('click', () => {
        setPlayMoreOpen('nonogram', !_playMoreOpen.nonogram);
    });
}
if (btnManualEntryEl) {
    btnManualEntryEl.addEventListener('click', () => {
        if (state.isLoading) return;
        const mode = state.gameMode;
        _manualEntry[mode] = true;
        if (mode === 'nonogram') {
            renderNonogramAll();
        } else {
            renderAll();
        }
        const wsEl = mode === 'nonogram' ? nonogramWorkspaceEl : sudokuWorkspaceEl;
        if (wsEl) {
            const top = wsEl.getBoundingClientRect().top + window.scrollY - getStickyHeaderBottom() - 8;
            window.scrollTo({ top: Math.max(0, top), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        }
    });
}
if (btnShareSudokuEl) {
    btnShareSudokuEl.addEventListener('click', handleSharePuzzleClick);
}
if (btnShareSudokuSolvedEl) {
    btnShareSudokuSolvedEl.addEventListener('click', handleSharePuzzleClick);
}
if (btnShareNonogramEl) {
    btnShareNonogramEl.addEventListener('click', handleSharePuzzleClick);
}
if (btnShareNonogramSolvedEl) {
    btnShareNonogramSolvedEl.addEventListener('click', handleSharePuzzleClick);
}
if (statusShareLinkInputEl) {
    statusShareLinkInputEl.addEventListener('click', () => statusShareLinkInputEl.select());
}
if (puzzleGuidesEl) {
    puzzleGuidesEl.addEventListener('click', (e) => {
        const btn = e.target.closest('.guide-step-btn');
        if (!btn || !puzzleGuidesEl.contains(btn)) return;
        setGuideDemoStep(btn.dataset.demo, btn.dataset.step);
    });
}
btnNonogramResizeEl.addEventListener('click', () => {
    resizeNonogramGrid(nonogramRowsInputEl.value, nonogramColsInputEl.value);
    nonogramRowsInputEl.blur();
    nonogramColsInputEl.blur();
});
btnNonogramSolveEl.addEventListener('click', solveNonogramManual);
btnNonogramPlayEl.addEventListener('click', startNonogramPlayMode);
btnNonogramExitPlayEl.addEventListener('click', exitNonogramPlayToSetup);
btnNonogramResetPlayEl.addEventListener('click', resetNonogramPlayBoard);
btnNonogramResetSideEl.addEventListener('click', resetNonogramPlayBoard);
btnNonogramUndoSideEl.addEventListener('click', undoNonogram);
btnNonoToolFillEl.addEventListener('click', () => setNonogramPlayTool('fill'));
btnNonoToolCrossEl.addEventListener('click', () => setNonogramPlayTool('cross'));
if (btnNonoAutoCrossEl) {
    btnNonoAutoCrossEl.addEventListener('click', (e) => {
        e.currentTarget.blur();
        toggleNonogramAutoCross();
    });
}
btnNonogramNewEl.addEventListener('click', () => {
    _manualEntry.nonogram = false;
    resetNonogramBoard(true);
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
});
btnNonogramNewTopEl.addEventListener('click', () => {
    _manualEntry.nonogram = false;
    resetNonogramBoard(true);
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
});
btnNonogramUndoEl.addEventListener('click', undoNonogram);
btnNonogramClearEl.addEventListener('click', () => {
    _manualEntry.nonogram = true;
    resetNonogramBoard(true);
});
btnNonogramHintEl.addEventListener('click', (e) => {
    e.currentTarget.blur();
    handleNonogramHintClick();
});
if (btnNonoToolbarHintEl) {
    btnNonoToolbarHintEl.addEventListener('click', (e) => {
        e.currentTarget.blur();
        handleNonogramHintClick();
    });
}
if (btnOwnPuzzleNonogramEl) {
    btnOwnPuzzleNonogramEl.addEventListener('click', () => {
        if (state.isLoading) return;
        const ng = state.nonogram;
        const hasActivity = ng.isPlayMode && !ng.isSolved && Array.isArray(ng.playerGrid) && ng.playerGrid.some(row => row.some(v => v !== -1));
        if (hasActivity && !window.confirm('Leave this puzzle? Your moves on it will be cleared.')) return;
        _manualEntry.nonogram = false;
        resetNonogramBoard(true);
        window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    });
}
btnDismissNonogramHintEl.addEventListener('click', () => {
    state.nonogram.hintState = null;
    renderNonogramPlayGrid();
    validateNonogramState(false);
    updateControlsUI();
});
btnNonogramToggleSolutionEl.addEventListener('click', toggleNonogramSolutionVisibility);
btnNonogramDownloadPngEl.addEventListener('click', downloadNonogramPNG);
btnNonogramCopyTextEl.addEventListener('click', copyNonogramText);
if (btnPrintNonogramEl) btnPrintNonogramEl.addEventListener('click', printCurrentPuzzle);
document.querySelectorAll('.nono-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const [rStr, cStr] = btn.dataset.size.split('x');
        resizeNonogramGrid(Number(rStr), Number(cStr));
    });
});
[nonogramRowsInputEl, nonogramColsInputEl].forEach(inp => {
    inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            resizeNonogramGrid(nonogramRowsInputEl.value, nonogramColsInputEl.value);
        }
    });
});
btnCloseBannerEl.addEventListener('click', hideBanner);
if (btnCloseToastEl) {
    btnCloseToastEl.addEventListener('click', hideToast);
}
if (btnBannerSolveEl) {
    btnBannerSolveEl.addEventListener('click', async () => {
        if (state.gameMode === 'nonogram') {
            await solveNonogramManual();
            if (state.gameMode === 'nonogram' && state.nonogram.isSolved) {
                scrollBoardIntoView();
            }
        } else {
            await solveManualPuzzle();
            if (state.gameMode !== 'nonogram' && state.isSolvedView) {
                scrollBoardIntoView();
            }
        }
    });
}
if (btnBannerPlayEl) {
    btnBannerPlayEl.addEventListener('click', async () => {
        if (state.gameMode === 'nonogram') {
            await startNonogramPlayMode();
            if (state.gameMode === 'nonogram' && state.nonogram.isPlayMode && !state.nonogram.isSolved) {
                scrollBoardIntoView();
            }
        } else {
            await startPlayMode();
            if (state.gameMode !== 'nonogram' && state.isPlayMode && !state.isSolvedView) {
                scrollBoardIntoView();
            }
        }
    });
}
if (btnBannerHintEl) {
    btnBannerHintEl.addEventListener('click', async () => {
        if (state.gameMode === 'nonogram') {
            const started = await startNonogramPlayMode({ suppressPlayTip: true });
            if (started && state.gameMode === 'nonogram' && state.nonogram.isPlayMode && !state.nonogram.isSolved) {
                await handleNonogramHintClick();
            }
        } else {
            const started = await startPlayMode({ suppressPlayTip: true });
            if (started && state.gameMode !== 'nonogram' && state.isPlayMode && !state.isSolvedView) {
                handleClassicHintClick();
            }
        }
    });
}
if (btnToggleMistakesEl) {
    btnToggleMistakesEl.addEventListener('click', (e) => {
        e.currentTarget.blur();
        toggleCheckMistakes();
    });
}
if (btnBackToBoardEl) {
    btnBackToBoardEl.addEventListener('click', () => {
        hideBackToBoard();
        scrollBoardIntoView();
    });
}
btnCloseUploadErrorEl.addEventListener('click', hideUploadError);
btnSwitchSuggestedModeEl.addEventListener('click', async () => {
    const targetMode = state.suggestedMode;
    const file = state.lastUploadedFile;
    if (!targetMode || !file || state.isLoading) return;
    switchGameMode(targetMode, false);
    await handleImageFile(file);
});
dropzoneLabelEl.addEventListener('click', (e) => {
    if (e.target.closest('#btn-camera-capture, #btn-upload-image, #btn-try-sample, #hero-daily-link, #hero-maker-link') || state.isLoading) return;
    uploadInputEl.click();
});
dropzoneLabelEl.addEventListener('keydown', (e) => {
    if (e.target.closest('#btn-camera-capture, #btn-try-sample, #hero-daily-link, #hero-maker-link')) return;
    if ((e.key === 'Enter' || e.key === ' ') && !state.isLoading) {
        e.preventDefault();
        uploadInputEl.click();
    }
});
if (heroDailyLinkEl) {
    heroDailyLinkEl.addEventListener('click', (e) => {
        e.stopPropagation();
    });
    heroDailyLinkEl.addEventListener('keydown', (e) => {
        e.stopPropagation();
    });
}
if (heroMakerLinkEl) {
    heroMakerLinkEl.addEventListener('click', (e) => {
        e.stopPropagation();
    });
    heroMakerLinkEl.addEventListener('keydown', (e) => {
        e.stopPropagation();
    });
}
if (btnTrySampleEl) {
    btnTrySampleEl.addEventListener('click', (e) => {
        e.stopPropagation();
        loadSamplePuzzle();
    });
    btnTrySampleEl.addEventListener('keydown', (e) => {
        e.stopPropagation();
    });
}
const btnUploadImageEl = document.getElementById('btn-upload-image');
if (btnUploadImageEl) {
    btnUploadImageEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (state.isLoading) e.preventDefault();
    });
}
btnCameraCaptureEl.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.isLoading) e.preventDefault();
});
btnCameraCaptureEl.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !state.isLoading) {
        e.preventDefault();
        e.stopPropagation();
        cameraInputEl.click();
    }
});
cameraInputEl.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) handleImageFile(file);
});
btnDrawCageEl.addEventListener('click', (e) => { e.currentTarget.blur(); startDrawMode(); });
btnConfirmDrawEl.addEventListener('click', (e) => { e.currentTarget.blur(); confirmDrawMode(); });
btnCancelDrawEl.addEventListener('click', (e) => { e.currentTarget.blur(); cancelDrawMode(); });
btnStopDrawEl.addEventListener('click', (e) => { e.currentTarget.blur(); stopDrawMode(); });
btnAssignSumEl.addEventListener('click', assignCageSum);
btnDeleteCageEl.addEventListener('click', deleteSelectedCage);
btnPlayPuzzleEl.addEventListener('click', startPlayMode);
btnClassicHintEl.addEventListener('click', (e) => { e.currentTarget.blur(); handleClassicHintClick(); });
btnDismissClassicHintEl.addEventListener('click', () => {
    clearActiveHint();
    renderAll();
});
btnExitPlayEl.addEventListener('click', exitPlayModeToSetup);
btnResetPlayEl.addEventListener('click', resetPlayBoard);
btnResetPlaySideEl.addEventListener('click', resetPlayBoard);
btnUndoPlaySideEl.addEventListener('click', undoSudoku);
btnToggleNoteEl.addEventListener('click', (e) => { e.currentTarget.blur(); toggleNoteMode(); });
btnToggleSolutionEl.addEventListener('click', toggleSudokuSolutionVisibility);
if (btnPlayAgainSudokuEl) {
    btnPlayAgainSudokuEl.addEventListener('click', () => resetPlayBoard({ resetTimer: true }));
}
if (sudokuPlayTimerEl) {
    sudokuPlayTimerEl.addEventListener('click', (e) => {
        e.currentTarget.blur();
        togglePlayTimerHidden();
    });
}
if (nonogramPlayTimerEl) {
    nonogramPlayTimerEl.addEventListener('click', (e) => {
        e.currentTarget.blur();
        togglePlayTimerHidden();
    });
}
btnDownloadSudokuPngEl.addEventListener('click', downloadSudokuPNG);
btnCopySudokuTextEl.addEventListener('click', copySudokuText);
if (btnPrintSudokuEl) btnPrintSudokuEl.addEventListener('click', printCurrentPuzzle);
window.addEventListener('afterprint', clearPrintSheet);
btnSolveManualEl.addEventListener('click', solveManualPuzzle);
btnNewPuzzleEl.addEventListener('click', () => {
    _manualEntry[state.gameMode] = false;
    resetToNewPuzzle(true);
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
});
btnNewPuzzleTopEl.addEventListener('click', () => {
    _manualEntry[state.gameMode] = false;
    resetToNewPuzzle(true);
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
});
if (btnOwnPuzzleSudokuEl) {
    btnOwnPuzzleSudokuEl.addEventListener('click', () => {
        if (state.isLoading) return;
        const wonInPlay = state.isPlayMode && !state.isSolvedView && isBoardSolvedByPlayer();
        const hasActivity = state.isPlayMode && !state.isSolvedView && !wonInPlay && (
            state.playerGrid.some(row => row.some(v => v > 0)) ||
            state.notesGrid.some(row => row.some(s => s.size > 0))
        );
        if (hasActivity && !window.confirm('Leave this puzzle? Your moves on it will be cleared.')) return;
        _manualEntry[state.gameMode] = false;
        resetToNewPuzzle(true);
        window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    });
}
btnUndoSudokuEl.addEventListener('click', undoSudoku);
btnClearBoardEl.addEventListener('click', () => {
    _manualEntry[state.gameMode] = true;
    resetToNewPuzzle(true);
});
btnEraseDigitEl.addEventListener('click', () => setDigitOnSelectedCell(0));
if (btnNumpadEraseEl) {
    btnNumpadEraseEl.addEventListener('click', () => setDigitOnSelectedCell(0));
}

document.querySelectorAll('.numpad-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        const digit = Number(btn.dataset.digit);
        setDigitOnSelectedCell(digit);
    });
});

cageSumInputEl.addEventListener('input', () => {
    if (!state.isDrawingMode) return;
    syncDrawingSumFromInput();
});

cageSumInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        if (state.isDrawingMode) {
            confirmDrawMode();
        } else {
            assignCageSum();
        }
    }
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && (_playMoreOpen.sudoku || _playMoreOpen.nonogram)) {
        const dialogOpen = (genWaitDialogEl && genWaitDialogEl.open) || (genConfirmDialogEl && genConfirmDialogEl.open);
        if (!dialogOpen) {
            closeAllPlayMore();
            return;
        }
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
        const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
        if (activeTag !== 'input' && activeTag !== 'textarea') {
            e.preventDefault();
            if (state.gameMode === 'nonogram') {
                undoNonogram();
            } else {
                undoSudoku();
            }
            return;
        }
    }
    if (state.gameMode === 'nonogram') {
        const ng = state.nonogram;
        const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
        if (activeTag === 'input' || activeTag === 'textarea') return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (state.isLoading || ng.isSolved || !ng.isPlayMode) return;

        if (e.key.toLowerCase() === 'x') {
            e.preventDefault();
            setNonogramPlayTool(ng.playTool === 'cross' ? 'fill' : 'cross');
            return;
        }
        const sel = ng.selectedPlayCell || { r: 0, c: 0 };
        if (e.key === 'ArrowUp' && sel.r > 0) {
            e.preventDefault();
            ng.selectedPlayCell = { r: sel.r - 1, c: sel.c };
            renderNonogramPlayGrid();
        } else if (e.key === 'ArrowDown' && sel.r < ng.rows - 1) {
            e.preventDefault();
            ng.selectedPlayCell = { r: sel.r + 1, c: sel.c };
            renderNonogramPlayGrid();
        } else if (e.key === 'ArrowLeft' && sel.c > 0) {
            e.preventDefault();
            ng.selectedPlayCell = { r: sel.r, c: sel.c - 1 };
            renderNonogramPlayGrid();
        } else if (e.key === 'ArrowRight' && sel.c < ng.cols - 1) {
            e.preventDefault();
            ng.selectedPlayCell = { r: sel.r, c: sel.c + 1 };
            renderNonogramPlayGrid();
        } else if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            const baseVal = ng.playTool === 'cross' ? 0 : 1;
            const cur = ng.playerGrid[sel.r] ? ng.playerGrid[sel.r][sel.c] : -1;
            const nextVal = cur === baseVal ? -1 : baseVal;
            if (setNonogramCellValue(sel.r, sel.c, nextVal, true)) {
                if (nextVal !== -1 && ng.autoCross) {
                    applyNonogramAutoCrossOnLines(new Set([sel.r]), new Set([sel.c]), nextVal === 0);
                }
                _finishNonogramStrokeCheck();
            }
        } else if (e.key === 'Backspace' || e.key === 'Delete') {
            e.preventDefault();
            if (setNonogramCellValue(sel.r, sel.c, -1, true)) {
                _finishNonogramStrokeCheck();
            }
        }
        return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.activeElement === cageSumInputEl) return;
    if (state.isLoading || state.isSolvedView) return;

    // In Draw Cage mode: digit keys directly fill Cage Sum, Enter confirms the cage
    if (state.isDrawingMode) {
        if (e.key === 'Enter') {
            e.preventDefault();
            confirmDrawMode();
            return;
        }
        if (state.drawingCells.length === 0) return;

        if (e.key >= '0' && e.key <= '9') {
            e.preventDefault();
            const cur = cageSumInputEl.value.trim();
            let nextStr = '';
            if (cur === '' || cur.length >= 2) {
                nextStr = e.key === '0' ? '' : e.key;
            } else {
                nextStr = cur + e.key;
            }
            cageSumInputEl.value = nextStr;
            syncDrawingSumFromInput();
            if (nextStr !== '' && Number(nextStr) > 45) {
                showBanner('warning', 'Cage sum must be an integer between 1 and 45.');
            }
            return;
        }
        if (e.key === 'Backspace') {
            e.preventDefault();
            cageSumInputEl.value = cageSumInputEl.value.slice(0, -1);
            syncDrawingSumFromInput();
            return;
        }
        if (e.key === 'Delete') {
            e.preventDefault();
            cageSumInputEl.value = '';
            syncDrawingSumFromInput();
            return;
        }
        return;
    }

    if (state.isPlayMode && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        toggleNoteMode();
        return;
    }

    if (!state.selectedCell) return;

    if (e.key >= '1' && e.key <= '9') {
        setDigitOnSelectedCell(Number(e.key));
    } else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') {
        setDigitOnSelectedCell(0);
    } else if (e.key === 'ArrowUp' && state.selectedCell.r > 0) {
        e.preventDefault();
        state.selectedCell = { r: state.selectedCell.r - 1, c: state.selectedCell.c };
        state.selectedCageId = null;
        renderAll();
    } else if (e.key === 'ArrowDown' && state.selectedCell.r < 8) {
        e.preventDefault();
        state.selectedCell = { r: state.selectedCell.r + 1, c: state.selectedCell.c };
        state.selectedCageId = null;
        renderAll();
    } else if (e.key === 'ArrowLeft' && state.selectedCell.c > 0) {
        e.preventDefault();
        state.selectedCell = { r: state.selectedCell.r, c: state.selectedCell.c - 1 };
        state.selectedCageId = null;
        renderAll();
    } else if (e.key === 'ArrowRight' && state.selectedCell.c < 8) {
        e.preventDefault();
        state.selectedCell = { r: state.selectedCell.r, c: state.selectedCell.c + 1 };
        state.selectedCageId = null;
        renderAll();
    }
});

// Upload via file input, full-page drag & drop, and Ctrl+V paste
uploadInputEl.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) handleImageFile(file);
});

let dragDepth = 0;
document.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    dropzoneLabelEl.classList.add('border-indigo-500', 'bg-indigo-50/70');
});

document.addEventListener('dragover', (e) => {
    e.preventDefault();
});

document.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
        dropzoneLabelEl.classList.remove('border-indigo-500', 'bg-indigo-50/70');
    }
});

document.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropzoneLabelEl.classList.remove('border-indigo-500', 'bg-indigo-50/70');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) handleImageFile(file);
});

document.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (const item of items) {
        if (item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) {
                handleImageFile(file);
                break;
            }
        }
    }
});

let lastNonoViewportMode = getNonogramViewportMode();
let nonoResizeTimer = null;
window.addEventListener('resize', () => {
    if (toastEl && toastEl.classList.contains('is-visible')) {
        updateToastTopPosition();
    }
    clearTimeout(nonoResizeTimer);
    nonoResizeTimer = setTimeout(() => {
        const nextMode = getNonogramViewportMode();
        if (nextMode !== lastNonoViewportMode) {
            lastNonoViewportMode = nextMode;
            if (state.gameMode === 'nonogram') {
                buildNonogramBoardDOM();
                renderNonogramPlayGrid();
                validateNonogramState(!(state.nonogram.isSolved || state.nonogram.isPlayMode));
            }
        }
        syncHintSheetLayout();
    }, 150);
});
window.addEventListener('scroll', () => {
    if (toastEl && toastEl.classList.contains('is-visible')) {
        updateToastTopPosition();
    }
}, { passive: true });

// Khởi chạy ban đầu
const curPathname = (window.location.pathname || '/').replace(/\/+$/, '').toLowerCase() || '/';
const pathModeMap = {
    '/sudoku-solver': 'classic',
    '/killer-sudoku-solver': 'killer',
    '/nonogram-solver': 'nonogram',
};
const pathMode = pathModeMap[curPathname];
const urlMode = (new URLSearchParams(window.location.search).get('mode') || '').toLowerCase();
const initialModeOverride = pathMode
    || ((urlMode === 'killer' || urlMode === 'classic' || urlMode === 'nonogram') ? urlMode : null);
_isTimerHidden = readTimerHiddenPref();
_checkMistakes = readCheckMistakesPref();
clearReplacedKillerHardProgress();
const _initialHash = window.location.hash || '';
const _hasPuzzleHash = _initialHash === DAILY_HASH_TODAY
    || _initialHash.startsWith(DAILY_HASH_PREFIX)
    || _initialHash.startsWith(PLAY_PACK_HASH_PREFIX)
    || _initialHash.startsWith(SHARE_HASH_PREFIX);
_isRestoredHomeDraft = (curPathname === '/' && !_hasPuzzleHash);
loadDraftFromStorage(initialModeOverride);
if (heroEl) heroEl.setAttribute('data-mode', state.gameMode);
syncSeoMetaForMode(state.gameMode, false);
if (pathMode) {
    const homeOverviewEl = getHomeOverviewEl();
    if (homeOverviewEl) homeOverviewEl.classList.add('hidden');
    showGuidePanel(state.gameMode);
}
initBoardDOM();
renderAll();
buildNonogramBoardDOM();
renderNonogramPlayGrid();
validateNonogramState(!(state.nonogram.isSolved || state.nonogram.isPlayMode));
renderNonogramResultPanel();
updateControlsUI();

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
        dropSpareJob();
        flushPlayTimerTick();
        stopPlayTimer();
        if (isCurrentGameInProgress()) {
            saveDraftToStorage();
        }
    } else {
        syncPlayTimerState();
    }
});

window.addEventListener('pagehide', () => {
    cancelNewPuzzle();
    dropSpareJob();
    flushPlayTimerTick();
    stopPlayTimer();
    if (isCurrentGameInProgress()) {
        saveDraftToStorage();
    }
});

function bindNextLevelLink(el) {
    if (!el) return;
    el.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        const href = el.getAttribute('href') || '';
        if (!href) return;
        try {
            const target = new URL(href, window.location.href);
            const curPath = (window.location.pathname || '/').replace(/\/+$/, '').toLowerCase() || '/';
            const targetPath = (target.pathname || '/').replace(/\/+$/, '').toLowerCase() || '/';
            if (target.origin === window.location.origin && targetPath === curPath && target.hash.startsWith(NEW_PUZZLE_HASH_PREFIX)) {
                e.preventDefault();
                requestNewPuzzle(pathModeMap[curPath] || state.gameMode, target.hash.slice(NEW_PUZZLE_HASH_PREFIX.length));
            } else if (target.origin === window.location.origin && targetPath === curPath && target.hash.startsWith(PLAY_PACK_HASH_PREFIX)) {
                // Same page: replace the entry, so that one Back returns to where the player came from
                e.preventDefault();
                window.history.replaceState(null, '', target.href);
                _pendingPackBoardScroll = true;
                handleCurrentHash(false);
            }
        } catch (err) {
            // Ignore invalid href
        }
    });
}
bindNextLevelLink(btnNextLevelSudokuEl);
bindNextLevelLink(btnNextLevelNonogramEl);

for (const el of [btnNewGeneratedSudokuEl, btnNewGeneratedNonogramEl]) {
    if (!el) continue;
    el.addEventListener('click', () => {
        const key = normalizeDailyKey(state.gameMode === 'nonogram' ? state.nonogram.dailyKey : state.dailyKey, state.gameMode);
        if (key && key.gen) requestNewPuzzle(key.mode, key.gen);
    });
}
if (genWaitDialogEl) {
    btnGenCancelEl.addEventListener('click', cancelNewPuzzleByUser);
    genWaitDialogEl.addEventListener('cancel', (e) => { // Escape or the phone's Back gesture
        e.preventDefault();
        cancelNewPuzzleByUser();
    });
}
if (genConfirmDialogEl) {
    btnGenKeepEl.addEventListener('click', () => _closeDialog(genConfirmDialogEl));
    btnGenConfirmEl.addEventListener('click', () => {
        const { mode, level } = genConfirmDialogEl.dataset;
        _closeDialog(genConfirmDialogEl);
        startNewPuzzle(mode, level, { scrollBoard: true });
    });
}

function handleCurrentHash(isInitialLoad = false) {
    const h = window.location.hash || '';
    const fromNextClick = _pendingPackBoardScroll;
    _pendingPackBoardScroll = false;
    cancelNewPuzzle();
    if (!h) return;
    if (h.startsWith(SHARE_HASH_PREFIX)) {
        applySharedPuzzleFromHash(h);
    } else if (h === DAILY_HASH_TODAY || h.startsWith(DAILY_HASH_PREFIX)) {
        applyDailyPuzzleFromHash(h);
    } else if (h.startsWith(PLAY_PACK_HASH_PREFIX)) {
        const shouldScroll = fromNextClick || (Boolean(isInitialLoad) && !isPageReloadNavigation());
        applyPackPuzzleFromHash(h, { scrollBoard: shouldScroll });
    } else if (h.startsWith(NEW_PUZZLE_HASH_PREFIX)) {
        applyNewPuzzleFromHash(h, { isInitialLink: isInitialLoad });
    }
}
handleCurrentHash(true);
window.addEventListener('pageshow', (e) => {
    // Back or Forward to a page that was left while its puzzle was being made
    if (e.persisted && window.location.hash.startsWith(NEW_PUZZLE_HASH_PREFIX)) handleCurrentHash(true);
});
window.addEventListener('hashchange', () => handleCurrentHash(false));
window.__APP_READY = true;
