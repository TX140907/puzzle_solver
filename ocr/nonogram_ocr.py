import os
import sys
from typing import Any, Dict, List, Optional, Tuple
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

PACKAGE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from ocr.features import TrainedDigitClassifier


def _cluster_1d(coords: np.ndarray, min_dist: int = 6) -> List[int]:
    if len(coords) == 0:
        return []
    groups = [[int(coords[0])]]
    for v in coords[1:]:
        iv = int(v)
        if iv - groups[-1][-1] <= min_dist:
            groups[-1].append(iv)
        else:
            groups.append([iv])
    return [int(round(np.mean(g))) for g in groups]


def _subdivide_major_lines(major: List[int], sub_count: int = 5) -> List[int]:
    lines: List[int] = []
    for i in range(len(major) - 1):
        a, b = major[i], major[i + 1]
        for k in range(sub_count):
            lines.append(int(round(a + k * (b - a) / float(sub_count))))
    if major:
        lines.append(major[-1])
    return lines


def _compute_bgr_edges(bgr: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    """Compute directional BGR channel gradient magnitudes (dx for vertical lines, dy for horizontal lines)."""
    f = bgr.astype(np.float32)
    dx = np.max(np.abs(f[:, 2:, :] - f[:, :-2, :]), axis=2)
    dy = np.max(np.abs(f[2:, :, :] - f[:-2, :, :]), axis=2)
    dx = np.pad(dx, ((0, 0), (1, 1)))
    dy = np.pad(dy, ((1, 1), (0, 0)))
    return dx, dy


def _find_finest_grid_count(prof: np.ndarray, length: int) -> Optional[int]:
    """
    Estimate the finest uniform cell count N in [3..55] whose grid lines align with gradient peaks
    significantly stronger than cell midpoints.
    """
    if length < 30:
        return None
    best_finest = None
    best_fallback = None
    best_fallback_score = -1.0

    for n in range(3, 56):
        step = length / float(n)
        if step < 9.0:
            break
        tol = max(2, int(round(step * 0.14)))
        line_vals = [
            float(np.max(prof[max(0, int(round(k * step)) - tol) : min(len(prof), int(round(k * step)) + tol + 1)]))
            for k in range(1, n)
        ]
        mid_vals = [
            float(np.mean(prof[max(0, int(round((k + 0.5) * step)) - 1) : min(len(prof), int(round((k + 0.5) * step)) + 2)]))
            for k in range(n)
        ]
        v_mean = float(np.mean(line_vals))
        m_mean = float(np.mean(mid_vals))
        diff = v_mean - m_mean
        if diff > best_fallback_score:
            best_fallback_score = diff
            best_fallback = n
        if v_mean >= 0.62 and diff >= 0.45:
            best_finest = n

    if best_finest is not None:
        return best_finest
    if best_fallback is not None and best_fallback_score >= 0.35:
        return best_fallback
    return None


def _snap_uniform_lines(offset: int, length: int, n_cells: int, prof: np.ndarray) -> List[int]:
    lines: List[int] = []
    step = length / float(n_cells)
    for k in range(n_cells + 1):
        rel = int(round(k * step))
        lo = max(0, rel - 2)
        hi = min(len(prof), rel + 3)
        if lo < hi and float(np.max(prof[lo:hi])) > 0.40:
            rel = lo + int(np.argmax(prof[lo:hi]))
        lines.append(offset + rel)
    return lines


def _detect_dark_gap_blocks(
    gray: np.ndarray, dy: np.ndarray, dx: np.ndarray, gy0: int, gy1: int, gx0: int, gx1: int
) -> Optional[Tuple[List[int], List[int]]]:
    """
    Handle dark-theme block-separated grids (e.g. nonogram_9) where 5x5 bright blocks
    are separated by wider dark gaps (~6px). Returns (y_lines, x_lines) if found.
    """
    if float(np.median(gray)) >= 127.0:
        return None
    p = gray[gy0:gy1, gx0:gx1]
    if p.size == 0:
        return None

    h_active = np.where(np.mean(p > 125, axis=1) > 0.08)[0]
    v_active = np.where(np.mean(p > 125, axis=0) > 0.08)[0]

    def _extract_blocks(idxs: np.ndarray, off: int) -> List[Tuple[int, int]]:
        if len(idxs) == 0:
            return []
        segs: List[Tuple[int, int]] = []
        s = int(idxs[0])
        for a, b in zip(idxs, idxs[1:]):
            if int(b) - int(a) > 3:
                if int(a) - s >= 45:
                    segs.append((off + s, off + int(a)))
                s = int(b)
        if int(idxs[-1]) - s >= 45:
            segs.append((off + s, off + int(idxs[-1])))
        return segs

    y_blocks = _extract_blocks(h_active, gy0)
    x_blocks = _extract_blocks(v_active, gx0)
    if not (2 <= len(y_blocks) <= 10 and 2 <= len(x_blocks) <= 10):
        return None

    # Verify block sizes are nearly uniform (5x5 blocks)
    y_lens = [b - a for a, b in y_blocks]
    x_lens = [b - a for a, b in x_blocks]
    if np.std(y_lens) > 0.20 * np.median(y_lens) or np.std(x_lens) > 0.20 * np.median(x_lens):
        return None

    def _subdivide_blocks(blocks: List[Tuple[int, int]]) -> List[int]:
        lines: List[int] = []
        for idx, (a, b) in enumerate(blocks):
            step = (b - a) / 5.0
            for k in range(5):
                lines.append(int(round(a + k * step)))
            if idx == len(blocks) - 1:
                lines.append(b)
        return lines

    return _subdivide_blocks(y_blocks), _subdivide_blocks(x_blocks)


def detect_nonogram_regions(bgr: np.ndarray, gray: np.ndarray) -> Optional[Dict[str, Any]]:
    """
    Detect the play grid cell boundaries (y_lines, x_lines) and clue header bounds
    across integrated-table, clue-subgrid, external-pill, unframed-strip, colored-line,
    and dark-theme Nonogram layouts.
    """
    img_h, img_w = gray.shape[:2]
    dx, dy = _compute_bgr_edges(bgr)

    work = gray.copy()
    if float(np.median(work)) < 127.0:
        work = 255 - work

    th = (work < 180).astype(np.uint8) * 255
    cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cnts = sorted(cnts, key=cv2.contourArea, reverse=True)

    # Pass 1: Classical integrated tables (nonogram_1, nonogram_2) and verified sub-grid tables (nonogram_3)
    for c in cnts[:4]:
        bx, by, bw, bh = cv2.boundingRect(c)
        if bw < 100 or bh < 100:
            continue

        crop = work[by : by + bh, bx : bx + bw]
        bw_bin = (crop < 205).astype(np.uint8)
        h_len = max(15, int(bw * 0.35))
        v_len = max(15, int(bh * 0.35))
        h_open = cv2.morphologyEx(bw_bin, cv2.MORPH_OPEN, np.ones((1, h_len), np.uint8))
        v_open = cv2.morphologyEx(bw_bin, cv2.MORPH_OPEN, np.ones((v_len, 1), np.uint8))
        hy = _cluster_1d(np.where(np.mean(h_open, axis=1) > 0.30)[0], min_dist=6)
        vx = _cluster_1d(np.where(np.mean(v_open, axis=0) > 0.30)[0], min_dist=6)

        if len(hy) >= 6 and len(vx) >= 6:
            h_diffs = np.diff(hy)
            v_diffs = np.diff(vx)
            med_dy = float(np.median(h_diffs[1:])) if len(h_diffs) > 1 else 0.0
            med_dx = float(np.median(v_diffs[1:])) if len(v_diffs) > 1 else 0.0
            if (
                med_dy > 8.0
                and med_dx > 8.0
                and h_diffs[0] > 1.55 * med_dy
                and v_diffs[0] > 1.55 * med_dx
                and float(np.std(h_diffs[1:])) < 4.5
                and float(np.std(v_diffs[1:])) < 4.5
            ):
                return {
                    "bgr": bgr,
                    "work_gray": work,
                    "y_lines": [by + y for y in hy[1:]],
                    "x_lines": [bx + x for x in vx[1:]],
                    "y_clue_top": by + hy[0],
                    "x_clue_left": bx + vx[0],
                    "subcell_mode": False,
                    "n_clue_rows": 0,
                    "n_clue_cols": 0,
                }

        # Verified clue sub-grid (like nonogram_3): requires actual orthogonal sub-cell grid lines in BOTH clue headers
        dark_bw = (crop < 145).astype(np.uint8)
        h_dark = cv2.morphologyEx(dark_bw, cv2.MORPH_OPEN, np.ones((1, max(15, int(bw * 0.45))), np.uint8))
        v_dark = cv2.morphologyEx(dark_bw, cv2.MORPH_OPEN, np.ones((max(15, int(bh * 0.45)), 1), np.uint8))
        hy_major = _cluster_1d(np.where(np.mean(h_dark, axis=1) > 0.40)[0], min_dist=15)
        vx_major = _cluster_1d(np.where(np.mean(v_dark, axis=0) > 0.40)[0], min_dist=15)

        if len(hy_major) >= 2 and len(vx_major) >= 2 and hy_major[0] > 25 and vx_major[0] > 25:
            # Verify top-left corner is mostly blank (no puzzle text) AND 1px subgrid divider lines exist in top & left clues
            tl_patch = crop[4 : hy_major[0] - 4, 4 : vx_major[0] - 4]
            top_sub = crop[2 : hy_major[0] - 2, vx_major[0] + 2 :]
            left_sub = crop[hy_major[0] + 2 :, 2 : vx_major[0] - 2]
            top_dy_step = np.abs(top_sub[1:, :].astype(np.int16) - top_sub[:-1, :].astype(np.int16)) > 8 if top_sub.shape[0] > 2 else np.zeros((1, 1), dtype=bool)
            left_dx_step = np.abs(left_sub[:, 1:].astype(np.int16) - left_sub[:, :-1].astype(np.int16)) > 8 if left_sub.shape[1] > 2 else np.zeros((1, 1), dtype=bool)
            n_top_h_lines = len(_cluster_1d(np.where(np.mean(top_dy_step, axis=1) > 0.40)[0], min_dist=6)) if top_sub.size > 0 else 0
            n_left_v_lines = len(_cluster_1d(np.where(np.mean(left_dx_step, axis=0) > 0.40)[0], min_dist=6)) if left_sub.size > 0 else 0

            if n_top_h_lines >= 2 and n_left_v_lines >= 2:
                h_dark_sub = cv2.morphologyEx(
                    dark_bw[:, vx_major[0] :],
                    cv2.MORPH_OPEN,
                    np.ones((1, max(15, int((bw - vx_major[0]) * 0.45))), np.uint8),
                )
                v_dark_sub = cv2.morphologyEx(
                    dark_bw[hy_major[0] :, :],
                    cv2.MORPH_OPEN,
                    np.ones((max(15, int((bh - hy_major[0]) * 0.45)), 1), np.uint8),
                )
                hy_sub = _cluster_1d(np.where(np.mean(h_dark_sub, axis=1) > 0.45)[0], min_dist=15)
                vx_sub = _cluster_1d(np.where(np.mean(v_dark_sub, axis=0) > 0.45)[0], min_dist=15)
                if len(hy_sub) >= 2 and len(vx_sub) >= 2:
                    if hy_sub[-1] < bh - 10:
                        hy_sub.append(bh - 2)
                    if vx_sub[-1] < bw - 10:
                        vx_sub.append(bw - 1)

                    blk_h = int(round(np.median(np.diff(hy_sub))))
                    blk_w = int(round(np.median(np.diff(vx_sub))))

                    y_prev = hy_sub[0] - blk_h
                    if y_prev > 15:
                        patch_h = crop[y_prev + 4 : hy_sub[0] - 4, vx_sub[0] + 4 : vx_sub[-1] - 4]
                        if patch_h.size > 0 and float(np.median(patch_h)) > 240.0:
                            hy_sub = [y_prev] + hy_sub

                    x_prev = vx_sub[0] - blk_w
                    if x_prev > 15:
                        patch_v = crop[hy_sub[0] + 4 : hy_sub[-1] - 4, x_prev + 4 : vx_sub[0] - 4]
                        if patch_v.size > 0 and float(np.median(patch_v)) > 240.0:
                            vx_sub = [x_prev] + vx_sub

                    cell_h = (hy_sub[-1] - hy_sub[0]) / float(5 * (len(hy_sub) - 1))
                    cell_w = (vx_sub[-1] - vx_sub[0]) / float(5 * (len(vx_sub) - 1))
                    n_clue_rows = max(1, int(round(hy_sub[0] / cell_h)))
                    n_clue_cols = max(1, int(round(vx_sub[0] / cell_w)))

                    y_lines = [by + y for y in _subdivide_major_lines(hy_sub, 5)]
                    x_lines = [bx + x for x in _subdivide_major_lines(vx_sub, 5)]
                    return {
                        "bgr": bgr,
                        "work_gray": work,
                        "y_lines": y_lines,
                        "x_lines": x_lines,
                        "y_clue_top": by,
                        "x_clue_left": bx,
                        "subcell_mode": True,
                        "n_clue_rows": n_clue_rows,
                        "n_clue_cols": n_clue_cols,
                    }

    # Pass 2: Universal Color-Gradient 2D Grid Intersection Detector
    # Handles external pill clues (nonogram_4), unframed clues (5, 7), colored lines (6), dark themes (9)
    eb_x = (dx > 14.0).astype(np.uint8)
    eb_y = (dy > 14.0).astype(np.uint8)
    min_len = max(35, int(min(img_h, img_w) * 0.16))
    h_open = cv2.morphologyEx(cv2.dilate(eb_y, np.ones((3, 1), np.uint8)), cv2.MORPH_OPEN, np.ones((1, min_len), np.uint8))
    v_open = cv2.morphologyEx(cv2.dilate(eb_x, np.ones((1, 3), np.uint8)), cv2.MORPH_OPEN, np.ones((min_len, 1), np.uint8))

    inter = cv2.dilate(h_open, np.ones((5, 5), np.uint8)) & cv2.dilate(v_open, np.ones((5, 5), np.uint8))
    k_close = max(65, int(min(img_h, img_w) * 0.14))
    grid_blob = cv2.morphologyEx(inter, cv2.MORPH_CLOSE, np.ones((k_close, k_close), np.uint8))
    blob_cnts, _ = cv2.findContours(grid_blob, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    blob_cnts = sorted(blob_cnts, key=cv2.contourArea, reverse=True)

    for bc in blob_cnts[:3]:
        gx, gy, gw, gh = cv2.boundingRect(bc)
        if gw < 90 or gh < 90:
            continue

        # Expand vertically only along strong grid lines spanning >=55% of [gx..gx+gw] (never expand into clue headers!)
        inner_x0 = min(img_w - 1, gx + max(8, int(gw * 0.05)))
        inner_x1 = max(inner_x0 + 2, min(img_w, gx + gw - max(8, int(gw * 0.05))))
        full_r_cov = np.mean(dy[:, inner_x0:inner_x1] > 14.0, axis=1)

        max_gap = max(28, int(gw * 0.14))
        gy0, gy1 = gy, gy + gh
        gap = 0
        for yy in range(gy, img_h):
            if full_r_cov[yy] > 0.55:
                gy1 = yy + 1
                gap = 0
            else:
                gap += 1
                if yy >= gy + gh and gap > max_gap:
                    break
        gx0, gx1 = gx, gx + gw

        # Trim tightly to grid line peaks inside [gy0..gy1, gx0..gx1]
        y_peaks = np.where(np.mean(dy[gy0:gy1, gx0:gx1] > 12.0, axis=1) > 0.35)[0]
        x_peaks = np.where(np.mean(dx[gy0:gy1, gx0:gx1] > 12.0, axis=0) > 0.35)[0]
        if len(y_peaks) < 4 or len(x_peaks) < 4:
            continue

        gy1 = gy0 + int(y_peaks[-1]) + 1
        gy0 = gy0 + int(y_peaks[0])
        gx1 = gx0 + int(x_peaks[-1]) + 1
        gx0 = gx0 + int(x_peaks[0])

        # Special check: dark-theme block-separated 5x5 grids (e.g. nonogram_9)
        dark_blk = _detect_dark_gap_blocks(gray, dy, dx, min(img_h, gy0 + 4), min(img_h, gy1 + 5), min(img_w, gx0 + 4), min(img_w, gx1 + 5))
        if dark_blk is not None:
            y_lines, x_lines = dark_blk
        else:
            r_prof_t = np.mean(dy[gy0:gy1, gx0:gx1] > 10.0, axis=1)
            c_prof_t = np.mean(dx[gy0:gy1, gx0:gx1] > 10.0, axis=0)
            n_rows = _find_finest_grid_count(r_prof_t, gy1 - gy0)
            n_cols = _find_finest_grid_count(c_prof_t, gx1 - gx0)
            if n_rows is None or n_cols is None:
                continue

            # If periodic peak found major 5-cell block count (e.g. thick black 5x5 borders hiding ultra-faint inner lines)
            # check if 5 * n_rows or 5 * n_cols has strong gradient alignment
            if n_rows <= 10 and (gy1 - gy0) / float(n_rows * 5) >= 9.0:
                r5 = n_rows * 5
                step5 = (gy1 - gy0) / float(r5)
                v5 = float(np.mean([np.max(r_prof_t[max(0, int(round(k * step5)) - 2) : min(len(r_prof_t), int(round(k * step5)) + 3)]) for k in range(1, r5)]))
                if v5 > 0.32:
                    n_rows = r5
            if n_cols <= 10 and (gx1 - gx0) / float(n_cols * 5) >= 9.0:
                c5 = n_cols * 5
                step5 = (gx1 - gx0) / float(c5)
                v5 = float(np.mean([np.max(c_prof_t[max(0, int(round(k * step5)) - 2) : min(len(c_prof_t), int(round(k * step5)) + 3)]) for k in range(1, c5)]))
                if v5 > 0.32:
                    n_cols = c5

            y_lines = _snap_uniform_lines(gy0, gy1 - gy0, n_rows, r_prof_t)
            x_lines = _snap_uniform_lines(gx0, gx1 - gx0, n_cols, c_prof_t)

        R = len(y_lines) - 1
        C = len(x_lines) - 1
        if not (3 <= R <= 55 and 3 <= C <= 55):
            continue

        grid_h = y_lines[-1] - y_lines[0]
        grid_w = x_lines[-1] - x_lines[0]
        y_clue_top = max(0, y_lines[0] - int(round(grid_h * 0.75)))
        x_clue_left = max(0, x_lines[0] - int(round(grid_w * 0.75)))
        return {
            "bgr": bgr,
            "work_gray": work,
            "y_lines": y_lines,
            "x_lines": x_lines,
            "y_clue_top": y_clue_top,
            "x_clue_left": x_clue_left,
            "subcell_mode": False,
            "n_clue_rows": 0,
            "n_clue_cols": 0,
        }

    return None


class NonogramOCR:
    """
    Multi-font template OCR specialized for Nonogram clues (both 1-digit and 2-digit numbers,
    column clues stacked vertically and row clues arranged horizontally).
    Supports light, dark, colored, gradient, muted, and unframed clue layouts,
    and rejects non-Nonogram (e.g. Sudoku) images without valid clues.
    """

    def __init__(self, use_neural_model: bool = True) -> None:
        self.templates: Dict[int, List[np.ndarray]] = {d: [] for d in range(10)}
        self._build_template_bank()
        self.neural_clf: Optional[TrainedDigitClassifier] = (
            TrainedDigitClassifier() if use_neural_model else None
        )

    def _build_template_bank(self) -> None:
        font_names = [
            "arial.ttf",
            "arialbd.ttf",
            "segoeui.ttf",
            "segoeuib.ttf",
            "calibri.ttf",
            "calibrib.ttf",
            "tahoma.ttf",
            "tahomabd.ttf",
            "verdana.ttf",
            "verdanab.ttf",
            "trebuc.ttf",
        ]
        fonts_dir = "C:/Windows/Fonts"
        for fn in font_names:
            fp = os.path.join(fonts_dir, fn)
            if not os.path.exists(fp):
                continue
            for sz in [16, 20, 24, 32, 48]:
                try:
                    font = ImageFont.truetype(fp, sz)
                except OSError:
                    continue
                for d in range(10):
                    im = Image.new("L", (80, 80), 0)
                    draw = ImageDraw.Draw(im)
                    draw.text((12, 10), str(d), fill=255, font=font)
                    arr = np.array(im)
                    for thr in [80, 130, 170]:
                        _, th = cv2.threshold(arr, thr, 255, cv2.THRESH_BINARY)
                        ys, xs = np.where(th > 0)
                        if len(xs) > 0:
                            crop = th[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
                            norm = cv2.resize(crop, (20, 28), interpolation=cv2.INTER_AREA)
                            self.templates[d].append(norm.astype(np.float32) / 255.0)

    def classify_digit_with_info(
        self, crop_bin: np.ndarray, allow_zero: bool = True
    ) -> Tuple[int, float, int, float]:
        """Returns (best_digit, best_score, runner_up_digit, runner_up_score)."""
        ys, xs = np.where(crop_bin > 0)
        if len(xs) == 0:
            return 1, 0.0, 1, 0.0
        crop = crop_bin[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
        h, w = crop.shape

        # Narrow aspect ratio or thin vertical middle stem strongly indicates '1'
        if w / float(h) < 0.42:
            return 1, 0.95, 7, 0.50

        mid = crop[int(h * 0.28) : int(h * 0.78), :]
        _, m_xs = np.where(mid > 0)
        if len(m_xs) > 0 and (np.ptp(m_xs) + 1) / float(h) < 0.25:
            return 1, 0.93, 7, 0.50

        norm = cv2.resize(crop, (20, 28), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
        center_spine = float(np.mean(norm[:, 6:14]))
        if (w / float(h) < 0.45 and center_spine > 0.88) or (w / float(h) < 0.63 and center_spine > 0.955 and h <= 14):
            return 1, 0.93, 8, 0.70

        norm_energy = float(np.sum(norm ** 2))
        digits = list(range(10) if allow_zero else range(1, 10))

        digit_best: Dict[int, float] = {}
        for d in digits:
            best_for_d = -1e9
            for tmpl in self.templates[d]:
                denom = np.sqrt(norm_energy * float(np.sum(tmpl ** 2))) + 1e-6
                score = float(np.sum(norm * tmpl)) / denom
                if score > best_for_d:
                    best_for_d = score
            digit_best[d] = best_for_d

        best_tmpl_score = max(digit_best.values())
        if self.neural_clf is not None and best_tmpl_score < 0.78:
            proba_map = self.neural_clf.predict_proba(crop, allow_zero=allow_zero)
            if proba_map is not None:
                for d in digits:
                    if allow_zero and d == 0 and digit_best.get(0, 0.0) >= 0.75:
                        continue
                    digit_best[d] = 0.30 * proba_map[d] + 0.70 * digit_best[d]

        ranked = sorted(digit_best.items(), key=lambda kv: kv[1], reverse=True)
        best_d, best_s = ranked[0]
        ru_d, ru_s = ranked[1] if len(ranked) > 1 else (best_d, 0.0)
        top_pair = {best_d, ru_d}

        # Structural disambiguation ONLY among the top-2 closest candidates
        if best_s - ru_s < 0.11:
            if top_pair == {5, 6}:
                min_left_row = min(float(np.mean(norm[rr, :6])) for rr in range(13, 21))
                if min_left_row < 0.16:
                    best_d, ru_d = 5, 6
                elif min_left_row > 0.35:
                    best_d, ru_d = 6, 5
            elif top_pair == {6, 8} and best_s - ru_s < 0.08:
                upper_right_outer = float(np.mean(norm[6:12, 15:]))
                if upper_right_outer > 0.48:
                    best_d, ru_d = 8, 6
                elif upper_right_outer < 0.30:
                    best_d, ru_d = 6, 8
            elif top_pair == {8, 9} and best_s - ru_s < 0.08:
                lower_left_corner = float(np.mean(norm[16:22, :5]))
                if lower_left_corner < 0.14:
                    best_d, ru_d = 9, 8
                elif lower_left_corner > 0.38:
                    best_d, ru_d = 8, 9
            elif top_pair == {3, 8} and best_s - ru_s < 0.08:
                mid_left_center = float(np.mean(norm[9:19, :4]))
                if mid_left_center < 0.22:
                    best_d, ru_d = 3, 8
                elif mid_left_center > 0.42:
                    best_d, ru_d = 8, 3
            elif top_pair == {1, 2} and best_s - ru_s < 0.06:
                if w / float(h) >= 0.70:
                    best_d, ru_d = 2, 1
            elif top_pair == {5, 8} and best_s - ru_s < 0.06:
                min_left_row = min(float(np.mean(norm[rr, :6])) for rr in range(13, 21))
                if min_left_row < 0.12:
                    best_d, ru_d = 5, 8
                elif min_left_row > 0.38:
                    best_d, ru_d = 8, 5

        return best_d, float(best_s), ru_d, float(ru_s)

    def _binarize_color_strip(self, strip_bgr: np.ndarray, is_row: bool) -> np.ndarray:
        """
        Color-invariant clue foreground segmentation: handles light backgrounds, gradient backgrounds,
        muted clues, orange clues, and light clue cards on dark outer margins.
        """
        if strip_bgr.size == 0 or strip_bgr.shape[0] < 4 or strip_bgr.shape[1] < 4:
            return np.zeros((strip_bgr.shape[0], strip_bgr.shape[1]), dtype=np.uint8)

        gray = cv2.cvtColor(strip_bgr, cv2.COLOR_BGR2GRAY)
        dark_outer = float(np.percentile(gray, 85)) > 175.0 and float(np.percentile(gray, 15)) < 85.0

        if dark_outer:
            card = (gray > 140).astype(np.uint8)
            card_closed = cv2.morphologyEx(card, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
            card_inner = cv2.erode(card_closed, np.ones((5, 5), np.uint8)) > 0
            light_px = strip_bgr[card_inner & (gray > 155)]
            bg_bgr = (
                np.median(light_px, axis=0).astype(np.float32)
                if len(light_px) > 10
                else np.array([235.0, 240.0, 245.0], dtype=np.float32)
            )
            dist = np.linalg.norm(strip_bgr.astype(np.float32) - bg_bgr, axis=2)
            inside_dist = dist[card_inner]
            if inside_dist.size < 12:
                return np.zeros((strip_bgr.shape[0], strip_bgr.shape[1]), dtype=np.uint8)
            max_d = float(np.partition(inside_dist.ravel(), -min(12, inside_dist.size))[-min(12, inside_dist.size)])
            if max_d < 42.0:
                return np.zeros((strip_bgr.shape[0], strip_bgr.shape[1]), dtype=np.uint8)
            thr_d = min(85.0, max(38.0, 0.24 * max_d))
            th = ((dist > thr_d) & card_inner).astype(np.uint8) * 255
        else:
            # Uniform light background (no gradient) -> crisp standard threshold preserves thin anti-aliased strokes
            bg_line = np.percentile(strip_bgr, 85, axis=0 if is_row else 1)
            bg_inner = bg_line[4:-4] if len(bg_line) > 10 else bg_line
            if float(np.median(gray)) > 195.0 and float(np.std(bg_inner)) < 14.0:
                th = (gray < 155).astype(np.uint8) * 255
            else:
                work_bgr = strip_bgr.astype(np.float32)
                if float(np.median(gray)) < 110.0:
                    work_bgr = 255.0 - work_bgr
                if is_row:
                    bg_prof = np.percentile(work_bgr, 92, axis=0, keepdims=True).astype(np.float32)
                else:
                    bg_prof = np.percentile(work_bgr, 92, axis=1, keepdims=True).astype(np.float32)
                dist = np.linalg.norm(work_bgr - bg_prof, axis=2)
                bg_luma = np.mean(bg_prof, axis=2)
                px_luma = np.mean(work_bgr, axis=2)
                k_top = min(12, dist.size)
                max_d = float(np.partition(dist.ravel(), -k_top)[-k_top]) if dist.size >= 1 else 0.0
                if max_d < 42.0:
                    return np.zeros((strip_bgr.shape[0], strip_bgr.shape[1]), dtype=np.uint8)
                thr_d = max(34.0, 0.36 * max_d)
                luma_diff = np.maximum(0.0, bg_luma - px_luma)
                max_ld = float(np.partition(luma_diff.ravel(), -k_top)[-k_top])
                luma_delta = max(18.0, 0.25 * max_ld)
                th = ((dist > thr_d) & (px_luma < bg_luma - luma_delta)).astype(np.uint8) * 255

        # Clear only continuous full-span divider lines (>90% of strip), never chopping individual digits
        for cc in range(th.shape[1]):
            if float(np.mean(th[:, cc] > 0)) > 0.90:
                th[:, cc] = 0
        for rr in range(th.shape[0]):
            if float(np.mean(th[rr, :] > 0)) > 0.90:
                th[rr, :] = 0
        return th

    def _read_subcell_number(self, cell: np.ndarray) -> Tuple[int, float, float]:
        """Reads a single clue sub-cell (possibly 1 or 2 touching digits). Returns (value, min_score, min_margin)."""
        if cell.size == 0 or int(cell.max()) - int(cell.min()) < 35:
            return 0, 1.0, 1.0

        work_cell = cell.copy()
        if float(np.median(work_cell)) < 127.0:
            work_cell = 255 - work_cell

        up = cv2.resize(work_cell, (0, 0), fx=4, fy=4, interpolation=cv2.INTER_CUBIC)
        p_min, p_max = float(np.percentile(up, 2)), float(np.percentile(up, 90))
        if p_max - p_min < 35:
            return 0, 1.0, 1.0
        thr_val = p_min + 0.55 * (p_max - p_min)
        th = (up < thr_val).astype(np.uint8) * 255

        for k in (0, 1):
            if th.shape[0] > 8:
                if float(np.mean(th[k, :] > 0)) > 0.85:
                    th[k, :] = 0
                if float(np.mean(th[-1 - k, :] > 0)) > 0.85:
                    th[-1 - k, :] = 0
            if th.shape[1] > 8:
                if float(np.mean(th[:, k] > 0)) > 0.85:
                    th[:, k] = 0
                if float(np.mean(th[:, -1 - k] > 0)) > 0.85:
                    th[:, -1 - k] = 0

        cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        boxes = sorted(
            [
                cv2.boundingRect(c)
                for c in cnts
                if cv2.boundingRect(c)[3] >= max(12, int(th.shape[0] * 0.25))
                and cv2.boundingRect(c)[2] >= 4
            ],
            key=lambda b: b[0],
        )
        if not boxes:
            return 0, 1.0, 1.0

        val = 0
        min_score = 1.0
        min_margin = 1.0
        for x, y, w, h in boxes:
            sub = th[y : y + h, x : x + w]
            if w / float(h) > 0.85 and w >= 20:
                col_sum = np.sum(sub > 0, axis=0)
                s_min, s_max = max(2, int(w * 0.30)), min(w - 2, int(w * 0.70))
                sp = s_min + int(np.argmin(col_sum[s_min:s_max]))
                d1, s1, _, ru1 = self.classify_digit_with_info(sub[:, :sp], allow_zero=(val > 0))
                d2, s2, _, ru2 = self.classify_digit_with_info(sub[:, sp:], allow_zero=True)
                val = val * 100 + d1 * 10 + d2
                min_score = min(min_score, s1, s2)
                min_margin = min(min_margin, s1 - ru1, s2 - ru2)
            else:
                d, s, _, ru = self.classify_digit_with_info(sub, allow_zero=(val > 0))
                val = val * 10 + d
                min_score = min(min_score, s)
                min_margin = min(min_margin, s - ru)

        return val, min_score, min_margin

    def _extract_digit_boxes(self, th: np.ndarray, expected_cell_dim: float) -> List[Tuple[int, int, int, int]]:
        cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        boxes: List[Tuple[int, int, int, int]] = []
        sh, sw = th.shape[:2]
        min_h = max(6, int(expected_cell_dim * 0.24))
        max_h = max(min_h + 4, int(expected_cell_dim * 0.92))
        max_w = max(18, int(expected_cell_dim * 1.65))
        for k in cnts:
            x, y, w, h = cv2.boundingRect(k)
            # Ignore narrow border line fragments flush against left/right strip edges
            if (x <= 1 or x + w >= sw - 1) and w <= 3 and h >= 2.8 * w:
                continue
            if min_h <= h <= max_h and 2 <= w <= max_w and w / float(h) <= 1.85:
                boxes.append((x, y, w, h))
        return boxes

    def extract_clues(self, img_path: str) -> Dict[str, Any]:
        bgr = cv2.imread(img_path)
        if bgr is None:
            return {"success": False, "error": "Could not read the uploaded image."}

        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        reg = detect_nonogram_regions(bgr, gray)
        if reg is None:
            return {
                "success": False,
                "error": "Could not detect a valid Nonogram grid in the image. Please crop closer to the puzzle and try again.",
            }

        work = reg["work_gray"]
        y_lines: List[int] = reg["y_lines"]
        x_lines: List[int] = reg["x_lines"]
        R = len(y_lines) - 1
        C = len(x_lines) - 1
        if not (1 <= R <= 55 and 1 <= C <= 55):
            return {
                "success": False,
                "error": f"Detected grid dimensions ({R}x{C}) are outside the supported range (1x1 to 55x55).",
            }

        y_clue_top: int = reg["y_clue_top"]
        x_clue_left: int = reg["x_clue_left"]
        avg_cell_h = (y_lines[-1] - y_lines[0]) / float(R)
        avg_cell_w = (x_lines[-1] - x_lines[0]) / float(C)

        row_clues: List[List[int]] = []
        col_clues: List[List[int]] = []
        row_scores: List[Tuple[float, float]] = []
        col_scores: List[Tuple[float, float]] = []

        if reg["subcell_mode"]:
            n_clue_cols = reg["n_clue_cols"]
            n_clue_rows = reg["n_clue_rows"]
            pad_y = max(2, int(round(avg_cell_h * 0.13)))
            pad_x = max(2, int(round(avg_cell_w * 0.13)))

            for r in range(R):
                ry0, ry1 = y_lines[r] + pad_y, y_lines[r + 1] - pad_y
                nums: List[int] = []
                r_min_s, r_min_m = 1.0, 1.0
                for cc in range(n_clue_cols):
                    cx0 = int(round(x_clue_left + cc * (x_lines[0] - x_clue_left) / float(n_clue_cols))) + pad_x
                    cx1 = int(round(x_clue_left + (cc + 1) * (x_lines[0] - x_clue_left) / float(n_clue_cols))) - pad_x
                    val, s, m = self._read_subcell_number(work[ry0:ry1, cx0:cx1])
                    if val > 0:
                        nums.append(val)
                        r_min_s = min(r_min_s, s)
                        r_min_m = min(r_min_m, m)
                row_clues.append(nums)
                row_scores.append((r_min_s, r_min_m))

            for c in range(C):
                cx0, cx1 = x_lines[c] + pad_x, x_lines[c + 1] - pad_x
                nums = []
                c_min_s, c_min_m = 1.0, 1.0
                for rc in range(n_clue_rows):
                    ry0 = int(round(y_clue_top + rc * (y_lines[0] - y_clue_top) / float(n_clue_rows))) + pad_y
                    ry1 = int(round(y_clue_top + (rc + 1) * (y_lines[0] - y_clue_top) / float(n_clue_rows))) - pad_y
                    val, s, m = self._read_subcell_number(work[ry0:ry1, cx0:cx1])
                    if val > 0:
                        nums.append(val)
                        c_min_s = min(c_min_s, s)
                        c_min_m = min(c_min_m, m)
                col_clues.append(nums)
                col_scores.append((c_min_s, c_min_m))
        else:
            pad_strip = 2 if min(avg_cell_h, avg_cell_w) >= 20 else 1
            # Extract per row strip
            for r in range(R):
                ry0 = max(0, y_lines[r] + pad_strip)
                ry1 = min(bgr.shape[0], y_lines[r + 1] - pad_strip)
                strip_bgr = bgr[ry0:ry1, x_clue_left : max(x_clue_left, x_lines[0] - pad_strip)]
                strip = self._binarize_color_strip(strip_bgr, is_row=True)
                boxes = sorted(self._extract_digit_boxes(strip, avg_cell_h), key=lambda b: b[0])
                upscale = 2 if (boxes and max(b[3] for b in boxes) < 12) else 1
                strip_cls = (
                    cv2.resize(strip, (0, 0), fx=upscale, fy=upscale, interpolation=cv2.INTER_CUBIC)
                    if upscale > 1
                    else strip
                )

                expanded: List[Tuple[int, int, int, float, float]] = []
                for x, y, w, h in boxes:
                    sub = strip_cls[y * upscale : (y + h) * upscale, x * upscale : (x + w) * upscale]
                    _, sub_th = cv2.threshold(sub, 127, 255, cv2.THRESH_BINARY) if upscale > 1 else (0, sub)
                    if w / float(h) > 0.90 and w >= 12:
                        col_sum = np.sum(sub_th > 0, axis=0)
                        sw = sub_th.shape[1]
                        s_min, s_max = max(2, int(sw * 0.28)), min(sw - 2, int(sw * 0.72))
                        sp = s_min + int(np.argmin(col_sum[s_min:s_max]))
                        d1, s1, _, ru1 = self.classify_digit_with_info(sub_th[:, :sp], allow_zero=(len(expanded) > 0))
                        d2, s2, _, ru2 = self.classify_digit_with_info(sub_th[:, sp:], allow_zero=True)
                        mid_x = x + w // 2
                        expanded.append((x, mid_x, d1, s1, s1 - ru1))
                        expanded.append((mid_x, x + w, d2, s2, s2 - ru2))
                    else:
                        d, s, _, ru = self.classify_digit_with_info(sub_th, allow_zero=(len(expanded) > 0))
                        expanded.append((x, x + w, d, s, s - ru))

                med_h = float(np.median([b[3] for b in boxes])) if boxes else 10.0
                nums = []
                r_min_s, r_min_m = 1.0, 1.0
                gap_thr = max(4.5, 0.36 * med_h)

                for x0_d, x1_d, d, s, m in expanded:
                    r_min_s = min(r_min_s, s)
                    r_min_m = min(r_min_m, m)
                    if (
                        nums
                        and 0 < nums[-1][0] < 10
                        and (x0_d - nums[-1][1]) <= gap_thr
                        and (nums[-1][0] * 10 + d) <= C
                    ):
                        nums[-1] = (nums[-1][0] * 10 + d, x1_d)
                    else:
                        if d > 0 or not nums:
                            nums.append((d, x1_d))

                row_clues.append([v for v, _ in nums if v > 0])
                row_scores.append((r_min_s, r_min_m))

            # Extract per col strip
            for c in range(C):
                cx0 = max(0, x_lines[c] + pad_strip)
                cx1 = min(bgr.shape[1], x_lines[c + 1] - pad_strip)
                strip_bgr = bgr[y_clue_top : max(y_clue_top, y_lines[0] - pad_strip), cx0:cx1]
                strip = self._binarize_color_strip(strip_bgr, is_row=False)
                boxes = self._extract_digit_boxes(strip, avg_cell_w)
                boxes = sorted(boxes, key=lambda b: b[1] + b[3] * 0.5)

                levels: List[Tuple[float, List[Tuple[int, int, int, int]]]] = []
                for b in boxes:
                    cy = b[1] + b[3] * 0.5
                    if levels and abs(cy - levels[-1][0]) <= max(5.0, b[3] * 0.55):
                        levels[-1][1].append(b)
                    else:
                        levels.append((cy, [b]))

                upscale = 2 if (boxes and max(b[3] for b in boxes) < 12) else 1
                strip_cls = (
                    cv2.resize(strip, (0, 0), fx=upscale, fy=upscale, interpolation=cv2.INTER_CUBIC)
                    if upscale > 1
                    else strip
                )

                nums_col: List[int] = []
                c_min_s, c_min_m = 1.0, 1.0
                for _, lboxes in levels:
                    lboxes = sorted(lboxes, key=lambda b: b[0])
                    val = 0
                    for x, y, w, h in lboxes:
                        sub = strip_cls[y * upscale : (y + h) * upscale, x * upscale : (x + w) * upscale]
                        _, sub_th = cv2.threshold(sub, 127, 255, cv2.THRESH_BINARY) if upscale > 1 else (0, sub)
                        if w / float(h) > 0.90 and w >= 12:
                            col_sum = np.sum(sub_th > 0, axis=0)
                            sw = sub_th.shape[1]
                            s_min, s_max = max(2, int(sw * 0.28)), min(sw - 2, int(sw * 0.72))
                            sp = s_min + int(np.argmin(col_sum[s_min:s_max]))
                            d1, s1, _, ru1 = self.classify_digit_with_info(sub_th[:, :sp], allow_zero=(val > 0))
                            d2, s2, _, ru2 = self.classify_digit_with_info(sub_th[:, sp:], allow_zero=True)
                            val = val * 100 + d1 * 10 + d2
                            c_min_s = min(c_min_s, s1, s2)
                            c_min_m = min(c_min_m, s1 - ru1, s2 - ru2)
                        else:
                            d, s, _, ru = self.classify_digit_with_info(sub_th, allow_zero=(val > 0))
                            val = val * 10 + d
                            c_min_s = min(c_min_s, s)
                            c_min_m = min(c_min_m, s - ru)
                    if val > 0:
                        nums_col.append(val)

                col_clues.append(nums_col)
                col_scores.append((c_min_s, c_min_m))

        row_sum = sum(sum(r) for r in row_clues)
        col_sum = sum(sum(c) for c in col_clues)
        non_empty_rows = sum(1 for r in row_clues if r)
        non_empty_cols = sum(1 for c in col_clues if c)

        # Reject fake/decoy grids (such as Sudoku) where no valid row/column clue header numbers exist
        if non_empty_rows == 0 or non_empty_cols == 0 or row_sum == 0 or col_sum == 0:
            return {
                "success": False,
                "error": "No valid Nonogram row/column clues were detected outside the grid. Please ensure this is a Nonogram puzzle.",
            }

        uncertain_rows: List[int] = [
            r for r, (s, _) in enumerate(row_scores) if row_clues[r] and s < 0.74
        ]
        uncertain_cols: List[int] = [
            c for c, (s, _) in enumerate(col_scores) if col_clues[c] and s < 0.74
        ]

        if row_sum != col_sum:
            for r, (s, m) in enumerate(row_scores):
                if row_clues[r] and (m < 0.06 or s < 0.82) and r not in uncertain_rows:
                    uncertain_rows.append(r)
            for c, (s, m) in enumerate(col_scores):
                if col_clues[c] and (m < 0.06 or s < 0.82) and c not in uncertain_cols:
                    uncertain_cols.append(c)

        return {
            "success": True,
            "rows": int(R),
            "cols": int(C),
            "row_clues": row_clues,
            "col_clues": col_clues,
            "uncertain_rows": sorted(uncertain_rows),
            "uncertain_cols": sorted(uncertain_cols),
            "row_total": int(row_sum),
            "col_total": int(col_sum),
        }
