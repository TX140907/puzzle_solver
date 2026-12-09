import os
from typing import Dict, List, Optional, Tuple
import cv2
import numpy as np

PACKAGE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_MODEL_PATH = os.path.join(PACKAGE_DIR, "models", "digit_ocr_model.npz")


def _compute_hog_20x28(patch: np.ndarray) -> np.ndarray:
    """
    Pure-NumPy unsigned 9-bin HOG on a 28x20 float32 patch in [0, 1].
    Uses 7x5 cells (4x4 px each) grouped into 6x4 overlapping 2x2 L2-normalized blocks -> 864 dims.
    """
    gx = cv2.Sobel(patch, cv2.CV_32F, 1, 0, ksize=1)
    gy = cv2.Sobel(patch, cv2.CV_32F, 0, 1, ksize=1)
    mag = np.hypot(gx, gy)
    ang = np.degrees(np.arctan2(gy, gx)) % 180.0

    # Soft linear binning across 9 bins of 20 deg each
    bin_f = ang / 20.0
    b0 = np.floor(bin_f).astype(np.int32) % 9
    b1 = (b0 + 1) % 9
    w1 = bin_f - np.floor(bin_f)
    w0 = 1.0 - w1

    cell_hists = np.zeros((7, 5, 9), dtype=np.float32)
    for cy in range(7):
        y_sl = slice(cy * 4, (cy + 1) * 4)
        for cx in range(5):
            x_sl = slice(cx * 4, (cx + 1) * 4)
            m_sub = mag[y_sl, x_sl].ravel()
            i0 = b0[y_sl, x_sl].ravel()
            i1 = b1[y_sl, x_sl].ravel()
            w0_s = (m_sub * w0[y_sl, x_sl].ravel())
            w1_s = (m_sub * w1[y_sl, x_sl].ravel())
            np.add.at(cell_hists[cy, cx], i0, w0_s)
            np.add.at(cell_hists[cy, cx], i1, w1_s)

    blocks: List[np.ndarray] = []
    for by in range(6):
        for bx in range(4):
            blk = cell_hists[by : by + 2, bx : bx + 2].ravel()
            norm = float(np.sqrt(np.sum(blk * blk) + 1e-6))
            blk_norm = np.minimum(blk / norm, 0.2)
            norm2 = float(np.sqrt(np.sum(blk_norm * blk_norm) + 1e-6))
            blocks.append(blk_norm / norm2)
    return np.concatenate(blocks).astype(np.float32)


def crop_to_active_digit(crop_bin: np.ndarray) -> Optional[np.ndarray]:
    """
    Tightly crop a digit image to its active foreground bounding box while preserving
    soft anti-aliased grayscale shading `[0..255]` when intermediate values are present.
    """
    if crop_bin is None or crop_bin.size == 0:
        return None
    c_max = int(np.max(crop_bin))
    if c_max <= 0:
        return None
    active_thr = max(16, int(round(c_max * 0.14)))
    ys, xs = np.where(crop_bin > active_thr)
    if len(xs) == 0:
        ys, xs = np.where(crop_bin > 0)
        if len(xs) == 0:
            return None
    raw_sub = crop_bin[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    if raw_sub.shape[0] < 3 or raw_sub.shape[1] < 1:
        return None
    if bool(np.any((raw_sub > 0) & (raw_sub < 255))):
        hi = max(float(active_thr + 1), float(np.percentile(raw_sub[raw_sub > active_thr], 98)) if np.any(raw_sub > active_thr) else float(c_max))
        norm = np.where(raw_sub > active_thr, raw_sub.astype(np.float32) * (255.0 / hi), 0.0)
        return np.clip(np.round(norm), 0, 255).astype(np.uint8)
    return (raw_sub > 0).astype(np.uint8) * 255


def normalize_digit_patch(crop_bin: np.ndarray) -> np.ndarray:
    """Normalize any binary digit crop to a crisp 20x28 float32 patch in [0, 1]."""
    sub = crop_to_active_digit(crop_bin)
    if sub is None:
        return np.zeros((28, 20), dtype=np.float32)
    norm = cv2.resize(sub, (20, 28), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    return norm


def extract_cell_digit_crop_with_meta(
    cell_gray: np.ndarray, has_cage_sum: bool = False
) -> Tuple[Optional[np.ndarray], Optional[Dict[str, float]]]:
    """
    Segment a single Sudoku given digit from a warped cell grayscale image.
    Handles both digital screenshots and blurry / unevenly lit newspaper photos.
    Returns `(crop_bin, meta)` where `crop_bin` is a binary uint8 crop (0/255) or None if empty,
    and `meta` carries crop-level contrast and connectivity metrics for board-relative filtering.
    """
    if cell_gray is None or cell_gray.size == 0:
        return None, None
    if len(cell_gray.shape) == 3:
        cell_gray = cv2.cvtColor(cell_gray, cv2.COLOR_BGR2GRAY)

    ch, cw = cell_gray.shape[:2]
    y0, y1 = int(round(ch * 0.14)), int(round(ch * 0.88))
    x0, x1 = int(round(cw * 0.16)), int(round(cw * 0.84))
    raw_roi = cell_gray[y0:y1, x0:x1]
    if raw_roi.size == 0:
        return None, None

    ring = np.concatenate([
        raw_roi[:4, :].ravel(),
        raw_roi[-4:, :].ravel(),
        raw_roi[:, :4].ravel(),
        raw_roi[:, -4:].ravel(),
    ])
    bg_med = float(np.median(ring))
    bright_contrast = float(np.percentile(raw_roi, 98.5) - bg_med)
    dark_contrast = float(bg_med - np.percentile(raw_roi, 1.5))

    # Handle Dark Mode cells (bright white/colored digits or notes on dark/tinted backgrounds without dark outlines)
    is_dark_mode = (
        bg_med < 165.0
        and bright_contrast > 28.0
        and dark_contrast < 25.0
        and bright_contrast > dark_contrast * 1.5
    )
    if is_dark_mode:
        cell_gray = 255 - cell_gray
        raw_roi = cell_gray[y0:y1, x0:x1]
        bg_med = 255.0 - bg_med

    # Estimate smooth paper/background illumination via morphological closing (erases dark strokes without blurring background)
    ksize = max(21, (min(ch, cw) // 2) | 1)
    kernel_bg = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ksize, ksize))
    bg = cv2.morphologyEx(cell_gray, cv2.MORPH_CLOSE, kernel_bg)
    norm = cv2.divide(cell_gray, np.maximum(bg, 1), scale=255)
    roi = norm[y0:y1, x0:x1]
    if roi.size == 0:
        return None, None

    # Handle stylized white-filled dark-outlined digits on shaded cell backgrounds (e.g. colored/gray app themes)
    if not is_dark_mode and bg_med < 232.0 and int(np.sum(raw_roi >= 240)) >= 85:
        bright_raw = (raw_roi >= max(240.0, bg_med + 13.0)).astype(np.uint8) * 255
        bright = cv2.morphologyEx(bright_raw, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
        bright = cv2.morphologyEx(bright, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        outline_dark = (raw_roi <= min(110.0, bg_med - 45.0)).astype(np.uint8) * 255
        b_cnts, _ = cv2.findContours(bright, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        best_c = None
        best_a = 0.0
        for k in b_cnts:
            bx, by, bw, bh = cv2.boundingRect(k)
            a = float(cv2.contourArea(k))
            if bh >= max(16, int(round(ch * 0.34))) and bw >= max(4, int(round(cw * 0.05))) and a >= 55.0 and a > best_a:
                pad_mask = np.zeros_like(bright)
                cv2.drawContours(pad_mask, [k], -1, 255, thickness=7)
                if int(np.sum((pad_mask > 0) & (outline_dark > 0))) >= 25:
                    best_a = a
                    best_c = (k, bx, by, bw, bh)
        if best_c is not None:
            p1 = float(np.percentile(raw_roi, 1))
            if bg_med < 120.0 or p1 > 10.0:
                return None, None
            k, bx, by, bw, bh = best_c
            strong_dark = (raw_roi <= 35).astype(np.uint8) * 255
            pad_mask = np.zeros_like(bright)
            cv2.drawContours(pad_mask, [k], -1, 255, thickness=7)
            if int(np.sum((pad_mask > 0) & (strong_dark > 0))) < 35:
                return None, None
            cmask = np.zeros_like(bright)
            cv2.drawContours(cmask, [k], -1, 255, thickness=cv2.FILLED)
            crop_stylized = (cmask[by : by + bh, bx : bx + bw] & bright[by : by + bh, bx : bx + bw]).copy()
            return crop_stylized, {
                "csep": 180.0,
                "fg_med": 30.0,
                "largest_cc_frac": 1.0,
                "wh": bw / float(max(1, bh)),
            }
        if bg_med < 110.0:
            return None, None

    raw_span = float(np.percentile(raw_roi, 96) - np.percentile(raw_roi, 4))
    norm_span = float(np.percentile(roi, 96) - np.percentile(roi, 4))
    if raw_span < 16.0 or (
        not is_dark_mode
        and bg_med < 110.0
        and (
            bg_med < 34.0
            or dark_contrast < 24.0
            or (
                bg_med < 65.0
                and (
                    dark_contrast < 0.55 * bg_med
                    or bright_contrast > 18.0
                    or norm_span < 100.0
                )
            )
        )
    ):
        return None, None
    if norm_span < 35.0 and raw_span < 32.0:
        return None, None

    # Gentle 3x3 blur suppresses paper grain while keeping blurry digit strokes whole under Otsu
    blur_roi = cv2.GaussianBlur(roi, (3, 3), 0)
    rh, rw = blur_roi.shape
    otsu_thr, th = cv2.threshold(blur_roi, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    # Only fall back to inner-core Otsu when thick black cell border lines drag global Otsu abnormally low (< 168)
    if otsu_thr < 168.0 and rh > 24 and rw > 24:
        cy0, cy1 = max(1, int(round(rh * 0.11))), min(rh - 1, int(round(rh * 0.89)))
        cx0, cx1 = max(1, int(round(rw * 0.11))), min(rw - 1, int(round(rw * 0.89)))
        core_blur = blur_roi[cy0:cy1, cx0:cx1]
        core_span = float(np.percentile(core_blur, 96) - np.percentile(core_blur, 4)) if core_blur.size > 0 else 0.0
        if core_span >= 28.0:
            core_otsu, core_th = cv2.threshold(core_blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
            core_fg = core_th > 0
            core_bg = ~core_fg
            core_sep = (
                float(np.mean(core_blur[core_bg]) - np.mean(core_blur[core_fg]))
                if (np.any(core_fg) and np.any(core_bg))
                else 0.0
            )
            if core_otsu > otsu_thr + 18.0 and core_sep >= 26.0:
                otsu_thr = core_otsu
                _, th = cv2.threshold(blur_roi, otsu_thr, 255, cv2.THRESH_BINARY_INV)
    if norm_span < 32.0 or (otsu_thr > 235 and float(np.percentile(roi, 5)) > 205):
        return None, None
    # Reject empty cells whose blurred Otsu foreground/background separation is too weak
    # (unimodal halftone/newsprint paper grain splits near its mean and creates phantom blobs).
    fg_mask = th > 0
    bg_mask = ~fg_mask
    if not np.any(fg_mask) or not np.any(bg_mask):
        return None, None
    if float(np.mean(blur_roi[bg_mask]) - np.mean(blur_roi[fg_mask])) < 26.0:
        return None, None

    # Clear contiguous residual grid border rows/cols walking inward from outer edges of roi (up to 8px)
    max_edge = min(8, rh // 4, rw // 4)
    for r_idx in range(max_edge):
        if float(np.mean(th[r_idx, :] > 0)) > 0.52:
            th[r_idx, :] = 0
        else:
            break
    for r_idx in range(max_edge):
        if float(np.mean(th[rh - 1 - r_idx, :] > 0)) > 0.52:
            th[rh - 1 - r_idx, :] = 0
        else:
            break
    for c_idx in range(max_edge):
        if float(np.mean(th[:, c_idx] > 0)) > 0.52:
            th[:, c_idx] = 0
        else:
            break
    for c_idx in range(max_edge):
        if float(np.mean(th[:, rw - 1 - c_idx] > 0)) > 0.52:
            th[:, rw - 1 - c_idx] = 0
        else:
            break

    # Strip thin isolated full-width/height ruled/graph-paper lines (1-3px thick) crossing the cell
    row_proj = np.mean(th > 0, axis=1)
    r_run = 0
    for r_idx in range(rh):
        if row_proj[r_idx] >= 0.78:
            r_run += 1
        else:
            if 1 <= r_run <= 3:
                above = row_proj[r_idx - r_run - 1] if r_idx - r_run - 1 >= 0 else 0.0
                below = row_proj[r_idx]
                if above < 0.40 and below < 0.40:
                    th[r_idx - r_run : r_idx, :] = 0
            r_run = 0
    col_proj = np.mean(th > 0, axis=0)
    c_run = 0
    for c_idx in range(rw):
        if col_proj[c_idx] >= 0.82:
            c_run += 1
        else:
            if 1 <= c_run <= 2:
                left_d = col_proj[c_idx - c_run - 1] if c_idx - c_run - 1 >= 0 else 0.0
                right_d = col_proj[c_idx]
                if left_d < 0.25 and right_d < 0.25:
                    th[:, c_idx - c_run : c_idx] = 0
            c_run = 0

    cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return None, None

    # Zero out curved/offset grid borders and thick edge bevel/frame bars before merging/filtering
    max_vbar_w = max(22, int(round(rw * 0.34)))
    for k in cnts:
        bx, by, bw, bh = cv2.boundingRect(k)
        fg_b = int(np.sum(th[by : by + bh, bx : bx + bw] > 0))
        is_horiz_grid_bar = bw >= rw * 0.82 and bh <= 14
        is_vert_bevel_bar = (
            bh >= rh * 0.82
            and bw <= max_vbar_w
            and (bx < rw * 0.25 or bx + bw > rw * 0.75)
            and fg_b >= 0.65 * bw * bh
        )
        # In Killer Sudoku cage-head cells, ignore the corner cage-sum clue poking into top-left of roi
        # so it cannot merge with a handwritten digit or falsely trigger multi-note rejection.
        is_cage_sum_corner = (
            has_cage_sum
            and (bx + bw) <= max(24, int(round(cw * 0.46)) - x0)
            and (by + bh) <= max(18, int(round(ch * 0.36)) - y0)
        )
        if is_horiz_grid_bar or is_vert_bevel_bar or is_cage_sum_corner:
            th[by : by + bh, bx : bx + bw] = 0

    cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return None, None

    compact_min_h = max(14, int(round(ch * 0.30)))
    min_h = max(14, int(round(ch * 0.35)))
    max_h = max(min_h + 4, int(round(ch * 0.78)))
    min_w = max(4, int(round(cw * 0.05)))
    max_w = max(min_w + 4, int(round(cw * 0.68)))
    min_box_area = max(40, int(round(ch * cw * 0.022)))
    min_fg_pixels = max(24, int(round(ch * cw * 0.0095)))

    raw_comps = []
    for k in cnts:
        x, y, w, h = cv2.boundingRect(k)
        fg = int(np.sum(th[y : y + h, x : x + w] > 0))
        if h >= 8 and w >= 3 and fg >= 14:
            raw_comps.append((x, y, w, h))
    if not raw_comps:
        return None, None

    # Merge touching or narrowly gapped stroke fragments belonging to a single handwritten digit (e.g. split '4' or '8')
    parent = list(range(len(raw_comps)))

    def _find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    edge_note_h = int(round(ch * 0.25))
    changed = True
    while changed:
        changed = False
        groups: Dict[int, List[int]] = {}
        for i in range(len(raw_comps)):
            groups.setdefault(_find(i), []).append(i)
        gkeys = list(groups.keys())
        gboxes: Dict[int, Tuple[int, int, int, int]] = {}
        for gk, idxs in groups.items():
            xs = [raw_comps[i][0] for i in idxs]
            ys = [raw_comps[i][1] for i in idxs]
            x2s = [raw_comps[i][0] + raw_comps[i][2] for i in idxs]
            y2s = [raw_comps[i][1] + raw_comps[i][3] for i in idxs]
            gboxes[gk] = (min(xs), min(ys), max(x2s) - min(xs), max(y2s) - min(ys))

        for a_i in range(len(gkeys)):
            for b_i in range(a_i + 1, len(gkeys)):
                ga, gb = gkeys[a_i], gkeys[b_i]
                ax, ay, aw, ah = gboxes[ga]
                bx, by, bw, bh = gboxes[gb]
                mx = min(ax, bx)
                my = min(ay, by)
                mw = max(ax + aw, bx + bw) - mx
                mh = max(ay + ah, by + bh) - my
                if mw > max_w or mh > max_h:
                    continue
                gap_x = max(0, max(ax, bx) - min(ax + aw, bx + bw))
                gap_y = max(0, max(ay, by) - min(ay + ah, by + bh))
                ov_x = min(ax + aw, bx + bw) - max(ax, bx)
                ov_y = min(ay + ah, by + bh) - max(ay, by)
                should_merge = (
                    (ov_x > 0 and ov_y > 0 and (mw <= mh * 1.05 or min(aw, bw) < 12))
                    or (ov_x >= 8 and gap_y <= 5)
                    or (ov_y >= 10 and gap_x <= 6 and (mw <= mh * 0.95 or min(aw, bw) < 12))
                )
                if should_merge and gap_x >= 1 and mh < ch * 0.44 and mw >= mh * 0.72 and min(aw, bw) >= 9:
                    should_merge = False
                if should_merge and max(ah, bh) < edge_note_h and (my + mh * 0.5 < rh * 0.30 or my + mh * 0.5 > rh * 0.72):
                    should_merge = False
                if should_merge:
                    parent[gb] = ga
                    changed = True
                    break
            if changed:
                break

    final_groups: Dict[int, List[int]] = {}
    for i in range(len(raw_comps)):
        final_groups.setdefault(_find(i), []).append(i)
    merged_comps = []
    for idxs in final_groups.values():
        xs = [raw_comps[i][0] for i in idxs]
        ys = [raw_comps[i][1] for i in idxs]
        x2s = [raw_comps[i][0] + raw_comps[i][2] for i in idxs]
        y2s = [raw_comps[i][1] + raw_comps[i][3] for i in idxs]
        x, y = min(xs), min(ys)
        w, h = max(x2s) - x, max(y2s) - y
        fg_pixels = int(np.sum(th[y : y + h, x : x + w] > 0))
        # Skip empty graph-paper '+' crosshairs spanning nearly the entire roi with very sparse fill
        if w >= rw * 0.88 and h >= rh * 0.88 and fg_pixels < 0.16 * w * h:
            continue
        merged_comps.append((x, y, w, h, fg_pixels))

    note_min_h = max(8, int(round(ch * 0.08)))
    note_mid_h = max(9, int(round(ch * 0.16)))
    note_min_w = max(3, int(round(cw * 0.04)))
    note_min_fg_pixels = max(12, int(round(ch * cw * 0.0025)))

    note_like_components = []
    for idx, (x, y, w, h, fg_pixels) in enumerate(merged_comps):
        if note_min_h <= h <= max_h and note_min_w <= w <= max_w and fg_pixels >= note_min_fg_pixels:
            note_like_components.append((h, fg_pixels, idx))

    best_box = None
    best_idx = -1
    best_fg = 0
    best_score = -1e9
    cx_target, cy_target = rw * 0.5, rh * 0.5
    solo_min_fg = max(150, int(round(ch * cw * 0.018)))
    solo_min_w = max(10, int(round(cw * 0.14)))
    solo_max_w = max(24, int(round(cw * 0.27)))

    for idx, (x, y, w, h, fg_pixels) in enumerate(merged_comps):
        if not (compact_min_h <= h <= max_h and min_w <= w <= max_w):
            continue
        if w * h < min_box_area or fg_pixels < min_fg_pixels:
            continue
        # Reject margin-pinned note stacks that do not straddle the cell center
        if x > rw * 0.60 or (x + w) < rw * 0.30:
            continue
        if y > rh * 0.46 or (y + h) < rh * 0.55:
            continue

        cx = x + w * 0.5
        cy = y + h * 0.5
        dist_norm = np.hypot((cx - cx_target) / max(1.0, rw), (cy - cy_target) / max(1.0, rh))

        if h < min_h:
            # Allow compact printed digits (e.g. 30-34px) only when dead-center and solo in the cell
            if not (dist_norm <= 0.16 and len(note_like_components) <= 1 and fg_pixels >= solo_min_fg and solo_min_w <= w <= solo_max_w):
                continue
        else:
            max_dist = 0.34 if h < ch * 0.40 else 0.44
            if dist_norm > max_dist:
                continue

        # Reject touching 2-digit medium pencil/pen note pairs (e.g. '48', '69', '189' at h=34-43px, w>=0.72*h)
        sub_crop = th[y : y + h, x : x + w]
        if h < ch * 0.44 and w >= h * 0.72 and w >= 20:
            col_sum = np.sum(sub_crop > 0, axis=0)
            v0, v1 = int(w * 0.28), int(w * 0.72)
            if v1 > v0:
                vx = v0 + int(np.argmin(col_sum[v0:v1]))
                if int(col_sum[vx]) <= max(2, int(round(h * 0.08))):
                    left_sub = sub_crop[:, :vx]
                    right_sub = sub_crop[:, vx + 1 :]
                    l_ys = np.where(left_sub > 0)[0]
                    r_ys = np.where(right_sub > 0)[0]
                    if len(l_ys) > 0 and len(r_ys) > 0:
                        lh = int(l_ys.max() - l_ys.min() + 1)
                        rh_sub = int(r_ys.max() - r_ys.min() + 1)
                        l_fg = int(np.sum(left_sub > 0))
                        r_fg = int(np.sum(right_sub > 0))
                        if lh >= 0.55 * h and rh_sub >= 0.55 * h and min(l_fg, r_fg) >= 0.22 * fg_pixels:
                            continue

        # Reject hollow L-shaped bevel shadow frames (high outer frame fill, empty interior center)
        if w >= max(24, int(round(cw * 0.28))) and h >= max(24, int(round(ch * 0.28))):
            iy0, iy1 = max(1, h // 4), max(2, (3 * h) // 4)
            ix0, ix1 = max(1, w // 4), max(2, (3 * w) // 4)
            if float(np.mean(sub_crop[iy0:iy1, ix0:ix1] > 0)) < 0.03:
                continue

        score = (h / float(ch)) - 0.8 * dist_norm
        if score > best_score:
            best_score = score
            best_box = (x, y, w, h)
            best_idx = idx
            best_fg = fg_pixels

    if best_box is None:
        return None, None

    x, y, w, h = best_box
    # If another distinct unmerged digit-sized note remains in the cell after stroke merging, treat cell as multi-note
    unmerged_min_h = max(14, int(round(ch * 0.15)))
    unmerged_min_fg = max(95, int(round(best_fg * 0.28)))
    for idx, (_, _, _, nh, nfg) in enumerate(merged_comps):
        if idx != best_idx and nh >= unmerged_min_h and nfg >= unmerged_min_fg:
            return None, None

    if h < ch * 0.42:
        mid_notes = [nh for nh, _, _ in note_like_components if nh >= note_mid_h]
        other_heights = [nh for nh, _, idx in note_like_components if idx != best_idx and nh >= note_mid_h]
        max_other_h = max(other_heights, default=0)
        if len(mid_notes) >= 3 or max_other_h >= 0.72 * h:
            return None, None

    if w * h < ch * cw * 0.115 and h < ch * 0.48:
        significant_others = [nfg for _, nfg, idx in note_like_components if idx != best_idx and nfg >= 25]
        if len(significant_others) >= 2:
            return None, None

    crop = th[y : y + h, x : x + w].copy()
    cmask = crop > 0
    csep = float(np.mean(blur_roi[bg_mask]) - np.mean(blur_roi[y : y + h, x : x + w][cmask]))
    fg_med = float(np.median(roi[y : y + h, x : x + w][cmask]))
    n_cc, _, cc_stats, _ = cv2.connectedComponentsWithStats(crop)
    largest_cc = max((int(cc_stats[i, cv2.CC_STAT_AREA]) for i in range(1, n_cc)), default=0)
    largest_cc_frac = largest_cc / float(max(1, int(np.sum(cmask))))
    wh = w / float(max(1, h))
    return crop, {
        "csep": csep,
        "fg_med": fg_med,
        "largest_cc_frac": largest_cc_frac,
        "wh": wh,
    }


def extract_cell_digit_crop(cell_gray: np.ndarray, has_cage_sum: bool = False) -> Optional[np.ndarray]:
    """
    Segment a single Sudoku given digit from a warped cell grayscale image.
    Handles both digital screenshots and blurry / unevenly lit newspaper photos.
    Returns a binary uint8 crop (0/255) or None if the cell appears empty.
    """
    return extract_cell_digit_crop_with_meta(cell_gray, has_cage_sum=has_cage_sum)[0]


def extract_digit_features(crop_bin: np.ndarray) -> np.ndarray:
    """
    Extract a rich 1D float32 feature vector from a single binary digit crop:
      - HOG descriptor on 20x28 normalized digit (864 dims)
      - 10x14 downsampled intensity grid (140 dims)
      - Horizontal/vertical projections + structural geometry (40 dims)
    Total: 1044 dims.
    """
    sub = crop_to_active_digit(crop_bin)
    if sub is None:
        return np.zeros(1044, dtype=np.float32)

    h, w = sub.shape
    patch_u8 = cv2.resize(sub, (20, 28), interpolation=cv2.INTER_AREA)
    patch = patch_u8.astype(np.float32) / 255.0

    hog_vec = _compute_hog_20x28(patch)

    down_10x14 = cv2.resize(patch, (10, 14), interpolation=cv2.INTER_AREA).reshape(-1).astype(np.float32)

    # Row profile reduced to 14 bins + col profile reduced to 10 bins
    row_prof = np.mean(patch, axis=1).reshape(14, 2).mean(axis=1).astype(np.float32)
    col_prof = np.mean(patch, axis=0).reshape(10, 2).mean(axis=1).astype(np.float32)

    # 3x3 spatial zone densities (9 dims)
    zones: List[float] = []
    r_splits = [0, 9, 19, 28]
    c_splits = [0, 7, 13, 20]
    for ri in range(3):
        for ci in range(3):
            zones.append(float(np.mean(patch[r_splits[ri] : r_splits[ri + 1], c_splits[ci] : c_splits[ci + 1]])))

    # Structural features helpful for blurred 1/3/5/6/7/8/9 disambiguation (7 dims)
    aspect = float(min(2.5, w / float(h)))
    fill_ratio = float(np.mean(patch))
    center_spine = float(np.mean(patch[:, 6:14]))
    min_left_row = min(float(np.mean(patch[rr, :6])) for rr in range(13, 21))
    upper_right = float(np.mean(patch[6:12, 14:]))
    lower_left = float(np.mean(patch[16:22, :5]))
    mid_left = float(np.mean(patch[9:19, :4]))
    struct_vec = np.array(
        [aspect, fill_ratio, center_spine, min_left_row, upper_right, lower_left, mid_left],
        dtype=np.float32,
    )

    feat = np.concatenate([hog_vec, down_10x14, row_prof, col_prof, np.array(zones, dtype=np.float32), struct_vec])
    return feat.astype(np.float32)


class TrainedDigitClassifier:
    """Pure-NumPy inference wrapper for trained 3-layer MLP weights (.npz)."""

    def __init__(self, model_path: str = DEFAULT_MODEL_PATH) -> None:
        self.model_path = model_path
        self.loaded = False
        self._mtime: Optional[float] = None
        self.weights: Dict[str, np.ndarray] = {}
        self.reload_if_needed()

    def reload_if_needed(self) -> bool:
        if not os.path.exists(self.model_path):
            self.loaded = False
            self.weights = {}
            self._mtime = None
            return False
        mtime = os.path.getmtime(self.model_path)
        if self.loaded and self._mtime == mtime:
            return True
        try:
            with np.load(self.model_path) as data:
                required = ("W1", "b1", "W2", "b2", "W3", "b3", "feat_mean", "feat_std")
                if not all(k in data for k in required):
                    self.loaded = False
                    return False
                self.weights = {k: data[k].astype(np.float32) for k in required}
            self.loaded = True
            self._mtime = mtime
            return True
        except Exception:
            self.loaded = False
            return False

    def predict_proba_from_features(self, feat: np.ndarray, allow_zero: bool = True) -> np.ndarray:
        """Forward pass on a (D,) or (B, D) feature vector; returns softmax probabilities of shape (..., 10)."""
        x = feat.astype(np.float32)
        single = x.ndim == 1
        if single:
            x = x[None, :]

        w = self.weights
        x_norm = (x - w["feat_mean"]) / np.maximum(w["feat_std"], 1e-5)
        h1 = np.maximum(0.0, x_norm @ w["W1"] + w["b1"])
        h2 = np.maximum(0.0, h1 @ w["W2"] + w["b2"])
        logits = h2 @ w["W3"] + w["b3"]

        if not allow_zero:
            logits = logits.copy()
            logits[:, 0] = -1e9

        logits = logits - np.max(logits, axis=1, keepdims=True)
        exp_l = np.exp(logits)
        probs = exp_l / np.sum(exp_l, axis=1, keepdims=True)
        return probs[0] if single else probs

    def predict_proba(self, crop_bin: np.ndarray, allow_zero: bool = True) -> Optional[Dict[int, float]]:
        if not self.reload_if_needed():
            return None
        feat = extract_digit_features(crop_bin)
        probs = self.predict_proba_from_features(feat, allow_zero=allow_zero)
        digits = range(10) if allow_zero else range(1, 10)
        return {d: float(probs[d]) for d in digits}

    def classify(self, crop_bin: np.ndarray, allow_zero: bool = True) -> Optional[Tuple[int, float, int, float]]:
        proba_map = self.predict_proba(crop_bin, allow_zero=allow_zero)
        if proba_map is None:
            return None
        ranked = sorted(proba_map.items(), key=lambda kv: kv[1], reverse=True)
        best_d, best_p = ranked[0]
        ru_d, ru_p = ranked[1] if len(ranked) > 1 else (best_d, 0.0)
        return best_d, float(best_p), ru_d, float(ru_p)


def build_digit_template_bank() -> Dict[int, List[np.ndarray]]:
    """Build normalized 20x28 binary digit templates (0-9) using Windows or Linux system fonts."""
    from PIL import Image, ImageDraw, ImageFont

    windows_fonts = [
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
    linux_font_paths = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        "/usr/share/fonts/truetype/crosextra/Carlito-Regular.ttf",
        "/usr/share/fonts/truetype/crosextra/Carlito-Bold.ttf",
        "/usr/share/fonts/truetype/freefont/FreeSans.ttf",
        "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
        "/usr/share/fonts/truetype/ubuntu/Ubuntu-R.ttf",
        "/usr/share/fonts/truetype/ubuntu/Ubuntu-B.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
    ]

    candidate_paths: List[str] = []
    win_fonts_dir = os.path.join(os.environ.get("WINDIR", "C:/Windows"), "Fonts")
    for fn in windows_fonts:
        candidate_paths.append(os.path.join(win_fonts_dir, fn))
    candidate_paths.extend(linux_font_paths)

    templates: Dict[int, List[np.ndarray]] = {d: [] for d in range(10)}
    seen = set()
    for fp in candidate_paths:
        if fp in seen or not os.path.exists(fp):
            continue
        seen.add(fp)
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
                        templates[d].append(norm.astype(np.float32) / 255.0)
    return templates


_CACHED_TEMPLATE_BANK: Optional[Dict[int, List[np.ndarray]]] = None
_CACHED_TEMPLATE_MATRICES: Optional[Dict[int, np.ndarray]] = None


def get_digit_template_bank() -> Dict[int, List[np.ndarray]]:
    """Return process-wide cached binary digit templates `(28, 20)` shared across OCR engines."""
    global _CACHED_TEMPLATE_BANK
    if _CACHED_TEMPLATE_BANK is None:
        _CACHED_TEMPLATE_BANK = build_digit_template_bank()
    return _CACHED_TEMPLATE_BANK


def get_digit_template_matrices() -> Dict[int, np.ndarray]:
    """Return L2-normalized `(K, 560)` float32 template matrices per digit for vectorized cosine scoring."""
    global _CACHED_TEMPLATE_MATRICES
    if _CACHED_TEMPLATE_MATRICES is None:
        bank = get_digit_template_bank()
        mats: Dict[int, np.ndarray] = {}
        for d, lst in bank.items():
            if not lst:
                mats[d] = np.zeros((0, 560), dtype=np.float32)
            else:
                mat = np.stack([t.reshape(-1) for t in lst], axis=0).astype(np.float32)
                norms = np.sqrt(np.sum(mat * mat, axis=1, keepdims=True)) + 1e-6
                mats[d] = (mat / norms).astype(np.float32)
        _CACHED_TEMPLATE_MATRICES = mats
    return _CACHED_TEMPLATE_MATRICES
