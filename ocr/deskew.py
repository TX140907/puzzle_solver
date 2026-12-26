"""
Automatic perspective straightening and printed lattice refitting for Nonogram photos.

Estimates a homography from dominant horizontal and vertical line families detected
with LSD so downstream region detection and clue slicing operate on an axis-aligned
grid. Also refits a printed grid axis on straightened paper puzzles when clue
divider extensions cause the detected cell count to deviate from a multiple of 5.
"""

from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np


def _fit_line_family(
    segs: np.ndarray, rng: np.random.Generator
) -> Optional[Tuple[float, float, float]]:
    """
    Robustly fit `slope = a + b * position` over an `N x 3` array `(position, slope, length)`.

    Returns `(a, b, support)` where `support` is the fraction of total segment length
    agreeing with the fitted model, or `None` if fewer than 6 segments support it.
    """
    if len(segs) < 6:
        return None
    positions, slopes, lengths = segs.T
    best = (-1.0, 0.0, 0.0)
    prob = lengths / lengths.sum()
    for _ in range(300):
        i, j = rng.choice(len(segs), 2, p=prob)
        if abs(positions[i] - positions[j]) < 0.15:
            cand_a, cand_b = (slopes[i] + slopes[j]) / 2, 0.0
        else:
            cand_b = (slopes[i] - slopes[j]) / (positions[i] - positions[j])
            cand_a = slopes[i] - cand_b * positions[i]
        if abs(cand_b) > 0.35 or abs(cand_a) > 0.3:
            continue
        score = (lengths * (np.abs(slopes - cand_a - cand_b * positions) < 0.004)).sum()
        if score > best[0]:
            best = (score, cand_a, cand_b)
    _, a, b = best
    keep = np.abs(slopes - a - b * positions) < 0.006
    if keep.sum() < 6:
        return None
    design = np.c_[np.ones(keep.sum()), positions[keep]]
    weights = np.sqrt(lengths[keep])
    a, b = np.linalg.lstsq(design * weights[:, None], slopes[keep] * weights, rcond=None)[0]
    return float(a), float(b), float(lengths[keep].sum() / lengths.sum())


def estimate_straightening_homography(bgr: np.ndarray) -> Optional[np.ndarray]:
    """
    Estimate a `3x3` homography aligning the two dominant line families with the image axes.

    Returns `None` if the image is already straight (drift below ~2.5 px in working scale)
    or if either line family lacks sufficient support.
    """
    h, w = bgr.shape[:2]
    scale = min(1.6, 1100 / max(h, w))
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    interp = cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR
    gray = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=interp)
    scaled_h, scaled_w = gray.shape
    gray = cv2.createCLAHE(3, (8, 8)).apply(cv2.GaussianBlur(gray, (0, 0), 0.8))

    lines = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD).detect(gray)[0]
    if lines is None:
        return None
    lines = lines.reshape(-1, 4)
    deltas = lines[:, 2:] - lines[:, :2]
    lengths = np.hypot(deltas[:, 0], deltas[:, 1])
    keep = lengths > 0.045 * max(scaled_h, scaled_w)
    lines, deltas, lengths = lines[keep], deltas[keep], lengths[keep]
    centers = (lines[:, :2] + lines[:, 2:]) / 2

    rng = np.random.default_rng(0)
    horiz = np.abs(deltas[:, 1]) < 0.3 * np.abs(deltas[:, 0])
    vert = np.abs(deltas[:, 0]) < 0.3 * np.abs(deltas[:, 1])
    max_dim = max(scaled_h, scaled_w)
    size = (scaled_w, scaled_h)

    def _family(mask: np.ndarray, along: int, across: int) -> np.ndarray:
        slope = deltas[mask, across] / deltas[mask, along]
        pos = (
            centers[mask, across]
            - size[across] / 2
            - slope * (centers[mask, along] - size[along] / 2)
        )
        return np.c_[pos / max_dim, slope, lengths[mask]]

    # Keep this order: both calls draw sequentially from the same RNG
    fit_h = _fit_line_family(_family(horiz, 0, 1), rng)
    fit_v = _fit_line_family(_family(vert, 1, 0), rng)
    if (
        fit_h is None
        or fit_v is None
        or min(fit_h[2], fit_v[2]) < 0.33
        or fit_h[2] + fit_v[2] < 0.9
    ):
        return None

    drift = max(abs(fit_h[0]) + abs(fit_h[1]) / 2, abs(fit_v[0]) + abs(fit_v[1]) / 2) * max_dim
    if drift < 2.5:  # < ~2.5 px drift
        return None

    cx, cy = scaled_w / 2, scaled_h / 2

    def _corner(py: float, px: float) -> Tuple[float, float]:
        sy = fit_h[0] + fit_h[1] * py / max_dim
        sx = fit_v[0] + fit_v[1] * px / max_dim
        u = (px + sx * py) / (1 - sx * sy)
        v = py + sy * u
        return cx + u, cy + v

    src = (
        np.float32([_corner(-cy, -cx), _corner(-cy, cx), _corner(cy, cx), _corner(cy, -cx)])
        / scale
    )
    dst = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    return cv2.getPerspectiveTransform(src, dst)


def straighten_board_image(bgr: np.ndarray) -> Tuple[np.ndarray, bool]:
    """Warp `bgr` to straighten tilted grid lines; returns `(image, was_warped)`."""
    homography = estimate_straightening_homography(bgr)
    if homography is None:
        return bgr, False
    h, w = bgr.shape[:2]
    corners = np.float32([[[0, 0], [w, 0], [w, h], [0, h]]])
    projected = cv2.perspectiveTransform(corners, homography)[0]
    lo, hi = projected.min(0), projected.max(0)
    if (hi - lo).max() > 2.2 * max(h, w):
        return bgr, False
    lo = np.maximum(lo, [-0.12 * w, -0.12 * h])
    hi = np.minimum(hi, [1.12 * w, 1.12 * h])
    shift = np.array([[1, 0, -lo[0]], [0, 1, -lo[1]], [0, 0, 1.0]])
    out_size = tuple(int(v) for v in np.ceil(hi - lo))
    warped = cv2.warpPerspective(
        bgr,
        shift @ homography,
        out_size,
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_REPLICATE,
    )
    return warped, True


def _refit_axis(
    gray: np.ndarray, lines: List[int], ortho: List[int]
) -> Optional[Tuple[np.ndarray, np.ndarray, float, float]]:
    """
    Search for the strongest evenly spaced run of printed dark lines along the row axis.

    `gray` must be float32 oriented so the target lines run horizontally. Returns
    `(positions, support_per_line, support_before, support_after)` or `None`.
    """
    n = len(lines) - 1
    cell = (lines[-1] - lines[0]) / n
    lo, hi = ortho[0], ortho[-1]
    k = max(3, int(round(cell * 0.18)))
    span = max(5, int(round(cell * 0.9))) | 1

    blurred = cv2.blur(gray[:, max(0, lo) : hi], (span, 1))
    up = np.zeros_like(blurred)
    up[k:] = blurred[:-k]
    up[:k] = blurred[0]
    dn = np.empty_like(blurred)
    dn[:-k] = blurred[k:]
    dn[-k:] = blurred[-1]
    ridge = np.maximum(np.minimum(up, dn) - blurred, 0)

    tol = max(1, int(round(cell * 0.06)))
    ridge = cv2.dilate(ridge, np.ones((2 * tol + 1, 1), np.uint8))[
        :, span // 2 :: max(1, span // 3)
    ]
    sup = (ridge > 5).mean(1)
    height = len(sup)
    best = None
    start = max(0, int(lines[0] - 2.2 * cell))
    stop = min(height - 1, int(lines[-1] + 2.2 * cell))
    pitch_step = 0.004 * cell if cell > 25 else 0.1

    for pitch in np.arange(0.9 * cell, 1.1 * cell, pitch_step):
        for off in np.arange(0, pitch, 1.0):
            pos = np.arange(start + off, stop + 0.5, pitch)
            v = sup[np.round(pos).astype(int).clip(0, height - 1)]
            on = np.where(v > 0.55)[0]
            if len(on) < 4:
                continue
            i = j = on[0]
            run = (0, 0)
            for t in on[1:]:  # longest run, isolated weak lines allowed
                if t - j <= 2:
                    j = t
                else:
                    if j - i > run[1] - run[0]:
                        run = (i, j)
                    i = j = t
            if j - i > run[1] - run[0]:
                run = (i, j)
            i, j = run
            score = (v[i : j + 1] - 0.5).sum()
            if best is None or score > best[0]:
                before = v[i - 1] if i else 0.0
                after = v[j + 1] if j + 1 < len(v) else 0.0
                best = (score, pos[i : j + 1], v[i : j + 1], before, after)

    return None if best is None else best[1:]


def refit_printed_lattice(reg: Dict[str, Any]) -> None:
    """
    Correct a detected grid axis in place when clue divider extensions were swallowed.

    Intended only for straightened paper photos: updates an axis only when its cell
    count is not a multiple of 5 and the printed dark lines clearly form one.
    """
    if reg.get("subcell_mode"):
        return
    y, x = reg["y_lines"], reg["x_lines"]
    if len(y) < 6 or len(x) < 6 or ((len(y) - 1) % 5 == 0 and (len(x) - 1) % 5 == 0):
        return
    gray = cv2.GaussianBlur(reg["work_gray"], (0, 0), 0.7).astype(np.float32)
    axes = (
        ("y_lines", "y_clue_top", gray, y, x),
        ("x_lines", "x_clue_left", gray.T.copy(), x, y),
    )
    for key, clue_key, img, lines, ortho in axes:
        if (len(lines) - 1) % 5 == 0:
            continue
        fit = _refit_axis(img, lines, ortho)
        if fit is None:
            continue
        pos, sup, before, after = fit
        if (
            (len(pos) - 1) % 5
            or len(pos) < 6
            or sup.mean() < 0.85
            or sup.min() < 0.55
            or max(before, after) > 0.35
        ):
            continue
        new_lines = [int(round(v)) for v in pos]
        if new_lines[0] <= reg[clue_key] + 4:
            continue
        reg[key] = new_lines
