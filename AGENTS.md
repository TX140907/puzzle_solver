# AGENTS.md — `puzzle_solver` Project Context

This file is the canonical context reference for AI agents working on `puzzle_solver` (`c:\Project\PythonProject\ML\puzzle_solver`, remote `https://github.com/TX140907/puzzle_solver.git`, branch `main`). Keep it accurate, concise (< 24 KB), and grounded strictly in observed code.

---

## 1. Project Overview & Tech Stack
`puzzle_solver` is a multi-puzzle image OCR & solving web application supporting three modes:
1. **Killer Sudoku**: 9x9 grid + dashed cage detection, top-left corner sum OCR (405 invariant), given/handwritten digit OCR, Play Mode with notes, Rule-of-45 hints, and C++/Python solver.
2. **Classic Sudoku**: 9x9 grid extraction (screenshots, skewed photos, newspaper scans, dark mode), handwritten digits with pencil-note filtering, Play Mode, hints, and C++/Python solver.
3. **Nonogram (Picross)**: 4x4 up to 35x35+ grids using an ONNX Inverted-L layout detector (`256x256`) + margin refinement fallback, a 28x28 ONNX digit CNN + MLP classifier with soft-grayscale tie-breaking, clue validation, interactive grid/hints, and C++ solver.

- **Backend**: Pure Python standard-library `ThreadingHTTPServer` (`StrictHTTPServer` in `app.py`), OpenCV (`opencv-python-headless`), Pillow, NumPy, ONNX Runtime (`onnxruntime`), plus compiled C++17 solver binaries (`solvers/killer_sudoku_solver`, `solvers/nonogram_solver`).
- **Frontend**: Single-page static HTML + Tailwind CDN + Vanilla JS (`web/index.html`) plus static informational/SEO pages (`about.html`, `privacy.html`, `terms.html`, `contact.html`, `robots.txt`, `sitemap.xml`, `ads.txt`). No Node build step is required.
- **Deployment Target**: Docker (`Dockerfile` on `python:3.11-slim` + `g++`, port `8000` or `$PORT`), designed to run cleanly within **Render Free (512 MB RAM)** (~93.5 MB baseline RSS with all models loaded).

---

## 2. Environment & Key Commands
> **Important**: The Git repository lives inside `puzzle_solver/` (not the parent `ML/` folder), while the local Python virtualenv is one level up at `..\.venv\Scripts\python.exe`.

- **Python interpreter (local Windows)**: `c:\Project\PythonProject\ML\.venv\Scripts\python.exe`
- **Start local web server** (only when explicitly needed):
  - `start_server.bat` or `c:\Project\PythonProject\ML\.venv\Scripts\python.exe -u puzzle_solver\app.py`
  - **Constraint**: Do NOT leave background web servers running when the user does not ask for web testing.
- **Syntax / compile check** (after Python edits):
  ```powershell
  c:\Project\PythonProject\ML\.venv\Scripts\python.exe -m py_compile puzzle_solver/app.py puzzle_solver/ocr/sudoku_ocr.py puzzle_solver/ocr/features.py puzzle_solver/vision/cage_detector.py puzzle_solver/vision/sudoku_board.py
  ```
- **Killer Sudoku CLI debugger**:
  `c:\Project\PythonProject\ML\.venv\Scripts\python.exe puzzle_solver/killer_cli.py <image_path>`
- **Compile C++ solvers** (auto-compiled if missing when `g++` is present, and pre-built in `Dockerfile`):
  - `g++ -O3 -std=c++17 solvers/killer_sudoku_solver.cpp -o solvers/killer_sudoku_solver`
  - `g++ -O3 -std=c++17 solvers/nonogram_solver.cpp -o solvers/nonogram_solver`

---

## 3. Repository Structure
```text
puzzle_solver/
├── app.py                        # HTTP server, rate limiting, concurrency guards, image decode/downscale, API routes
├── killer_cli.py                 # Standalone CLI pipeline & debug visualizer for Killer Sudoku
├── Dockerfile & requirements.txt # Container build (python:3.11-slim + g++ + onnxruntime)
├── vision/
│   ├── sudoku_board.py           # 9x9 grid detection, curved 3-strip check, perspective warp, _rectify_warped_grid
│   └── cage_detector.py          # Dashed cage wall detection (has_dashed_wall, detect_cages, Dark Mode inversion)
├── ocr/
│   ├── features.py               # Cell preprocessing, note/pencil filtering, Dark Mode, HOG+MLP TrainedDigitClassifier
│   ├── sudoku_ocr.py             # KillerSudokuOCR (3-model blend + template bank + _read_single_cage_sum + 405 matching)
│   ├── layout_detector.py        # NonogramLayoutDetector (ONNX Runtime Inverted-L segmentation, 256x256)
│   ├── digit_cnn.py              # NonogramDigitCNN (ONNX Runtime 28x28 soft-grayscale CNN)
│   └── nonogram_ocr.py           # Nonogram clue extraction, validation & C++ solvability check
├── solvers/
│   ├── killer_sudoku_solver.py   # Subprocess wrapper for C++ solver + Python Bitmask+MRV fallback
│   ├── killer_sudoku_solver.cpp  # Fast C++ solver for both Classic & Killer Sudoku
│   └── nonogram_solver.cpp       # Fast C++ solver for Nonogram
├── models/                       # Runtime weights (~7.3 MB excluding .pt):
│   ├── digit_ocr_model.npz       # Primary Sudoku digit HOG+MLP weights (DO NOT overwrite casually)
│   ├── digit_ocr_hw1.npz         # Handwritten/augmented ensemble model 1 (0.25 blend weight)
│   ├── digit_ocr_hw2.npz         # Handwritten/augmented ensemble model 2 (0.30 blend weight)
│   ├── nonogram_digit_model.npz  # Nonogram clue MLP weights
│   ├── nonogram_digit_cnn.onnx(+data) # Nonogram CNN ONNX weights
│   └── nonogram_layout.onnx(+data)    # Nonogram Inverted-L layout ONNX weights
├── web/                          # Static frontend (index.html + SEO/policy HTML pages)
├── samples/                      # Test puzzles (sudoku/sudoku_1.png, sudoku_newspaper_test/, killer_sudoku/, etc.)
└── training/                     # Offline dataset prep & model training scripts (excluded from Docker image)
```

---

## 4. Architecture, Invariants & Non-Obvious Design Rules

### A. Sudoku / Killer Sudoku Vision & OCR Pipeline
1. **Classic vs. Killer Rectification Split (Critical Regression Guard)**:
   - `extract_killer_sudoku_board()` in `vision/sudoku_board.py` intentionally does **NOT** call `_rectify_warped_grid()` unconditionally — running `INTER_LINEAR` full-board remap on classic/newspaper scans blurs thin strokes and causes regressions (`image83.jpg`, curved classic notes).
   - Instead, `app.py` (`detect_killer_cages_and_ocr`) invokes `_rectify_warped_grid()` **only as a Killer Sudoku fallback** when initial cage detection yields `< 9` cages, `max_cage_size > 9`, or `total_cage_sum != 405` on a curved/skewed board and rectification improves `(abs(sum - 405), -len(cages))`.
2. **Note Filtering & Handwritten Digit Ensemble**:
   - `ocr/sudoku_ocr.py` blends `digit_ocr_model.npz` (0.45), `digit_ocr_hw1.npz` (0.25), and `digit_ocr_hw2.npz` (0.30).
   - `ocr/features.py` (`extract_cell_digit_crop`) filters small pencil/pen candidate notes, touching horizontal note pairs, graph-paper crosshairs, bevel borders, and empty Dark Mode cells (`bg_med < 65.0 or dark_contrast < 24.0` when not Dark Mode — preserving dim shadowed newspaper scans like `image208..211`).
   - Always pass `cage_heads` into `OCR_ENGINE.read_given_digits_with_uncertainty(cells_9x9, cage_heads=...)` in Killer mode so top-left cage sum clues are masked out of center digit recognition.
3. **Cage Boundary Detection (`vision/cage_detector.py`)**:
   - `has_dashed_wall()` restricts search radius to `11 px` from the solid grid line bounds (prevents deep pencil notes inside a cell from splitting cages), widens peak search to `±10 px` when a grid line shifts slightly, and bridges `1 px` `adaptiveThreshold(blockSize=11)` hollow gaps inside thick 3x3 box dividers (`>= 200` on both sides). Do **not** switch `detect_cages()` blindly to `blockSize=15` (breaks `killer_sudoku_3.png`).
4. **Unreasonable Corner Sums — Highlight Yellow, Do NOT Auto-Correct**:
   - `_read_single_cage_sum()` must return raw OCR reads verbatim without truncating/auto-fixing multi-digit values that exceed a cage's theoretical max.
   - `app.py` (`find_unreasonable_cage_heads`) flags missing/out-of-range sums, `sum < n*(n+1)//2` or `sum > n*(19-n)//2`, and conflicts with filled givens via `unreasonable_cage_heads` + `uncertain_cells`.
   - `web/index.html` (`isCageSumUnreasonable`, `renderCagesSVG`, `assignCageSum`) renders a yellow highlighted box (`#fde047` fill, `#d97706` stroke) directly behind the top-left corner sum badge whenever a cage sum is unreasonable or OCR-uncertain, preserving exact OCR/user input.

### B. Load Balancing & Render (512 MB RAM) Protections (`app.py` & `web/index.html`)
- **Bounded Concurrency**:
  - `IMAGE_UPLOAD_SEMAPHORE` (`MAX_CONCURRENT_IMAGE_UPLOADS=4`, wait `2.0s`) guards reading `15 MB` image JSON payloads and `del data` immediately frees base64 memory after decoding.
  - `IMAGE_JOB_SEMAPHORE` (`MAX_CONCURRENT_IMAGE_JOBS=2`, wait `5.0s`) bounds simultaneous heavy OpenCV/OCR image jobs (`503` on saturation).
  - Manual solve endpoints (`/api/solve-manual`, `/api/nonogram/solve-manual`) bypass image semaphores for instant play/hint UX.
- **Image Downscaling**:
  - Client (`prepareImageDataUrl` in `web/index.html`) pre-resizes images `> 2200 px` on `<canvas>` (JPEG `0.91`) before upload (accepts up to `25 MB` source camera files).
  - Server (`_decode_and_save_image` in `app.py`) validates once via Pillow `pil_img.load()` (avoiding duplicate `cv2.imread`) and downscales `> MAX_PROCESSING_IMAGE_DIM` (`2200 px`) with EXIF transpose + `LANCZOS`.
- **Rate Limiting & Static Cache**:
  - Split sliding-window per-IP rate limits: `RATE_LIMIT_MAX_POSTS=45/60s` overall, `RATE_LIMIT_MAX_IMAGE_POSTS=18/60s` for heavy OCR image endpoints.
  - `read_static_file_cached()` caches `web/` files in RAM keyed by `mtime`; `StrictHTTPServer` sets `daemon_threads = True` and `request_queue_size = 32`.
- **Environment Overrides** (optional on Render/Docker):
  `HOST`, `PORT`, `ALLOWED_HOSTS`, `CORS_ORIGINS`, `MAX_PROCESSING_IMAGE_DIM`, `MAX_CONCURRENT_IMAGE_UPLOADS`, `MAX_CONCURRENT_IMAGE_JOBS`, `IMAGE_UPLOAD_WAIT_SECONDS`, `IMAGE_JOB_WAIT_SECONDS`, `RATE_LIMIT_MAX_IMAGE_POSTS`.

---

## 5. Regression & Testing Checklist
Before considering OCR or solver changes done:
1. Verify `py_compile` passes on all edited Python files.
2. Ensure **0 regressions** across `samples/sudoku/sudoku_1.png`, `samples/sudoku/sudoku_newspaper_test/*.jpg`, and `samples/killer_sudoku/killer_sudoku_1..4.png` (all 4 Killer samples must hit `sum=405, solved=True`).
3. Keep `models/digit_ocr_model.npz` intact when testing handwritten/note adjustments.
4. Keep temp/scratch test files out of `puzzle_solver/` (`git status -s` clean before commit).

---

## 6. Recent Context Updates
- **2026-12-09 (v2)**: Upgraded Play Mode hint engines across all 3 games (`web/index.html`, `web/app.js`):
  - **Classic & Killer Sudoku**: Added 3-step progressive hints (`classic-hint-level-badge`, non-spoiling Step 1 focus/unit highlight -> Step 2 technique + cause notes -> Step 3 target digit/eliminations + `Apply Hint`), ran notes-free direct deductions (`Last Cell in Cage`, `Full House`, `Naked/Hidden Single`, `Rule of 45`) before `normalize_notes`, made `_validateAndNormalizeNotesStep` non-destructive (preserving valid manual eliminations), kept `eliminate_notes` active during partial manual note deletion, reordered techniques (`Hidden Pair` before `Naked Triple`, `Skyscraper`/`XY-Wing` before `Swordfish`, 1-cell `Cage Splitting` before `Cage Combination Filtering`), added `k = 4` Rule-of-45 bands, kept `45*k` & filled outies explicit in Outie formulas, listed valid cage digit sets when `<= 4`, and populated `unitCells` + multi-unit wording.
  - **Nonogram**: Masked technique names on Step 1 (`level1Title`), fixed `Full Line Fit`, `Edge Anchor`, and `Overlap` classification, added `Bounded Overlap` (`_computeConstrainedOverlapPositions`), demoted `Line Complete` when `autoCross` is off, added 1-step FP1/Edge-Logic contradiction lookahead (`_probeNonogramAssumption`, 15 ms budget), and upgraded Trial fallback to pick max-unlock cells — verified via headless Chrome DOM tests across all 3 games and Tailwind class check against `web/styles.css`.
- **2026-12-09**: Upgraded Classic Sudoku OCR (`ocr/features.py`, `ocr/sudoku_ocr.py`, `vision/sudoku_board.py`, `app.py`) for shadowed paper photos, handwritten filled digits, candidate notes, erased pencil ghosts, and curved/bleed-through pages: added `extract_cell_digit_crop_with_meta` (preserving dim paper cells `34 <= bg_med < 65` when dark ink dominates, plus `core_sep >= 26.0` guard on inner-core Otsu fallback), raised narrow vertical-bar `'1'` threshold (`w/h < 0.28`), added board-relative faint-artifact filtering in `read_given_digits_with_uncertainty` (active only when `len(candidates) >= 12` and 75th-percentile `ref_sep >= 70.0`), added `min_dev` parameter to `_rectify_warped_grid` and `detect_classic_sudoku_and_ocr` (`min_dev=18.0` proactive + `min_dev=14.0` conflict/unsolvable fallback) in `app.py`, and saved 5 regression fixtures under `samples/sudoku/handwritten_notes_test/` — verified **5/5** `handwritten_notes_test` (`405/405` cells, `5/5` solvable), **33/40** perfect (`2752/3240` cells) on `sudoku_newspaper_test` (0 regressions; `image83.jpg` `81/81`), `image201.jpg` improved `3 -> 0` errors (`81/81`), `sudoku_1.png` (`39` givens, solvable), and **4/4** Killer Sudoku (`sum=405, solved=True`).
- **2026-12-08**: Added `web/404.html` (`noindex, follow`) so Cloudflare Pages returns real HTTP `404` instead of SPA Soft-404 `200 OK`, updated `functions/_middleware.js` (with `context.env.ASSETS.fetch('/')` for solver routes) and `app.py` to issue `301` redirects for legacy `/?mode=killer|classic|nonogram`, `.html`, and trailing-slash variants to canonical paths.
- **2026-12-02 (v2)**: Added post-Otsu blurred foreground/background separation guard (`mean(blur_roi[bg]) - mean(blur_roi[fg]) < 26.0`) in `ocr/features.py` (`extract_cell_digit_crop`) to reject unimodal halftone/newsprint grain in empty cells that previously produced phantom `'8'` detections.
- **2026-12-02**: Replaced `cdn.tailwindcss.com` across all `web/*.html` with prebuilt minified `web/styles.css` (and removed CDN from `app.py` CSP); upgraded mode switcher to real `<a href>` links (`/killer-sudoku-solver`, `/sudoku-solver`, `/nonogram-solver`), opened FAQ block to match `FAQPage` schema, and synchronized `functions/_middleware.js` + `app.py` (`render_index_for_route`) to inject route-specific intro text, `script#page-jsonld`, active mode/guide tabs, and visible guide panels in raw HTML.
- **2026-12-01**: SEO & Cloudflare Pages optimization: added `functions/_middleware.js` (`www` -> apex `301` redirect + edge `HTMLRewriter` for `/killer-sudoku-solver`, `/sudoku-solver`, `/nonogram-solver` `title`/`description`/`canonical`/`og:*`/`twitter:*`/`h1#page-seo-h1`/`h3#upload-title`) synced with `app.py` (`render_index_for_route`), fixed homepage `/` canonical cross-rewrite bug in `syncSeoMetaForMode`, replaced logo `<h1>` with keyword-rich `h1#page-seo-h1`, generated `web/og-image.png` (`1200x630`) + OG/Twitter Card tags and solver internal links across all `web/*.html`, extracted `web/index.html` inline JS into cached `web/app.js` (`defer`, HTML `445.5 KB` -> `106.0 KB`), and added static cache rules in `web/_headers` & `app.py`.
- **2026-11-29 (v2)**: Added interactive **Nonogram Play Mode & Progressive 3-Level Hint Engine** in `web/index.html` matching Sudoku Play Mode: locked clues + Fill (`■`) / Cross (`×`) tool switcher + right-click cross + axis-locked pointer drag + auto-dim completed clues + `Edit Puzzle` / `Undo` / `Reset` / `Play Puzzle` layout + `localStorage` Play persistence; implemented `O(L·K)` `solveNonogramLineDP` with `hintState = { boardHash, targetLine, level, hint }` priority (`0a` line contradiction → `0b` cross-line solution conflict → `1..4` line logic sorted by simplicity & distance to `lastPlayCell` → `5` honest Trial/Bifurcation notice) and 3-step progression (`1` spotlight row/col → `2` technique explanation → `3` target cells + `Apply Hint`).
- **2026-11-29**: Focused game screenshot & TV/camera Nonogram accuracy upgrades in `ocr/nonogram_ocr.py`: added edge-adjacent grid sliver filter in `_filter_board_boxes` (`Old#8 R1`), pre-filter broken-stroke merging on column clues (`Old#8 C7` faint `'4'`), `w/h < 0.28` narrow-`'1'` threshold + small serif `{1, 2}` disambiguation (`Synth subgrid_open`), `inner_sub` low-contrast guard + corner border-bleed filtering in `_read_subcell_digits` (`nonogram_03`), `Case A/D` squareness & UNet box-coverage rescue + `_trim_non_grid_outer_strips` on `l_reg` (`im-stumped`, `a-streaking`), `p88` background profile on dense-white dark strips, and closed-subcell `_deskew_and_detect_subcell` / seam-tracker fixes (`_major_chain` spacing-residual + energy tie-break, `21 px` strip-mean `_track_line`, periodic `clue_step_x` left-clue extension, and IRLS outlier refit + `x_lines[0]` clamp fixing `how-would-you-begin` `25x20` while keeping `1_paper25x20` clean) — verified **8/8** old user images, **7/7** new user images `solvable=True`, **12/13** new game `.webp` samples `solvable=True` (the 13th `im-a-solo-dev-from-italy` is cleanly rejected as it has no column clues above the grid), **17/18** Real benchmark full-solved (`18/18` grid, `Rows=258/259, Cols=248/249`), `fake_nonogram_1/2=False`, and synced `training/Nonogram_Colab_Train.ipynb`.
- **2026-11-27 (v2)**: Upgraded accuracy & full-solve pipeline across solver + OCR: added FP1 probing & incremental dirty-queue propagation to `solvers/nonogram_solver.cpp` (`1_paper25x20` `0.21s`), tuned `subcell_mode` small-cell padding (`< 19 px` -> `1 px`) and high-res-only seam tracker (`avg_cell_w >= 20`) + `blk < 65` interior-line guard (`subgrid_closed` `5x5`), rescued top-clipped row clue strips (`nonogram_6`), enabled soft-grayscale CNN for dark clue strips, added Stage 1 leading/trailing glare outlier drop, and shared vectorized L2-normalized Template Bank matrices in `ocr/features.py` (`get_digit_template_bank` / `get_digit_template_matrices`) across `KillerSudokuOCR` and `NonogramOCR` — verified **7/7** new user puzzles `solvable=True`, **17/18** Real benchmark full-solved (`18/18` grid, `Score=95.5/100`), **4/4** Killer Sudoku (`sum=405, solved=True`), and synced `training/Nonogram_Colab_Train.ipynb`.
- **2026-11-27**: Updated Nonogram runtime & training pipeline (`schema_v=4`) with `EMNIST(digits)+MNIST` handwritten generation, 7-segment LCD clues, camera keystone/glare/moire simulation, `paper_handwritten` scribble fills/X's, GPU AMP trainers (`train_layout_detector.py`, `train_digit_cnn.py`), capped handwritten replay for HOG-MLP (`finetune_nonogram_digits.py`), auto sparse-checkout of `samples/nonogram` in `Nonogram_Colab_Train.ipynb`, and upgraded `models/nonogram_*`; improved `ocr/nonogram_ocr.py` (`CNN(soft)` for `h<=14`/uncertain glyphs, dark pill trigger, thin `closed_cards` erosion, Pass 2 long-axis margin, column gap outlier filter, UNet/native subgrid/square guards, batch/3-swap & Stage 3 constraint repair, `4..55` paper subgrid seam tracking in `extract_clues`, pastel vs neutral white `card_inner_mask` separation, dark-gradient vs `dark_outer` separation, faint grey stroke caps `60/36`, standalone-`0` runner-up swap — `16/18` real solved (`Cols=249/249`), `7/7` old app + `6/7` solved & `7/7` exact clue sums on new mixed paper/app screenshots, `fake_nonogram_1/2=False`) and re-synced `training/Nonogram_Colab_Train.ipynb`.
- **2026-11-26**: Upgraded Nonogram full-board OCR (`ocr/nonogram_ocr.py`) for unfamiliar app screenshots (18/18 monochrome benchmark boards recognized, `258/259` rows, `249/249` cols): Layout UNet margin rescue (`_post_refine_region_margins`), multi-color pill badge extraction (`_extract_pill_badge_digits`), gradient & 1px vertical `'1'` stem preservation in `_binarize_color_strip`, right-to-left row gap outlier filtering, and soft-grayscale CNN tie-breaking; upgraded `training/generate_nonogram_dataset.py` and `training/Nonogram_Colab_Train.ipynb` bundle.
- **2026-11-26**: Created `AGENTS.md` capturing full architecture, OCR invariants, Render load-balancing safeguards, and verification checklist.
- **2026-11-25** (`4c8c4b3`, `d4f2d72`): Added handwritten ensemble (`hw1`, `hw2`), note-filtering, Killer `cage_heads` masking, curved Killer fallback rectification, yellow corner-sum highlighting without auto-correction, and Render 512 MB load-balancing protections.
