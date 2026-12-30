import os
import subprocess
import sys
import tempfile
import time
from typing import Any, Dict, Iterator, List, Optional, Tuple
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

PACKAGE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from ocr.board_locator import NonogramBoardLocator, straighten_board
from ocr.clue_ensemble import ClueEnsemble, fuse_ensemble
from ocr.clue_reader import ClueStripReader, FusionResult, _doubtful_lines, fuse_clues, greedy_decode
from ocr.deskew import refit_printed_lattice, straighten_board_image
from ocr.digit_cnn import NonogramDigitCNN, prepare_cnn_digit_canvas
from ocr.features import (
    DEFAULT_MODEL_PATH,
    TrainedDigitClassifier,
    get_digit_template_bank,
    get_digit_template_matrices,
)
from ocr.layout_detector import get_layout_detector

NONOGRAM_MODEL_PATH = os.path.join(os.path.dirname(DEFAULT_MODEL_PATH), "nonogram_digit_model.npz")
NONOGRAM_CLUE_ROWS_PATH = os.path.join(os.path.dirname(DEFAULT_MODEL_PATH), "nonogram_clue_rows.onnx")
NONOGRAM_CLUE_COLS_PATH = os.path.join(os.path.dirname(DEFAULT_MODEL_PATH), "nonogram_clue_cols.onnx")
NONOGRAM_CORNER_PATH = os.path.join(os.path.dirname(DEFAULT_MODEL_PATH), "nonogram_corner.onnx")
NONOGRAM_LINES_PATH = os.path.join(os.path.dirname(DEFAULT_MODEL_PATH), "nonogram_lines.onnx")
NONOGRAM_CLUE2_ROWS_PATH = os.path.join(os.path.dirname(DEFAULT_MODEL_PATH), "nonogram_clue2_rows.onnx")
NONOGRAM_CLUE2_COLS_PATH = os.path.join(os.path.dirname(DEFAULT_MODEL_PATH), "nonogram_clue2_cols.onnx")
# Time budget for trying other grid positions when the first reading does not hold together (0 = never retry)
GRID_RETRY_SECONDS = float(os.environ.get("NONOGRAM_GRID_RETRY_SECONDS", "4.0"))
NONOGRAM_SOLVER_BIN = os.path.join(
    PACKAGE_DIR, "solvers", "nonogram_solver.exe" if os.name == "nt" else "nonogram_solver"
)


def _line_clues_fit(clues: List[int], line_len: int) -> bool:
    """True iff all clue blocks + minimum 1-cell gaps fit within `line_len`."""
    if not clues:
        return True
    return all(0 < v <= line_len for v in clues) and (sum(clues) + len(clues) - 1 <= line_len)


def _can_solve_nonogram(
    row_clues: List[List[int]],
    col_clues: List[List[int]],
    timeout_sec: float = 0.35,
) -> Optional[bool]:
    """
    Verify puzzle solvability using the C++ nonogram solver binary.
    Returns True if SOLVED, False if NO_SOLUTION / invalid capacity, or None if binary unavailable / timeout.
    """
    R, C = len(row_clues), len(col_clues)
    if R == 0 or C == 0:
        return False
    if sum(sum(r) for r in row_clues) != sum(sum(c) for c in col_clues):
        return False
    if any(not _line_clues_fit(r, C) for r in row_clues):
        return False
    if any(not _line_clues_fit(c, R) for c in col_clues):
        return False
    if not os.path.isfile(NONOGRAM_SOLVER_BIN):
        return None

    lines = [f"{R} {C}"]
    for r in row_clues:
        clean = [int(x) for x in r if x > 0]
        lines.append(f"{len(clean)} " + " ".join(map(str, clean)) if clean else "0")
    for c in col_clues:
        clean = [int(x) for x in c if x > 0]
        lines.append(f"{len(clean)} " + " ".join(map(str, clean)) if clean else "0")

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8") as tf:
            tf.write("\n".join(lines) + "\n")
            tmp_path = tf.name
        proc = subprocess.run(
            [NONOGRAM_SOLVER_BIN, tmp_path],
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            check=False,
        )
        first_line = next((ln.strip() for ln in proc.stdout.splitlines() if ln.strip()), "")
        if first_line.startswith("SOLVED"):
            return True
        if proc.returncode != 0 or "NO_SOLUTION" in proc.stdout or "INVALID" in proc.stdout:
            return False
        return None
    except Exception:
        return None
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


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
    tol = 1 if n_cells >= 25 else 2
    for k in range(n_cells + 1):
        rel = int(round(k * step))
        lo = max(0, rel - tol)
        hi = min(len(prof), rel + tol + 1)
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


def _lattice_diff(prof: np.ndarray, p0: int, p1: int, n: int) -> float:
    span = p1 - p0
    if n < 3 or span < n * 8:
        return -1.0
    st = span / float(n)
    pts = [
        float(np.max(prof[max(0, int(round(p0 + k * st)) - 2) : min(len(prof), int(round(p0 + k * st)) + 3)]))
        for k in range(1, n)
    ]
    mids = [
        float(np.median(prof[int(round(p0 + (k + 0.25) * st)) : int(round(p0 + (k + 0.75) * st)) + 1]))
        for k in range(n)
        if int(round(p0 + (k + 0.75) * st)) > int(round(p0 + (k + 0.25) * st))
    ]
    return float(np.median(pts)) - (float(np.median(mids)) if mids else 0.0)


def _extend_vertical_region(
    dy: np.ndarray, dx: np.ndarray, gy0: int, gy1: int, gx0: int, gx1: int, img_h: int
) -> Tuple[int, int]:
    """Extend vertically along faint/dark-block grid lines when detected box is much wider than tall."""
    cur_w, cur_h = gx1 - gx0, gy1 - gy0
    if cur_h >= 0.85 * cur_w or cur_w < 12:
        return gy0, gy1
    row_h_cov = np.mean(dy[:, gx0 + 4 : gx1 - 4] > 8.0, axis=1)
    c_tmp = np.mean(dx[gy0:gy1, gx0:gx1] > 10.0, axis=0)
    nc_e = _find_finest_grid_count(c_tmp, cur_w) or 10
    est_s = cur_w / float(nc_e)
    for _ in range(1, nc_e + 2):
        ty = int(round(gy1 - 1 + est_s))
        if ty >= img_h - 2 or ty - gy0 > cur_w * 1.12:
            break
        win = row_h_cov[max(0, ty - 5) : min(img_h, ty + 6)]
        if len(win) > 0 and float(np.max(win)) > 0.40:
            gy1 = max(0, ty - 5) + int(np.argmax(win)) + 1
        else:
            break
    if (gy1 - gy0) < 0.85 * cur_w:
        for _ in range(1, nc_e + 2):
            ty = int(round(gy0 - est_s))
            if ty < 4 or (gy1 - ty) > cur_w * 1.12:
                break
            win = row_h_cov[max(0, ty - 5) : min(img_h, ty + 6)]
            if len(win) > 0 and float(np.max(win)) > 0.35:
                gy0 = max(0, ty - 5) + int(np.argmax(win))
            else:
                break
    return gy0, gy1


def _trim_tl_blank_corner(
    dy: np.ndarray, dx: np.ndarray, gy0: int, gy1: int, gx0: int, gx1: int, img_h: int, img_w: int
) -> Tuple[int, int]:
    """Trim unlined blank top-left clue header corner when grid includes integrated header table."""
    r_strong = _cluster_1d(np.where(np.mean(dy[gy0:gy1, gx0:gx1] > 14.0, axis=1) > 0.65)[0], min_dist=8)
    c_strong = _cluster_1d(np.where(np.mean(dx[gy0:gy1, gx0:gx1] > 14.0, axis=0) > 0.65)[0], min_dist=8)
    if len(r_strong) <= 2 or len(c_strong) <= 2:
        return gy0, gx0
    r_diffs = np.diff(r_strong)
    c_diffs = np.diff(c_strong)
    min_tl_h = max(28.0, 1.48 * (float(np.median(r_diffs[1:])) if len(r_diffs) > 1 else 25.0))
    min_tl_w = max(28.0, 1.48 * (float(np.median(c_diffs[1:])) if len(c_diffs) > 1 else 25.0))
    r_bases = [0] + [int(r) for r in r_strong[:2] if 0 < int(r) <= 26]
    c_bases = [0] + [int(c) for c in c_strong[:2] if 0 < int(c) <= 26]
    for ri in range(1, min(len(r_strong), 8)):
        yc = gy0 + int(r_strong[ri])
        if not (min_tl_h <= yc - gy0 < 0.45 * (gy1 - gy0)):
            continue
        for ci in range(1, min(len(c_strong), 8)):
            xc = gx0 + int(c_strong[ci])
            if not (min_tl_w <= xc - gx0 < 0.45 * (gx1 - gx0)):
                continue
            cont_r = float(np.max(np.mean(dy[max(0, yc - 2) : min(img_h, yc + 3), xc + 4 : gx1 - 4] > 14.0, axis=1))) if gx1 - xc > 12 else 0.0
            cont_c = float(np.max(np.mean(dx[yc + 4 : gy1 - 4, max(0, xc - 2) : min(img_w, xc + 3)] > 14.0, axis=0))) if gy1 - yc > 12 else 0.0
            if cont_r <= 0.55 or cont_c <= 0.55:
                continue
            for rb in r_bases:
                yb = gy0 + rb
                if yc - yb < 26:
                    continue
                for cb in c_bases:
                    xb = gx0 + cb
                    if xc - xb < 26:
                        continue
                    max_r = float(np.max(np.mean(dy[yb + 4 : yc - 4, xb + 4 : xc - 4] > 6.0, axis=1)))
                    max_c = float(np.max(np.mean(dx[yb + 4 : yc - 4, xb + 4 : xc - 4] > 6.0, axis=0)))
                    if max_r < 0.15 and max_c < 0.15:
                        return yc, xc
    return gy0, gx0


def _trim_outer_blank_bands(dy: np.ndarray, dx: np.ndarray, gy0: int, gy1: int, gx0: int, gx1: int) -> Tuple[int, int]:
    """Trim narrow unlined outer clue/frame bands without cropping real unsolved square columns."""
    for _ in range(3):
        cur_w, cur_h = gx1 - gx0, gy1 - gy0
        c_s = _cluster_1d(np.where(np.mean(dx[gy0:gy1, gx0:gx1] > 12.0, axis=0) > 0.45)[0], min_dist=8)
        mid_dy = float(np.mean(dy[gy0 + 3 : gy1 - 3, gx0 + int(cur_w * 0.25) : gx0 + int(cur_w * 0.75)] > 12.0))
        if len(c_s) >= 2 and c_s[1] - c_s[0] >= 10:
            b_dy = float(np.mean(dy[gy0 + 3 : gy1 - 3, gx0 + c_s[0] + 3 : gx0 + c_s[1] - 3] > 12.0)) if c_s[1] - c_s[0] > 8 else 1.0
            nw = gx1 - (gx0 + int(c_s[1]))
            improves_sq = cur_w > 1.06 * cur_h and abs(nw - cur_h) < 0.55 * abs(cur_w - cur_h) and b_dy < 0.58 * max(0.05, mid_dy)
            if (b_dy < 0.015 or improves_sq) and nw > 0.72 * cur_h:
                gx0 = gx0 + int(c_s[1])
                continue
        if len(c_s) >= 2 and c_s[-1] - c_s[-2] >= 10:
            b_dy = float(np.mean(dy[gy0 + 3 : gy1 - 3, gx0 + c_s[-2] + 3 : gx0 + c_s[-1] - 3] > 12.0)) if c_s[-1] - c_s[-2] > 8 else 1.0
            nw = (gx0 + int(c_s[-2]) + 1) - gx0
            improves_sq = cur_w > 1.06 * cur_h and abs(nw - cur_h) < 0.55 * abs(cur_w - cur_h) and b_dy < 0.58 * max(0.05, mid_dy)
            if (b_dy < 0.015 or improves_sq) and nw > 0.72 * cur_h:
                gx1 = gx0 + int(c_s[-2]) + 1
                continue
        break
    return gx0, gx1


def _trim_unsubdivided_clue_margin(dy: np.ndarray, dx: np.ndarray, gy0: int, gy1: int, gx0: int, gx1: int) -> Tuple[int, int]:
    """Trim an extra rectangular clue header row/col block (no internal grid lines or lattice mismatch)."""
    cw, ch = gx1 - gx0, gy1 - gy0
    nr_cur = _find_finest_grid_count(np.mean(dy[gy0:gy1, gx0:gx1] > 10.0, axis=1), ch)
    if cw > 1.15 * ch:
        pks = _cluster_1d(np.where(np.mean(dx[gy0:gy1, :] > 12.0, axis=0) > 0.55)[0], min_dist=8)
        for xc in pks:
            if not (gx0 + 16 <= xc <= gx1 - int(0.60 * ch)):
                continue
            nw = gx1 - xc
            if abs(nw - ch) > 0.16 * ch:
                continue
            band = np.mean(dx[gy0:gy1, gx0 + 4 : xc - 4] > 12.0, axis=0) if xc - gx0 > 12 else np.array([1.0])
            no_inner = float(np.max(band)) < 0.65 and float(np.mean(band > 0.45)) < 0.16
            lat_gain = False
            if nr_cur and 3 <= nr_cur <= 25:
                prof_c = np.mean(dx[gy0:gy1, :] > 10.0, axis=0)
                st_t = nw / float(nr_cur)
                pts_t = [float(np.max(prof_c[max(0, int(round(xc + k * st_t)) - 2) : min(len(prof_c), int(round(xc + k * st_t)) + 3)])) for k in range(1, nr_cur)]
                d_trim = _lattice_diff(prof_c, xc, gx1, nr_cur)
                d_full = _lattice_diff(prof_c, gx0, gx1, nr_cur + 1)
                if d_trim > d_full + 0.08 and d_trim > 0.30 and min(pts_t) > 0.65:
                    lat_gain = True
            if no_inner or lat_gain:
                gx0 = int(xc)
                break
    if ch > 1.15 * cw:
        pks = _cluster_1d(np.where(np.mean(dy[:, gx0:gx1] > 12.0, axis=1) > 0.55)[0], min_dist=8)
        for yc in pks:
            if not (gy0 + 16 <= yc <= gy1 - int(0.60 * cw)):
                continue
            nh = gy1 - yc
            if abs(nh - cw) > 0.16 * cw:
                continue
            band = np.mean(dy[gy0 + 4 : yc - 4, gx0:gx1] > 12.0, axis=1) if yc - gy0 > 12 else np.array([1.0])
            if float(np.max(band)) < 0.65 and float(np.mean(band > 0.45)) < 0.16:
                gy0 = int(yc)
                break
    return gy0, gx0


def _refine_5x_subdivision(prof: np.ndarray, total_span: int, count: int, ortho_cell: float) -> int:
    """Promote macro 5x5 block count to 5*count only when subcells are near-square with real inner borders."""
    if count <= 10 and total_span / float(count * 5) >= 9.0:
        c5 = count * 5
        step5 = total_span / float(c5)
        if 0.68 <= step5 / ortho_cell <= 1.48:
            non5 = [
                float(np.max(prof[max(0, int(round(k * step5)) - 2) : min(len(prof), int(round(k * step5)) + 3)]))
                for k in range(1, c5)
                if k % 5 != 0
            ]
            if non5 and float(np.median(non5)) > 0.25 and float(np.mean(non5)) > 0.32:
                return c5
    return count


def _trim_top_ui_header_gap(
    bgr: np.ndarray, y_lines: List[int], x_lines: List[int], y_clue_top: int
) -> int:
    """
    On full mobile/web screenshots, stop `y_clue_top` below any wide blank separator band
    above the column clues so app headers, hearts, titles, and status bars aren't OCR'd as clues.
    """
    y0 = y_lines[0]
    x0, x1 = x_lines[0], x_lines[-1]
    if y0 - y_clue_top <= 24 or x1 - x0 <= 20:
        return y_clue_top

    cell_h = (y_lines[-1] - y0) / float(max(1, len(y_lines) - 1))
    min_gap = max(14, int(round(0.45 * cell_h)))
    if y0 - y_clue_top <= min_gap + 10:
        return y_clue_top

    # Sample top-left blank corner background right outside the clue strips
    cx0, cx1 = max(0, x0 - max(18, int(round(cell_h * 0.7)))), max(2, x0 - 3)
    cy0, cy1 = max(0, y0 - max(18, int(round(cell_h * 0.7)))), max(2, y0 - 3)
    if cx1 > cx0 and cy1 > cy0:
        corner_bg = np.median(bgr[cy0:cy1, cx0:cx1], axis=(0, 1)).astype(np.float32)
    else:
        corner_bg = np.median(bgr[y_clue_top : min(y0, y_clue_top + 12), x0:x1], axis=(0, 1)).astype(np.float32)

    strip = bgr[y_clue_top:y0, x0:x1].astype(np.float32)
    diff = np.max(np.abs(strip - corner_bg.reshape(1, 1, 3)), axis=2)
    row_active = np.mean(diff > 10.0, axis=1) > 0.03

    # Walk upward from y0: once we've seen the column clue band, stop at the first wide blank gap
    # ONLY if there is non-blank UI content above that gap (status bar / hearts / title).
    active_seen = 0
    blank_run = 0
    for rel_y in range(len(row_active) - 1, -1, -1):
        if row_active[rel_y]:
            active_seen += 1
            blank_run = 0
        else:
            if active_seen >= max(6, int(round(0.30 * cell_h))):
                blank_run += 1
                if blank_run >= min_gap:
                    if int(np.sum(row_active[: rel_y + 1])) >= 4:
                        gap_bottom = y_clue_top + rel_y + blank_run
                        pad_above = max(6, int(round(cell_h * 0.22)))
                        return max(y_clue_top, gap_bottom - pad_above)
                    return y_clue_top
    return y_clue_top


def _pass2_grid_search(
    bgr: np.ndarray,
    gray: np.ndarray,
    work: np.ndarray,
    dx: np.ndarray,
    dy: np.ndarray,
    edge_thr: float = 14.0,
    prof_thr: float = 10.0,
    allow_small_rc: bool = True,
) -> Optional[Dict[str, Any]]:
    """Universal Color-Gradient 2D Grid Intersection Detector at configurable edge/profile thresholds."""
    img_h, img_w = gray.shape[:2]
    eb_x = (dx > edge_thr).astype(np.uint8)
    eb_y = (dy > edge_thr).astype(np.uint8)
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

        inner_x0 = min(img_w - 1, gx + max(8, int(gw * 0.05)))
        inner_x1 = max(inner_x0 + 2, min(img_w, gx + gw - max(8, int(gw * 0.05))))
        full_r_cov = np.mean(dy[:, inner_x0:inner_x1] > edge_thr, axis=1)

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

        peak_thr = max(4.0, edge_thr - 2.0)
        y_peaks = np.where(np.mean(dy[gy0:gy1, gx0:gx1] > peak_thr, axis=1) > 0.35)[0]
        x_peaks = np.where(np.mean(dx[gy0:gy1, gx0:gx1] > peak_thr, axis=0) > 0.35)[0]
        if len(y_peaks) < 4 or len(x_peaks) < 4:
            continue

        gy1 = gy0 + int(y_peaks[-1]) + 1
        gy0 = gy0 + int(y_peaks[0])
        gx1 = gx0 + int(x_peaks[-1]) + 1
        gx0 = gx0 + int(x_peaks[0])
        orig_gy0, orig_gx0 = gy0, gx0

        gy0, gy1 = _extend_vertical_region(dy, dx, gy0, gy1, gx0, gx1, img_h)
        gy0, gx0 = _trim_tl_blank_corner(dy, dx, gy0, gy1, gx0, gx1, img_h, img_w)
        gx0, gx1 = _trim_outer_blank_bands(dy, dx, gy0, gy1, gx0, gx1)
        gy0, gx0 = _trim_unsubdivided_clue_margin(dy, dx, gy0, gy1, gx0, gx1)

        cur_w, cur_h = gx1 - gx0, gy1 - gy0
        if cur_h > 1.08 * cur_w and cur_w > 12:
            r_high = _cluster_1d(np.where(np.mean(dy[gy0:gy1, gx0 + 4 : gx1 - 4] > edge_thr, axis=1) > 0.70)[0], min_dist=8)
            mid_v_den = float(np.mean(dx[gy0 + cur_h // 3 : gy0 + (2 * cur_h) // 3, gx0 + 4 : gx1 - 4] > edge_thr))
            top_edge_str = float(np.mean(dy[max(0, gy0 - 2) : min(img_h, gy0 + 3), gx0 + 4 : gx1 - 4] > edge_thr))
            bot_edge_str = float(np.mean(dy[max(0, gy1 - 3) : min(img_h, gy1 + 2), gx0 + 4 : gx1 - 4] > edge_thr))
            best_ri, best_diff = None, 1e9
            for ri in r_high:
                if 16 <= ri <= int(0.38 * cur_h):
                    d = abs((gy1 - (gy0 + int(ri))) - cur_w)
                    if d <= 0.12 * cur_w and d < best_diff:
                        best_diff, best_ri = d, int(ri)
            trimmed_bot = False
            # Only trim bottom excess when bottom has weak vertical grid lines and lacks a solid outer bottom frame
            for ri in r_high:
                if int(0.62 * cur_h) <= ri <= cur_h - 16:
                    nh_b = int(ri)
                    if abs(nh_b - cur_w) <= 0.12 * cur_w:
                        bot_v_den = float(np.mean(dx[gy0 + int(ri) + 4 : max(gy0 + int(ri) + 5, gy1 - 3), gx0 + 4 : gx1 - 4] > edge_thr))
                        if bot_v_den < 0.38 * max(0.03, mid_v_den) and bot_edge_str < 0.70:
                            gy1 = gy0 + int(ri) + 1
                            trimmed_bot = True
                            break
            if not trimmed_bot and best_ri is not None:
                cut_top_str = float(np.mean(dy[max(0, gy0 + best_ri - 2) : min(img_h, gy0 + best_ri + 3), gx0 + 4 : gx1 - 4] > edge_thr))
                top_v_den = float(np.mean(dx[gy0 + 4 : gy0 + best_ri - 3, gx0 + 4 : gx1 - 4] > edge_thr))
                if top_v_den < 0.45 * max(0.04, mid_v_den) or (top_edge_str < 0.50 and cut_top_str >= 0.65):
                    gy0 += best_ri

        gy0, gx0 = _trim_unsubdivided_clue_margin(dy, dx, gy0, gy1, gx0, gx1)

        dark_blk = _detect_dark_gap_blocks(gray, dy, dx, min(img_h, gy0 + 4), min(img_h, gy1 + 5), min(img_w, gx0 + 4), min(img_w, gx1 + 5))
        if dark_blk is not None:
            y_lines, x_lines = dark_blk
        else:
            r_prof_t = np.mean(dy[gy0:gy1, gx0:gx1] > prof_thr, axis=1)
            c_prof_t = np.mean(dx[gy0:gy1, gx0:gx1] > prof_thr, axis=0)
            n_rows = _find_finest_grid_count(r_prof_t, gy1 - gy0)
            n_cols = _find_finest_grid_count(c_prof_t, gx1 - gx0)
            if n_rows is None or n_cols is None:
                continue

            n_rows = _refine_5x_subdivision(r_prof_t, gy1 - gy0, n_rows, (gx1 - gx0) / float(n_cols))
            n_cols = _refine_5x_subdivision(c_prof_t, gx1 - gx0, n_cols, (gy1 - gy0) / float(n_rows))

            # If faint empty-cell dividers gave n_rows != n_cols inside a near-square box (#3_sand8x8: 7 vs 8),
            # cross-check with periodic lattice scoring at softer orthogonal edge threshold.
            box_gh, box_gw = gy1 - gy0, gx1 - gx0
            if n_rows != n_cols and 0.86 <= (box_gh / float(max(1, box_gw))) <= 1.16:
                dy_sub = dy[gy0:gy1, gx0:gx1]
                dx_sub = dx[gy0:gy1, gx0:gx1]
                r_lat = _score_axis_lattice(np.mean(dy_sub > 4.5, axis=1), box_gh)
                c_lat = _score_axis_lattice(np.mean(dx_sub > 4.5, axis=0), box_gw)
                if r_lat and c_lat:
                    n_best_sq = None
                    for nr_l, rs_l in r_lat[:3]:
                        for nc_l, cs_l in c_lat[:3]:
                            if nr_l == nc_l and 0.88 <= (box_gh / float(nr_l)) / max(1e-6, box_gw / float(nc_l)) <= 1.14:
                                cand_sc = rs_l + cs_l
                                if n_best_sq is None or cand_sc > n_best_sq[0]:
                                    n_best_sq = (cand_sc, nr_l)
                    if n_best_sq is not None and (n_best_sq[1] in (n_rows, n_cols) or abs(n_rows - n_cols) == 1):
                        n_rows = n_cols = n_best_sq[1]

            y_lines = _snap_uniform_lines(gy0, gy1 - gy0, n_rows, r_prof_t)
            x_lines = _snap_uniform_lines(gx0, gx1 - gx0, n_cols, c_prof_t)

        R = len(y_lines) - 1
        C = len(x_lines) - 1

        # On boards with soft/gap row borders (#3_sand8x8: 7 vs 8), recover clustered edge peaks
        if R == C - 1 and (x_lines[-1] - x_lines[0]) > 0:
            gx_a, gx_b = x_lines[0], x_lines[-1]
            gy_a, gy_b = y_lines[0], y_lines[-1]
            cw_e = (gx_b - gx_a) / float(C)
            r_prof_e = np.mean(dy[gy_a:gy_b, gx_a:gx_b] > max(13.5, edge_thr), axis=1)
            r_cls = _cluster_1d(np.where(r_prof_e > 0.35)[0], min_dist=max(12, int(round(0.55 * cw_e))))
            if len(r_cls) == C:
                r_soft = np.mean(dy[gy_a:gy_b, gx_a:gx_b] > max(4.5, edge_thr * 0.45), axis=1)
                for k_i in range(len(r_cls) - 1):
                    span_i = r_cls[k_i + 1] - r_cls[k_i]
                    if 1.75 * cw_e <= span_i <= 2.35 * cw_e:
                        s0 = r_cls[k_i] + int(round(0.32 * span_i))
                        s1 = r_cls[k_i] + int(round(0.68 * span_i))
                        if s1 > s0 and float(np.max(r_soft[s0:s1])) > 0.28:
                            mid_p = s0 + int(np.argmax(r_soft[s0:s1]))
                            r_cls = r_cls[: k_i + 1] + [mid_p] + r_cls[k_i + 1 :]
                            break
            if len(r_cls) == C + 1:
                r_df = np.diff(r_cls)
                if np.all((r_df >= 0.65 * cw_e) & (r_df <= 1.38 * cw_e)):
                    y_lines = [gy_a + int(r) for r in r_cls]
        elif C == R - 1 and (y_lines[-1] - y_lines[0]) > 0:
            gx_a, gx_b = x_lines[0], x_lines[-1]
            gy_a, gy_b = y_lines[0], y_lines[-1]
            ch_e = (gy_b - gy_a) / float(R)
            c_cls = _cluster_1d(
                np.where(np.mean(dx[gy_a:gy_b, gx_a:gx_b] > edge_thr, axis=0) > 0.45)[0],
                min_dist=max(12, int(round(0.55 * ch_e))),
            )
            if len(c_cls) == R + 1:
                c_df = np.diff(c_cls)
                if np.all((c_df >= 0.65 * ch_e) & (c_df <= 1.38 * ch_e)):
                    x_lines = [gx_a + int(c) for c in c_cls]

        R = len(y_lines) - 1
        C = len(x_lines) - 1
        if not (3 <= R <= 55 and 3 <= C <= 55):
            continue
        if not allow_small_rc and (R < 5 or C < 5):
            continue

        grid_h = y_lines[-1] - y_lines[0]
        grid_w = x_lines[-1] - x_lines[0]
        cell_h_n = grid_h / float(R)
        cell_w_n = grid_w / float(C)
        y_clue_top = max(0, y_lines[0] - int(round(grid_h * 0.75)))
        x_clue_left = max(0, x_lines[0] - int(round(grid_w * 0.75)))
        if orig_gy0 < y_lines[0] - 12:
            above_digits = False
            if orig_gy0 >= 14 and (y_lines[0] - orig_gy0) < int(round(cell_h_n * 1.45)):
                band_above = bgr[max(0, orig_gy0 - 20) : orig_gy0 - 2, x_lines[0] : x_lines[-1]].astype(np.float32)
                card_below = bgr[orig_gy0 + 2 : min(img_h, y_lines[0] - 2), x_lines[0] : x_lines[-1]].astype(np.float32)
                if band_above.size > 0 and card_below.size > 0:
                    bg_ab = np.percentile(band_above, 85, axis=(0, 1))
                    if float(np.mean(np.max(np.abs(band_above - bg_ab), axis=2) > 45.0)) > 0.015:
                        above_digits = True
            if not above_digits:
                y_clue_top = max(y_clue_top, orig_gy0)
        if orig_gx0 < x_lines[0] - 12:
            left_digits = False
            if orig_gx0 >= 14 and (x_lines[0] - orig_gx0) < int(round(cell_w_n * 1.45)):
                band_left = bgr[y_lines[0] : y_lines[-1], max(0, orig_gx0 - 20) : orig_gx0 - 2].astype(np.float32)
                if band_left.size > 0:
                    bg_lf = np.percentile(band_left, 85, axis=(0, 1))
                    if float(np.mean(np.max(np.abs(band_left - bg_lf), axis=2) > 45.0)) > 0.015:
                        left_digits = True
            if not left_digits:
                x_clue_left = max(x_clue_left, orig_gx0)

        if x_lines[0] - x_clue_left > 24:
            card_med = float(np.median(gray[y_lines[0] : y_lines[-1], max(0, x_lines[0] - 24) : x_lines[0]]))
            v_span = np.mean(dx[y_lines[0] : y_lines[-1], x_clue_left : x_lines[0] - 16] > 14.0, axis=0)
            for sv in _cluster_1d(np.where(v_span > 0.70)[0], min_dist=6):
                fx = x_clue_left + int(sv)
                if fx > 6:
                    outer_band = gray[y_lines[0] : y_lines[-1], 2 : fx - 2]
                    in_band = gray[y_lines[0] : y_lines[-1], fx + 2 : x_lines[0]]
                    if outer_band.size > 20 and (x_lines[0] - fx) >= max(36, int(round(1.6 * cell_w_n))):
                        is_light_panel = (
                            float(np.percentile(outer_band, 10)) > 175.0
                            and abs(float(np.median(outer_band)) - card_med) > 35.0
                        )
                        is_ui_sidebar = (
                            fx - x_clue_left >= max(45, int(round(1.2 * cell_w_n)))
                            and in_band.size > 20
                            and float(np.std(outer_band)) > max(28.0, 1.45 * float(np.std(in_band)))
                        )
                        if is_light_panel or is_ui_sidebar:
                            x_clue_left = fx + 1
        if y_lines[0] - y_clue_top > 24:
            card_med_y = float(np.median(gray[max(0, y_lines[0] - 24) : y_lines[0], x_lines[0] : x_lines[-1]]))
            h_span = np.mean(dy[y_clue_top : y_lines[0] - 16, x_lines[0] : x_lines[-1]] > 14.0, axis=1)
            for sh in _cluster_1d(np.where(h_span > 0.70)[0], min_dist=6):
                fy = y_clue_top + int(sh)
                if fy > 6:
                    outer_band = gray[2 : fy - 2, x_lines[0] : x_lines[-1]]
                    if (
                        outer_band.size > 20
                        and float(np.percentile(outer_band, 10)) > 175.0
                        and abs(float(np.median(outer_band)) - card_med_y) > 35.0
                    ):
                        y_clue_top = fy + 1

        y_clue_top = _trim_top_ui_header_gap(bgr, y_lines, x_lines, y_clue_top)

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


def _detect_native(
    bgr: np.ndarray,
    gray: np.ndarray,
    allow_small_rc: bool = True,
    thresholds: Tuple[Tuple[float, float], ...] = ((14.0, 10.0), (8.0, 6.0), (5.0, 4.5)),
) -> Optional[Dict[str, Any]]:
    """Run Pass 1 (boxed tables / clue subgrids) + Pass 2 (default edge threshold)."""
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
                and 4 <= len(hy) - 1 <= 55
                and 4 <= len(vx) - 1 <= 55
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
                if len(hy_sub) > 13 or len(vx_sub) > 13:
                    # Printed/scanned paper boards may trigger <145 on single-cell lines; restrict to darker 5x5 dividers.
                    strict_bw = (crop < 98).astype(np.uint8)
                    h_st = cv2.morphologyEx(strict_bw[:, vx_major[0] :], cv2.MORPH_OPEN, np.ones((1, max(15, int((bw - vx_major[0]) * 0.45))), np.uint8))
                    v_st = cv2.morphologyEx(strict_bw[hy_major[0] :, :], cv2.MORPH_OPEN, np.ones((max(15, int((bh - hy_major[0]) * 0.45)), 1), np.uint8))
                    hy_sub = _cluster_1d(np.where(np.mean(h_st, axis=1) > 0.40)[0], min_dist=max(32, int(bh * 0.08)))
                    vx_sub = _cluster_1d(np.where(np.mean(v_st, axis=0) > 0.40)[0], min_dist=max(32, int(bw * 0.08)))
                if len(hy_sub) >= 2 and len(vx_sub) >= 2:
                    if hy_sub[-1] < bh - 10:
                        hy_sub.append(bh - 2)
                    if vx_sub[-1] < bw - 10:
                        vx_sub.append(bw - 1)

                    blk_h = int(round(np.median(np.diff(hy_sub))))
                    blk_w = int(round(np.median(np.diff(vx_sub))))
                    h_diffs_s = np.diff(hy_sub)
                    v_diffs_s = np.diff(vx_sub)
                    h_unif = len(h_diffs_s) == 0 or (float(np.max(h_diffs_s)) <= 1.32 * max(1.0, float(np.min(h_diffs_s))))
                    v_unif = len(v_diffs_s) == 0 or (float(np.max(v_diffs_s)) <= 1.32 * max(1.0, float(np.min(v_diffs_s))))
                    ar_ok = 0.78 <= (blk_w / float(max(1, blk_h))) <= 1.28
                    if h_unif and v_unif and ar_ok and blk_h >= 20 and blk_w >= 20 and 4 <= 5 * (len(hy_sub) - 1) <= 55 and 4 <= 5 * (len(vx_sub) - 1) <= 55:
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
                        if 4 <= len(y_lines) - 1 <= 55 and 4 <= len(x_lines) - 1 <= 55:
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

    # Pass 2: Try requested edge thresholds
    for edge_thr, prof_thr in thresholds:
        reg = _pass2_grid_search(
            bgr, gray, work, dx, dy,
            edge_thr=edge_thr, prof_thr=prof_thr, allow_small_rc=allow_small_rc,
        )
        if reg is not None:
            return reg
    return None


def _trim_left_ui_margin(
    bgr: np.ndarray, y_lines: List[int], x_lines: List[int], x_clue_left: int
) -> int:
    """
    On wide/landscape desktop or tablet screenshots, stop `x_clue_left` right after any wide blank
    vertical separator band to the left of the row clues when UI content exists further left.
    """
    x0 = x_lines[0]
    y0, y1 = y_lines[0], y_lines[-1]
    if x0 - x_clue_left <= 24 or y1 - y0 <= 20:
        return x_clue_left

    cell_w = (x_lines[-1] - x0) / float(max(1, len(x_lines) - 1))
    min_gap = max(16, int(round(0.75 * cell_w)))
    if x0 - x_clue_left <= min_gap + 10:
        return x_clue_left

    cx0, cx1 = max(0, x0 - max(18, int(round(cell_w * 0.7)))), max(2, x0 - 3)
    cy0, cy1 = max(0, y0 - max(18, int(round(cell_w * 0.7)))), max(2, y0 - 3)
    if cx1 > cx0 and cy1 > cy0:
        corner_bg = np.median(bgr[cy0:cy1, cx0:cx1], axis=(0, 1)).astype(np.float32)
    else:
        corner_bg = np.median(bgr[y0:y1, x_clue_left : min(x0, x_clue_left + 12)], axis=(0, 1)).astype(np.float32)

    strip = bgr[y0:y1, x_clue_left:x0].astype(np.float32)
    diff = np.max(np.abs(strip - corner_bg.reshape(1, 1, 3)), axis=2)
    col_active = np.mean(diff > 10.0, axis=0) > 0.03

    active_seen = 0
    blank_run = 0
    for rel_x in range(len(col_active) - 1, -1, -1):
        if col_active[rel_x]:
            active_seen += 1
            blank_run = 0
        else:
            if active_seen >= max(6, int(round(0.30 * cell_w))):
                blank_run += 1
                if blank_run >= min_gap:
                    if int(np.sum(col_active[: rel_x + 1])) >= 4:
                        gap_right = x_clue_left + rel_x + blank_run
                        pad_left = max(6, int(round(cell_w * 0.22)))
                        return max(x_clue_left, gap_right - pad_left)
                    break

    # Trim dark phone bezel / contrasting outer panel separating row-clue card edge (e.g. Sand Reveal)
    gray_strip = cv2.cvtColor(bgr[y0:y1, x_clue_left:x0], cv2.COLOR_BGR2GRAY)
    col_med = np.median(gray_strip, axis=0)
    right_card_med = float(np.median(col_med[-min(len(col_med), 18) :]))
    if right_card_med > 160.0 and len(col_med) >= 36:
        for rel_x in range(len(col_med) - min(len(col_med), max(18, int(round(0.95 * cell_w)))), 18, -1):
            if (
                abs(float(col_med[rel_x]) - right_card_med) > 75.0
                and float(np.median(col_med[:rel_x])) < 95.0
                and (x0 - (x_clue_left + rel_x + 6)) >= max(24, int(round(cell_w)))
            ):
                return min(x0 - 12, x_clue_left + rel_x + 6)
    return x_clue_left


def _maxpool_edges(dx: np.ndarray, dy: np.ndarray, target_short: float = 540.0) -> Tuple[np.ndarray, np.ndarray, float]:
    """
    Downsample directional edge maps via max-pooling (dilation + nearest sampling) so 1px hairlines
    on 1284x2778+ Retina phone screenshots keep 100% of their peak contrast.
    """
    h, w = dx.shape[:2]
    short = min(h, w)
    if short <= target_short * 1.15:
        return dx, dy, 1.0
    sc = target_short / float(short)
    sw = max(120, int(round(w * sc)))
    sh = max(120, int(round(h * sc)))
    k = max(2, int(np.ceil(1.0 / sc)))
    kern = np.ones((k, k), np.uint8)
    dx_s = cv2.resize(cv2.dilate(dx, kern), (sw, sh), interpolation=cv2.INTER_NEAREST)
    dy_s = cv2.resize(cv2.dilate(dy, kern), (sw, sh), interpolation=cv2.INTER_NEAREST)
    return dx_s, dy_s, sc


def _box_iou(a: Tuple[int, int, int, int], b: Tuple[int, int, int, int]) -> float:
    ix0, iy0 = max(a[0], b[0]), max(a[1], b[1])
    ix1, iy1 = min(a[2], b[2]), min(a[3], b[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = float((ix1 - ix0) * (iy1 - iy0))
    area_a = float(max(1, (a[2] - a[0]) * (a[3] - a[1])))
    area_b = float(max(1, (b[2] - b[0]) * (b[3] - b[1])))
    return inter / max(1.0, area_a + area_b - inter)


def _find_universal_grid_boxes(dx_s: np.ndarray, dy_s: np.ndarray) -> List[Tuple[int, int, int, int]]:
    """
    Discover candidate play-grid bounding boxes across diverse Nonogram games:
      1. Framed/bordered contour rectangles (survives 5x5..20x20 & heavily filled boards)
      2. Windowed line-support projection (survives broken lines, X marks, rounded tiles & borderless boards)
    """
    sh, sw = dx_s.shape[:2]
    short = min(sh, sw)
    min_bw = max(70, int(0.20 * sw))
    min_bh = max(70, int(0.12 * sh))
    raw_boxes: List[Tuple[int, int, int, int]] = []

    # Source 1: Framed rectangular contours & tile-cluster discovery (RETR_LIST)
    edge_max = np.maximum(dx_s, dy_s)
    k3 = np.ones((3, 3), np.uint8)
    s1_boxes: List[Tuple[int, int, int, int]] = []
    best_tile_group: List[Tuple[int, int, int, int]] = []
    max_tile_w = max(14, int(0.18 * sw))
    for thr in (24.0, 12.0, 6.0):
        em = (edge_max > thr).astype(np.uint8) * 255
        em = cv2.morphologyEx(em, cv2.MORPH_CLOSE, k3)
        cnts, _ = cv2.findContours(em, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        thr_tiles: List[Tuple[int, int, int, int]] = []
        for c in cnts:
            bx, by, bw, bh = cv2.boundingRect(c)
            area = cv2.contourArea(c)
            if 8 <= bw <= max_tile_w and 8 <= bh <= max_tile_w:
                t_ar = bw / float(max(1, bh))
                if 0.68 <= t_ar <= 1.45 and area >= 0.62 * bw * bh:
                    thr_tiles.append((bx, by, bx + bw, by + bh))
            if bw < min_bw or bh < min_bh or (bw > int(0.96 * sw) and bh > int(0.90 * sh)):
                continue
            ar = bw / float(max(1, bh))
            if not (0.30 <= ar <= 3.2):
                continue
            if area >= 0.68 * bw * bh:
                b = (bx, by, bx + bw, by + bh)
                raw_boxes.append(b)
                s1_boxes.append(b)
        if len(thr_tiles) > len(best_tile_group):
            best_tile_group = thr_tiles

    # Source 1c: Congruent rounded/gapped tile clustering (for borderless tile grids like Picture Cross / rounded UI)
    if len(best_tile_group) >= 12:
        # Deduplicate near-identical inner/outer contours around the same tile before modal sizing
        best_tile_group.sort(key=lambda b: (b[2] - b[0]) * (b[3] - b[1]), reverse=True)
        uniq_tiles: List[Tuple[int, int, int, int]] = []
        for t in best_tile_group:
            if all(_box_iou(t, u) < 0.70 for u in uniq_tiles):
                uniq_tiles.append(t)
        if len(uniq_tiles) >= 12:
            widths = [b[2] - b[0] for b in uniq_tiles]
            # Find dominant modal tile size (±22%) so stray UI icons don't skew clustering
            best_bin: List[Tuple[int, int, int, int]] = []
            for w_ref in sorted(set(widths)):
                grp = [
                    b for b in uniq_tiles
                    if 0.76 * w_ref <= (b[2] - b[0]) <= 1.28 * w_ref
                    and 0.76 * w_ref <= (b[3] - b[1]) <= 1.28 * w_ref
                ]
                if len(grp) > len(best_bin):
                    best_bin = grp
            if len(best_bin) >= 12:
                med_tw = float(np.median([b[2] - b[0] for b in best_bin]))
                pad_t = max(2, int(round(0.08 * med_tw)))
                max_gap_t = 1.90 * med_tw
                used_t = [False] * len(best_bin)
                for i in range(len(best_bin)):
                    if used_t[i]:
                        continue
                    used_t[i] = True
                    comp = [best_bin[i]]
                    qi = 0
                    while qi < len(comp):
                        ax0, ay0, ax1, ay1 = comp[qi]
                        acx, acy = 0.5 * (ax0 + ax1), 0.5 * (ay0 + ay1)
                        qi += 1
                        for j in range(len(best_bin)):
                            if used_t[j]:
                                continue
                            bx0, by0, bx1, by1 = best_bin[j]
                            bcx, bcy = 0.5 * (bx0 + bx1), 0.5 * (by0 + by1)
                            if abs(bcx - acx) <= max_gap_t and abs(bcy - acy) <= max_gap_t:
                                used_t[j] = True
                                comp.append(best_bin[j])
                    if len(comp) >= 12:
                        ux0 = max(0, min(b[0] for b in comp) - pad_t)
                        uy0 = max(0, min(b[1] for b in comp) - pad_t)
                        ux1 = min(sw, max(b[2] for b in comp) + pad_t)
                        uy1 = min(sh, max(b[3] for b in comp) + pad_t)
                        if (ux1 - ux0) >= min_bw and (uy1 - uy0) >= min_bh and not ((ux1 - ux0) > int(0.96 * sw) and (uy1 - uy0) > int(0.90 * sh)):
                            raw_boxes.append((ux0, uy0, ux1, uy1))

    # Source 1b: Merge adjacent/touching sibling Source-1 sub-quadrants (e.g., 5x5 blocks of a 10x10/15x15/20x20 grid)
    # Exclude boxes that already enclose smaller Source-1 boxes so we cluster only the inner quadrants cleanly.
    if len(s1_boxes) >= 2:
        leaf_s1: List[Tuple[int, int, int, int]] = []
        for i, a in enumerate(s1_boxes):
            area_a = float(max(1, (a[2] - a[0]) * (a[3] - a[1])))
            encloses_child = False
            for j, b in enumerate(s1_boxes):
                if i == j:
                    continue
                area_b = float(max(1, (b[2] - b[0]) * (b[3] - b[1])))
                if area_a < 1.35 * area_b:
                    continue
                ix0, iy0 = max(a[0], b[0]), max(a[1], b[1])
                ix1, iy1 = min(a[2], b[2]), min(a[3], b[3])
                if ix1 > ix0 and iy1 > iy0 and float((ix1 - ix0) * (iy1 - iy0)) / area_b >= 0.80:
                    encloses_child = True
                    break
            if not encloses_child:
                leaf_s1.append(a)
        pad_u = max(14, int(0.04 * short))
        used = [False] * len(leaf_s1)
        for i in range(len(leaf_s1)):
            if used[i]:
                continue
            ux0, uy0, ux1, uy1 = leaf_s1[i]
            used[i] = True
            changed = True
            count_m = 1
            while changed:
                changed = False
                for j in range(len(leaf_s1)):
                    if used[j]:
                        continue
                    bx0, by0, bx1, by1 = leaf_s1[j]
                    if bx0 <= ux1 + pad_u and bx1 >= ux0 - pad_u and by0 <= uy1 + pad_u and by1 >= uy0 - pad_u:
                        ux0, uy0 = min(ux0, bx0), min(uy0, by0)
                        ux1, uy1 = max(ux1, bx1), max(uy1, by1)
                        used[j] = True
                        count_m += 1
                        changed = True
            if count_m >= 2 and not ((ux1 - ux0) > int(0.96 * sw) and (uy1 - uy0) > int(0.90 * sh)):
                raw_boxes.append((ux0, uy0, ux1, uy1))

    # Source 2: Windowed line-support projection (tolerant to 60%+ occluded/broken lines & 5x5 wide cells)
    win = max(25, int(0.18 * short))
    k_close = max(55, int(0.24 * short))
    k5 = np.ones((5, 5), np.uint8)
    kc = np.ones((k_close, k_close), np.uint8)
    for thr in (14.0, 8.0, 5.0):
        h_sup = (cv2.boxFilter((dy_s > thr).astype(np.float32), -1, (win, 1)) >= 0.32).astype(np.uint8)
        v_sup = (cv2.boxFilter((dx_s > thr).astype(np.float32), -1, (1, win)) >= 0.32).astype(np.uint8)
        inter = cv2.dilate(h_sup, k5) & cv2.dilate(v_sup, k5)
        blob = cv2.morphologyEx(inter, cv2.MORPH_CLOSE, kc)
        bcnts, _ = cv2.findContours(blob, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        bcnts = sorted(bcnts, key=cv2.contourArea, reverse=True)
        for c in bcnts[:4]:
            bx, by, bw, bh = cv2.boundingRect(c)
            if bw < min_bw or bh < min_bh or (bw > int(0.98 * sw) and bh > int(0.92 * sh)):
                continue
            raw_boxes.append((bx, by, bx + bw, by + bh))

    # Deduplicate high-IoU boxes, keeping largest first
    raw_boxes.sort(key=lambda b: (b[2] - b[0]) * (b[3] - b[1]), reverse=True)
    unique: List[Tuple[int, int, int, int]] = []
    for box in raw_boxes:
        if all(_box_iou(box, u) < 0.85 for u in unique):
            unique.append(box)
        if len(unique) >= 18:
            break
    return unique


def _score_axis_lattice(prof: np.ndarray, span: int) -> List[Tuple[int, float]]:
    """
    Score candidate cell counts N in [4..45] along one axis using median-robust periodic peak contrast
    plus 1D autocorrelation reinforcement (merges twin gap edges on rounded-tile grids cleanly).
    """
    if span < 28 or len(prof) < 28:
        return []
    kern = np.array([0.15, 0.20, 0.30, 0.20, 0.15], dtype=np.float32)
    prof_s = np.convolve(prof.astype(np.float32), kern, mode="same")
    prof_use = np.maximum(prof, prof_s)
    centered = prof_s - float(np.mean(prof_s))
    var = float(np.sum(centered ** 2))

    raw_cands: Dict[int, Tuple[float, float, List[float]]] = {}
    for n in range(4, 46):
        step = span / float(n)
        if step < 6.5:
            break
        tol = max(2, min(7, int(round(step * 0.16))))
        pks = [
            float(np.max(prof_use[max(0, int(round(k * step)) - tol) : min(len(prof_use), int(round(k * step)) + tol + 1)]))
            for k in range(1, n)
        ]
        mids = [
            float(np.median(prof[int(round((k + 0.25) * step)) : int(round((k + 0.75) * step)) + 1]))
            for k in range(n)
            if int(round((k + 0.75) * step)) > int(round((k + 0.25) * step))
        ]
        med_pk = float(np.median(pks))
        mean_pk = float(np.mean(pks))
        med_mid = float(np.median(mids)) if mids else 0.0
        ac_bonus = 0.0
        lag = int(round(step))
        if 0 < lag < len(centered) // 2 and var > 1e-6:
            ac = float(np.sum(centered[:-lag] * centered[lag:])) / var
            ac_bonus = 0.15 * max(0.0, ac)
        diff = 0.60 * med_pk + 0.40 * mean_pk - med_mid + ac_bonus
        frac_ok = float(np.mean([p > med_mid + 0.10 for p in pks]))
        if diff >= 0.18 and med_pk >= 0.24 and frac_ok >= 0.55:
            raw_cands[n] = (diff, med_mid, pks)

    if not raw_cands:
        return []

    # Harmonic disambiguation: if m = k * n has genuine non-divisor interior peaks, prefer m over coarse n
    suppressed = set()
    for n, (_, _, _) in raw_cands.items():
        for mult in (2, 3, 4, 5):
            m = n * mult
            if m in raw_cands:
                _, m_mid, m_pks = raw_cands[m]
                non_div = [m_pks[idx] for idx in range(len(m_pks)) if (idx + 1) % mult != 0]
                if non_div and float(np.median(non_div)) > m_mid + 0.10 and float(np.mean(non_div)) > m_mid + 0.12:
                    suppressed.add(n)

    out = [(n, info[0]) for n, info in raw_cands.items() if n not in suppressed]
    out.sort(key=lambda t: t[1], reverse=True)
    return out[:6]


def _has_clue_headers(bgr_s: np.ndarray, gx0: int, gy0: int, gx1: int, gy1: int) -> bool:
    """Confirm non-trivial foreground/pill contrast exists in BOTH top and left clue zones."""
    gw, gh = gx1 - gx0, gy1 - gy0
    top_y0 = max(0, gy0 - int(round(gh * 0.68)))
    top_y1 = max(top_y0 + 1, gy0 - 2)
    left_x0 = max(0, gx0 - int(round(gw * 0.68)))
    left_x1 = max(left_x0 + 1, gx0 - 2)
    if top_y1 - top_y0 < 12 or left_x1 - left_x0 < 12:
        return False
    top_g = cv2.cvtColor(bgr_s[top_y0:top_y1, gx0:gx1], cv2.COLOR_BGR2GRAY)
    left_g = cv2.cvtColor(bgr_s[gy0:gy1, left_x0:left_x1], cv2.COLOR_BGR2GRAY)
    top_ok = float(np.std(top_g)) > 4.5 or (float(np.percentile(top_g, 97)) - float(np.percentile(top_g, 3))) > 14.0
    left_ok = float(np.std(left_g)) > 4.5 or (float(np.percentile(left_g, 97)) - float(np.percentile(left_g, 3))) > 14.0
    return top_ok and left_ok


def _score_header_periodicity(
    dx_s: np.ndarray,
    dy_s: np.ndarray,
    gx0: int,
    gy0: int,
    gx1: int,
    gy1: int,
    nr: int,
    nc: int,
) -> float:
    """
    Soft cross-check bonus in [0.0, 0.14] when clue-strip dividers/pills outside the grid
    align periodically with candidate (nr, nc) steps along left rows and top columns.
    """
    gw, gh = gx1 - gx0, gy1 - gy0
    bonus = 0.0
    if nr >= 4 and gx0 >= 18:
        lx0, lx1 = max(0, gx0 - max(18, int(round(gw * 0.55)))), max(2, gx0 - 2)
        if lx1 > lx0 + 4:
            left_prof = np.mean(dy_s[gy0:gy1, lx0:lx1] > 6.0, axis=1)
            step_r = gh / float(nr)
            tol_r = max(1, min(4, int(round(step_r * 0.16))))
            lpks = [
                float(np.max(left_prof[max(0, int(round(k * step_r)) - tol_r) : min(len(left_prof), int(round(k * step_r)) + tol_r + 1)]))
                for k in range(1, nr)
            ]
            if lpks and float(np.median(lpks)) > 0.25:
                bonus += 0.07 * min(1.0, float(np.median(lpks)) / 0.65)
    if nc >= 4 and gy0 >= 18:
        ty0, ty1 = max(0, gy0 - max(18, int(round(gh * 0.55)))), max(2, gy0 - 2)
        if ty1 > ty0 + 4:
            top_prof = np.mean(dx_s[ty0:ty1, gx0:gx1] > 6.0, axis=0)
            step_c = gw / float(nc)
            tol_c = max(1, min(4, int(round(step_c * 0.16))))
            tpks = [
                float(np.max(top_prof[max(0, int(round(k * step_c)) - tol_c) : min(len(top_prof), int(round(k * step_c)) + tol_c + 1)]))
                for k in range(1, nc)
            ]
            if tpks and float(np.median(tpks)) > 0.25:
                bonus += 0.07 * min(1.0, float(np.median(tpks)) / 0.65)
    return float(bonus)


def _trim_weak_outer_lattice(
    y_lines: List[int],
    x_lines: List[int],
    gy0_f: int,
    gx0_f: int,
    r_prof_f: np.ndarray,
    c_prof_f: np.ndarray,
) -> Tuple[List[int], List[int]]:
    """Drop a weak outer 1-cell clue band mistakenly included inside a lower-contrast photo box (#8)."""
    if len(y_lines) >= 7:
        r_str = [float(np.max(r_prof_f[max(0, y - gy0_f - 3) : min(len(r_prof_f), y - gy0_f + 4)])) for y in y_lines]
        med_r_in = float(np.median(r_str[1:-1])) if len(r_str) > 2 else float(np.median(r_str[1:]))
        ref_r = max(med_r_in, min(r_str[1], r_str[-1]))
        if r_str[0] < 0.45 * ref_r and r_str[1] >= 0.58 * ref_r:
            new_ar = ((y_lines[-1] - y_lines[1]) / float(len(y_lines) - 2)) / max(
                1e-6, (x_lines[-1] - x_lines[0]) / float(len(x_lines) - 1)
            )
            if 0.72 <= new_ar <= 1.38:
                y_lines = y_lines[1:]
    if len(x_lines) >= 7:
        c_str = [float(np.max(c_prof_f[max(0, x - gx0_f - 3) : min(len(c_prof_f), x - gx0_f + 4)])) for x in x_lines]
        med_c_in = float(np.median(c_str[1:-1])) if len(c_str) > 2 else float(np.median(c_str[1:]))
        ref_c = max(med_c_in, min(c_str[1], c_str[-1]))
        if c_str[0] < 0.48 * ref_c and c_str[1] >= 0.58 * ref_c:
            new_ar = ((y_lines[-1] - y_lines[0]) / float(len(y_lines) - 1)) / max(
                1e-6, (x_lines[-1] - x_lines[1]) / float(len(x_lines) - 2)
            )
            if 0.72 <= new_ar <= 1.38:
                x_lines = x_lines[1:]
    return y_lines, x_lines


def _detect_universal_grid(
    bgr: np.ndarray,
    gray: np.ndarray,
    expected_dims: Optional[Tuple[int, int]] = None,
) -> Optional[Dict[str, Any]]:
    """
    Scale-invariant, game-agnostic Nonogram grid detector using max-pooled orthogonal edges,
    framed+projection candidate discovery, median-robust periodic lattice scoring,
    header periodicity cross-check, and optional train-only `expected_dims`.
    """
    img_h, img_w = gray.shape[:2]
    dx_full, dy_full = _compute_bgr_edges(bgr)
    dx_s, dy_s, sc = _maxpool_edges(dx_full, dy_full, target_short=540.0)
    sh, sw = dx_s.shape[:2]
    bgr_s = bgr if sc == 1.0 else cv2.resize(bgr, (sw, sh), interpolation=cv2.INTER_AREA)

    boxes = _find_universal_grid_boxes(dx_s, dy_s)
    valid_cands: List[Tuple[float, int, int, int, int, int, int]] = []

    for bx0, by0, bx1, by1 in boxes:
        gy0, gy1, gx0, gx1 = by0, by1, bx0, bx1
        # Tighten to actual outer grid edge peaks inside candidate box
        dy_b = dy_s[gy0:gy1, gx0:gx1]
        dx_b = dx_s[gy0:gy1, gx0:gx1]
        if dy_b.size == 0 or dx_b.size == 0:
            continue
        r_thr = max(4.0, min(14.0, float(np.percentile(dy_b, 88)) * 0.40))
        c_thr = max(4.0, min(14.0, float(np.percentile(dx_b, 88)) * 0.40))
        r_pk = np.where(np.mean(dy_b > r_thr, axis=1) > 0.30)[0]
        c_pk = np.where(np.mean(dx_b > c_thr, axis=0) > 0.30)[0]
        if len(r_pk) >= 4 and len(c_pk) >= 4:
            gy1 = gy0 + int(r_pk[-1]) + 1
            gy0 = gy0 + int(r_pk[0])
            gx1 = gx0 + int(c_pk[-1]) + 1
            gx0 = gx0 + int(c_pk[0])

        gy0, gx0 = _trim_tl_blank_corner(dy_s, dx_s, gy0, gy1, gx0, gx1, sh, sw)
        gx0, gx1 = _trim_outer_blank_bands(dy_s, dx_s, gy0, gy1, gx0, gx1)
        gy0, gx0 = _trim_unsubdivided_clue_margin(dy_s, dx_s, gy0, gy1, gx0, gx1)

        gw, gh = gx1 - gx0, gy1 - gy0
        if gw < max(60, int(0.18 * sw)) or gh < max(60, int(0.10 * sh)):
            continue
        if not _has_clue_headers(bgr_s, gx0, gy0, gx1, gy1):
            continue

        dy_b = dy_s[gy0:gy1, gx0:gx1]
        dx_b = dx_s[gy0:gy1, gx0:gx1]
        # Suppress diagonal X-mark gradients (dx ~= dy inside cells) while preserving pure grid lines
        dy_ortho = np.maximum(0.0, dy_b - 0.65 * dx_b)
        dx_ortho = np.maximum(0.0, dx_b - 0.65 * dy_b)
        dy_eff = 0.70 * dy_ortho + 0.30 * dy_b
        dx_eff = 0.70 * dx_ortho + 0.30 * dx_b
        r_thr = max(3.5, min(14.0, float(np.percentile(dy_eff, 88)) * 0.40))
        c_thr = max(3.5, min(14.0, float(np.percentile(dx_eff, 88)) * 0.40))
        r_prof = 0.65 * np.mean(dy_eff > r_thr, axis=1) + 0.35 * np.mean(np.clip(dy_eff / 24.0, 0.0, 1.0), axis=1)
        c_prof = 0.65 * np.mean(dx_eff > c_thr, axis=0) + 0.35 * np.mean(np.clip(dx_eff / 24.0, 0.0, 1.0), axis=0)

        r_cands = _score_axis_lattice(r_prof, gh)
        c_cands = _score_axis_lattice(c_prof, gw)
        if expected_dims is not None:
            exp_r, exp_c = expected_dims
            if not any(n == exp_r for n, _ in r_cands):
                r_cands = list(r_cands) + [(exp_r, 0.45)]
            if not any(n == exp_c for n, _ in c_cands):
                c_cands = list(c_cands) + [(exp_c, 0.45)]
        if not r_cands or not c_cands:
            continue

        best_for_box: Optional[Tuple[float, int, int, int, int, int, int]] = None
        for nr, rs in r_cands:
            for nc, cs in c_cands:
                cell_ar = (gh / float(nr)) / max(1e-6, gw / float(nc))
                if not (0.62 <= cell_ar <= 1.60):
                    continue
                sq_bonus = 0.50 * (1.0 - min(1.0, abs(cell_ar - 1.0) / 0.25))
                area_bonus = 0.45 * min(1.0, (gw * gh) / float(max(1, sw * min(sh, sw))))
                fine_bonus = 0.04 * float(np.log(max(4, nr * nc)))
                hdr_bonus = _score_header_periodicity(dx_s, dy_s, gx0, gy0, gx1, gy1, nr, nc)
                mult5_bonus = 0.08 if (nr % 5 == 0 and nc % 5 == 0) else 0.0
                stretch_pen = -0.35 if (gy1 >= int(0.95 * sh) and gh > 1.55 * gw) else 0.0
                exp_bonus = 0.80 if (expected_dims is not None and (nr, nc) == expected_dims) else 0.0
                total_score = rs + cs + sq_bonus + area_bonus + fine_bonus + hdr_bonus + mult5_bonus + stretch_pen + exp_bonus
                if best_for_box is None or total_score > best_for_box[0]:
                    best_for_box = (total_score, gx0, gy0, gx1, gy1, nr, nc)
        if best_for_box is not None:
            valid_cands.append(best_for_box)

    if not valid_cands:
        return None

    # Eliminate interior sub-quadrants (e.g. a 5x5 block contained inside a valid 10x10/15x15/20x20 grid)
    filtered_cands: List[Tuple[float, int, int, int, int, int, int]] = []
    for i, ci in enumerate(valid_cands):
        _, ax0, ay0, ax1, ay1, _, _ = ci
        area_a = float(max(1, (ax1 - ax0) * (ay1 - ay0)))
        ar_a = (ax1 - ax0) / float(max(1, ay1 - ay0))
        is_subbox = False
        for j, cj in enumerate(valid_cands):
            if i == j:
                continue
            _, bx0, by0, bx1, by1, _, _ = cj
            area_b = float(max(1, (bx1 - bx0) * (by1 - by0)))
            if area_b < 1.45 * area_a:
                continue
            if 0.82 <= ar_a <= 1.22 and by1 >= int(0.94 * sh) and (by1 - by0) > 1.50 * max(1, bx1 - bx0):
                continue
            ix0, iy0 = max(ax0, bx0), max(ay0, by0)
            ix1, iy1 = min(ax1, bx1), min(ay1, by1)
            if ix1 > ix0 and iy1 > iy0:
                inter = float((ix1 - ix0) * (iy1 - iy0))
                if inter / area_a >= 0.80:
                    is_subbox = True
                    break
        if not is_subbox:
            filtered_cands.append(ci)

    best_cand = max(filtered_cands or valid_cands, key=lambda t: t[0])

    _, gx0_s, gy0_s, gx1_s, gy1_s, nr, nc = best_cand
    gx0_f = max(0, min(img_w - 2, int(round(gx0_s / sc))))
    gy0_f = max(0, min(img_h - 2, int(round(gy0_s / sc))))
    gx1_f = max(gx0_f + 2, min(img_w, int(round(gx1_s / sc))))
    gy1_f = max(gy0_f + 2, min(img_h, int(round(gy1_s / sc))))

    # Snap lines gently on full-res edge profile for crisp cell alignment
    dy_f_box = dy_full[gy0_f:gy1_f, gx0_f:gx1_f]
    dx_f_box = dx_full[gy0_f:gy1_f, gx0_f:gx1_f]
    r_thr_f = max(4.0, min(12.0, float(np.percentile(dy_f_box, 88)) * 0.40))
    c_thr_f = max(4.0, min(12.0, float(np.percentile(dx_f_box, 88)) * 0.40))
    r_prof_f = np.mean(dy_f_box > r_thr_f, axis=1)
    c_prof_f = np.mean(dx_f_box > c_thr_f, axis=0)

    y_lines = _snap_uniform_lines(gy0_f, gy1_f - gy0_f, nr, r_prof_f)
    x_lines = _snap_uniform_lines(gx0_f, gx1_f - gx0_f, nc, c_prof_f)
    y_lines, x_lines = _trim_weak_outer_lattice(y_lines, x_lines, gy0_f, gx0_f, r_prof_f, c_prof_f)

    grid_h = y_lines[-1] - y_lines[0]
    grid_w = x_lines[-1] - x_lines[0]
    y_clue_top = max(0, y_lines[0] - int(round(grid_h * 0.75)))
    x_clue_left = max(0, x_lines[0] - int(round(grid_w * 0.75)))
    y_clue_top = _trim_top_ui_header_gap(bgr, y_lines, x_lines, y_clue_top)
    x_clue_left = _trim_left_ui_margin(bgr, y_lines, x_lines, x_clue_left)

    work_full = gray.copy()
    if float(np.median(work_full)) < 127.0:
        work_full = 255 - work_full

    return {
        "bgr": bgr,
        "work_gray": work_full,
        "y_lines": y_lines,
        "x_lines": x_lines,
        "y_clue_top": max(0, y_clue_top),
        "x_clue_left": max(0, x_clue_left),
        "subcell_mode": False,
        "n_clue_rows": 0,
        "n_clue_cols": 0,
    }


def _refine_grid_inside_box(
    bgr: np.ndarray,
    gray: np.ndarray,
    grid_box: Tuple[int, int, int, int],
    x_clue_left: int,
    y_clue_top: int,
    expected_dims: Optional[Tuple[int, int]] = None,
) -> Optional[Dict[str, Any]]:
    """
    Detect periodic grid lines strictly inside a Layout-UNet-predicted `grid_box`
    and snap full-resolution uniform grid lines + clue header boundaries.
    """
    img_h, img_w = gray.shape[:2]
    dx_full, dy_full = _compute_bgr_edges(bgr)
    dx_s, dy_s, sc = _maxpool_edges(dx_full, dy_full, target_short=540.0)
    sh, sw = dx_s.shape[:2]

    gx0_orig, gy0_orig, gx1_orig, gy1_orig = grid_box
    pad_x = max(1, min(4, int(round((gx1_orig - gx0_orig) * 0.01))))
    pad_y = max(1, min(4, int(round((gy1_orig - gy0_orig) * 0.01))))
    bx0 = max(0, int(round((gx0_orig - pad_x) * sc)))
    by0 = max(0, int(round((gy0_orig - pad_y) * sc)))
    bx1 = min(sw, max(bx0 + 4, int(round((gx1_orig + pad_x) * sc))))
    by1 = min(sh, max(by0 + 4, int(round((gy1_orig + pad_y) * sc))))

    dy_b = dy_s[by0:by1, bx0:bx1]
    dx_b = dx_s[by0:by1, bx0:bx1]
    if dy_b.size == 0 or dx_b.size == 0:
        return None

    r_thr0 = max(4.0, min(14.0, float(np.percentile(dy_b, 88)) * 0.40))
    c_thr0 = max(4.0, min(14.0, float(np.percentile(dx_b, 88)) * 0.40))
    r_pk = np.where(np.mean(dy_b > r_thr0, axis=1) > 0.42)[0]
    c_pk = np.where(np.mean(dx_b > c_thr0, axis=0) > 0.42)[0]
    gx0, gy0, gx1, gy1 = bx0, by0, bx1, by1
    if len(r_pk) >= 4 and len(c_pk) >= 4:
        gy1 = by0 + int(r_pk[-1]) + 1
        gy0 = by0 + int(r_pk[0])
        gx1 = bx0 + int(c_pk[-1]) + 1
        gx0 = bx0 + int(c_pk[0])

    # Check if top/left/right outer borders inside Layout box are clue-frame cards without interior intersections (#3)
    gy0_f0 = max(0, min(img_h - 2, int(round(gy0 / sc))))
    gx0_f0 = max(0, min(img_w - 2, int(round(gx0 / sc))))
    gy1_f0 = max(gy0_f0 + 2, min(img_h, int(round(gy1 / sc))))
    gx1_f0 = max(gx0_f0 + 2, min(img_w, int(round(gx1 / sc))))
    if (gy1_f0 - gy0_f0) >= 60 and (gx1_f0 - gx0_f0) >= 60:
        dy_c = dy_full[gy0_f0:gy1_f0, gx0_f0:gx1_f0]
        dx_c = dx_full[gy0_f0:gy1_f0, gx0_f0:gx1_f0]
        ry_pks = _cluster_1d(np.where(np.mean(dy_c > 8.0, axis=1) > 0.42)[0], min_dist=max(6, int((gy1_f0 - gy0_f0) * 0.018)))
        cx_pks = _cluster_1d(np.where(np.mean(dx_c > 8.0, axis=0) > 0.42)[0], min_dist=max(6, int((gx1_f0 - gx0_f0) * 0.018)))
        if len(ry_pks) >= 6:
            med_dy_p = float(np.median(np.diff(ry_pks)))
            if len(cx_pks) >= 6 and (ry_pks[1] - ry_pks[0]) >= 0.7 * med_dy_p:
                # If row 0 lacks interior vertical dividers aligned at cx_pks[1:-1], it is a clue header row!
                inner_xs = [c_x for c_x in cx_pks[1:-1] if 2 <= c_x < dx_c.shape[1] - 2]
                if inner_xs:
                    r0_hits = float(np.mean([np.mean(dx_c[ry_pks[0] + 4 : max(ry_pks[0] + 5, ry_pks[1] - 4), ix - 2 : ix + 3] > 8.0) for ix in inner_xs]))
                    r_core_hits = float(np.mean([np.mean(dx_c[ry_pks[1] + 4 : ry_pks[-1] - 4, ix - 2 : ix + 3] > 8.0) for ix in inner_xs]))
                    if r_core_hits > 0.35 and r0_hits < 0.30 * r_core_hits:
                        gy0 = max(gy0, int(round((gy0_f0 + ry_pks[1]) * sc)))
        if len(cx_pks) >= 6:
            med_dx_p = float(np.median(np.diff(cx_pks)))
            if (cx_pks[-1] - cx_pks[-2]) <= 0.48 * med_dx_p:
                gx1 = min(gx1, int(round((gx0_f0 + cx_pks[-2] + 1) * sc)))
            inner_ys = [r_y for r_y in ry_pks[1:-1] if 2 <= r_y < dy_c.shape[0] - 2] if len(ry_pks) >= 6 else []
            if inner_ys and (cx_pks[1] - cx_pks[0]) >= 0.7 * med_dx_p:
                c0_hits = float(np.mean([np.mean(dy_c[iy - 2 : iy + 3, cx_pks[0] + 4 : max(cx_pks[0] + 5, cx_pks[1] - 4)] > 8.0) for iy in inner_ys]))
                c_core_hits = float(np.mean([np.mean(dy_c[iy - 2 : iy + 3, cx_pks[1] + 4 : cx_pks[-1] - 4] > 8.0) for iy in inner_ys]))
                if c_core_hits > 0.35 and c0_hits < 0.30 * c_core_hits:
                    gx0 = max(gx0, int(round((gx0_f0 + cx_pks[1]) * sc)))

    gy0, gx0 = _trim_tl_blank_corner(dy_s, dx_s, gy0, gy1, gx0, gx1, sh, sw)
    gx0, gx1 = _trim_outer_blank_bands(dy_s, dx_s, gy0, gy1, gx0, gx1)
    gy0, gx0 = _trim_unsubdivided_clue_margin(dy_s, dx_s, gy0, gy1, gx0, gx1)

    gw, gh = gx1 - gx0, gy1 - gy0
    if gw < max(36, int(0.12 * sw)) or gh < max(36, int(0.08 * sh)):
        return None
    bgr_s = bgr if sc == 1.0 else cv2.resize(bgr, (sw, sh), interpolation=cv2.INTER_AREA)
    if not _has_clue_headers(bgr_s, gx0, gy0, gx1, gy1):
        return None

    # Full-res crisp peak tightening inside UNet box so high-density 30x30+ grids align cleanly (#6)
    gx0_f = max(0, min(img_w - 2, int(round(gx0 / sc))))
    gy0_f = max(0, min(img_h - 2, int(round(gy0 / sc))))
    gx1_f = max(gx0_f + 2, min(img_w, int(round(gx1 / sc))))
    gy1_f = max(gy0_f + 2, min(img_h, int(round(gy1 / sc))))
    dy_f0 = dy_full[gy0_f:gy1_f, gx0_f:gx1_f]
    dx_f0 = dx_full[gy0_f:gy1_f, gx0_f:gx1_f]
    r_pk_f0 = np.where(np.mean(dy_f0 > 5.5, axis=1) > 0.32)[0]
    c_pk_f0 = np.where(np.mean(dx_f0 > 5.5, axis=0) > 0.32)[0]
    if len(r_pk_f0) >= 4:
        gy1_f = gy0_f + int(r_pk_f0[-1]) + 1
        gy0_f = gy0_f + int(r_pk_f0[0])
    if len(c_pk_f0) >= 4:
        gx1_f = gx0_f + int(c_pk_f0[-1]) + 1
        gx0_f = gx0_f + int(c_pk_f0[0])
    gw_f, gh_f = gx1_f - gx0_f, gy1_f - gy0_f
    if gw_f < 28 or gh_f < 28:
        return None

    dy_f_raw = dy_full[gy0_f:gy1_f, gx0_f:gx1_f]
    dx_f_raw = dx_full[gy0_f:gy1_f, gx0_f:gx1_f]
    dy_ortho = np.maximum(0.0, dy_f_raw - 0.65 * dx_f_raw)
    dx_ortho = np.maximum(0.0, dx_f_raw - 0.65 * dy_f_raw)
    dy_eff = 0.70 * dy_ortho + 0.30 * dy_f_raw
    dx_eff = 0.70 * dx_ortho + 0.30 * dx_f_raw
    r_thr = max(3.5, min(14.0, float(np.percentile(dy_eff, 88)) * 0.40))
    c_thr = max(3.5, min(14.0, float(np.percentile(dx_eff, 88)) * 0.40))
    r_prof_eff = 0.65 * np.mean(dy_eff > r_thr, axis=1) + 0.35 * np.mean(np.clip(dy_eff / 24.0, 0.0, 1.0), axis=1)
    c_prof_eff = 0.65 * np.mean(dx_eff > c_thr, axis=0) + 0.35 * np.mean(np.clip(dx_eff / 24.0, 0.0, 1.0), axis=0)

    r_cands = _score_axis_lattice(r_prof_eff, gh_f)
    c_cands = _score_axis_lattice(c_prof_eff, gw_f)
    if expected_dims is not None:
        exp_r, exp_c = expected_dims
        if not any(n == exp_r for n, _ in r_cands):
            r_cands = list(r_cands) + [(exp_r, 0.45)]
        if not any(n == exp_c for n, _ in c_cands):
            c_cands = list(c_cands) + [(exp_c, 0.45)]
    if not r_cands or not c_cands:
        return None

    gx0 = max(0, min(sw - 2, int(round(gx0_f * sc))))
    gy0 = max(0, min(sh - 2, int(round(gy0_f * sc))))
    gx1 = max(gx0 + 2, min(sw, int(round(gx1_f * sc))))
    gy1 = max(gy0 + 2, min(sh, int(round(gy1_f * sc))))
    gw, gh = max(1, gx1 - gx0), max(1, gy1 - gy0)

    best_dims: Optional[Tuple[float, int, int]] = None
    for nr, rs in r_cands:
        for nc, cs in c_cands:
            cell_ar = (gh_f / float(nr)) / max(1e-6, gw_f / float(nc))
            if not (0.62 <= cell_ar <= 1.60):
                continue
            sq_bonus = 0.50 * (1.0 - min(1.0, abs(cell_ar - 1.0) / 0.25))
            mult5_bonus = 0.08 if (nr % 5 == 0 and nc % 5 == 0) else 0.0
            hdr_bonus = _score_header_periodicity(dx_s, dy_s, gx0, gy0, gx1, gy1, nr, nc)
            exp_bonus = 0.80 if (expected_dims is not None and (nr, nc) == expected_dims) else 0.0
            sc_tot = rs + cs + sq_bonus + mult5_bonus + hdr_bonus + exp_bonus
            if best_dims is None or sc_tot > best_dims[0]:
                best_dims = (sc_tot, nr, nc)
    if best_dims is None:
        return None
    _, nr, nc = best_dims

    # Snap past any narrow outer card-shadow edge separated from true grid border by an empty gap (e.g. #6_grad x=184..191)
    r_thr_f = max(4.0, min(12.0, float(np.percentile(dy_f_raw, 88)) * 0.40))
    c_thr_f = max(4.0, min(12.0, float(np.percentile(dx_f_raw, 88)) * 0.40))
    r_prof_f = np.mean(dy_f_raw > r_thr_f, axis=1)
    c_prof_f = np.mean(dx_f_raw > c_thr_f, axis=0)

    def _trim_outer_shadow_gap(prof: np.ndarray, p0: int, p1: int, count: int) -> Tuple[int, int]:
        if len(prof) < 40 or count < 10:
            return p0, p1
        max_lim = min(14, max(4, len(prof) // (count * 2)))
        lo_g = np.where(prof[:max_lim] < 0.14)[0]
        if len(lo_g) >= 1 and lo_g[0] >= 2 and float(np.max(prof[: int(lo_g[0])])) >= 0.35:
            after = np.where(prof[int(lo_g[-1]) : max_lim + 6] >= 0.50)[0]
            if len(after) > 0:
                p0 += int(lo_g[-1]) + int(after[0])
        tail = prof[max(0, len(prof) - max_lim) :]
        hi_g = np.where(tail < 0.14)[0]
        if len(hi_g) >= 1 and int(hi_g[-1]) < len(tail) - 2 and float(np.max(tail[int(hi_g[-1]) + 1 :])) >= 0.35:
            before = np.where(tail[: int(hi_g[0])] >= 0.50)[0]
            if len(before) > 0:
                p1 = p0 + (len(prof) - max_lim) + int(before[-1]) + 1
        return p0, p1

    gy0_f, gy1_f = _trim_outer_shadow_gap(r_prof_f, gy0_f, gy1_f, nr)
    gx0_f, gx1_f = _trim_outer_shadow_gap(c_prof_f, gx0_f, gx1_f, nc)
    gh_f, gw_f = gy1_f - gy0_f, gx1_f - gx0_f
    dy_f_raw = dy_full[gy0_f:gy1_f, gx0_f:gx1_f]
    dx_f_raw = dx_full[gy0_f:gy1_f, gx0_f:gx1_f]
    r_prof_f = np.mean(dy_f_raw > r_thr_f, axis=1)
    c_prof_f = np.mean(dx_f_raw > c_thr_f, axis=0)

    y_lines = _snap_uniform_lines(gy0_f, gh_f, nr, r_prof_f)
    x_lines = _snap_uniform_lines(gx0_f, gw_f, nc, c_prof_f)
    y_lines, x_lines = _trim_weak_outer_lattice(y_lines, x_lines, gy0_f, gx0_f, r_prof_f, c_prof_f)
    y_lines, x_lines = _trim_non_grid_outer_strips(dx_full, dy_full, y_lines, x_lines)

    x_clue = max(0, min(x_lines[0] - 12, int(x_clue_left)))
    y_clue = max(0, min(y_lines[0] - 12, int(y_clue_top)))
    y_clue = _trim_top_ui_header_gap(bgr, y_lines, x_lines, y_clue)
    x_clue = _trim_left_ui_margin(bgr, y_lines, x_lines, x_clue)
    if (x_lines[0] - x_clue) < 12 or (y_lines[0] - y_clue) < 12:
        return None

    work_full = gray.copy()
    if float(np.median(work_full)) < 127.0:
        work_full = 255 - work_full

    return {
        "bgr": bgr,
        "work_gray": work_full,
        "y_lines": y_lines,
        "x_lines": x_lines,
        "y_clue_top": max(0, y_clue),
        "x_clue_left": max(0, x_clue),
        "subcell_mode": False,
        "n_clue_rows": 0,
        "n_clue_cols": 0,
    }


def _trim_non_grid_outer_strips(
    dx_full: np.ndarray,
    dy_full: np.ndarray,
    y_lines: List[int],
    x_lines: List[int],
) -> Tuple[List[int], List[int]]:
    """
    Trim leading/trailing rows or columns that sit over UI buttons/footers or unsubdivided card frames
    without interior perpendicular grid-line dividers (e.g. Pocket Apron bottom controls, Luma footers).
    """
    yl = list(y_lines)
    xl = list(x_lines)
    thr_x = max(5.0, min(12.0, float(np.percentile(dx_full[yl[0] : yl[-1], xl[0] : xl[-1]], 88)) * 0.38))
    thr_y = max(5.0, min(12.0, float(np.percentile(dy_full[yl[0] : yl[-1], xl[0] : xl[-1]], 88)) * 0.38))

    def _row_div_score(r_idx: int) -> float:
        ry0, ry1 = yl[r_idx] + 3, yl[r_idx + 1] - 3
        if ry1 <= ry0 or len(xl) < 4:
            return 1.0
        hits = [
            float(np.mean(np.max(dx_full[ry0:ry1, max(0, xc - 2) : min(dx_full.shape[1], xc + 3)], axis=1) > thr_x))
            for xc in xl[1:-1]
        ]
        return float(np.mean(hits)) if hits else 1.0

    def _col_div_score(c_idx: int) -> float:
        cx0, cx1 = xl[c_idx] + 3, xl[c_idx + 1] - 3
        if cx1 <= cx0 or len(yl) < 4:
            return 1.0
        hits = [
            float(np.mean(np.max(dy_full[max(0, yr - 2) : min(dy_full.shape[0], yr + 3), cx0:cx1], axis=0) > thr_y))
            for yr in yl[1:-1]
        ]
        return float(np.mean(hits)) if hits else 1.0

    while len(yl) - 1 >= 5:
        R = len(yl) - 1
        scores = [_row_div_score(r) for r in range(R)]
        core = float(np.median(scores[1:-1])) if R > 2 else max(scores)
        if core < 0.42:
            break
        # Trim dead gap + UI footer suffix (e.g. Luma footers [0.14, 0.06, 0.40], Capy buttons [0.07, 0.25])
        gap_cut = None
        for r_cut in range(max(4, R // 2), R):
            if scores[r_cut] < 0.25 * core and all(s < 0.55 * core for s in scores[r_cut:]):
                gap_cut = r_cut
                break
        if gap_cut is not None:
            yl = yl[: gap_cut + 1]
            continue
        if scores[-1] < 0.34 * core or (R > (len(xl) - 1) and scores[-1] < 0.42 * core):
            yl = yl[:-1]
            continue
        if scores[0] < 0.30 * core:
            yl = yl[1:]
            continue
        break

    while len(xl) - 1 >= 5:
        C = len(xl) - 1
        scores = [_col_div_score(c) for c in range(C)]
        core = float(np.median(scores[1:-1])) if C > 2 else max(scores)
        if core < 0.42:
            break
        if scores[-1] < 0.32 * core:
            xl = xl[:-1]
            continue
        if scores[0] < 0.30 * core:
            xl = xl[1:]
            continue
        break

    return yl, xl


def _deskew_and_detect_subcell(
    bgr: np.ndarray, gray: np.ndarray, l_pred: Optional[Dict[str, Any]]
) -> Optional[Dict[str, Any]]:
    """
    Fallback for slightly tilted/keystone-distorted camera photos of printed closed-subcell grids:
    tracks the 4 outer 5x5 major block borders, perspective-rectifies the board cleanly,
    and returns aligned `(y_lines, x_lines)` with `subcell_mode=True` and warped `bgr`/`work_gray`.
    """
    if l_pred is None:
        return None
    img_h, img_w = gray.shape[:2]
    lx0, ly0, lx1, ly1 = l_pred["grid_box"]
    gw, gh = lx1 - lx0, ly1 - ly0
    if gw < 120 or gh < 120:
        return None

    # Find thick 5x5 major dark dividers inside UNet's grid zone via local morphological closing difference
    # Use min_dist=10 so thin 30px single-cell lines stay separated, then select thick 5x5 block lines!
    mid_x = max(60, min(img_w - 60, (lx0 + lx1) // 2))
    mid_y = max(60, min(img_h - 60, (ly0 + ly1) // 2))
    bg_loc = cv2.morphologyEx(gray, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    dark_diff = bg_loc.astype(np.int16) - gray.astype(np.int16)
    h_span_mid = dark_diff[max(0, ly0 - 20) : min(img_h, ly1 + 10), max(0, mid_x - 55) : min(img_w, mid_x + 55)]
    v_span_mid = dark_diff[max(0, mid_y - 55) : min(img_h, mid_y + 55), max(0, lx0 - 15) : min(img_w, lx1 + 15)]
    if h_span_mid.size == 0 or v_span_mid.size == 0:
        return None

    h_energy = np.mean(np.maximum(0, h_span_mid), axis=1)
    v_energy = np.mean(np.maximum(0, v_span_mid), axis=0)
    h_peaks_raw = _cluster_1d(np.where(np.mean(h_span_mid > 45, axis=1) > 0.35)[0], min_dist=10)
    v_peaks_raw = _cluster_1d(np.where(np.mean(v_span_mid > 45, axis=0) > 0.35)[0], min_dist=10)
    # Thick 5x5 borders carry substantially higher integrated 3px-band darkness energy than 1px interior lines
    def _filter_major_peaks(peaks: List[int], energy: np.ndarray) -> List[int]:
        if len(peaks) <= 6:
            return peaks
        scores = [float(np.sum(energy[max(0, p - 2) : min(len(energy), p + 3)])) for p in peaks]
        med_s = float(np.median(scores))
        major = [p for p, s in zip(peaks, scores) if s >= max(1.18 * med_s, 0.55 * max(scores))]
        return major if len(major) >= 3 else peaks

    hm = _filter_major_peaks(h_peaks_raw, h_energy)
    vm = _filter_major_peaks(v_peaks_raw, v_energy)
    if len(hm) < 3 or len(vm) < 3:
        return None

    def _energy_map(abs_off: int, peaks: List[int], energy: np.ndarray) -> Dict[int, float]:
        return {
            abs_off + int(p): float(np.sum(energy[max(0, p - 2) : min(len(energy), p + 3)]))
            for p in peaks
        }

    hm_off = max(0, ly0 - 20)
    vm_off = max(0, lx0 - 15)
    y_energy_map = _energy_map(hm_off, hm, h_energy)
    x_energy_map = _energy_map(vm_off, vm, v_energy)
    y_approx = [hm_off + int(h) for h in hm]
    x_approx = [vm_off + int(v) for v in vm]
    y_diffs = [float(d) for d in np.diff(y_approx) if d >= 35.0]
    x_diffs = [float(d) for d in np.diff(x_approx) if d >= 35.0]
    blk_h = float(np.median(y_diffs)) if y_diffs else float(np.median(np.diff(y_approx)))
    blk_w = float(np.median(x_diffs)) if x_diffs else float(np.median(np.diff(x_approx)))
    if blk_h < 35.0 or blk_w < 35.0:
        return None
    if (blk_h < 65.0 or blk_w < 65.0) and (
        len(h_peaks_raw) < len(hm) * 2 or len(v_peaks_raw) < len(vm) * 2
    ):
        return None

    # Keep only consecutive ~5x5 major block lines separated by blk_h / blk_w (+-22%),
    # breaking equal-length ties by smallest spacing residual and highest line energy.
    def _major_chain(coords: List[int], step: float, energy_map: Dict[int, float]) -> List[int]:
        best_chain: List[int] = []
        best_key = (-1, float("-inf"), float("-inf"))
        for s_i in range(len(coords)):
            ch = [coords[s_i]]
            for c in coords[s_i + 1 :]:
                d = c - ch[-1]
                k = round(d / step)
                if k >= 1 and abs(d - k * step) <= 0.22 * step:
                    ch.append(c)
            errs = [
                abs((ch[j + 1] - ch[j]) - round((ch[j + 1] - ch[j]) / step) * step)
                for j in range(len(ch) - 1)
            ]
            e_sum = sum(energy_map.get(c, 0.0) for c in ch)
            key = (len(ch), -round(sum(errs), 2), e_sum)
            if key > best_key:
                best_key = key
                best_chain = ch
        return best_chain

    y_chain = _major_chain(y_approx, blk_h, y_energy_map)
    x_chain = _major_chain(x_approx, blk_w, x_energy_map)
    if len(y_chain) < 3 or len(x_chain) < 3:
        return None

    # Prepend leading leftmost 5x5 grid block if masked out by clue/grid brightness transition (#1_paper25x20)
    cand_x0 = int(round(x_chain[0] - blk_w))
    x_all_abs = [max(0, lx0 - 15) + int(v) for v in v_peaks_raw]
    near_left = [xp for xp in x_all_abs if abs(xp - cand_x0) <= 0.18 * blk_w]
    if near_left and cand_x0 >= 40:
        cand_xp = min(near_left, key=lambda xp: abs(xp - cand_x0))
        mid_blk_y0, mid_blk_y1 = int(y_chain[0]), int(y_chain[-1])
        blk_left = gray[mid_blk_y0:mid_blk_y1, max(0, cand_xp + 12) : max(1, int(x_chain[0]) - 12)]
        blk_mid = gray[mid_blk_y0:mid_blk_y1, int(x_chain[0]) + 12 : max(int(x_chain[0]) + 13, int(x_chain[1]) - 12)]
        blk_clues = gray[mid_blk_y0:mid_blk_y1, max(0, cand_xp - int(round(blk_w * 0.8))) : max(1, cand_xp - 12)]
        if blk_left.size > 50 and blk_mid.size > 50:
            same_grid_bg = abs(float(np.median(blk_left)) - float(np.median(blk_mid))) <= 20.0
            bright_clues = blk_clues.size > 50 and float(np.median(blk_clues)) >= float(np.median(blk_mid)) + 20.0
            if same_grid_bg and (bright_clues or cand_xp >= max(24, lx0 - 10)):
                x_chain = [cand_xp] + x_chain

    def _track_line(x_a: int, x_b: int, pos_init: float, win: int, horizontal: bool) -> Tuple[float, float, float, float]:
        pts = []
        half = 10
        for t in np.linspace(x_a, x_b, 42).astype(int):
            if horizontal:
                lo, hi = max(0, int(pos_init) - win), min(img_h, int(pos_init) + win + 1)
                band = np.mean(gray[lo:hi, max(0, t - half) : min(img_w, t + half + 1)], axis=1)
                pts.append((float(t), float(lo + int(np.argmin(band)))))
            else:
                lo, hi = max(0, int(pos_init) - win), min(img_w, int(pos_init) + win + 1)
                band = np.mean(gray[max(0, t - half) : min(img_h, t + half + 1), lo:hi], axis=0)
                pts.append((float(lo + int(np.argmin(band))), float(t)))
        res_f = cv2.fitLine(np.array(pts, dtype=np.float32), cv2.DIST_HUBER, 0, 0.01, 0.01).ravel()
        return (float(res_f[0]), float(res_f[1]), float(res_f[2]), float(res_f[3]))

    def _lval(line: Tuple[float, float, float, float], t: float, horizontal: bool) -> float:
        vx, vy, px, py = line
        if horizontal:
            return py + (t - px) * (vy / vx) if abs(vx) > 1e-6 else py
        return px + (t - py) * (vx / vy) if abs(vy) > 1e-6 else px

    def _isect(lh: Tuple[float, float, float, float], lv: Tuple[float, float, float, float]) -> List[float]:
        x = _lval(lv, 0.5 * (y_chain[0] + y_chain[-1]), False)
        for _ in range(4):
            y = _lval(lh, x, True)
            x = _lval(lv, y, False)
        return [float(x), float(_lval(lh, x, True))]

    win_trk = max(14, int(round(min(blk_h, blk_w) * 0.14)))
    lt = _track_line(x_chain[0] + 15, x_chain[-1] - 15, float(y_chain[0]), win_trk, True)
    lb = _track_line(x_chain[0] + 15, x_chain[-1] - 15, float(y_chain[-1]), win_trk, True)
    ll = _track_line(y_chain[0] + 15, y_chain[-1] - 15, float(x_chain[0]), win_trk, False)
    lr = _track_line(y_chain[0] + 15, y_chain[-1] - 15, float(x_chain[-1]), win_trk, False)
    src = np.array([_isect(lt, ll), _isect(lt, lr), _isect(lb, lr), _isect(lb, ll)], dtype=np.float32)

    xL = 0.5 * (src[0, 0] + src[3, 0])
    xR = 0.5 * (src[1, 0] + src[2, 0])
    yT = 0.5 * (src[0, 1] + src[1, 1])
    yB = 0.5 * (src[2, 1] + src[3, 1])
    if (xR - xL) < 80 or (yB - yT) < 80:
        return None

    # Extend grid to the true last bottom/right divider line outside y_chain[-1]/x_chain[-1] if present
    n_c_blk = max(1, int(round((x_chain[-1] - x_chain[0]) / blk_w)))
    n_r_blk = max(1, int(round((y_chain[-1] - y_chain[0]) / blk_h)))
    cw = (xR - xL) / float(5 * n_c_blk)
    ch = (yB - yT) / float(5 * n_r_blk)
    while (yB + 5.0 * ch) < img_h + 10 and (img_h - 4 - int(round(yT + 5 * n_r_blk * ch))) > 3.5 * ch:
        n_r_blk += 1
        yB += 5.0 * ch
    while (xR + 5.0 * cw) < img_w + 10 and (img_w - 4 - int(round(xL + 5 * n_c_blk * cw))) > 3.5 * cw:
        n_c_blk += 1
        xR += 5.0 * cw

    R = 5 * n_r_blk
    C = 5 * n_c_blk
    if not (4 <= R <= 55 and 4 <= C <= 55):
        return None

    # Check top header line in original image and ensure top_pad >= 16px so row 0 clues never clip above y=0
    top_pad = 22
    left_pad = 16
    dst = np.array(
        [
            [xL + left_pad, yT + top_pad],
            [xR + left_pad, yT + top_pad],
            [xR + left_pad, yB + top_pad],
            [xL + left_pad, yB + top_pad],
        ],
        dtype=np.float32,
    )
    # Wait: use original src corners against y_chain[0]/y_chain[-1]/x_chain[0]/x_chain[-1]
    xL0, xR0 = 0.5 * (src[0, 0] + src[3, 0]), 0.5 * (src[1, 0] + src[2, 0])
    yT0, yB0 = 0.5 * (src[0, 1] + src[1, 1]), 0.5 * (src[2, 1] + src[3, 1])
    dst_fit = np.array(
        [
            [xL0 + left_pad, yT0 + top_pad],
            [xR0 + left_pad, yT0 + top_pad],
            [xR0 + left_pad, yB0 + top_pad],
            [xL0 + left_pad, yB0 + top_pad],
        ],
        dtype=np.float32,
    )
    H = cv2.getPerspectiveTransform(src, dst_fit)
    uw = cv2.warpPerspective(
        bgr,
        H,
        (img_w + left_pad + 16, img_h + top_pad + int(round(5.0 * ch)) + 20),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_REPLICATE,
    )
    uwg = cv2.cvtColor(uw, cv2.COLOR_BGR2GRAY)
    xL_w = xL0 + left_pad
    yT_w = yT0 + top_pad
    xR_w = xL_w + C * cw
    yB_w = yT_w + R * ch

    # Detect exact clue lines on unwarped top/left subgrids
    hy_top = _cluster_1d(np.where(np.mean(uwg[0 : int(round(yT_w)) + 4, int(round(xL_w)) : int(round(xR_w))] < 150, axis=1) > 0.35)[0], min_dist=max(8, int(round(ch * 0.45))))
    vx_left = _cluster_1d(np.where(np.mean(uwg[int(round(yT_w)) : int(round(yB_w)), 0 : int(round(xL_w)) + 4] < 150, axis=0) > 0.35)[0], min_dist=max(8, int(round(cw * 0.45))))
    if len(hy_top) < 2 or len(vx_left) < 2:
        return None
    hy_d = [float(d) for d in np.diff(hy_top) if 0.70 * ch <= d <= 1.28 * ch]
    vx_d = [float(d) for d in np.diff(vx_left) if 0.70 * cw <= d <= 1.28 * cw]
    clue_step_y = float(np.median(hy_d)) if hy_d else float(ch * 0.98)
    clue_step_x = float(np.median(vx_d)) if vx_d else float(cw * 0.98)
    # Top row may start at hy_top[0] or 1 cell above hy_top[0] if near paper edge
    top_border_pts = [y for y in range(max(0, int(round(hy_top[0] - clue_step_y)) - 4), min(int(hy_top[0]), int(round(yT_w)))) if np.mean(uwg[y, int(round(xL_w)) : int(round(xR_w))] < 165) > 0.35]
    if top_border_pts and abs((hy_top[0] - top_border_pts[0]) - clue_step_y) <= 0.28 * clue_step_y:
        y_clue_top = int(top_border_pts[0])
    else:
        y_clue_top = max(0, int(hy_top[0]))
    left_border_pts = [x for x in range(max(0, int(round(vx_left[0] - clue_step_x)) - 4), int(vx_left[0])) if np.mean(uwg[int(round(yT_w)) : int(round(yB_w)), x] < 165) > 0.35]
    if left_border_pts and abs((vx_left[0] - left_border_pts[0]) - clue_step_x) <= 0.28 * clue_step_x:
        x_clue_left = int(left_border_pts[0])
    else:
        x_clue_left = max(0, int(vx_left[0]))

    n_clue_rows = max(1, int(round((yT_w - y_clue_top) / max(8.0, clue_step_y))))
    n_clue_cols = max(1, int(round((xL_w - x_clue_left) / max(8.0, clue_step_x))))
    # Extend n_clue_cols further left if thin/low-contrast grey border lines continue at exact clue_step_x intervals
    left_band = uwg[int(round(yT_w)) : int(round(yB_w)), max(0, int(round(xL_w - 4.0 * clue_step_x))) : int(round(xL_w))]
    if left_band.size > 0:
        bg_left = float(np.percentile(left_band, 80))
        thr_left = min(176, max(150, int(round(bg_left - 25.0))))
        for k_col in range(n_clue_cols + 1, int(xL_w // max(8.0, clue_step_x)) + 1):
            xk = int(round(xL_w - k_col * clue_step_x))
            if xk < 0:
                break
            win_x0, win_x1 = max(0, xk - 6), min(int(round(xL_w)), xk + 7)
            if win_x1 <= win_x0:
                break
            col_scores = np.mean(uwg[int(round(yT_w)) : int(round(yB_w)), win_x0:win_x1] < thr_left, axis=0)
            if float(np.max(col_scores)) > 0.35:
                n_clue_cols = k_col
            else:
                break
    x_clue_left = max(0, int(round(xL_w - n_clue_cols * clue_step_x)))
    # Snap x_clue_left cleanly to nearby vertical border peak if present
    c_scan0, c_scan1 = max(0, x_clue_left - 5), min(int(round(xL_w)), x_clue_left + 6)
    if c_scan1 > c_scan0:
        dark_col_score = np.mean(uwg[int(round(yT_w)) : int(round(yB_w)), c_scan0:c_scan1] < 160, axis=0)
        if float(np.max(dark_col_score)) > 0.28:
            x_clue_left = c_scan0 + int(np.argmax(dark_col_score))

    return {
        "bgr": uw,
        "work_gray": uwg,
        "y_lines": np.linspace(yT_w, yB_w, R + 1).round().astype(int).tolist(),
        "x_lines": np.linspace(xL_w, xR_w, C + 1).round().astype(int).tolist(),
        "y_clue_top": y_clue_top,
        "x_clue_left": x_clue_left,
        "subcell_mode": True,
        "n_clue_rows": n_clue_rows,
        "n_clue_cols": n_clue_cols,
    }


def _post_refine_region_margins(
    bgr: np.ndarray,
    gray: np.ndarray,
    reg: Optional[Dict[str, Any]],
    l_pred: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    """
    Rescue clipped clue header margins (`y_clue_top`, `x_clue_left`) using Layout UNet
    when heuristic detection leaves less than ~1.35 cell-heights of clue header space (#08).
    """
    if reg is None or reg.get("subcell_mode", False) or l_pred is None:
        return reg
    yl, xl = reg["y_lines"], reg["x_lines"]
    R = max(1, len(yl) - 1)
    C = max(1, len(xl) - 1)
    avg_h = (yl[-1] - yl[0]) / float(R)
    avg_w = (xl[-1] - xl[0]) / float(C)
    xcl = int(reg["x_clue_left"])
    yct = int(reg["y_clue_top"])

    reg_box = (xl[0], yl[0], xl[-1], yl[-1])
    if _box_iou(reg_box, l_pred["grid_box"]) >= 0.55:
        if (yl[0] - yct) < int(round(1.35 * avg_h)) and int(l_pred["y_clue_top"]) < yct:
            yct = _trim_top_ui_header_gap(bgr, yl, xl, max(0, int(l_pred["y_clue_top"])))
        elif (yl[0] - yct) > int(round(2.20 * avg_h)) and int(l_pred["y_clue_top"]) > yct + 12 and (yl[0] - int(l_pred["y_clue_top"])) >= max(24, int(round(1.45 * avg_h))):
            cand_yct = _trim_top_ui_header_gap(bgr, yl, xl, int(l_pred["y_clue_top"]))
            # Guard against truncating tall multi-number column headers (e.g., nonogram_2.png):
            # shrink yct if either band_above lacks aligned ink OR a wide clean blank gap separates it (e.g. Luma title banner).
            band_above = gray[yct:cand_yct, xl[0]:xl[-1]]
            has_col_ink = False
            if band_above.size >= 40 and C >= 3:
                col_ink_hits = 0
                bg_est = float(np.median(band_above))
                for c_idx in range(C):
                    c_patch = band_above[:, xl[c_idx] - xl[0] : xl[c_idx + 1] - xl[0]]
                    if c_patch.size > 0 and float(np.max(np.abs(c_patch.astype(np.float32) - bg_est))) > 48.0:
                        col_ink_hits += 1
                has_col_ink = col_ink_hits >= max(2, C // 3)
            has_sep_gap = False
            if has_col_ink and cand_yct > yct + 8:
                gap_y0 = max(yct, min(cand_yct, int(l_pred["y_clue_top"])) - max(18, int(round(avg_h * 0.9))))
                gap_y1 = min(yl[0], cand_yct + max(12, int(round(avg_h * 0.5))))
                if gap_y1 > gap_y0 + 8:
                    g_band = bgr[gap_y0:gap_y1, xl[0]:xl[-1]].astype(np.float32)
                    bg_g = np.median(g_band, axis=(0, 1)).reshape(1, 1, 3)
                    blank_rows = np.mean(np.max(np.abs(g_band - bg_g), axis=2) > 14.0, axis=1) < 0.025
                    run, max_run = 0, 0
                    for br in blank_rows:
                        run = (run + 1) if br else 0
                        if run > max_run:
                            max_run = run
                    has_sep_gap = max_run >= max(8, int(round(0.32 * avg_h)))
            if not has_col_ink or has_sep_gap:
                yct = cand_yct
        if (xl[0] - xcl) < int(round(1.35 * avg_w)) and int(l_pred["x_clue_left"]) < xcl:
            xcl = _trim_left_ui_margin(bgr, yl, xl, max(0, int(l_pred["x_clue_left"])))
        elif (xl[0] - xcl) > int(round(1.80 * avg_w)) and (
            xcl < 10 or int(l_pred["x_clue_left"]) > xcl + max(14, int(round(avg_w * 0.75)))
        ):
            # Trim extraneous left UI / notebook ruling lines or outer phone bezel
            safe_xcl = max(xcl, int(l_pred["x_clue_left"]) - max(8, int(round(avg_w * 0.45))))
            if safe_xcl > xcl + 6 or xcl < 10:
                xcl = _trim_left_ui_margin(bgr, yl, xl, max(xcl, safe_xcl))

    reg["x_clue_left"] = max(0, xcl)
    reg["y_clue_top"] = max(0, yct)
    return reg


def detect_nonogram_regions(
    bgr: np.ndarray,
    gray: np.ndarray,
    expected_dims: Optional[Tuple[int, int]] = None,
) -> Optional[Dict[str, Any]]:
    """
    Detect the play grid cell boundaries (y_lines, x_lines) and clue header bounds
    across integrated-table, clue-subgrid, external-pill, unframed-strip, colored-line,
    dark-theme, rounded-tile, and full-screen Retina mobile/desktop Nonogram screenshots.
    """
    img_h, img_w = gray.shape[:2]
    is_hi_res = min(img_h, img_w) >= 850
    layout_det = get_layout_detector()
    l_pred = layout_det.predict(bgr, min_conf=0.62) if layout_det.available else None

    init_thresholds = ((14.0, 10.0),) if is_hi_res else ((14.0, 10.0), (8.0, 6.0), (5.0, 4.5))
    reg = _detect_native(bgr, gray, allow_small_rc=not is_hi_res, thresholds=init_thresholds)
    native_fallback: Optional[Dict[str, Any]] = None
    if reg is not None:
        if not reg.get("subcell_mode", False):
            dx_tmp, dy_tmp = _compute_bgr_edges(bgr)
            reg["y_lines"], reg["x_lines"] = _trim_non_grid_outer_strips(dx_tmp, dy_tmp, reg["y_lines"], reg["x_lines"])
        reg = _post_refine_region_margins(bgr, gray, reg, l_pred=l_pred)
        has_margins = (
            (reg["x_lines"][0] - reg["x_clue_left"]) >= 12
            and (reg["y_lines"][0] - reg["y_clue_top"]) >= 12
        )
        det_dims = (len(reg["y_lines"]) - 1, len(reg["x_lines"]) - 1)
        valid_rc = 4 <= det_dims[0] <= 55 and 4 <= det_dims[1] <= 55
        if has_margins and valid_rc and (expected_dims is None or det_dims == expected_dims):
            reg_box = (reg["x_lines"][0], reg["y_lines"][0], reg["x_lines"][-1], reg["y_lines"][-1])
            defer_to_unet = False
            if l_pred is not None:
                lb = l_pred["grid_box"]
                ix0, iy0 = max(reg_box[0], lb[0]), max(reg_box[1], lb[1])
                ix1, iy1 = min(reg_box[2], lb[2]), min(reg_box[3], lb[3])
                inter = float(max(0, ix1 - ix0) * max(0, iy1 - iy0))
                area_reg = float(max(1, (reg_box[2] - reg_box[0]) * (reg_box[3] - reg_box[1])))
                area_lp = float(max(1, (lb[2] - lb[0]) * (lb[3] - lb[1])))
                cw_r = (reg_box[2] - reg_box[0]) / float(max(1, det_dims[1]))
                ch_r = (reg_box[3] - reg_box[1]) / float(max(1, det_dims[0]))
                # Case A: _detect_native latched onto a smaller 3x3/5x5 sub-quadrant or clipped 1 side inside UNet's grid (im-stumped)
                if (inter / area_reg) >= 0.72 and area_lp >= 1.24 * area_reg:
                    defer_to_unet = True
                # Case B: _detect_native swallowed outer subgrid clue frames (`subgrid_closed` / wrong box IoU < 0.55)
                elif _box_iou(reg_box, lb) < 0.55 and l_pred["confidence"] >= 0.85 and (
                    area_reg >= 1.30 * area_lp or reg["x_clue_left"] <= 6 or reg["y_clue_top"] <= 6
                ):
                    defer_to_unet = True
                # Case C: _detect_native absorbed top/left clue strips inside UNet's confident grid (#6_grad30x30)
                elif l_pred["confidence"] >= 0.90 and area_reg >= 1.18 * area_lp and (
                    (lb[0] - reg_box[0]) >= max(14.0, 1.15 * cw_r)
                    or (lb[1] - reg_box[1]) >= max(14.0, 1.15 * ch_r)
                ):
                    defer_to_unet = True
                # Case D: _detect_native produced strongly non-square cells (e.g. 11x20 instead of 20x20 on Luma dark)
                elif (
                    (cw_r / max(1.0, ch_r) >= 1.48 or ch_r / max(1.0, cw_r) >= 1.48)
                    and _box_iou(reg_box, lb) >= 0.70
                    and l_pred["confidence"] >= 0.85
                ):
                    defer_to_unet = True
            if defer_to_unet:
                native_fallback = reg
            else:
                return reg
        elif (not has_margins) or (not valid_rc):
            reg = None

    # Universal scale-invariant detector (max-pooled edges + framed/projection boxes + periodic lattice)
    u_reg = _detect_universal_grid(bgr, gray, expected_dims=expected_dims)
    if u_reg is not None:
        dx_tmp, dy_tmp = _compute_bgr_edges(bgr)
        u_reg["y_lines"], u_reg["x_lines"] = _trim_non_grid_outer_strips(dx_tmp, dy_tmp, u_reg["y_lines"], u_reg["x_lines"])
    u_reg = _post_refine_region_margins(bgr, gray, u_reg, l_pred=l_pred)
    u_dims = (len(u_reg["y_lines"]) - 1, len(u_reg["x_lines"]) - 1) if u_reg is not None else (0, 0)
    u_ok = (
        u_reg is not None
        and 4 <= u_dims[0] <= 55
        and 4 <= u_dims[1] <= 55
        and (expected_dims is None or u_dims == expected_dims)
    )

    def _maybe_upgrade_subcell(cand_reg: Dict[str, Any]) -> Dict[str, Any]:
        if cand_reg.get("subcell_mode", False) or l_pred is None:
            return cand_reg
        ux0, uy0, ux1, uy1 = cand_reg["x_lines"][0], cand_reg["y_lines"][0], cand_reg["x_lines"][-1], cand_reg["y_lines"][-1]
        uy_ct, ux_cl = cand_reg["y_clue_top"], cand_reg["x_clue_left"]
        top_zone = gray[max(0, uy_ct) : max(1, uy0 - 2), ux0:ux1]
        left_zone = gray[uy0:uy1, max(0, ux_cl) : max(1, ux0 - 2)]
        has_sub_h = top_zone.shape[0] > 8 and len(_cluster_1d(np.where(np.mean(np.abs(top_zone[1:].astype(np.int16) - top_zone[:-1].astype(np.int16)) > 8, axis=1) > 0.40)[0], 6)) >= 3
        has_sub_v = left_zone.shape[1] > 8 and len(_cluster_1d(np.where(np.mean(np.abs(left_zone[:, 1:].astype(np.int16) - left_zone[:, :-1].astype(np.int16)) > 8, axis=0) > 0.40)[0], 6)) >= 3
        if has_sub_h and has_sub_v:
            deskew_cand = _deskew_and_detect_subcell(bgr, gray, l_pred)
            if deskew_cand is not None:
                return deskew_cand
        return cand_reg

    # Layout UNet guard & rescue: runs when universal detector missed, gave wrong dims, or disagrees with UNet (IoU < 0.55)
    if l_pred is not None:
        u_is_clean_sq = u_ok and u_dims[0] == u_dims[1] and u_dims[0] >= 8
        u_iou_lp = _box_iou((u_reg["x_lines"][0], u_reg["y_lines"][0], u_reg["x_lines"][-1], u_reg["y_lines"][-1]), l_pred["grid_box"]) if (u_ok and u_reg is not None) else 0.0
        need_layout = (not u_ok) or (u_iou_lp < 0.55) or ((native_fallback is not None) and (not u_is_clean_sq or u_iou_lp < 0.72))
        if need_layout:
            l_reg = _refine_grid_inside_box(
                bgr,
                gray,
                l_pred["grid_box"],
                l_pred["x_clue_left"],
                l_pred["y_clue_top"],
                expected_dims=expected_dims,
            )
            if l_reg is not None:
                if not l_reg.get("subcell_mode", False):
                    dx_tmp, dy_tmp = _compute_bgr_edges(bgr)
                    l_reg["y_lines"], l_reg["x_lines"] = _trim_non_grid_outer_strips(
                        dx_tmp, dy_tmp, l_reg["y_lines"], l_reg["x_lines"]
                    )
                l_reg = _post_refine_region_margins(bgr, gray, l_reg, l_pred=l_pred)
                det_dims = (len(l_reg["y_lines"]) - 1, len(l_reg["x_lines"]) - 1)
                if 4 <= det_dims[0] <= 55 and 4 <= det_dims[1] <= 55 and (expected_dims is None or det_dims == expected_dims):
                    # Keep clean NxN `u_reg` if `l_reg` became elongated into UI buttons/banners while `u_reg` already agrees with `l_pred`
                    if u_is_clean_sq and u_iou_lp >= 0.55 and det_dims[0] != det_dims[1]:
                        return _maybe_upgrade_subcell(u_reg)
                    # If UNet refined right back onto `native_fallback` (e.g. nonogram_21 4x4), OR
                    # `native_fallback` is already a clean NxN (>=8x8) square grid while UNet stretched one side into UI (#5 12x12 -> 19x12),
                    # keep `native_fallback`.
                    if native_fallback is not None:
                        nb = (
                            native_fallback["x_lines"][0],
                            native_fallback["y_lines"][0],
                            native_fallback["x_lines"][-1],
                            native_fallback["y_lines"][-1],
                        )
                        lb_ref = (
                            l_reg["x_lines"][0],
                            l_reg["y_lines"][0],
                            l_reg["x_lines"][-1],
                            l_reg["y_lines"][-1],
                        )
                        nf_dims = (len(native_fallback["y_lines"]) - 1, len(native_fallback["x_lines"]) - 1)
                        is_clean_square_nf = nf_dims[0] == nf_dims[1] and nf_dims[0] >= 8
                        area_nb = float(max(1, (nb[2] - nb[0]) * (nb[3] - nb[1])))
                        area_lref = float(max(1, (lb_ref[2] - lb_ref[0]) * (lb_ref[3] - lb_ref[1])))
                        if (area_nb < 1.14 * area_lref and _box_iou(nb, lb_ref) >= 0.75) or (
                            is_clean_square_nf and det_dims[0] != det_dims[1] and _box_iou(nb, lb_ref) >= 0.45
                        ):
                            return _maybe_upgrade_subcell(native_fallback)
                    return _maybe_upgrade_subcell(l_reg)

    if u_ok and u_reg is not None:
        return _maybe_upgrade_subcell(u_reg)

    deskew_reg = _deskew_and_detect_subcell(bgr, gray, l_pred)
    if deskew_reg is not None:
        return deskew_reg

    if native_fallback is not None:
        return native_fallback

    # Legacy downscaled pyramid fallback as final safety net
    if min(img_h, img_w) > 560:
        for target_short in (500.0, 700.0):
            if min(img_h, img_w) <= target_short * 1.15:
                continue
            sc = target_short / float(min(img_h, img_w))
            sw = max(120, int(round(img_w * sc)))
            sh = max(120, int(round(img_h * sc)))
            bgr_s = cv2.resize(bgr, (sw, sh), interpolation=cv2.INTER_AREA)
            gray_s = cv2.resize(gray, (sw, sh), interpolation=cv2.INTER_AREA)
            s_reg = _detect_native(bgr_s, gray_s, allow_small_rc=True)
            if s_reg is not None:
                work_full = gray.copy()
                if float(np.median(work_full)) < 127.0:
                    work_full = 255 - work_full
                yl_full = [int(round(y / sc)) for y in s_reg["y_lines"]]
                xl_full = [int(round(x / sc)) for x in s_reg["x_lines"]]
                yt_full = int(round(s_reg["y_clue_top"] / sc))
                xl_clue = int(round(s_reg["x_clue_left"] / sc))
                if not s_reg.get("subcell_mode", False):
                    yt_full = _trim_top_ui_header_gap(bgr, yl_full, xl_full, yt_full)
                    xl_clue = _trim_left_ui_margin(bgr, yl_full, xl_full, xl_clue)
                out_reg = {
                    "bgr": bgr,
                    "work_gray": work_full,
                    "y_lines": yl_full,
                    "x_lines": xl_full,
                    "y_clue_top": max(0, yt_full),
                    "x_clue_left": max(0, xl_clue),
                    "subcell_mode": s_reg.get("subcell_mode", False),
                    "n_clue_rows": s_reg.get("n_clue_rows", 0),
                    "n_clue_cols": s_reg.get("n_clue_cols", 0),
                }
                return _post_refine_region_margins(bgr, gray, out_reg, l_pred=l_pred)

    if is_hi_res:
        reg_low = _detect_native(bgr, gray, allow_small_rc=True, thresholds=((8.0, 6.0), (5.0, 4.5)))
        if reg_low is not None:
            return _post_refine_region_margins(bgr, gray, reg_low, l_pred=l_pred)

    return _post_refine_region_margins(bgr, gray, native_fallback if native_fallback is not None else reg, l_pred=l_pred)


def _has_standard_grid_size(reg: Optional[Dict[str, Any]]) -> bool:
    """True when both detected dimensions are multiples of 5, as in almost every published Nonogram."""
    return reg is not None and (len(reg["y_lines"]) - 1) % 5 == 0 and (len(reg["x_lines"]) - 1) % 5 == 0


def locate_nonogram_board(bgr: np.ndarray) -> Tuple[np.ndarray, Optional[Dict[str, Any]]]:
    """Find the board, straightening tilted photos first. Returns (image the region refers to, region or None)."""
    # Photos: make the grid lines axis-aligned first, every later step assumes a straight grid
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    straight, was_warped = straighten_board_image(bgr)
    if was_warped:
        straight_gray = cv2.cvtColor(straight, cv2.COLOR_BGR2GRAY)
        reg = detect_nonogram_regions(straight, straight_gray)
        if reg is not None:
            refit_printed_lattice(reg)
        use_straight = _has_standard_grid_size(reg)
        if not use_straight:
            # Unusual size after warping (curved page, over-correction): keep the original image if it reads better
            orig_reg = detect_nonogram_regions(bgr, gray)
            if orig_reg is not None and (
                reg is None or orig_reg["subcell_mode"] or _has_standard_grid_size(orig_reg)
            ):
                reg = orig_reg
            else:
                use_straight = reg is not None
        if use_straight:
            return straight, reg
    else:
        reg = detect_nonogram_regions(bgr, gray)
    return bgr, reg


def _flatten_illumination(bgr: np.ndarray) -> np.ndarray:
    """Divide out slow brightness changes (shadows, uneven light) while keeping the local contrast."""
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    small = cv2.resize(gray, None, fx=0.125, fy=0.125, interpolation=cv2.INTER_AREA)
    span = max(gray.shape) / 12.0
    k = int(span / 8) | 1
    background = cv2.morphologyEx(small, cv2.MORPH_CLOSE, np.ones((k, k), np.uint8))
    background = cv2.GaussianBlur(background, (0, 0), max(1.0, span / 12))
    background = cv2.resize(background, (gray.shape[1], gray.shape[0]))
    gain = np.minimum(np.percentile(background, 90) / np.maximum(background, 12.0), 4.0)
    return np.clip(bgr * gain[..., None], 0, 255).astype(np.uint8)


def _detect_with_layout_box(bgr: np.ndarray) -> Optional[Dict[str, Any]]:
    """Trust the layout network for the board position and only look for grid lines inside its box."""
    layout = get_layout_detector().predict(bgr, min_conf=0.3)
    if layout is None:
        return None
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    return _refine_grid_inside_box(bgr, gray, layout["grid_box"], layout["x_clue_left"], layout["y_clue_top"])


def _region_on_original(reg: Optional[Dict[str, Any]], scale: float, bgr: np.ndarray) -> Optional[Dict[str, Any]]:
    """Map a region found on a processed copy (resized by `scale`) back to `bgr`; subcell regions are not supported."""
    if reg is None or reg["subcell_mode"]:
        return None
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    mapped = dict(reg)
    mapped["bgr"] = bgr
    mapped["work_gray"] = 255 - gray if np.median(reg["work_gray"]) > 127 > np.median(gray) else gray
    mapped["y_lines"] = [int(round(v / scale)) for v in reg["y_lines"]]
    mapped["x_lines"] = [int(round(v / scale)) for v in reg["x_lines"]]
    mapped["y_clue_top"] = int(reg["y_clue_top"] / scale)
    mapped["x_clue_left"] = int(reg["x_clue_left"] / scale)
    return mapped


def _alternative_regions(bgr: np.ndarray, max_scale: float) -> Iterator[Optional[Dict[str, Any]]]:
    """Lazily detect the grid again on sharpened, resized and evenly lit copies, the most useful ones first.

    Full detections on copies resized by more than `max_scale` are skipped, they would take too long.
    """

    def rescaled(image: np.ndarray, scale: float) -> Optional[Dict[str, Any]]:
        interpolation = cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC
        copy = image if scale == 1 else cv2.resize(image, None, fx=scale, fy=scale, interpolation=interpolation)
        return _region_on_original(detect_nonogram_regions(copy, cv2.cvtColor(copy, cv2.COLOR_BGR2GRAY)), scale, bgr)

    sharp = cv2.addWeighted(bgr, 2.0, cv2.GaussianBlur(bgr, (0, 0), 1.5), -1.0, 0)
    attempts = (
        (0.0, lambda: _region_on_original(_detect_with_layout_box(sharp), 1.0, bgr)),
        (0.0, lambda: _region_on_original(_detect_with_layout_box(bgr), 1.0, bgr)),
        (1.5, lambda: rescaled(bgr, 1.5)),
        (1.5, lambda: rescaled(_flatten_illumination(bgr), 1.5)),
        (1.25, lambda: rescaled(bgr, 1.25)),
        (0.67, lambda: rescaled(bgr, 0.67)),
        (1.0, lambda: rescaled(_flatten_illumination(bgr), 1.0)),
    )
    for scale, attempt in attempts:
        if scale > max_scale:
            continue
        try:
            yield attempt()
        except Exception as exc:
            sys.stderr.write(f"[WARN] Nonogram grid retry failed: {exc!r}\n")
            yield None


def _is_same_grid(a: Dict[str, Any], b: Dict[str, Any]) -> bool:
    """Same number of lines and outer borders within 20% of a cell."""
    for axis in ("y_lines", "x_lines"):
        p, q = a[axis], b[axis]
        if len(p) != len(q):
            return False
        tolerance = 0.2 * (p[-1] - p[0]) / (len(p) - 1)
        if abs(p[0] - q[0]) > tolerance or abs(p[-1] - q[-1]) > tolerance:
            return False
    return True


def _has_blank_border(rows: List[List[int]], cols: List[List[int]]) -> bool:
    return not (rows[0] and rows[-1] and cols[0] and cols[-1])


def _strip_blank_borders(lines: List[List[int]]) -> List[List[int]]:
    filled = [i for i, clues in enumerate(lines) if clues]
    return lines[filled[0] : filled[-1] + 1] if filled else []


def _looks_like_whole_board(rows: List[List[int]], cols: List[List[int]]) -> bool:
    """False when a solvable reading still suggests that the grid has superfluous empty lines at its border."""
    if not _has_blank_border(rows, cols):
        return True
    if len(rows) % 5 or len(cols) % 5:
        return False
    # Published boards may start with one or two blank lines, three in a row mean a margin was counted as cells
    return all(any(side) for lines in (rows, cols) for side in (lines[:3], lines[-3:]))


def _load_clue_reader() -> Optional[ClueStripReader]:
    """Clue-strip reader, or None when its models or onnxruntime are unavailable (the digit OCR then works alone)."""
    if not (os.path.isfile(NONOGRAM_CLUE_ROWS_PATH) and os.path.isfile(NONOGRAM_CLUE_COLS_PATH)):
        return None
    try:
        return ClueStripReader(NONOGRAM_CLUE_ROWS_PATH, NONOGRAM_CLUE_COLS_PATH)
    except Exception as exc:
        sys.stderr.write(f"[WARN] Nonogram clue strip reader unavailable: {exc!r}\n")
        return None


def _load_board_reader(
    first_reader: Optional[ClueStripReader],
) -> Optional[Tuple[NonogramBoardLocator, ClueEnsemble]]:
    """Neural board locator and two-reader clue ensemble, or None when any model or onnxruntime is unavailable."""
    paths = (NONOGRAM_CORNER_PATH, NONOGRAM_LINES_PATH, NONOGRAM_CLUE2_ROWS_PATH, NONOGRAM_CLUE2_COLS_PATH)
    if first_reader is None or not all(os.path.isfile(p) for p in paths):
        return None
    try:
        locator = NonogramBoardLocator(NONOGRAM_CORNER_PATH, NONOGRAM_LINES_PATH)
        second_reader = ClueStripReader(NONOGRAM_CLUE2_ROWS_PATH, NONOGRAM_CLUE2_COLS_PATH)
        return locator, ClueEnsemble([second_reader, first_reader])
    except Exception as exc:
        sys.stderr.write(f"[WARN] Nonogram neural board reader unavailable: {exc!r}\n")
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
        self.neural_clf: Optional[TrainedDigitClassifier] = None
        self.cnn_clf: Optional[NonogramDigitCNN] = None
        self._has_nonogram_model = False
        self._last_pill_cover_mask: Optional[np.ndarray] = None
        if use_neural_model:
            self._has_nonogram_model = os.path.exists(NONOGRAM_MODEL_PATH)
            model_path = NONOGRAM_MODEL_PATH if self._has_nonogram_model else DEFAULT_MODEL_PATH
            self.neural_clf = TrainedDigitClassifier(model_path=model_path)
            self.cnn_clf = NonogramDigitCNN()
        self.clue_reader = _load_clue_reader() if use_neural_model else None
        self.board_reader = _load_board_reader(self.clue_reader)

    def _apply_strip_reader(
        self,
        reg: Dict[str, Any],
        row_clues: List[List[int]],
        col_clues: List[List[int]],
        uncertain_rows: List[int],
        uncertain_cols: List[int],
    ) -> Tuple[List[List[int]], List[List[int]], List[int], List[int]]:
        """Cross-check the digit OCR with the whole-strip reader.

        A digit OCR reading that is solvable is kept and only loses the doubts the strip reader settles.
        Otherwise both readings are fused under the board constraints; lines that the constraints had to
        bend without support from either reader are reported as uncertain, so the web app asks the user
        instead of solving a wrong board.
        """
        if self.clue_reader is None:
            return row_clues, col_clues, uncertain_rows, uncertain_cols
        try:
            row_lp, col_lp = self.clue_reader.log_probs(reg)
        except Exception as exc:
            sys.stderr.write(f"[WARN] Nonogram clue strip reader failed: {exc!r}\n")
            return row_clues, col_clues, uncertain_rows, uncertain_cols
        # None = solver timed out or is missing although the sums match: do not replace such a reading either
        if _can_solve_nonogram(row_clues, col_clues) is not False:
            return (
                row_clues,
                col_clues,
                [r for r in uncertain_rows if greedy_decode(row_lp[r]) != row_clues[r]],
                [c for c in uncertain_cols if greedy_decode(col_lp[c]) != col_clues[c]],
            )
        fused = fuse_clues(row_lp, col_lp, row_clues, col_clues, _can_solve_nonogram)
        doubtful_rows, doubtful_cols = fused.doubtful_rows, fused.doubtful_cols
        if fused.solvable:
            # A bent line that the digit OCR read the same way on its own is confirmed, do not bother the user with it
            doubtful_rows = [r for r in doubtful_rows if fused.rows[r] != row_clues[r]]
            doubtful_cols = [c for c in doubtful_cols if fused.cols[c] != col_clues[c]]
        return fused.rows, fused.cols, doubtful_rows, doubtful_cols

    def _build_template_bank(self) -> None:
        self.templates = get_digit_template_bank()
        self.template_mats = get_digit_template_matrices()

    @staticmethod
    def _extract_soft_digit_crop(
        strip_bgr: Optional[np.ndarray],
        strip_bin: np.ndarray,
        x: int,
        y: int,
        w: int,
        h: int,
    ) -> Optional[np.ndarray]:
        """
        Extract a soft anti-aliased grayscale digit crop `[0..255]` from `strip_bgr` inside `(x, y, w, h)`,
        preserving subtle grayscale loops/gaps for `NonogramDigitCNN`.
        """
        if strip_bgr is None or strip_bgr.size == 0 or w < 2 or h < 3:
            return None
        sh, sw = strip_bgr.shape[:2]
        x0, y0 = max(0, x), max(0, y)
        x1, y1 = min(sw, x + w), min(sh, y + h)
        if x1 <= x0 or y1 <= y0:
            return None
        roi_bgr = strip_bgr[y0:y1, x0:x1].astype(np.float32)
        roi_bin = strip_bin[y0:y1, x0:x1]
        if roi_bin.size == 0 or not np.any(roi_bin > 0):
            return None
        # Estimate local background around the box from non-foreground pixels in a 3px padded ring
        px0, py0 = max(0, x0 - 3), max(0, y0 - 3)
        px1, py1 = min(sw, x1 + 3), min(sh, y1 + 3)
        pad_bgr = strip_bgr[py0:py1, px0:px1].astype(np.float32)
        pad_bin = strip_bin[py0:py1, px0:px1]
        bg_px = pad_bgr[pad_bin == 0]
        if len(bg_px) >= 4:
            bg_vec = np.median(bg_px, axis=0)
        else:
            bg_vec = np.percentile(pad_bgr.reshape(-1, 3), 80, axis=0)
        dist = np.linalg.norm(roi_bgr - bg_vec.reshape(1, 1, 3), axis=2)
        hi = float(np.percentile(dist[roi_bin > 0], 96)) if np.any(roi_bin > 0) else float(np.max(dist))
        if hi < 12.0:
            return None
        soft = np.clip(dist * (255.0 / hi), 0.0, 255.0)
        # Suppress stray background texture outside a 1px dilation of the binary mask
        support = cv2.dilate((roi_bin > 0).astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
        soft = np.where(support, soft, 0.0)
        return np.round(soft).astype(np.uint8)

    def classify_digit_with_info(
        self,
        crop_bin: np.ndarray,
        allow_zero: bool = True,
        crop_soft: Optional[np.ndarray] = None,
    ) -> Tuple[int, float, int, float]:
        """Returns (best_digit, best_score, runner_up_digit, runner_up_score)."""
        ys, xs = np.where(crop_bin > 0)
        if len(xs) == 0:
            return 1, 0.0, 1, 0.0
        crop = crop_bin[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
        h, w = crop.shape

        # Narrow aspect ratio or thin vertical middle stem strongly indicates '1' (unless hollow center '0' when allow_zero=True)
        core_y0, core_y1 = int(h * 0.32), max(int(h * 0.32) + 1, int(h * 0.68))
        core_x0, core_x1 = int(w * 0.28), max(int(w * 0.28) + 1, int(w * 0.72))
        is_hollow_zero = (
            allow_zero
            and w >= 5
            and h >= 10
            and float(np.mean(crop[core_y0:core_y1, core_x0:core_x1] > 0)) < 0.38
            and float(np.mean(crop[: max(1, int(h * 0.25)), :] > 0)) > 0.35
            and float(np.mean(crop[min(h - 1, int(h * 0.75)) :, :] > 0)) > 0.35
        )
        if not is_hollow_zero:
            if w / float(h) < 0.28:
                return 1, 0.95, 7, 0.50

            mid = crop[int(h * 0.28) : int(h * 0.78), :]
            _, m_xs = np.where(mid > 0)
            if len(m_xs) > 0 and (np.ptp(m_xs) + 1) / float(h) < 0.24:
                return 1, 0.93, 7, 0.50

        norm = cv2.resize(crop, (20, 28), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
        center_spine = float(np.mean(norm[:, 6:14]))
        if not is_hollow_zero and (
            (w / float(h) < 0.45 and center_spine > 0.88) or (w / float(h) < 0.63 and center_spine > 0.955 and h <= 14)
        ):
            return 1, 0.93, 8, 0.70

        norm_vec = norm.reshape(-1)
        norm_vec = norm_vec / (np.sqrt(float(np.sum(norm_vec * norm_vec))) + 1e-6)
        digits = list(range(10) if allow_zero else range(1, 10))

        digit_best: Dict[int, float] = {}
        for d in digits:
            mat = self.template_mats.get(d)
            digit_best[d] = float(np.max(mat @ norm_vec)) if (mat is not None and len(mat) > 0) else -1e9

        best_tmpl_score = max(digit_best.values())
        cnn_proba = (
            self.cnn_clf.predict_proba(crop, allow_zero=allow_zero)
            if (self.cnn_clf is not None and self.cnn_clf.available)
            else None
        )
        p_soft = None
        if (
            cnn_proba is not None
            and crop_soft is not None
            and crop_soft.size > 0
            and self.cnn_clf is not None
        ):
            top_b = max(cnn_proba.items(), key=lambda kv: kv[1])[0]
            max_b = max(cnn_proba.values())
            # Use soft-grayscale CNN on tiny glyphs (h <= 14), uncertain binary predictions, or '6'
            if top_b == 6 or max_b < 0.78 or h <= 14:
                p_soft = self.cnn_clf.predict_proba(crop_soft, allow_zero=allow_zero)
                if p_soft is not None:
                    max_s = max(p_soft.values())
                    if h <= 12 and max_s >= 0.85:
                        cnn_proba = {d: 0.82 * p_soft[d] + 0.18 * cnn_proba[d] for d in digits}
                    elif max_s >= 0.72 or (top_b == 6 and max_s >= 0.62):
                        cnn_proba = {d: 0.65 * p_soft[d] + 0.35 * cnn_proba[d] for d in digits}

        mlp_proba = (
            self.neural_clf.predict_proba(crop, allow_zero=allow_zero)
            if (self.neural_clf is not None and (self._has_nonogram_model or best_tmpl_score < 0.78 or cnn_proba is not None))
            else None
        )
        if cnn_proba is not None and mlp_proba is not None:
            cnn_top = max(cnn_proba.values())
            if h <= 12 and cnn_top >= 0.85:
                for d in digits:
                    digit_best[d] = 0.68 * cnn_proba[d] + 0.20 * mlp_proba[d] + 0.12 * digit_best[d]
            else:
                for d in digits:
                    if not self._has_nonogram_model and allow_zero and d == 0 and digit_best.get(0, 0.0) >= 0.75:
                        digit_best[d] = 0.68 * cnn_proba[d] + 0.32 * digit_best[d]
                    else:
                        digit_best[d] = 0.52 * cnn_proba[d] + 0.33 * mlp_proba[d] + 0.15 * digit_best[d]
        elif cnn_proba is not None:
            for d in digits:
                digit_best[d] = 0.68 * cnn_proba[d] + 0.32 * digit_best[d]
        elif mlp_proba is not None:
            nw = 0.62 if self._has_nonogram_model else 0.30
            tw = 1.0 - nw
            for d in digits:
                if not self._has_nonogram_model and allow_zero and d == 0 and digit_best.get(0, 0.0) >= 0.75:
                    continue
                digit_best[d] = nw * mlp_proba[d] + tw * digit_best[d]

        ranked = sorted(digit_best.items(), key=lambda kv: kv[1], reverse=True)
        best_d, best_s = ranked[0]
        ru_d, ru_s = ranked[1] if len(ranked) > 1 else (best_d, 0.0)
        top_pair = {best_d, ru_d}

        # Structural disambiguation ONLY among the top-2 closest candidates
        if best_s - ru_s < 0.14:
            if top_pair == {0, 6} and allow_zero:
                upper_right_outer = float(np.mean(norm[6:13, 14:]))
                mid_core = float(np.mean(norm[11:17, 6:14]))
                if upper_right_outer > 0.42 and mid_core < 0.30:
                    best_d, ru_d = 0, 6
                elif upper_right_outer < 0.25 and mid_core > 0.38:
                    best_d, ru_d = 6, 0
            elif top_pair == {5, 6}:
                min_left_row = min(float(np.mean(norm[rr, :6])) for rr in range(13, 21))
                if min_left_row < 0.16:
                    best_d, ru_d = 5, 6
                elif min_left_row > 0.35:
                    best_d, ru_d = 6, 5
            elif top_pair == {6, 8} and best_s - ru_s < 0.10:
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
            elif top_pair == {1, 2} and (best_s - ru_s < 0.16 or (h <= 11 and best_d == 2 and ru_d == 1 and best_s - ru_s < 0.38)):
                upper_right_two = float(np.mean(norm[5:13, 14:]))
                if center_spine >= 0.60 and upper_right_two <= 0.38:
                    best_d, ru_d = 1, 2
                elif w / float(h) >= 0.70 and upper_right_two >= 0.48:
                    best_d, ru_d = 2, 1
            elif top_pair == {5, 8} and best_s - ru_s < 0.06:
                min_left_row = min(float(np.mean(norm[rr, :6])) for rr in range(13, 21))
                if min_left_row < 0.12:
                    best_d, ru_d = 5, 8
                elif min_left_row > 0.38:
                    best_d, ru_d = 8, 5

        return best_d, float(best_s), ru_d, float(ru_s)

    def _extract_pill_badge_digits(
        self, strip_bgr: np.ndarray, gray: np.ndarray, sat: np.ndarray, is_row: bool, expected_cell_dim: float
    ) -> np.ndarray:
        """
        Extract light or dark digits sitting inside saturated or dark/black pill badges
        (e.g. yellow/brown/blue/red/pink/black badges in #08, #10, #11) without merging adjacent pills.
        Also records covered badge silhouettes in `self._last_pill_cover_mask`.
        """
        h, w = gray.shape
        out = np.zeros((h, w), dtype=np.uint8)
        covered = np.zeros((h, w), dtype=np.uint8)
        had_colored_pill = False
        b_ch, _, r_ch = strip_bgr[:, :, 0], strip_bgr[:, :, 1], strip_bgr[:, :, 2]

        # Separate masks by color/luminance family so adjacent differently-colored pills never fuse
        m_bright_col = ((sat > 85) & (gray >= 150)).astype(np.uint8) * 255
        m_warm_dark = ((sat > 85) & (gray < 150) & (r_ch >= b_ch)).astype(np.uint8) * 255
        m_cool_dark = ((sat > 85) & (b_ch > r_ch + 25) & (gray < 185)).astype(np.uint8) * 255
        m_black_box = ((sat <= 65) & (gray < 55)).astype(np.uint8) * 255

        max_pill_h = max(36.0, expected_cell_dim * 2.2) if not is_row else max(35.0, expected_cell_dim * 1.35)
        max_pill_w = max(36.0, expected_cell_dim * 2.2) if is_row else max(35.0, expected_cell_dim * 1.35)

        for p_idx, pmask in enumerate((m_bright_col, m_warm_dark, m_cool_dark, m_black_box)):
            cnts_p, _ = cv2.findContours(pmask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for c in cnts_p:
                x0, y0, pw, ph = cv2.boundingRect(c)
                if pw < (14 if p_idx == 3 else 10) or ph < (12 if p_idx == 3 else 9) or pw > max_pill_w or ph > max_pill_h:
                    continue
                sub_m = pmask[y0 : y0 + ph, x0 : x0 + pw] > 0
                fill_m = float(np.mean(sub_m))
                if fill_m < (0.68 if p_idx == 3 else 0.52):
                    continue
                iy0, iy1 = min(1, ph - 1), max(0, ph - 2)
                ix0, ix1 = min(1, pw - 1), max(0, pw - 2)
                edge_checks = [
                    y0 == 0 or float(np.mean(sub_m[iy0, :])) >= 0.65,
                    (y0 + ph >= h) or float(np.mean(sub_m[iy1, :])) >= 0.65,
                    x0 == 0 or float(np.mean(sub_m[:, ix0])) >= 0.65,
                    (x0 + pw >= w) or float(np.mean(sub_m[:, ix1])) >= 0.65,
                ]
                if not all(edge_checks):
                    continue
                if p_idx < 3 and min(pw, ph) < 15:
                    # Reject bare curved colored digits ('0', '8') whose thin strokes don't form a solid pill border
                    corner_vals = [sub_m[iy0, ix0], sub_m[iy0, ix1], sub_m[iy1, ix0], sub_m[iy1, ix1]]
                    if sum(bool(v) for v in corner_vals) < 3:
                        continue
                if p_idx == 3:
                    # Black badge must be a solid dark box on top & bottom inset edges on a light strip (#10)
                    if float(np.median(gray)) < 180.0 or float(np.percentile(gray, 85)) < 195.0:
                        continue
                    sub_g = gray[y0 + 1 : max(y0 + 2, y0 + ph - 1), x0 + 1 : max(x0 + 2, x0 + pw - 1)]
                    if sub_g.size == 0 or float(np.mean(sub_g < 70)) < 0.58:
                        continue
                    if float(np.mean(sub_g[0, :] < 80)) < 0.68 or float(np.mean(sub_g[-1, :] < 80)) < 0.68:
                        continue

                hull = cv2.convexHull(c)
                mask_p = np.zeros((h, w), dtype=np.uint8)
                cv2.drawContours(mask_p, [hull], -1, 255, -1)

                inner = np.zeros((h, w), dtype=bool)
                pad_y = 2 if ph >= 18 else 1
                pad_x = 2 if pw >= 12 else 1
                yy0 = min(h - 1, y0 + pad_y)
                yy1 = (y0 + ph) if (y0 + ph >= h - 1 and ph <= 12) else max(yy0 + 1, y0 + ph - pad_y)
                xx0 = min(w - 1, x0 + pad_x)
                xx1 = max(xx0 + 1, x0 + pw - pad_x)
                inner[yy0:yy1, xx0:xx1] = mask_p[yy0:yy1, xx0:xx1] > 0
                if int(np.sum(inner)) < 12:
                    continue
                if p_idx < 3 and float(np.median(sat[inner])) < 85.0:
                    continue

                pts = gray[inner]
                med_g = float(np.median(pts))
                pill_th = None
                if p_idx == 0:
                    # Bright/pastel pill -> dark digit inside
                    if int(np.min(pts)) < med_g - 52.0:
                        thr = min(med_g - 40.0, (med_g + float(np.percentile(pts, 2))) * 0.53)
                        pill_th = (inner & (gray < thr)).astype(np.uint8) * 255
                else:
                    # Dark colored or black pill -> bright white digit inside
                    if int(np.max(pts)) > med_g + 70.0 and int(np.max(pts)) > 175:
                        thr = max(175.0, (med_g + float(np.percentile(pts, 98))) * 0.56)
                        pill_th = (inner & (gray > thr) & (sat < 105)).astype(np.uint8) * 255

                if pill_th is not None and np.any(pill_th):
                    if p_idx < 3:
                        had_colored_pill = True
                    covered = np.maximum(covered, mask_p)
                    p_cnts, _ = cv2.findContours(pill_th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                    if p_cnts:
                        p_rects = [cv2.boundingRect(k) for k in p_cnts]
                        max_ph = max(r[3] for r in p_rects)
                        for rx, ry, rw, rh in p_rects:
                            if rh >= max(5, int(round(max_ph * 0.55))):
                                out[ry : ry + rh, rx : rx + rw] = np.maximum(
                                    out[ry : ry + rh, rx : rx + rw], pill_th[ry : ry + rh, rx : rx + rw]
                                )

        self._last_pill_cover_mask = covered
        self._last_had_colored_pill = had_colored_pill
        return out

    def _binarize_color_strip(
        self, strip_bgr: np.ndarray, is_row: bool, expected_cell_dim: float = 30.0
    ) -> np.ndarray:
        """
        Color-invariant clue foreground segmentation: handles light backgrounds, gradient/striped
        backgrounds, colored digits on framed cards, faint greyed-out completed clues,
        saturated/black pill badges, and dark margins.
        """
        if strip_bgr.size == 0 or strip_bgr.shape[0] < 4 or strip_bgr.shape[1] < 4:
            return np.zeros((strip_bgr.shape[0], strip_bgr.shape[1]), dtype=np.uint8)

        gray = cv2.cvtColor(strip_bgr, cv2.COLOR_BGR2GRAY)
        sat = cv2.cvtColor(strip_bgr, cv2.COLOR_BGR2HSV)[:, :, 1]
        h, w = gray.shape

        span = h if is_row else w
        m = min(max(2, span // 6), max(0, span // 2 - 2))
        interior_gray = (gray[m : h - m, :] if is_row else gray[:, m : w - m]) if span - 2 * m >= 3 else gray
        interior_bgr = (strip_bgr[m : h - m, :] if is_row else strip_bgr[:, m : w - m]) if span - 2 * m >= 3 else strip_bgr
        interior_sat = (sat[m : h - m, :] if is_row else sat[:, m : w - m]) if span - 2 * m >= 3 else sat

        p85_int = float(np.percentile(interior_gray, 85))
        p90_int = float(np.percentile(interior_gray, 90))
        p25_int = float(np.percentile(interior_gray, 25))
        p15_int = float(np.percentile(interior_gray, 15))
        med_int_all = float(np.median(interior_gray))
        dark_outer = p85_int > 175.0 and p15_int < 85.0 and med_int_all >= 110.0
        self._last_pill_cover_mask = None
        self._last_had_colored_pill = False
        th_badges = (
            self._extract_pill_badge_digits(strip_bgr, gray, sat, is_row, expected_cell_dim)
            if (p90_int > 160.0 and (float(np.percentile(interior_sat, 95)) > 70.0 or (p15_int < 65.0 and med_int_all > 105.0)))
            else np.zeros((h, w), dtype=np.uint8)
        )
        pill_cover = self._last_pill_cover_mask
        self._last_strip_had_badges = bool(np.any(th_badges))

        is_gradient_strip = False
        is_grad_row = False
        if dark_outer and not self._last_had_colored_pill:
            card = (gray > 140).astype(np.uint8)
            k_cl = 9 if min(h, w) < 20 else 15
            k_er = 3 if min(h, w) < 20 else 5
            card_closed = cv2.morphologyEx(card, cv2.MORPH_CLOSE, np.ones((k_cl, k_cl), np.uint8))
            card_inner = cv2.erode(card_closed, np.ones((k_er, k_er), np.uint8)) > 0
            if int(np.sum(card_inner)) < 12 and min(h, w) < 18:
                card_inner = card_closed > 0
            light_px = strip_bgr[card_inner & (gray > 155)]
            bg_bgr = (
                np.median(light_px, axis=0).astype(np.float32)
                if len(light_px) > 10
                else np.array([235.0, 240.0, 245.0], dtype=np.float32)
            )
            dist = np.linalg.norm(strip_bgr.astype(np.float32) - bg_bgr, axis=2)
            inside_dist = dist[card_inner]
            if inside_dist.size < 12:
                return np.zeros((h, w), dtype=np.uint8)
            max_d = float(np.partition(inside_dist.ravel(), -min(12, inside_dist.size))[-min(12, inside_dist.size)])
            if max_d < 42.0:
                return np.zeros((h, w), dtype=np.uint8)
            thr_d = min(85.0, max(38.0, 0.24 * max_d))
            th = ((dist > thr_d) & card_inner).astype(np.uint8) * 255
        else:
            bg_line = np.percentile(interior_bgr, 80, axis=0 if is_row else 1)
            bg_inner = bg_line[4:-4] if len(bg_line) > 10 else bg_line
            ptp_luma = float(np.ptp(np.mean(bg_inner, axis=1))) if len(bg_inner) >= 2 else 0.0
            med_int = float(np.median(interior_gray))
            is_gradient_strip = med_int > 195.0 and float(np.std(bg_inner)) < 14.0 and ptp_luma >= 28.0
            is_pastel_tint = float(np.percentile(interior_sat, 95)) >= 20.0
            if med_int > 195.0 and float(np.std(bg_inner)) < 14.0 and not is_gradient_strip and not is_pastel_tint:
                bg_ref = float(np.percentile(interior_gray, 80))
                th = ((gray < bg_ref - 32.0) & (gray < 216)).astype(np.uint8) * 255
            else:
                work_bgr = strip_bgr.astype(np.float32)
                work_int = interior_bgr.astype(np.float32)
                if med_int < 110.0:
                    work_bgr = 255.0 - work_bgr
                    work_int = 255.0 - work_int
                axis_bg = 0 if is_row else 1
                bg_pct = 88 if (med_int < 110.0 and p85_int >= 145.0) else 75
                bg_prof = np.percentile(work_int, bg_pct, axis=axis_bg, keepdims=True).astype(np.float32)

                # Rescue tall vertical digit stems (#20 '1') where the stem fills >=75% of interior_bgr height
                # without disturbing full-height vertical grid divider lines (#06, #13, #18, #19).
                if is_row and med_int >= 145.0 and w >= 20 and h >= 12:
                    k_med = min(w if w % 2 == 1 else w - 1, max(13, int(round(expected_cell_dim * 0.65)) | 1))
                    if k_med >= 5:
                        raw_1d = np.clip(np.round(bg_prof[0]), 0, 255).astype(np.uint8)
                        med_1d = cv2.medianBlur(raw_1d[None, :, :], k_med)[0].astype(np.float32)
                        q_band = max(2, h // 4)
                        top_d = np.min(np.linalg.norm(work_bgr[:q_band, :, :] - med_1d[None, :, :], axis=2), axis=0)
                        bot_d = np.min(np.linalg.norm(work_bgr[h - q_band :, :, :] - med_1d[None, :, :], axis=2), axis=0)
                        prof_dip = np.linalg.norm(med_1d - bg_prof[0], axis=1)
                        is_interior_stem = (prof_dip > 28.0) & ((top_d < 24.0) | (bot_d < 24.0))
                        # Never un-cancel outer margin/grid edges at the very outer border of the strip
                        is_interior_stem[:2] = False
                        is_interior_stem[max(0, w - 2) :] = False
                        if np.any(is_interior_stem):
                            bg_prof = bg_prof.copy()
                            bg_prof[0, is_interior_stem, :] = med_1d[is_interior_stem, :]

                # On smooth gradient row strips (both light & dark theme), prevent dense digits from pulling p75 down
                dark_bg_line = np.percentile(interior_bgr, 15, axis=0 if is_row else 1) if med_int < 110.0 else None
                ptp_dark = float(np.ptp(np.mean(dark_bg_line, axis=1))) if (dark_bg_line is not None and len(dark_bg_line) >= 2) else 0.0
                right_end_ok = dark_bg_line is not None and float(np.mean(dark_bg_line[-max(4, w // 10) :])) >= 12.0
                is_grad_row = is_row and ((ptp_luma >= 22.0 and med_int >= 115.0) or (med_int < 110.0 and ptp_dark >= 22.0 and right_end_ok))
                if is_grad_row:
                    len_axis = w
                    k_med_g = min(len_axis if len_axis % 2 == 1 else len_axis - 1, max(21, int(round(expected_cell_dim * 1.15)) | 1))
                    if k_med_g >= 5 and len_axis >= 16:
                        bg_p88 = np.percentile(work_bgr, 90 if med_int < 110.0 else 88, axis=axis_bg, keepdims=True).astype(np.float32)
                        raw_1d_g = np.clip(np.round(bg_p88), 0, 255).astype(np.uint8)
                        med_1d_g = cv2.medianBlur(raw_1d_g, k_med_g).astype(np.float32)
                        if med_int < 110.0:
                            bg_prof = med_1d_g
                        else:
                            bg_prof = np.where((med_1d_g - bg_prof) > 10.0, med_1d_g, bg_prof)

                # Detect if clues sit inside a light inner card surrounded by a colored outer frame (#21)
                card_inner_mask: Optional[np.ndarray] = None
                if med_int > 215.0 and float(np.percentile(interior_sat, 95)) > 110.0 and h >= 12 and w >= 12:
                    cy0, cy1 = (max(1, h // 4), min(h - 1, (3 * h) // 4)) if is_row else (max(1, h // 3), h - 2)
                    cx0, cx1 = (max(1, w // 3), w - 2) if is_row else (max(1, w // 4), min(w - 1, (3 * w) // 4))
                    core_bgr = work_bgr[cy0:cy1, cx0:cx1]
                    if core_bgr.size >= 12:
                        bg_card = np.percentile(core_bgr, 80, axis=(0, 1)).astype(np.float32)
                        d_card = np.linalg.norm(work_bgr - bg_card.reshape(1, 1, 3), axis=2)
                        edge_ring = np.concatenate([d_card[0, :], d_card[-1, :], d_card[:, 0], d_card[:, -1]])
                        closed_sides_ok = (not is_row) or (float(np.mean(d_card[:, -1] > 38.0)) >= 0.45)
                        if (
                            closed_sides_ok
                            and float(np.ptp(bg_card)) <= 36.0
                            and float(np.mean(edge_ring > 38.0)) >= 0.38
                            and float(np.mean(d_card[cy0:cy1, cx0:cx1] < 32.0)) >= 0.45
                        ):
                            cm = (d_card < 36.0).astype(np.uint8)
                            cm_pad = cv2.copyMakeBorder(cm, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=0)
                            cm_closed = cv2.morphologyEx(cm_pad, cv2.MORPH_CLOSE, np.ones((13, 13), np.uint8))[1:-1, 1:-1]
                            cm_er = cv2.erode(
                                cm_closed, np.ones((3, 3), np.uint8), borderType=cv2.BORDER_CONSTANT, borderValue=0
                            )
                            if int(np.sum(cm_er > 0)) >= 20:
                                card_inner_mask = cm_er > 0
                                bg_prof = bg_card.reshape(1, 1, 3)

                dist = np.linalg.norm(work_bgr - bg_prof, axis=2)
                bg_luma = np.mean(bg_prof, axis=2)
                px_luma = np.mean(work_bgr, axis=2)
                chan_drop = np.max(bg_prof - work_bgr, axis=2)
                active_dist = dist[card_inner_mask] if card_inner_mask is not None else dist
                k_top = min(12, active_dist.size)
                max_d = float(np.partition(active_dist.ravel(), -k_top)[-k_top]) if active_dist.size >= 1 else 0.0
                if max_d < 36.0:
                    th = np.zeros((h, w), dtype=np.uint8)
                else:
                    if med_int < 110.0:
                        thr_d = min(65.0 if is_grad_row else 84.0, max(32.0, (0.25 if is_grad_row else 0.31) * max_d))
                    else:
                        thr_d = min(60.0, max(30.0, 0.24 * max_d))
                    max_ld = float(np.partition(np.maximum(0.0, bg_luma - px_luma).ravel(), -k_top)[-k_top])
                    if med_int < 110.0:
                        luma_delta = min(38.0 if is_grad_row else 56.0, max(16.0 if is_grad_row else 18.0, (0.20 if is_grad_row else 0.24) * max_ld))
                    else:
                        luma_delta = min(36.0, max(16.0, 0.19 * max_ld))
                    if card_inner_mask is not None:
                        fg_mask = (dist > thr_d) & (chan_drop > 28.0) & card_inner_mask
                    else:
                        fg_mask = (dist > thr_d) & (px_luma < bg_luma - luma_delta)
                    th = fg_mask.astype(np.uint8) * 255

        if np.any(th_badges):
            if pill_cover is not None and np.any(pill_cover):
                dil_cover = cv2.dilate((pill_cover > 0).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
                th[dil_cover] = 0
            else:
                dil_badges = cv2.dilate((th_badges > 0).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
                th[dil_badges] = 0
            th = np.maximum(th, th_badges)

        # On gradient row strips (#07, #14) and framed col strips (#21), sever thin outer edge frame bridges
        # before component frame removal so digits near the border are not fused into a frame component.
        if is_row and is_gradient_strip and not np.any(th_badges) and w >= 40:
            for r_edge in (0, h - 1):
                if float(np.mean(th[r_edge, :] > 0)) >= 0.35:
                    th[r_edge, :] = 0
            if float(np.mean(th[:, w - 1] > 0)) >= 0.45:
                th[:, max(0, w - 2) :] = 0
        elif (not is_row) and not np.any(th_badges) and h >= 35:
            for c_edge in (0, 1, w - 2, w - 1):
                if 0 <= c_edge < w and float(np.mean(th[:, c_edge] > 0)) >= 0.55:
                    th[:, c_edge] = 0
            for r_edge in range(max(0, h - 3), h):
                if float(np.mean(th[r_edge, :] > 0)) >= 0.55:
                    th[r_edge, :] = 0

        # Strip hollow closed clue-card frame components so RETR_EXTERNAL exposes interior digits
        num_cc, cc_labels, cc_stats, _ = cv2.connectedComponentsWithStats(th, 8)
        for lbl in range(1, num_cc):
            cw = int(cc_stats[lbl, cv2.CC_STAT_WIDTH])
            ch_c = int(cc_stats[lbl, cv2.CC_STAT_HEIGHT])
            c_area = int(cc_stats[lbl, cv2.CC_STAT_AREA])
            is_frame = (
                (is_row and cw >= max(int(expected_cell_dim * 1.15), int(w * 0.45)) and ch_c >= int(h * 0.72))
                or ((not is_row) and ch_c >= max(int(expected_cell_dim * 1.15), int(h * 0.45)) and cw >= int(w * 0.72))
            )
            if is_frame and (c_area / float(max(1, cw * ch_c))) < 0.50:
                th[cc_labels == lbl] = 0

        # Dual-Pass Pass 2: Safe recovery of faint greyed-out completed digits inside inset strip interior
        if not dark_outer and not np.any(th_badges) and not (is_grad_row and med_int_all < 110.0):
            if is_row:
                iy0 = min(h // 3, max(2, h // 6))
                iy1 = max(iy0 + 2, h - iy0)
                ix0 = 2
                ix1 = max(ix0 + 2, w - 2)
            else:
                iy0 = 2
                iy1 = max(iy0 + 2, h - 2)
                ix0 = min(w // 3, max(2, w // 6))
                ix1 = max(ix0 + 2, w - ix0)
            interior_mask = np.zeros((h, w), dtype=bool)
            interior_mask[iy0:iy1, ix0:ix1] = True

            p1_cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            min_mature_h = (
                max(8, int(expected_cell_dim * 0.28))
                if expected_cell_dim <= 95.0
                else max(18, int(expected_cell_dim * 0.14))
            )
            p1_mature = [
                cv2.boundingRect(c)
                for c in p1_cnts
                if cv2.boundingRect(c)[3] >= min_mature_h and cv2.boundingRect(c)[2] >= 3
            ]
            if np.any(th):
                p1_contrast = 0.0
                if p1_mature:
                    ref_h_p1 = float(np.median([b[3] for b in p1_mature]))
                    # Only leave out tiny broken caps (< 55% of mature digit height, e.g. 6x7 cap of 19px '1' in #05)
                    mature_mask = np.zeros((h, w), dtype=np.uint8)
                    for c in p1_cnts:
                        bx, by, bw, bh = cv2.boundingRect(c)
                        if bh >= max(8, int(round(ref_h_p1 * 0.55))):
                            mature_mask[by : by + bh, bx : bx + bw] = th[by : by + bh, bx : bx + bw]
                    interior_mask &= ~(cv2.dilate((mature_mask > 0).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0)
                else:
                    interior_mask &= ~(cv2.dilate((th > 0).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0)

            if np.any(interior_mask):
                g_work = (255 - gray) if med_int_all < 110.0 else gray
                k_bg = max(13, int(round(expected_cell_dim * 0.50)) | 1)
                bg_loc = cv2.morphologyEx(g_work, cv2.MORPH_CLOSE, np.ones((k_bg, k_bg), np.uint8))
                diff_f = np.maximum(0.0, bg_loc.astype(np.float32) - g_work.astype(np.float32))
                p1_contrast = 0.0
                if p1_mature and np.any(mature_mask > 0):
                    p1_contrast = float(np.percentile(diff_f[mature_mask > 0], 75))
                min_df_req = max(18.0, 0.16 * p1_contrast) if p1_contrast > 30.0 else 15.0
                max_df = float(np.percentile(diff_f[interior_mask], 98))
                if min_df_req <= max_df <= 52.0:
                    thr_f = max(min_df_req * 0.72, 0.48 * max_df)
                    faint_raw = ((diff_f >= thr_f) & interior_mask).astype(np.uint8) * 255
                    fcnts, _ = cv2.findContours(faint_raw, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
                    if p1_mature:
                        ref_h = float(np.median([b[3] for b in p1_mature]))
                        min_fh = max(8, int(round(ref_h * 0.68)))
                        max_fh = max(min_fh + 2, int(round(ref_h * 1.28)))
                        max_fw = max(8, int(round(ref_h * 1.15)))
                    else:
                        min_fh = (
                            max(7, int(expected_cell_dim * 0.30))
                            if expected_cell_dim <= 95.0
                            else max(18, int(expected_cell_dim * 0.14))
                        )
                        max_fh = max(min_fh + 2, int(expected_cell_dim * 0.80))
                        max_fw = max(8, int(expected_cell_dim * 1.30))
                    for fc in fcnts:
                        fx, fy, fw, fh = cv2.boundingRect(fc)
                        area_f = cv2.contourArea(fc)
                        if not (min_fh <= fh <= max_fh and max(3, int(round(fh * 0.22))) <= fw <= max_fw):
                            continue
                        if not (0.20 <= (fw / float(fh)) <= 1.30 and area_f >= 14):
                            continue
                        if fw <= 3 and (fy <= iy0 + 1 or fy + fh >= iy1 - 1 or fx <= ix0 + 1 or fx + fw >= ix1 - 1):
                            continue
                        if any(
                            min(fx + fw, bx + bw) > max(fx, bx) and min(fy + fh, by + bh) > max(fy, by)
                            for bx, by, bw, bh in p1_mature
                        ):
                            continue
                        fill_f = float(np.mean(faint_raw[fy : fy + fh, fx : fx + fw] > 0))
                        if 0.18 <= fill_f <= 0.85:
                            full_f = (
                                (diff_f[fy : fy + fh, fx : fx + fw] >= thr_f) & interior_mask[fy : fy + fh, fx : fx + fw]
                            ).astype(np.uint8) * 255
                            th[fy : fy + fh, fx : fx + fw] = np.maximum(th[fy : fy + fh, fx : fx + fw], full_f)

        # Clear only continuous edge-to-edge divider lines & rightmost grid-border bleed, never chopping tall '1' digits
        for cc in range(th.shape[1]):
            if float(np.mean(th[:, cc] > 0)) > 0.92 and th[0, cc] > 0 and th[-1, cc] > 0:
                th[:, cc] = 0
        if is_row and th.shape[1] >= 12 and th.shape[0] >= 8:
            th[:, -2:] = th[:, -2:] & 0 if float(np.mean(th[:, -2:] > 0)) > 0.55 else th[:, -2:]
            r_cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for rc_e in r_cnts:
                rx_e, ry_e, rw_e, rh_e = cv2.boundingRect(rc_e)
                if rx_e >= th.shape[1] - 5 and rw_e <= max(4, th.shape[0] // 4) and ry_e <= 1 and (ry_e + rh_e) >= th.shape[0] - 2:
                    th[ry_e : ry_e + rh_e, rx_e : rx_e + rw_e] = 0
        for rr in range(th.shape[0]):
            if float(np.mean(th[rr, :] > 0)) > 0.92 and th[rr, 0] > 0 and th[rr, -1] > 0:
                th[rr, :] = 0
        return th

    def _read_subcell_digits(self, cell: np.ndarray) -> List[Tuple[int, float, float, int]]:
        """Reads digits inside one clue sub-cell as [(digit, score, margin, runner_up), ...]."""
        if cell.size == 0 or int(cell.max()) - int(cell.min()) < 42:
            return []

        work_cell = cell.copy()
        if float(np.median(work_cell)) < 127.0:
            work_cell = 255 - work_cell
        if min(work_cell.shape[:2]) >= 8:
            inner_sub = work_cell[2:-2, 2:-2]
            if float(np.percentile(work_cell, 90)) - float(inner_sub.min()) < 44.0:
                return []

        up = cv2.resize(work_cell, (0, 0), fx=4, fy=4, interpolation=cv2.INTER_CUBIC)
        p_min, p_max = float(np.percentile(up, 2)), float(np.percentile(up, 90))
        if p_max - p_min < 44:
            return []
        thr_val = p_min + 0.55 * (p_max - p_min)
        th = (up < thr_val).astype(np.uint8) * 255

        # Sweep inward from outer edges to erase 4x-upscaled thin subcell grid borders before CC extraction
        if th.shape[0] > 16 and th.shape[1] > 16:
            max_r_rim = min(8, th.shape[0] // 6)
            max_c_rim = min(8, th.shape[1] // 6)
            for k in range(max_r_rim):
                if float(np.mean(th[k, :] > 0)) > 0.78:
                    th[k, :] = 0
                elif k >= 2:
                    break
            for k in range(max_r_rim):
                if float(np.mean(th[-1 - k, :] > 0)) > 0.78:
                    th[-1 - k, :] = 0
                elif k >= 2:
                    break
            for k in range(max_c_rim):
                if float(np.mean(th[:, k] > 0)) > 0.78:
                    th[:, k] = 0
                elif k >= 2:
                    break
            for k in range(max_c_rim):
                if float(np.mean(th[:, -1 - k] > 0)) > 0.78:
                    th[:, -1 - k] = 0
                elif k >= 2:
                    break

        cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        boxes = []
        th_h, th_w = th.shape[:2]
        wc_min = float(work_cell.min())
        for c in cnts:
            bx, by, bw, bh = cv2.boundingRect(c)
            if bh < max(12, int(th_h * 0.25)) or bw < 4:
                continue
            # Drop thin 4x-upscaled subcell grid-border strokes glued to the crop perimeter
            is_v_border = (bx <= 6 or (bx + bw) >= th_w - 6) and bw <= 16 and bh >= int(th_h * 0.68)
            is_h_border = (by <= 6 or (by + bh) >= th_h - 6) and bh <= 16 and bw >= int(th_w * 0.68)
            # Also drop faint grey vertical cell-border bleeds right inside 1px-padded tiny digital subcells (nonogram_03)
            if not is_v_border and bw <= max(16, th_w // 3) and (bx <= 8 or (bx + bw) >= th_w - 8) and (
                bh >= int(th_h * 0.45) or by <= 4 or (by + bh) >= th_h - 4
            ):
                x_s0 = max(0, bx // 4)
                x_s1 = min(work_cell.shape[1], max(x_s0 + 1, (bx + bw + 3) // 4))
                y_s0 = 1 if work_cell.shape[0] >= 6 else 0
                y_s1 = work_cell.shape[0] - 1 if work_cell.shape[0] >= 6 else work_cell.shape[0]
                if float(work_cell[y_s0:y_s1, x_s0:x_s1].min()) > wc_min + 32.0:
                    is_v_border = True
            if is_v_border or is_h_border:
                continue
            boxes.append((bx, by, bw, bh))
        boxes.sort(key=lambda b: b[0])
        if not boxes:
            return []

        out: List[Tuple[int, float, float, int]] = []
        for x, y, w, h in boxes:
            sub = th[y : y + h, x : x + w]
            if w / float(h) > 0.85 and w >= 20:
                col_sum = np.sum(sub > 0, axis=0)
                s_min, s_max = max(2, int(w * 0.30)), min(w - 2, int(w * 0.70))
                sp = s_min + int(np.argmin(col_sum[s_min:s_max]))
                d1, s1, ru1_d, ru1_s = self.classify_digit_with_info(sub[:, :sp], allow_zero=(len(out) > 0))
                d2, s2, ru2_d, ru2_s = self.classify_digit_with_info(sub[:, sp:], allow_zero=True)
                out.append((d1, s1, s1 - ru1_s, ru1_d))
                out.append((d2, s2, s2 - ru2_s, ru2_d))
            else:
                d, s, ru_d, ru_s = self.classify_digit_with_info(sub, allow_zero=(len(out) > 0))
                out.append((d, s, s - ru_s, ru_d))
        return out

    def _read_subcell_number(self, cell: np.ndarray) -> Tuple[int, float, float]:
        """Reads a single clue sub-cell (possibly 1 or 2 touching digits). Returns (value, min_score, min_margin)."""
        digits_info = self._read_subcell_digits(cell)
        if not digits_info:
            return 0, 1.0, 1.0
        val = 0
        min_score = 1.0
        min_margin = 1.0
        for d, s, m, _ in digits_info:
            val = val * 10 + d
            min_score = min(min_score, s)
            min_margin = min(min_margin, m)
        return val, min_score, min_margin

    @staticmethod
    def _is_hollow_zero(crop_bin: np.ndarray) -> bool:
        """Confirm normalized 28x28 silhouette has a genuine hollow center (never confuse '8' for '0')."""
        norm = prepare_cnn_digit_canvas(crop_bin, size=28)
        if norm is None:
            return False
        center_mean = float(np.mean(norm[10:18, 10:18]) / 255.0)
        top_band = float(np.mean(norm[5:9, 10:18]) / 255.0)
        bot_band = float(np.mean(norm[19:23, 10:18]) / 255.0)
        return center_mean < 0.62 and min(top_band, bot_band) >= 0.25

    def _classify_box_digits_top2(
        self,
        sub_th: np.ndarray,
        box_w: int,
        box_h: int,
        allow_zero_first: bool,
        max_val: int = 55,
        sub_soft: Optional[np.ndarray] = None,
    ) -> List[Tuple[int, float, float, int]]:
        """Classify 1 or 2-digit fused bounding box into [(digit, score, margin, runner_up), ...]."""
        aspect = box_w / float(max(1, box_h))
        should_split = False
        sp = box_w // 2
        valley_ratio = 1.0
        if box_w >= 10 and aspect >= 0.66:
            col_sum = np.sum(sub_th > 0, axis=0)
            sw = sub_th.shape[1]
            s_min = max(2, int(sw * 0.24))
            s_max = min(sw - 2, int(sw * 0.72))
            if s_max > s_min:
                sp = s_min + int(np.argmin(col_sum[s_min:s_max]))
                valley = float(col_sum[sp])
                left_peak = float(np.max(col_sum[:sp])) if sp > 0 else 0.0
                right_peak = float(np.max(col_sum[sp:])) if sp < sw else 0.0
                sh_sub = float(max(1, sub_th.shape[0]))
                valley_ratio = valley / sh_sub
                if aspect > 1.22:
                    should_split = True
                elif (
                    aspect > 0.90
                    and valley <= 0.28 * sh_sub
                    and min(left_peak, right_peak) >= 0.45 * sh_sub
                ):
                    should_split = True
                elif (
                    valley <= 0.14 * sh_sub
                    and min(left_peak, right_peak) >= 0.55 * sh_sub
                    and sp <= 0.52 * sw
                ):
                    should_split = True

        if should_split:
            soft1 = sub_soft[:, :sp] if (sub_soft is not None and sub_soft.shape[1] == sub_th.shape[1]) else None
            soft2 = sub_soft[:, sp:] if (sub_soft is not None and sub_soft.shape[1] == sub_th.shape[1]) else None
            d1, s1, ru1_d, ru1_s = self.classify_digit_with_info(sub_th[:, :sp], allow_zero=allow_zero_first, crop_soft=soft1)
            d2, s2, ru2_d, ru2_s = self.classify_digit_with_info(sub_th[:, sp:], allow_zero=True, crop_soft=soft2)
            # Do not chop a nearly-square single digit (e.g. pixel '2' at 14x15) into an out-of-range 2-digit number
            if 0 < d1 * 10 + d2 <= max_val or aspect > 1.18 or valley_ratio <= 0.12:
                return [(d1, s1, s1 - ru1_s, ru1_d), (d2, s2, s2 - ru2_s, ru2_d)]

        d, s, ru_d, ru_s = self.classify_digit_with_info(sub_th, allow_zero=allow_zero_first, crop_soft=sub_soft)
        return [(d, s, s - ru_s, ru_d)]

    def _classify_box_digits(
        self, sub_th: np.ndarray, box_w: int, box_h: int, allow_zero_first: bool, max_val: int = 55
    ) -> List[Tuple[int, float, float]]:
        """Classify 1 or 2-digit fused bounding box into [(digit, score, margin), ...]."""
        return [(d, s, m) for d, s, m, _ in self._classify_box_digits_top2(sub_th, box_w, box_h, allow_zero_first, max_val)]

    def _extract_digit_boxes(self, th: np.ndarray, expected_cell_dim: float) -> List[Tuple[int, int, int, int]]:
        cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        boxes: List[Tuple[int, int, int, int]] = []
        sh, sw = th.shape[:2]
        min_h = max(5, int(expected_cell_dim * 0.19)) if expected_cell_dim <= 95.0 else max(16, int(expected_cell_dim * 0.12))
        max_h = max(min_h + 4, int(expected_cell_dim * 0.92))
        max_w = max(18, int(expected_cell_dim * 1.65))
        for k in cnts:
            x, y, w, h = cv2.boundingRect(k)
            # Ignore continuous divider/frame line fragments flush against strip edges (never drop short '1' digits)
            if (x <= 1 or x + w >= sw - 1) and w <= 3 and h >= 2.8 * w and (y <= 1 or y + h >= sh - 1 or h >= int(0.72 * sh)):
                continue
            if min_h <= h <= max_h and 2 <= w <= max_w and w / float(h) <= 1.85:
                boxes.append((x, y, w, h))
        return boxes

    @staticmethod
    def _record_clue_alts(
        clue_alts: List[Tuple[float, bool, int, int, int, int]],
        digits_info: List[Tuple[int, float, float, int]],
        is_row: bool,
        line_idx: int,
        clue_idx: int,
        max_len: int,
    ) -> int:
        """Assemble integer clue from digits and record valid runner-up swaps into `clue_alts`."""
        val = 0
        for d, _, _, _ in digits_info:
            val = val * 10 + d
        if val <= 0:
            return val
        if len(digits_info) == 1:
            _, _, m, ru_d = digits_info[0]
            if 0 < ru_d <= max_len and ru_d != val:
                clue_alts.append((m, is_row, line_idx, clue_idx, val, ru_d))
        elif len(digits_info) == 2:
            d1, _, m1, ru1 = digits_info[0]
            d2, _, m2, ru2 = digits_info[1]
            c1 = ru1 * 10 + d2
            if ru1 > 0 and 0 < c1 <= max_len and c1 != val:
                clue_alts.append((m1, is_row, line_idx, clue_idx, val, c1))
            c2 = d1 * 10 + ru2
            if 0 < c2 <= max_len and c2 != val:
                clue_alts.append((m2, is_row, line_idx, clue_idx, val, c2))
        return val

    @staticmethod
    def _box_fg_color(
        strip_bgr: np.ndarray, strip_bin: np.ndarray, x: int, y: int, w: int, h: int
    ) -> np.ndarray:
        """Return median BGR float32 color of foreground pixels inside `(x, y, w, h)`."""
        roi_bgr = strip_bgr[y : y + h, x : x + w]
        roi_bin = strip_bin[y : y + h, x : x + w]
        if roi_bgr.size > 0 and roi_bin.size > 0:
            fg = roi_bgr[roi_bin > 0]
            if len(fg) > 0:
                return np.median(fg, axis=0).astype(np.float32)
            return np.median(roi_bgr.reshape(-1, 3), axis=0).astype(np.float32)
        return np.zeros(3, dtype=np.float32)

    @staticmethod
    def _fg_chroma_dist(c1: np.ndarray, c2: np.ndarray) -> float:
        """Luminance-invariant chromaticity distance (immune to thin-stroke anti-aliasing brightness shift)."""
        ch1 = c1 - float(np.mean(c1))
        ch2 = c2 - float(np.mean(c2))
        return float(np.linalg.norm(ch1 - ch2))

    @staticmethod
    def _estimate_board_gap_ratio(
        rows_raw: List[Tuple[List[Tuple[int, int, int, float, float, int, np.ndarray]], float, float, float]],
        C: int,
    ) -> float:
        """
        Estimate the intra-number vs inter-number horizontal gap ratio threshold across ALL
        rows of the board using value-bound (`<= C`) + foreground color-difference cues + 1D Otsu.
        """
        all_gaps: List[float] = []
        known_inter: List[float] = []
        for expanded, med_h, _, _ in rows_raw:
            if len(expanded) < 2:
                continue
            denom = max(4.0, float(med_h))
            for idx in range(1, len(expanded)):
                px0, px1, pd, _, _, _, pcol = expanded[idx - 1]
                cx0, cx1, cd, _, _, _, ccol = expanded[idx]
                gap_r = (cx0 - px1) / denom
                if not (0.0 <= gap_r <= 1.35):
                    continue
                all_gaps.append(gap_r)
                col_dist = NonogramOCR._fg_chroma_dist(pcol, ccol)
                if pd == 0 or (pd * 10 + cd) > C or col_dist > 42.0:
                    known_inter.append(gap_r)

        thr = 0.34
        if len(all_gaps) >= 8:
            vals = np.sort(np.array(all_gaps, dtype=np.float64))
            n = len(vals)
            best_var = -1.0
            best_t = thr
            for k in range(2, n - 1):
                if abs(vals[k] - vals[k - 1]) < 1e-4:
                    continue
                lo = vals[:k]
                hi = vals[k:]
                mu0 = float(np.mean(lo))
                mu1 = float(np.mean(hi))
                var_b = (k / float(n)) * ((n - k) / float(n)) * ((mu1 - mu0) ** 2)
                if var_b > best_var:
                    best_var = var_b
                    best_t = 0.5 * (vals[k - 1] + vals[k])
            lo_side = vals[vals <= best_t]
            hi_side = vals[vals > best_t]
            if (
                len(lo_side) >= 2
                and len(hi_side) >= 2
                and (float(np.mean(hi_side)) - float(np.mean(lo_side))) >= 0.14
                and float(np.mean(lo_side)) <= 0.30
            ):
                thr = float(best_t)

        if len(known_inter) >= 3:
            p20_inter = float(np.percentile(known_inter, 20)) * 0.78
            thr = min(thr, p20_inter)

        return float(np.clip(thr, 0.18, 0.44))

    @staticmethod
    def _repair_clues_with_constraints(
        row_clues: List[List[int]],
        col_clues: List[List[int]],
        R: int,
        C: int,
        clue_alts: List[Tuple[float, bool, int, int, int, int]],
        split_merge_alts: Optional[List[Tuple[float, str, bool, int, int, int, int]]] = None,
    ) -> Tuple[List[List[int]], List[List[int]], bool]:
        """
        Enforce Nonogram structural constraints (line capacity, row_sum == col_sum) and
        verify solvability with the C++ solver, swapping lowest-margin top-2 OCR candidates when needed.
        """
        r_out = [list(r) for r in row_clues]
        c_out = [list(c) for c in col_clues]
        changed = False

        # Stage 1: Fix lines violating capacity sum(line) + len(line) - 1 <= max_len
        for is_row, lines, max_len in ((True, r_out, C), (False, c_out, R)):
            for li, line in enumerate(lines):
                if _line_clues_fit(line, max_len):
                    continue
                cur_delta = sum(sum(x) for x in r_out) - sum(sum(x) for x in c_out)
                best_fix = None
                for m, a_row, a_li, ci, ov, nv in clue_alts:
                    if a_row != is_row or a_li != li or ci >= len(line) or line[ci] != ov:
                        continue
                    cand_line = list(line)
                    cand_line[ci] = nv
                    if _line_clues_fit(cand_line, max_len):
                        eff = (nv - ov) if is_row else (ov - nv)
                        key = (abs(cur_delta + eff), m)
                        if best_fix is None or key < best_fix[0]:
                            best_fix = (key, cand_line)
                if best_fix is not None:
                    lines[li] = best_fix[1]
                    changed = True
                else:
                    fixed_line = False
                    # Try splitting a falsely fused 2-digit number v >= 10 into two digits
                    for ci, v in enumerate(line):
                        if v >= 10 and (v % 10) > 0:
                            cand_line = line[:ci] + [v // 10, v % 10] + line[ci + 1 :]
                            if _line_clues_fit(cand_line, max_len):
                                lines[li] = cand_line
                                changed = True
                                fixed_line = True
                                break
                    # Drop isolated leading/trailing glare outlier if capacity still overflows
                    if not fixed_line and len(line) >= 2:
                        drop_best = None
                        for cand_line in (line[1:], line[:-1]):
                            if _line_clues_fit(cand_line, max_len):
                                delta_s = (sum(cand_line) - sum(line)) if is_row else (sum(line) - sum(cand_line))
                                key = abs(cur_delta + delta_s)
                                if drop_best is None or key < drop_best[0]:
                                    drop_best = (key, cand_line)
                        if drop_best is not None:
                            lines[li] = drop_best[1]
                            changed = True

        row_sum = sum(sum(r) for r in r_out)
        col_sum = sum(sum(c) for c in c_out)

        def _valid_alt(a: Tuple[float, bool, int, int, int, int]) -> bool:
            _, a_row, li, ci, ov, _ = a
            lst = r_out[li] if a_row else c_out[li]
            return ci < len(lst) and lst[ci] == ov

        sorted_alts = sorted((a for a in clue_alts if a[0] < 0.72 and _valid_alt(a)), key=lambda a: a[0])[:28]

        def _apply_swaps(swaps: Tuple[Tuple[float, bool, int, int, int, int], ...]) -> Optional[Tuple[List[List[int]], List[List[int]]]]:
            cr = [list(r) for r in r_out]
            cc = [list(c) for c in c_out]
            seen_pos = set()
            for _, a_row, li, ci, ov, nv in swaps:
                pos = (a_row, li, ci)
                if pos in seen_pos:
                    return None
                seen_pos.add(pos)
                target_lst = cr[li] if a_row else cc[li]
                if ci >= len(target_lst) or target_lst[ci] != ov:
                    return None
                target_lst[ci] = nv
            for _, a_row, li, _, _, _ in swaps:
                if a_row and not _line_clues_fit(cr[li], C):
                    return None
                if (not a_row) and not _line_clues_fit(cc[li], R):
                    return None
            return cr, cc

        # Stage 2: Restore row_sum == col_sum using lowest-margin 1/2/3-swaps & batch swaps verified by C++ solver
        if row_sum != col_sum:
            target = col_sum - row_sum  # Need net (new_row_sum - new_col_sum) change == target
            cands: List[Tuple[float, Tuple[Tuple[float, bool, int, int, int, int], ...], List[List[int]], List[List[int]]]] = []
            for a in sorted_alts:
                _, a_row, _, _, ov, nv = a
                eff = (nv - ov) if a_row else (ov - nv)
                if eff == target:
                    res_pair = _apply_swaps((a,))
                    if res_pair is not None:
                        cands.append((a[0], (a,), res_pair[0], res_pair[1]))

            # Systematic same-confusion batch swaps (e.g. 3 identical `7 -> 2` flips in nonogram_20)
            by_conf: Dict[Tuple[bool, int, int], List[Tuple[float, bool, int, int, int, int]]] = {}
            for a in sorted_alts:
                by_conf.setdefault((a[1], a[4], a[5]), []).append(a)
            batch_cands: List[Tuple[float, Tuple[Tuple[float, bool, int, int, int, int], ...], List[List[int]], List[List[int]]]] = []
            for (b_row, ov, nv), grp in by_conf.items():
                eff = (nv - ov) if b_row else (ov - nv)
                if eff != 0 and target % eff == 0:
                    k_need = target // eff
                    if 2 <= k_need <= 4 and len(grp) >= k_need:
                        sw = tuple(grp[:k_need])
                        res_b = _apply_swaps(sw)
                        if res_b is not None:
                            batch_cands.append((sum(x[0] for x in sw), sw, res_b[0], res_b[1]))
            batch_cands.sort(key=lambda t: t[0])

            top14 = sorted_alts[:14]
            pair_cands: List[Tuple[float, Tuple[Tuple[float, bool, int, int, int, int], ...], List[List[int]], List[List[int]]]] = []
            triple_cands: List[Tuple[float, Tuple[Tuple[float, bool, int, int, int, int], ...], List[List[int]], List[List[int]]]] = []
            for i in range(len(top14)):
                ai = top14[i]
                ei = (ai[5] - ai[4]) if ai[1] else (ai[4] - ai[5])
                for j in range(i + 1, len(top14)):
                    aj = top14[j]
                    ej = (aj[5] - aj[4]) if aj[1] else (aj[4] - aj[5])
                    if ei + ej == target:
                        res_pair = _apply_swaps((ai, aj))
                        if res_pair is not None:
                            pair_cands.append((ai[0] + aj[0], (ai, aj), res_pair[0], res_pair[1]))
                    for k in range(j + 1, len(top14)):
                        ak = top14[k]
                        ek = (ak[5] - ak[4]) if ak[1] else (ak[4] - ak[5])
                        if ei + ej + ek == target:
                            res_tri = _apply_swaps((ai, aj, ak))
                            if res_tri is not None:
                                triple_cands.append((ai[0] + aj[0] + ak[0], (ai, aj, ak), res_tri[0], res_tri[1]))
            pair_cands.sort(key=lambda t: t[0])
            triple_cands.sort(key=lambda t: t[0])
            cands.sort(key=lambda t: t[0])

            fallback_none: Optional[Tuple[List[List[int]], List[List[int]]]] = None
            seen_states = set()
            for is_triple, group in ((False, cands[:6] + batch_cands[:4] + pair_cands[:5]), (True, triple_cands[:6])):
                t_sec = 0.20 if is_triple else 0.25
                for cost, swaps, cr, cc in group:
                    state_k = (tuple(tuple(x) for x in cr), tuple(tuple(x) for x in cc))
                    if state_k in seen_states:
                        continue
                    seen_states.add(state_k)
                    solved = _can_solve_nonogram(cr, cc, timeout_sec=t_sec)
                    if solved is True:
                        return cr, cc, True
                    if solved is None and len(swaps) == 1 and cost < 0.20 and fallback_none is None:
                        fallback_none = (cr, cc)

            # Stage 2b: Try single or paired borderline digit split/merge correction (`[a, b] <-> [10*a+b]`)
            if split_merge_alts:
                def _apply_sm_ops(ops: Tuple[Tuple[float, str, bool, int, int, int, int], ...]) -> Optional[Tuple[List[List[int]], List[List[int]]]]:
                    cr = [list(r) for r in r_out]
                    cc = [list(c) for c in c_out]
                    # Apply high index first within a line so index shifts don't collide
                    for _, kind, is_row_sm, li, ci, a_d, b_d in sorted(ops, key=lambda op: (op[2], op[3], -op[4])):
                        lst = cr[li] if is_row_sm else cc[li]
                        max_l = C if is_row_sm else R
                        merged_val = a_d * 10 + b_d
                        if kind == "merge":
                            if ci + 1 >= len(lst) or lst[ci] != a_d or lst[ci + 1] != b_d:
                                return None
                            lst[ci : ci + 2] = [merged_val]
                        else:
                            if ci >= len(lst) or lst[ci] != merged_val or b_d <= 0:
                                return None
                            lst[ci : ci + 1] = [a_d, b_d]
                        if not _line_clues_fit(lst, max_l):
                            return None
                    return cr, cc

                sm_sorted = sorted(split_merge_alts, key=lambda x: x[0])[:16]
                sm_cands: List[Tuple[float, int, List[List[int]], List[List[int]]]] = []
                for sm in sm_sorted:
                    _, kind, is_row_sm, _, _, a_d, _ = sm
                    eff = (9 * a_d) if kind == "merge" else (-9 * a_d)
                    if not is_row_sm:
                        eff = -eff
                    if eff != target:
                        continue
                    res_sm = _apply_sm_ops((sm,))
                    if res_sm is not None:
                        sm_cands.append((sm[0], 1, res_sm[0], res_sm[1]))

                for i in range(len(sm_sorted)):
                    si = sm_sorted[i]
                    ei = ((9 * si[5]) if si[1] == "merge" else (-9 * si[5])) * (1 if si[2] else -1)
                    for j in range(i + 1, len(sm_sorted)):
                        sj = sm_sorted[j]
                        if si[2] == sj[2] and si[3] == sj[3] and abs(si[4] - sj[4]) <= 1:
                            continue
                        ej = ((9 * sj[5]) if sj[1] == "merge" else (-9 * sj[5])) * (1 if sj[2] else -1)
                        if ei + ej != target:
                            continue
                        res_sm = _apply_sm_ops((si, sj))
                        if res_sm is not None:
                            sm_cands.append((si[0] + sj[0], 2, res_sm[0], res_sm[1]))

                sm_cands.sort(key=lambda t: (t[1], t[0]))
                for sm_cost, n_ops, cr, cc in sm_cands[:12]:
                    solved = _can_solve_nonogram(cr, cc, timeout_sec=0.25)
                    if solved is True:
                        return cr, cc, True
                    if solved is None and n_ops == 1 and sm_cost < 0.25 and fallback_none is None:
                        fallback_none = (cr, cc)

                # Stage 2c: 1 digit swap + 1 split/merge combo on different lines
                combo_cands: List[Tuple[float, List[List[int]], List[List[int]]]] = []
                for a in sorted_alts[:10]:
                    _, a_row, a_li, a_ci, ov, nv = a
                    e_swap = (nv - ov) if a_row else (ov - nv)
                    for sm in sm_sorted[:10]:
                        _, kind, is_row_sm, sm_li, _, a_d, _ = sm
                        if a_row == is_row_sm and a_li == sm_li:
                            continue
                        e_sm = ((9 * a_d) if kind == "merge" else (-9 * a_d)) * (1 if is_row_sm else -1)
                        if e_swap + e_sm != target:
                            continue
                        res_sm = _apply_sm_ops((sm,))
                        if res_sm is None:
                            continue
                        cr_c, cc_c = res_sm
                        tgt_lst = cr_c[a_li] if a_row else cc_c[a_li]
                        if a_ci >= len(tgt_lst) or tgt_lst[a_ci] != ov:
                            continue
                        tgt_lst[a_ci] = nv
                        max_l = C if a_row else R
                        if not _line_clues_fit(tgt_lst, max_l):
                            continue
                        combo_cands.append((a[0] + sm[0], cr_c, cc_c))
                combo_cands.sort(key=lambda t: t[0])
                for _, cr_c, cc_c in combo_cands[:4]:
                    if _can_solve_nonogram(cr_c, cc_c, timeout_sec=0.20) is True:
                        return cr_c, cc_c, True

            if fallback_none is not None:
                return fallback_none[0], fallback_none[1], True
            return r_out, c_out, changed

        # Stage 3: Sum already matches — verify solvability, and probe 2-swaps / 3-swaps if solver says NO_SOLUTION
        solved_cur = _can_solve_nonogram(r_out, c_out, timeout_sec=0.25)
        if solved_cur is False:
            top14_s3 = [a for a in sorted_alts if a[0] < 0.50][:14]
            pair_zero = []
            for i in range(len(top14_s3)):
                ai = top14_s3[i]
                ei = (ai[5] - ai[4]) if ai[1] else (ai[4] - ai[5])
                for j in range(i + 1, len(top14_s3)):
                    aj = top14_s3[j]
                    ej = (aj[5] - aj[4]) if aj[1] else (aj[4] - aj[5])
                    if ei + ej == 0:
                        res_pair = _apply_swaps((ai, aj))
                        if res_pair is not None:
                            pair_zero.append((ai[0] + aj[0], res_pair[0], res_pair[1]))
            pair_zero.sort(key=lambda t: t[0])
            for _, cr, cc in pair_zero[:8]:
                if _can_solve_nonogram(cr, cc, timeout_sec=0.25) is True:
                    return cr, cc, True

            top12_s3 = top14_s3[:12]
            triple_zero = []
            for i in range(len(top12_s3)):
                ai = top12_s3[i]
                ei = (ai[5] - ai[4]) if ai[1] else (ai[4] - ai[5])
                for j in range(i + 1, len(top12_s3)):
                    aj = top12_s3[j]
                    ej = (aj[5] - aj[4]) if aj[1] else (aj[4] - aj[5])
                    for k in range(j + 1, len(top12_s3)):
                        ak = top12_s3[k]
                        ek = (ak[5] - ak[4]) if ak[1] else (ak[4] - ak[5])
                        if ei + ej + ek == 0:
                            res_tri = _apply_swaps((ai, aj, ak))
                            if res_tri is not None:
                                triple_zero.append((ai[0] + aj[0] + ak[0], res_tri[0], res_tri[1]))
            triple_zero.sort(key=lambda t: t[0])
            for _, cr, cc in triple_zero[:6]:
                if _can_solve_nonogram(cr, cc, timeout_sec=0.20) is True:
                    return cr, cc, True

        return r_out, c_out, changed

    @staticmethod
    def _fused_result(fused: FusionResult) -> Dict[str, Any]:
        """`extract_clues` result for a board read by the strip reader alone."""
        return {
            "success": True,
            "rows": len(fused.rows),
            "cols": len(fused.cols),
            "row_clues": fused.rows,
            "col_clues": fused.cols,
            "uncertain_rows": sorted(fused.doubtful_rows),
            "uncertain_cols": sorted(fused.doubtful_cols),
            "row_total": int(sum(map(sum, fused.rows))),
            "col_total": int(sum(map(sum, fused.cols))),
            "auto_repaired": False,
        }

    def _retry_other_grids(
        self, bgr: np.ndarray, reg: Optional[Dict[str, Any]], first: Dict[str, Any], locate_seconds: float
    ) -> Dict[str, Any]:
        """Look for a grid whose clues hold together when the first reading does not.

        On a wrong grid the strip reader produces clues whose sums disagree or that have no solution, so a
        reading that needs no bending proves its grid. A first reading that is already solvable and certain
        is only ever replaced by the same board without superfluous blank border lines.
        """
        solvable: Optional[bool] = False
        if first.get("success"):
            solvable = _can_solve_nonogram(first["row_clues"], first["col_clues"])
            if solvable is None:
                return first
        certain = bool(solvable) and not first["uncertain_rows"] and not first["uncertain_cols"]
        if certain and _looks_like_whole_board(first["row_clues"], first["col_clues"]):
            return first

        seen = [reg] if reg is not None else []
        best: Optional[Tuple[float, Dict[str, Any], FusionResult]] = None
        deadline = time.monotonic() + GRID_RETRY_SECONDS
        # A board that was slow to detect once is even slower on an enlarged copy: skip what cannot fit the budget
        max_scale = GRID_RETRY_SECONDS / max(locate_seconds, 0.001)
        for cand in _alternative_regions(bgr, max_scale):
            if cand is not None and self._is_new_grid(cand, seen):
                seen.append(cand)
                cost, fused = self._verify_grid(cand)
                if fused is not None and certain:
                    trimmed = (_strip_blank_borders(first["row_clues"]), _strip_blank_borders(first["col_clues"]))
                    if trimmed == (fused.rows, fused.cols):
                        return self._fused_result(fused._replace(doubtful_rows=[], doubtful_cols=[]))
                elif fused is not None and fused.confident:
                    return self._fused_result(fused)
                elif fused is not None and cost < 15.0 and (best is None or cost < best[0]):
                    best = (cost, cand, fused)
            if time.monotonic() > deadline:
                break
        if best is None or solvable:
            return first
        # Plausible but not proven: let the digit OCR confirm this grid, else ask the user about the doubtful lines
        second = self._extract_clues_from_region(bgr, best[1])
        if second.get("success") and _can_solve_nonogram(second["row_clues"], second["col_clues"]):
            return second
        return self._fused_result(best[2])

    @staticmethod
    def _is_new_grid(cand: Dict[str, Any], seen: List[Dict[str, Any]]) -> bool:
        """Plausible size, room for clues, and not a grid that was already read."""
        return (
            all(4 <= len(cand[axis]) - 1 <= 55 for axis in ("y_lines", "x_lines"))
            and cand["x_lines"][0] - cand["x_clue_left"] >= 8
            and cand["y_lines"][0] - cand["y_clue_top"] >= 8
            and not any(_is_same_grid(cand, other) for other in seen)
        )

    def _verify_grid(self, reg: Dict[str, Any]) -> Tuple[float, Optional[FusionResult]]:
        """Read a candidate grid with the strip reader: (how much the reading was bent, None when implausible)."""
        try:
            row_lp, col_lp = self.clue_reader.log_probs(reg)
        except Exception as exc:
            sys.stderr.write(f"[WARN] Nonogram clue strip reader failed: {exc!r}\n")
            return 0.0, None
        totals = [sum(sum(greedy_decode(lp)) for lp in lps) for lps in (row_lp, col_lp)]
        if min(totals) < 0.65 * max(totals + [1]):
            return 0.0, None
        fused = fuse_clues(row_lp, col_lp, None, None, _can_solve_nonogram)
        lines = fused.rows + fused.cols
        if (
            not fused.solvable
            or sum(not clues for clues in lines) > 0.3 * len(lines)
            or (_has_blank_border(fused.rows, fused.cols) and (len(fused.rows) % 5 or len(fused.cols) % 5))
        ):
            return 0.0, None
        cost = _doubtful_lines(row_lp, fused.rows, None)[2] + _doubtful_lines(col_lp, fused.cols, None)[2]
        return cost, fused

    def _read_board_neural(self, bgr: np.ndarray) -> Optional[FusionResult]:
        """Try the neural board locator and clue ensemble; return a confident or first solvable result."""
        if self.board_reader is None:
            return None
        locator, ensemble = self.board_reader
        try:
            gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
            first_solvable: Optional[FusionResult] = None
            for board in locator.locate(bgr)[:4]:
                rows, cols = board.lattice.shape[0] - 1, board.lattice.shape[1] - 1
                if not (4 <= rows <= 55 and 4 <= cols <= 55):
                    continue
                fused = fuse_ensemble(*ensemble.log_probs(straighten_board(gray, board)), _can_solve_nonogram)
                if fused.confident:
                    return fused
                if fused.solvable and first_solvable is None:
                    first_solvable = fused
            return first_solvable
        except Exception as exc:
            sys.stderr.write(f"[WARN] Nonogram neural board reader failed: {exc!r}\n")
            return None

    def extract_clues(self, img_path: str, retry_grid: bool = True) -> Dict[str, Any]:
        """Read all clues, trying the neural board reader first and falling back to the existing pipeline.

        `retry_grid` allows a few more seconds to find another grid when the fallback reads badly.
        """
        bgr = cv2.imread(img_path)
        if bgr is None:
            return {"success": False, "error": "Could not read the uploaded image."}

        neural = self._read_board_neural(bgr)
        if neural is not None and neural.confident:
            return self._fused_result(neural)

        started = time.monotonic()
        board, reg = locate_nonogram_board(bgr)
        locate_seconds = time.monotonic() - started
        result = self._extract_clues_from_region(board, reg)
        if retry_grid and self.clue_reader is not None and GRID_RETRY_SECONDS > 0:
            if reg is None:
                board, _ = straighten_board_image(bgr)
            result = self._retry_other_grids(board, reg, result, locate_seconds)
        if neural is not None:
            # A Sudoku grid is 9x9 and must stay rejected on a failed read so the app can suggest the right mode.
            if result.get("success"):
                if _can_solve_nonogram(result["row_clues"], result["col_clues"]) is False:
                    return self._fused_result(neural)
            elif len(neural.rows) % 5 == 0 and len(neural.cols) % 5 == 0:
                return self._fused_result(neural)
        return result

    def _extract_clues_from_region(self, bgr: np.ndarray, reg: Optional[Dict[str, Any]]) -> Dict[str, Any]:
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
        clue_alts: List[Tuple[float, bool, int, int, int, int]] = []
        split_merge_alts: List[Tuple[float, str, bool, int, int, int, int]] = []

        if reg["subcell_mode"]:
            n_clue_cols = reg["n_clue_cols"]
            n_clue_rows = reg["n_clue_rows"]
            pad_y = 1 if avg_cell_h < 19.0 else max(2, int(round(avg_cell_h * 0.10)))
            pad_x = 1 if avg_cell_w < 19.0 else max(2, int(round(avg_cell_w * 0.11)))

            wh_w, ww_w = work.shape[:2]
            clue_step_x_est = (x_lines[0] - x_clue_left) / float(max(1, n_clue_cols))
            for r in range(R):
                ry0, ry1 = y_lines[r] + pad_y, min(wh_w, y_lines[r + 1] - pad_y)
                # Locally track vertical clue subcell dividers within a 3-row band to eliminate bottom-corner keystone drift (#1_paper25x20)
                wy0 = max(0, y_lines[max(0, r - 1)])
                wy1 = min(wh_w, y_lines[min(R, r + 2)])
                r_x0, r_x1 = float(x_clue_left), float(x_lines[0])
                if avg_cell_w >= 20.0 and wy1 - wy0 >= 12 and n_clue_cols >= 2 and x_lines[0] - x_clue_left >= 20:
                    sx_l = max(0, x_clue_left - 12)
                    sx_r = min(ww_w, x_lines[0] + 12)
                    prof_x = np.percentile(work[wy0:wy1, sx_l:sx_r], 35, axis=0)
                    bg_x = float(np.percentile(prof_x, 80))
                    peaks_k: List[Tuple[int, float]] = []
                    for kk in range(n_clue_cols + 1):
                        exp_x = int(round(x_clue_left + kk * clue_step_x_est)) - sx_l
                        lo_x, hi_x = max(0, exp_x - 10), min(len(prof_x), exp_x + 11)
                        if hi_x > lo_x:
                            idx_m = lo_x + int(np.argmin(prof_x[lo_x:hi_x]))
                            if float(prof_x[idx_m]) < bg_x - 24.0:
                                peaks_k.append((kk, float(sx_l + idx_m)))
                    if len(peaks_k) >= max(3, (n_clue_cols + 1) // 2):
                        ks_arr = np.array([p[0] for p in peaks_k], dtype=np.float64)
                        xs_arr = np.array([p[1] for p in peaks_k], dtype=np.float64)
                        slope_k, inter_k = np.polyfit(ks_arr, xs_arr, 1)
                        res_err = np.abs(xs_arr - (slope_k * ks_arr + inter_k))
                        inliers = res_err <= max(4.5, 0.16 * clue_step_x_est)
                        if int(np.sum(inliers)) >= max(3, (n_clue_cols + 1) // 2) and int(np.sum(inliers)) < len(peaks_k):
                            slope_k, inter_k = np.polyfit(ks_arr[inliers], xs_arr[inliers], 1)
                        if 0.78 * clue_step_x_est <= slope_k <= 1.22 * clue_step_x_est:
                            r_x0 = max(0.0, float(inter_k))
                            r_x1 = min(float(x_lines[0]), float(inter_k + n_clue_cols * slope_k))
                nums: List[int] = []
                r_min_s, r_min_m = 1.0, 1.0
                for cc in range(n_clue_cols):
                    cx0 = int(round(r_x0 + cc * (r_x1 - r_x0) / float(n_clue_cols))) + pad_x
                    cx1 = int(round(r_x0 + (cc + 1) * (r_x1 - r_x0) / float(n_clue_cols))) - pad_x
                    d_info = self._read_subcell_digits(work[ry0:ry1, cx0:cx1])
                    if d_info:
                        val = self._record_clue_alts(clue_alts, d_info, True, r, len(nums), C)
                        if val > 0:
                            nums.append(val)
                            r_min_s = min(r_min_s, min(x[1] for x in d_info))
                            r_min_m = min(r_min_m, min(x[2] for x in d_info))
                row_clues.append(nums)
                row_scores.append((r_min_s, r_min_m))

            for c in range(C):
                cx0, cx1 = x_lines[c] + pad_x, x_lines[c + 1] - pad_x
                nums = []
                c_min_s, c_min_m = 1.0, 1.0
                for rc in range(n_clue_rows):
                    ry0 = int(round(y_clue_top + rc * (y_lines[0] - y_clue_top) / float(n_clue_rows))) + pad_y
                    ry1 = int(round(y_clue_top + (rc + 1) * (y_lines[0] - y_clue_top) / float(n_clue_rows))) - pad_y
                    d_info = self._read_subcell_digits(work[ry0:ry1, cx0:cx1])
                    if d_info:
                        val = self._record_clue_alts(clue_alts, d_info, False, c, len(nums), R)
                        if val > 0:
                            nums.append(val)
                            c_min_s = min(c_min_s, min(x[1] for x in d_info))
                            c_min_m = min(c_min_m, min(x[2] for x in d_info))
                col_clues.append(nums)
                col_scores.append((c_min_s, c_min_m))
        else:
            base_pad = 2 if min(avg_cell_h, avg_cell_w) >= 20 else 1
            row_strips_data: List[Tuple[np.ndarray, np.ndarray, List[Tuple[int, int, int, int]], bool]] = []
            col_strips_data: List[Tuple[np.ndarray, np.ndarray, List[Tuple[int, int, int, int]], bool]] = []
            all_digit_heights: List[int] = []

            for r in range(R):
                raw_strip = bgr[y_lines[r] : y_lines[r + 1], x_clue_left : x_lines[0]]
                med_raw = float(np.median(raw_strip)) if raw_strip.size else 240.0
                pad_strip = 1 if med_raw < 195.0 else base_pad
                ry0 = max(0, y_lines[r] + pad_strip)
                ry1 = min(bgr.shape[0], y_lines[r + 1] - pad_strip)
                strip_bgr = bgr[ry0:ry1, x_clue_left : max(x_clue_left, x_lines[0] - pad_strip)]
                strip = self._binarize_color_strip(strip_bgr, is_row=True, expected_cell_dim=avg_cell_h)
                had_b = getattr(self, "_last_strip_had_badges", False)
                boxes = sorted(self._extract_digit_boxes(strip, avg_cell_h), key=lambda b: b[0])
                row_strips_data.append((strip_bgr, strip, boxes, had_b))
                for _, _, bw, bh in boxes:
                    if 0.30 <= (bw / float(max(1, bh))) <= 1.25:
                        all_digit_heights.append(bh)

            for c in range(C):
                raw_cstrip = bgr[y_clue_top : y_lines[0], x_lines[c] : x_lines[c + 1]]
                med_craw = float(np.median(raw_cstrip)) if raw_cstrip.size else 240.0
                pad_strip = 1 if med_craw < 195.0 else base_pad
                cx0 = max(0, x_lines[c] + pad_strip)
                cx1 = min(bgr.shape[1], x_lines[c + 1] - pad_strip)
                strip_bgr = bgr[y_clue_top : max(y_clue_top, y_lines[0] - 1), cx0:cx1]
                strip = self._binarize_color_strip(strip_bgr, is_row=False, expected_cell_dim=avg_cell_w)
                had_b = getattr(self, "_last_strip_had_badges", False)
                boxes = self._extract_digit_boxes(strip, avg_cell_w)
                col_strips_data.append((strip_bgr, strip, boxes, had_b))
                for _, _, bw, bh in boxes:
                    if 0.30 <= (bw / float(max(1, bh))) <= 1.25:
                        all_digit_heights.append(bh)

            board_med_h = float(np.median(all_digit_heights)) if len(all_digit_heights) >= 4 else 0.0

            # Rescue row strips where bezel curvature clipped digits flush against top edge (nonogram_6 R13/R14)
            if board_med_h >= 9.0:
                for r in range(R):
                    s_bgr, s_th, s_boxes, s_had_b = row_strips_data[r]
                    if not s_boxes or s_had_b:
                        continue
                    cur_max_h = max(b[3] for b in s_boxes)
                    if (
                        all(b[1] <= 1 for b in s_boxes)
                        and cur_max_h <= int(round(board_med_h * 0.85))
                        and max(b[1] + b[3] for b in s_boxes) < s_th.shape[0] - 3
                    ):
                        raw_s = bgr[y_lines[r] : y_lines[r + 1], x_clue_left : x_lines[0]]
                        med_r = float(np.median(raw_s)) if raw_s.size else 240.0
                        pad_s = 1 if med_r < 195.0 else base_pad
                        ry0_b = max(0, y_lines[r] + pad_s)
                        ry1_b = min(bgr.shape[0], y_lines[r + 1] - pad_s)
                        max_sh = min(ry0_b, max(4, int(round(avg_cell_h * 0.35))))
                        cx_r = max(x_clue_left, x_lines[0] - pad_s)
                        for sh in (4, 7, 10):
                            if sh > max_sh:
                                break
                            cand_bgr = bgr[ry0_b - sh : ry1_b - sh, x_clue_left:cx_r]
                            cand_th = self._binarize_color_strip(cand_bgr, is_row=True, expected_cell_dim=avg_cell_h)
                            cand_had_b = getattr(self, "_last_strip_had_badges", False)
                            cand_boxes = sorted(self._extract_digit_boxes(cand_th, avg_cell_h), key=lambda b: b[0])
                            if (
                                cand_boxes
                                and any(b[1] >= 2 for b in cand_boxes)
                                and cur_max_h < max(b[3] for b in cand_boxes) <= int(round(board_med_h * 1.35))
                            ):
                                row_strips_data[r] = (cand_bgr, cand_th, cand_boxes, cand_had_b)
                                break

            def _filter_board_boxes(
                boxes: List[Tuple[int, int, int, int]],
                is_row_strip: bool = False,
                strip_shape: Optional[Tuple[int, int]] = None,
            ) -> List[Tuple[int, int, int, int]]:
                out_b: List[Tuple[int, int, int, int]] = []
                for bx, by, bw, bh in boxes:
                    if board_med_h > 0.0:
                        # Reject tall thin interior card-border lines (#15, #16, #07), edge grid slivers (Old#8 R1), and tiny speckles
                        if bw <= max(3, int(round(board_med_h * 0.28))) and bh >= max(15, int(round(board_med_h * 1.42))):
                            continue
                        if (
                            strip_shape is not None
                            and (bx <= 2 or bx + bw >= strip_shape[1] - 2)
                            and bw <= max(3, int(round(board_med_h * 0.14)))
                            and bh >= max(int(round(strip_shape[0] * 0.72)), int(round(board_med_h * 1.28)))
                        ):
                            continue
                        if bh < max(5, int(round(board_med_h * 0.48))):
                            continue
                        # Drop far-left curved corner bevel fragments touching top/bottom border of a row clue card (#3_sand r7)
                        if is_row_strip and strip_shape is not None and bx <= 12 and bw <= max(10, int(round(board_med_h * 0.95))):
                            sh_s = strip_shape[0]
                            if (by + bh >= sh_s - 1 and by >= int(round(0.65 * sh_s))) or (by <= 1 and (by + bh) <= int(round(0.35 * sh_s))):
                                continue
                    out_b.append((bx, by, bw, bh))
                # Row clues are right-aligned toward the play grid: drop far-left isolated card-frame/UI artifacts (#15, #16, #21)
                if is_row_strip and len(out_b) >= 2:
                    ref_mh = board_med_h if board_med_h > 0.0 else float(np.median([b[3] for b in out_b]))
                    max_allowed_gap = max(22.0, 2.35 * ref_mh)
                    cut_idx = 0
                    for idx_b in range(len(out_b) - 1, 0, -1):
                        right_x0 = out_b[idx_b][0]
                        left_x1 = out_b[idx_b - 1][0] + out_b[idx_b - 1][2]
                        if (right_x0 - left_x1) > max_allowed_gap:
                            cut_idx = idx_b
                            break
                    if cut_idx > 0:
                        out_b = out_b[cut_idx:]
                return out_b

            # Pass A: Extract digits & foreground colors across all row strips
            rows_raw: List[Tuple[List[Tuple[int, int, int, float, float, int, np.ndarray]], float, float, float]] = []
            for r in range(R):
                strip_bgr, strip, boxes, had_b = row_strips_data[r]
                boxes = _filter_board_boxes(boxes, is_row_strip=True, strip_shape=strip.shape[:2])
                # Merge vertically-aligned split fragments inside the same row digit slot (e.g. dark-mode '5')
                if len(boxes) >= 2:
                    merged_v: List[Tuple[int, int, int, int]] = [boxes[0]]
                    for bx, by, bw, bh in boxes[1:]:
                        px, py, pw, ph = merged_v[-1]
                        ov_x = max(0, min(px + pw, bx + bw) - max(px, bx))
                        gap_y = max(0, max(py, by) - min(py + ph, by + bh))
                        if ov_x >= 0.55 * min(pw, bw) and gap_y <= 3:
                            nx0, ny0 = min(px, bx), min(py, by)
                            nx1, ny1 = max(px + pw, bx + bw), max(py + ph, by + bh)
                            merged_v[-1] = (nx0, ny0, nx1 - nx0, ny1 - ny0)
                        else:
                            merged_v.append((bx, by, bw, bh))
                    boxes = merged_v
                upscale = 2 if (boxes and max(b[3] for b in boxes) < 12) else 1
                strip_cls = (
                    cv2.resize(strip, (0, 0), fx=upscale, fy=upscale, interpolation=cv2.INTER_CUBIC)
                    if upscale > 1
                    else strip
                )

                expanded: List[Tuple[int, int, int, float, float, int, np.ndarray]] = []
                use_soft = not had_b
                for x, y, w, h in boxes:
                    sub = strip_cls[y * upscale : (y + h) * upscale, x * upscale : (x + w) * upscale]
                    _, sub_th = cv2.threshold(sub, 127, 255, cv2.THRESH_BINARY) if upscale > 1 else (0, sub)
                    raw_soft = self._extract_soft_digit_crop(strip_bgr, strip, x, y, w, h) if use_soft else None
                    sub_soft = (
                        cv2.resize(raw_soft, (sub_th.shape[1], sub_th.shape[0]), interpolation=cv2.INTER_CUBIC)
                        if (raw_soft is not None and upscale > 1)
                        else raw_soft
                    )
                    preds = self._classify_box_digits_top2(
                        sub_th, w, h, allow_zero_first=(len(expanded) > 0 and not had_b), max_val=C, sub_soft=sub_soft
                    )
                    if len(boxes) == 1 and len(preds) == 1 and not had_b and self._is_hollow_zero(sub_th):
                        z_d, z_s, z_ru, z_rus = self.classify_digit_with_info(sub_th, allow_zero=True, crop_soft=sub_soft)
                        if z_d == 0 and z_s >= 0.88 and (z_s - z_rus) >= 0.35:
                            preds = [(0, z_s, z_s - z_rus, z_ru)]
                    if len(preds) == 2:
                        mid_x = x + w // 2
                        fg1 = self._box_fg_color(strip_bgr, strip, x, y, max(1, mid_x - x), h)
                        fg2 = self._box_fg_color(strip_bgr, strip, mid_x, y, max(1, x + w - mid_x), h)
                        expanded.append((x, mid_x, preds[0][0], preds[0][1], preds[0][2], preds[0][3], fg1))
                        expanded.append((mid_x, x + w, preds[1][0], preds[1][1], preds[1][2], preds[1][3], fg2))
                    else:
                        fg1 = self._box_fg_color(strip_bgr, strip, x, y, w, h)
                        expanded.append((x, x + w, preds[0][0], preds[0][1], preds[0][2], preds[0][3], fg1))

                med_h = float(np.median([b[3] for b in boxes])) if boxes else (board_med_h if board_med_h > 0 else 10.0)
                r_min_s = min((e[3] for e in expanded), default=1.0)
                r_min_m = min((e[4] for e in expanded), default=1.0)
                rows_raw.append((expanded, med_h, r_min_s, r_min_m))

            # Pass B: Global board-level gap threshold + color consistency + value bound
            board_gap_ratio = self._estimate_board_gap_ratio(rows_raw, C)
            for r, (expanded, med_h, r_min_s, r_min_m) in enumerate(rows_raw):
                # Token entry: [val, x1, digits_info, last_fg, last_gap, last_eff_gap, color_ok]
                tokens: List[List[Any]] = []
                gap_thr = max(3.5, board_gap_ratio * med_h)

                for x0_d, x1_d, d, s, m, ru_d, fg_bgr in expanded:
                    eff_gap = gap_thr * 1.35 if (d == 0 or ru_d == 0) else gap_thr
                    gap_prev = (x0_d - tokens[-1][1]) if tokens else 9999.0
                    col_ok = (self._fg_chroma_dist(fg_bgr, tokens[-1][3]) <= 42.0) if tokens else False
                    if (
                        tokens
                        and 0 < tokens[-1][0] < 10
                        and col_ok
                        and gap_prev <= 0.75 * gap_thr
                        and (tokens[-1][0] * 10 + d) > C
                        and (tokens[-1][0] * 10 + ru_d) <= C
                        and m < 0.14
                    ):
                        d, ru_d = ru_d, d
                    if (
                        tokens
                        and 0 < tokens[-1][0] < 10
                        and col_ok
                        and gap_prev <= eff_gap
                        and (tokens[-1][0] * 10 + d) <= C
                    ):
                        tokens[-1][0] = tokens[-1][0] * 10 + d
                        tokens[-1][1] = x1_d
                        tokens[-1][2].append((d, s, m, ru_d))
                        tokens[-1][3] = fg_bgr
                        tokens[-1][4] = gap_prev
                        tokens[-1][5] = eff_gap
                        tokens[-1][6] = col_ok
                    else:
                        if d == 0 and ru_d > 0 and tokens:
                            d, ru_d = ru_d, d
                        if d > 0 or not tokens:
                            tokens.append([d, x1_d, [(d, s, m, ru_d)], fg_bgr, gap_prev, eff_gap, col_ok])

                valid_tokens = [tok for tok in tokens if tok[0] > 0]
                row_list: List[int] = []
                for idx_t, tok in enumerate(valid_tokens):
                    v, _, d_info, _, gap_in, eff_g, _ = tok
                    self._record_clue_alts(clue_alts, d_info, True, r, len(row_list), C)
                    row_list.append(v)
                    if len(d_info) == 2 and d_info[1][0] > 0 and 0.50 * eff_g <= gap_in <= eff_g:
                        cost = abs(gap_in / max(1e-6, eff_g) - 1.0)
                        split_merge_alts.append((cost, "split", True, r, idx_t, d_info[0][0], d_info[1][0]))
                for idx_t in range(len(valid_tokens) - 1):
                    v1, _, d1_info, _, _, _, _ = valid_tokens[idx_t]
                    v2, _, d2_info, _, gap_between, eff_g, col_ok = valid_tokens[idx_t + 1]
                    if (
                        len(d1_info) == 1
                        and len(d2_info) == 1
                        and col_ok
                        and 1 <= v1 < 10
                        and (v1 * 10 + v2) <= C
                        and eff_g < gap_between <= 1.55 * eff_g
                    ):
                        cost = abs(gap_between / max(1e-6, eff_g) - 1.0)
                        split_merge_alts.append((cost, "merge", True, r, idx_t, v1, v2))

                row_clues.append(row_list)
                row_scores.append((r_min_s, r_min_m))

            # Extract per col strip
            for c in range(C):
                strip_bgr, strip, boxes, had_b = col_strips_data[c]
                if board_med_h >= 12.0 and not had_b and len(boxes) >= 2:
                    # Reconnect broken strokes of single faint/LCD digits inside a column level before filtering small pieces (Old#8 C7)
                    merged_cb = list(boxes)
                    max_col_w_m = max(18, int(round(board_med_h * 1.18)))
                    max_col_h_m = max(18, int(round(board_med_h * 1.25)))
                    max_gap_y_m = max(6, int(round(board_med_h * 0.28)))
                    changed_cb = True
                    while changed_cb:
                        changed_cb = False
                        for ia in range(len(merged_cb)):
                            ax, ay, aw, ah = merged_cb[ia]
                            for ib in range(ia + 1, len(merged_cb)):
                                bx, by, bw, bh = merged_cb[ib]
                                nx0, ny0 = min(ax, bx), min(ay, by)
                                nx1, ny1 = max(ax + aw, bx + bw), max(ay + ah, by + bh)
                                mw, mh = nx1 - nx0, ny1 - ny0
                                if mw > max_col_w_m or mh > max_col_h_m:
                                    continue
                                gap_y = max(0, max(ay, by) - min(ay + ah, by + bh))
                                ov_x = min(ax + aw, bx + bw) - max(ax, bx)
                                if gap_y <= max_gap_y_m and (
                                    min(ah, bh) < 0.60 * board_med_h or ov_x >= 0.45 * min(aw, bw)
                                ):
                                    merged_cb[ia] = (nx0, ny0, mw, mh)
                                    merged_cb.pop(ib)
                                    changed_cb = True
                                    break
                            if changed_cb:
                                break
                    boxes = merged_cb
                boxes = _filter_board_boxes(boxes, strip_shape=strip.shape[:2])
                if c in (0, C - 1) and len(boxes) >= 2:
                    sw_c = strip.shape[1]
                    boxes = [
                        b for b in boxes
                        if not (
                            (b[0] <= 1 or b[0] + b[2] >= sw_c - 1)
                            and any(
                                ob[1] >= b[1] + b[3] + max(8, int(round(b[3] * 0.7)))
                                and min(b[0] + b[2], ob[0] + ob[2]) <= max(b[0], ob[0])
                                for ob in boxes
                            )
                        )
                    ]
                boxes = sorted(boxes, key=lambda b: b[1] + b[3] * 0.5)

                levels: List[Tuple[float, List[Tuple[int, int, int, int]]]] = []
                for b in boxes:
                    cy = b[1] + b[3] * 0.5
                    if levels and abs(cy - levels[-1][0]) <= max(5.0, b[3] * 0.55):
                        levels[-1][1].append(b)
                    else:
                        levels.append((cy, [b]))

                # Column clues are bottom-aligned toward the play grid: drop isolated top UI text/icons above wide vertical gaps
                if len(levels) >= 2:
                    ref_mh = board_med_h if board_med_h > 0.0 else float(np.median([b[3] for b in boxes]))
                    max_col_gap = max(24.0, 2.50 * ref_mh)
                    cut_lvl = 0
                    for idx_l in range(len(levels) - 1, 0, -1):
                        bot_y0 = min(b[1] for b in levels[idx_l][1])
                        top_y1 = max(b[1] + b[3] for b in levels[idx_l - 1][1])
                        if (bot_y0 - top_y1) > max_col_gap:
                            cut_lvl = idx_l
                            break
                    if cut_lvl > 0:
                        levels = levels[cut_lvl:]

                upscale = 2 if (boxes and max(b[3] for b in boxes) < 12) else 1
                strip_cls = (
                    cv2.resize(strip, (0, 0), fx=upscale, fy=upscale, interpolation=cv2.INTER_CUBIC)
                    if upscale > 1
                    else strip
                )

                nums_col: List[int] = []
                c_min_s, c_min_m = 1.0, 1.0
                use_soft = not had_b
                for _, lboxes in levels:
                    lboxes = sorted(lboxes, key=lambda b: b[0])
                    val = 0
                    prev_fg: Optional[np.ndarray] = None
                    d_info_col: List[Tuple[int, float, float, int]] = []
                    for idx_lb, (x, y, w, h) in enumerate(lboxes):
                        sub = strip_cls[y * upscale : (y + h) * upscale, x * upscale : (x + w) * upscale]
                        _, sub_th = cv2.threshold(sub, 127, 255, cv2.THRESH_BINARY) if upscale > 1 else (0, sub)
                        raw_soft = self._extract_soft_digit_crop(strip_bgr, strip, x, y, w, h) if use_soft else None
                        sub_soft = (
                            cv2.resize(raw_soft, (sub_th.shape[1], sub_th.shape[0]), interpolation=cv2.INTER_CUBIC)
                            if (raw_soft is not None and upscale > 1)
                            else raw_soft
                        )
                        box_fg = self._box_fg_color(strip_bgr, strip, x, y, w, h)
                        preds_box = self._classify_box_digits_top2(
                            sub_th, w, h, allow_zero_first=(val > 0 and not had_b), max_val=R, sub_soft=sub_soft
                        )
                        if len(levels) == 1 and len(lboxes) == 1 and len(preds_box) == 1 and not had_b and self._is_hollow_zero(sub_th):
                            z_d, z_s, z_ru, z_rus = self.classify_digit_with_info(sub_th, allow_zero=True, crop_soft=sub_soft)
                            if z_d == 0 and z_s >= 0.88 and (z_s - z_rus) >= 0.35:
                                preds_box = [(0, z_s, z_s - z_rus, z_ru)]
                        if len(preds_box) == 2:
                            # Emit any previous pending digit if incompatible
                            if val > 0:
                                self._record_clue_alts(clue_alts, d_info_col, False, c, len(nums_col), R)
                                nums_col.append(val)
                                val = 0
                                d_info_col = []
                            for d, s, m, ru_d in preds_box:
                                val = val * 10 + d
                                d_info_col.append((d, s, m, ru_d))
                                c_min_s = min(c_min_s, s)
                                c_min_m = min(c_min_m, m)
                            prev_fg = box_fg
                        else:
                            d, s, m, ru_d = preds_box[0]
                            # In a column strip, two side-by-side digits at the same vertical level form a 2-digit clue <= R
                            if idx_lb == 1 and len(lboxes) == 2 and val > 0 and (val * 10 + d > R) and d_info_col:
                                prev_ru = d_info_col[0][3]
                                if 1 <= prev_ru <= (R // 10) and (prev_ru * 10 + d <= R):
                                    val = prev_ru
                                    d_info_col[0] = (prev_ru, d_info_col[0][1], d_info_col[0][2], d_info_col[0][0])
                                elif R < 20 and (10 + d <= R):
                                    val = 1
                                    d_info_col[0] = (1, d_info_col[0][1], d_info_col[0][2], d_info_col[0][0])
                            c_min_s = min(c_min_s, s)
                            c_min_m = min(c_min_m, m)
                            col_same = (prev_fg is None) or (self._fg_chroma_dist(box_fg, prev_fg) <= 42.0)
                            can_append_zero = (d == 0 and val > 0 and val * 10 <= R)
                            if val > 0 and ((not col_same and not can_append_zero) or (val * 10 + d > R)):
                                self._record_clue_alts(clue_alts, d_info_col, False, c, len(nums_col), R)
                                nums_col.append(val)
                                if d > 0:
                                    val = d
                                    d_info_col = [(d, s, m, ru_d)]
                                    prev_fg = box_fg
                                else:
                                    val = 0
                                    d_info_col = []
                                    prev_fg = None
                            else:
                                if val == 0 and d == 0:
                                    continue
                                val = val * 10 + d
                                d_info_col.append((d, s, m, ru_d))
                                prev_fg = box_fg
                    if val > 0:
                        self._record_clue_alts(clue_alts, d_info_col, False, c, len(nums_col), R)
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

        row_clues, col_clues, auto_repaired = self._repair_clues_with_constraints(
            row_clues, col_clues, R, C, clue_alts, split_merge_alts=split_merge_alts
        )
        row_sum = sum(sum(r) for r in row_clues)
        col_sum = sum(sum(c) for c in col_clues)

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

        row_clues, col_clues, uncertain_rows, uncertain_cols = self._apply_strip_reader(
            reg, row_clues, col_clues, uncertain_rows, uncertain_cols
        )
        row_sum = sum(sum(r) for r in row_clues)
        col_sum = sum(sum(c) for c in col_clues)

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
            "auto_repaired": auto_repaired,
        }
