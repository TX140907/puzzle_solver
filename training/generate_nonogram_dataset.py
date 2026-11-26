"""
Synthetic Nonogram Dataset Generator (up to 45x45, train & test splits).

Generates realistic Nonogram puzzle images + exact ground-truth `.txt` clue files +
exact single-digit uint8 {0, 255} crops for training & evaluating NonogramOCR:
  - Random rectangular or square grid sizes up to 45x45 (`R != C` allowed)
  - Random partial play state: filled cells (black/gray/colored/3D) + random `X` marks
  - Random contrast/opacity per clue line or individual completed clues (greyed-out)
  - Random system TrueType/OpenType fonts (`C:\\Windows\\Fonts`) + bitmap/pixel styles
  - All 5 real layout styles: unframed, open-TL subgrid, closed-TL subgrid, pill badges,
    and dark theme; plus subtle anti-aliasing / JPEG compression / blur degradations.
"""

import argparse
import json
import os
import sys
from functools import lru_cache
from typing import Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
PACKAGE_DIR = os.path.dirname(THIS_DIR)
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from ocr.digit_cnn import prepare_cnn_digit_canvas
from ocr.features import extract_digit_features

DEFAULT_SYNTH_OUT_DIR = os.path.join(PACKAGE_DIR, "cache", "nonogram_synth")

_SKIP_FONT_SUBSTRINGS = (
    "wingding",
    "webding",
    "symbol",
    "marlett",
    "icons",
    "mdl2",
    "emoji",
    "holo",
    "mtex",
    "esri",
    "bookshelf",
)

_UI_FONT_KEYWORDS = (
    "arial",
    "segoe",
    "calibri",
    "dejavu",
    "liberation",
    "carlito",
    "noto",
    "roboto",
    "ubuntu",
    "tahoma",
    "verdana",
    "trebuc",
    "frank",
    "helvetica",
    "sans",
)


def _pick_weighted_font(font_paths: List[str], rng: np.random.Generator) -> Optional[str]:
    """Select UI/sans-serif fonts with 70% probability (matching real Nonogram apps), else any font."""
    if not font_paths:
        return None
    ui_fonts = [p for p in font_paths if any(k in os.path.basename(p).lower() for k in _UI_FONT_KEYWORDS)]
    if ui_fonts and rng.random() < 0.70:
        return str(rng.choice(ui_fonts))
    return str(rng.choice(font_paths))


def _default_font_roots() -> List[str]:
    if os.name == "nt":
        return [r"C:\Windows\Fonts"]
    return [
        "/usr/share/fonts",
        "/usr/local/share/fonts",
        os.path.expanduser("~/.local/share/fonts"),
        "/Library/Fonts",
        "/System/Library/Fonts",
    ]


def discover_digit_fonts(fonts_dir: Optional[str] = None) -> List[str]:
    """Return validated `.ttf`/`.otf` font file paths whose 0..9 glyphs render distinctly (Windows & Linux/Colab)."""
    roots = [fonts_dir] if fonts_dir else _default_font_roots()
    raw_paths: List[str] = []
    for root_dir in roots:
        if not root_dir or not os.path.isdir(root_dir):
            continue
        for cur_root, _, files in os.walk(root_dir):
            for fn in sorted(files):
                low = fn.lower()
                if not low.endswith((".ttf", ".otf")):
                    continue
                if any(bad in low for bad in _SKIP_FONT_SUBSTRINGS):
                    continue
                raw_paths.append(os.path.join(cur_root, fn))

    candidates: List[str] = []
    for path in sorted(set(raw_paths)):
        try:
            font = ImageFont.truetype(path, 22)
            sigs: List[bytes] = []
            valid = True
            for d in "0123456789":
                im = Image.new("L", (28, 32), 0)
                draw = ImageDraw.Draw(im)
                draw.text((4, 2), d, font=font, fill=255)
                arr = np.array(im)
                if int(np.sum(arr > 40)) < 12:
                    valid = False
                    break
                sigs.append(arr.tobytes())
        except Exception:
            continue
        if valid and len(set(sigs)) == 10:
            candidates.append(path)
    return candidates


def compute_clues_from_grid(grid: np.ndarray) -> Tuple[List[List[int]], List[List[int]]]:
    """Compute exact (row_clues, col_clues) from a binary R x C grid."""

    def _runs(line: np.ndarray) -> List[int]:
        out: List[int] = []
        cur = 0
        for v in line:
            if v:
                cur += 1
            elif cur > 0:
                out.append(cur)
                cur = 0
        if cur > 0:
            out.append(cur)
        return out

    R, C = grid.shape
    return [_runs(grid[r, :]) for r in range(R)], [_runs(grid[:, c]) for c in range(C)]


def generate_random_binary_grid(R: int, C: int, rng: np.random.Generator) -> np.ndarray:
    """Create a realistic R x C Nonogram pattern mixing solid blocks and sparse runs."""
    grid = np.zeros((R, C), dtype=np.uint8)
    density = float(rng.uniform(0.32, 0.72))
    mode = int(rng.integers(0, 3))
    if mode in (0, 2):
        # Structured rectangles & stripes -> produces multi-digit clues (10..45)
        n_strokes = int(rng.integers(max(2, (R + C) // 5), max(4, (R + C) // 2)))
        for _ in range(n_strokes):
            r0 = int(rng.integers(0, R))
            c0 = int(rng.integers(0, C))
            rh = int(rng.integers(1, max(2, R // 2)))
            cw = int(rng.integers(1, max(2, C // 2)))
            grid[r0 : min(R, r0 + rh), c0 : min(C, c0 + cw)] = 1
    if mode in (1, 2):
        noise = (rng.random((R, C)) < density).astype(np.uint8)
        grid = np.clip(grid ^ noise if mode == 2 and rng.random() < 0.4 else np.maximum(grid, noise), 0, 1)

    # Ensure every puzzle has non-empty row/col clues overall
    if int(np.sum(grid)) < max(3, min(R, C)):
        n_pts = max(3, min(R, C) // 2)
        grid[rng.integers(0, R, size=n_pts), rng.integers(0, C, size=n_pts)] = 1
    return grid


def _format_gt_txt(R: int, C: int, row_clues: List[List[int]], col_clues: List[List[int]]) -> str:
    lines = [f"{R}x{C}", "row"]
    for rc in row_clues:
        lines.append(" ".join(str(x) for x in rc) if rc else "<blank>")
    lines.append("column")
    for cc in col_clues:
        lines.append(" ".join(str(x) for x in cc) if cc else "<blank>")
    return "\n".join(lines) + "\n"


def _tight_u8_crop(mask: np.ndarray) -> Optional[np.ndarray]:
    ys, xs = np.where(mask > 0)
    if len(xs) == 0:
        return None
    sub = (mask[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1] > 0).astype(np.uint8) * 255
    if sub.shape[0] < 4 or sub.shape[1] < 2:
        return None
    return sub


def _maybe_border_or_strike_u8(crop: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """On ~10% of crops, add a subtle 1px border fragment or strikethrough matching real clipped clues."""
    h, w = crop.shape
    if h < 10 or w < 7 or rng.random() >= 0.10:
        return crop
    out = crop.copy()
    if rng.random() < 0.55:
        row_idx = 0 if rng.random() < 0.5 else h - 1
        x0 = int(rng.integers(0, max(1, w // 2)))
        x1 = int(rng.integers(max(x0 + 2, w // 2), w + 1))
        out[row_idx, x0:x1] = 255
    else:
        y0 = int(round(h * rng.uniform(0.30, 0.70)))
        y1 = int(round(h * rng.uniform(0.30, 0.70)))
        cv2.line(out, (0, y0), (w - 1, y1), 255, 1)
    return out


def _tight_soft_or_bin_crop(
    mask: np.ndarray, rng: np.random.Generator, thr: int = 75, is_paired: bool = False
) -> Optional[np.ndarray]:
    """
    48%: preserve soft anti-aliased grayscale shading `[0..255]` matching Retina screenshots.
    32%: clean binary `{0, 255}` crop matching sharp thresholded glyphs.
    20%: runtime-realistic degraded binary crop (simulating background blend + JPEG/blur + valley-split edge jitter).
    """
    u_mode = rng.random()
    if u_mode < 0.48:
        m_max = int(np.max(mask))
        if m_max <= 16:
            return None
        active_thr = max(16, min(thr // 2, int(round(m_max * 0.18))))
        ys, xs = np.where(mask > active_thr)
        if len(xs) == 0:
            return None
        sub = mask[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
        if sub.shape[0] < 4 or sub.shape[1] < 2:
            return None
        hi = max(float(active_thr + 1), float(np.percentile(sub[sub > active_thr], 98)))
        scaled = np.where(sub > active_thr, sub.astype(np.float32) * (255.0 / hi), 0.0)
        return np.clip(np.round(scaled), 0, 255).astype(np.uint8)
    if u_mode < 0.80:
        eff_thr = thr if int(mask.max()) > thr else max(30, int(mask.max() * 0.45))
        return _tight_u8_crop((mask > eff_thr).astype(np.uint8) * 255)
    # Runtime-realistic binarized crop with threshold/blur/valley-split jitter
    work = mask.copy()
    if work.shape[0] >= 5 and work.shape[1] >= 3 and rng.random() < 0.65:
        pad_w = cv2.copyMakeBorder(work, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=0)
        work = cv2.GaussianBlur(pad_w, (3, 3), float(rng.uniform(0.35, 0.78)))
    noise = rng.integers(-14, 15, size=work.shape, dtype=np.int16)
    work_n = np.clip(work.astype(np.int16) + noise, 0, 255).astype(np.uint8)
    m_max = int(work_n.max())
    if m_max <= 20:
        return None
    eff_thr = int(np.clip(int(round(m_max * float(rng.uniform(0.34, 0.58)))), 28, 155))
    bin_c = _tight_u8_crop((work_n > eff_thr).astype(np.uint8) * 255)
    if bin_c is None:
        return None
    if is_paired and bin_c.shape[1] >= 5 and rng.random() < 0.45:
        # Simulate 1px valley-split edge clipping or neighbor touch on 2-digit clues
        if rng.random() < 0.5:
            bin_c = bin_c[:, 1:] if rng.random() < 0.5 else bin_c[:, :-1]
        else:
            r_mid = bin_c.shape[0] // 2
            side_col = 0 if rng.random() < 0.5 else bin_c.shape[1] - 1
            bin_c[max(0, r_mid - 1) : min(bin_c.shape[0], r_mid + 2), side_col] = 255
    return bin_c if (bin_c.shape[0] >= 4 and bin_c.shape[1] >= 2) else None


@lru_cache(maxsize=8192)
def _render_digit_mask(ch: str, font_path: Optional[str], font_px: int, bold_bias: int) -> Tuple[np.ndarray, int, int]:
    """Render single character into a crisp grayscale alpha mask + width, height."""
    pad = 8
    tmp_w, tmp_h = font_px * 2 + pad * 2, font_px * 2 + pad * 2
    canvas = Image.new("L", (tmp_w, tmp_h), 0)
    draw = ImageDraw.Draw(canvas)
    if font_path:
        try:
            pil_font = ImageFont.truetype(font_path, font_px)
            draw.text((pad, pad), ch, font=pil_font, fill=255)
            arr = np.array(canvas)
        except Exception:
            arr = np.zeros((tmp_h, tmp_w), dtype=np.uint8)
    else:
        scale = max(0.35, font_px / 22.0)
        cv2.putText(canvas_np := np.zeros((tmp_h, tmp_w), dtype=np.uint8), ch, (pad, pad + font_px), cv2.FONT_HERSHEY_SIMPLEX, scale, 255, max(1, font_px // 12), cv2.LINE_AA)
        arr = canvas_np

    if bold_bias > 0:
        arr = cv2.dilate(arr, np.ones((2, 2), np.uint8), iterations=1)
    elif bold_bias < 0 and font_px >= 18 and np.max(arr) > 0:
        er = cv2.erode(arr, np.ones((2, 2), np.uint8), iterations=1)
        if np.max(er) > 80 and int(np.sum(er > 40)) >= int(0.55 * np.sum(arr > 40)):
            arr = er

    ys, xs = np.where(arr > 24)
    if len(xs) == 0:
        return np.zeros((max(6, font_px // 2), max(3, font_px // 3)), dtype=np.uint8), max(3, font_px // 3), max(6, font_px // 2)
    cropped = arr[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    return cropped, cropped.shape[1], cropped.shape[0]


def _render_7seg_digit_mask(ch: str, font_px: int, bold_bias: int) -> Tuple[np.ndarray, int, int]:
    """Render a 7-segment / LCD digit mask `'0'..'9'` (matches TV/handheld game clues)."""
    seg_map = {
        "0": (1, 1, 1, 1, 1, 1, 0),
        "1": (0, 1, 1, 0, 0, 0, 0),
        "2": (1, 1, 0, 1, 1, 0, 1),
        "3": (1, 1, 1, 1, 0, 0, 1),
        "4": (0, 1, 1, 0, 0, 1, 1),
        "5": (1, 0, 1, 1, 0, 1, 1),
        "6": (1, 0, 1, 1, 1, 1, 1),
        "7": (1, 1, 1, 0, 0, 0, 0),
        "8": (1, 1, 1, 1, 1, 1, 1),
        "9": (1, 1, 1, 1, 0, 1, 1),
    }
    segs = seg_map.get(ch)
    if segs is None:
        return np.zeros((max(6, font_px), max(3, font_px // 2)), dtype=np.uint8), max(3, font_px // 2), max(6, font_px)
    h = max(12, int(round(font_px * 1.05)))
    w = max(7, int(round(h * 0.58)))
    th = max(2, int(round(h * (0.17 if bold_bias >= 0 else 0.12))))
    arr = np.zeros((h, w), dtype=np.uint8)
    m = max(1, th // 2)
    ym = h // 2
    pts = [
        ((m, m), (w - 1 - m, m)),             # a: top
        ((w - 1 - m, m), (w - 1 - m, ym)),    # b: top-right
        ((w - 1 - m, ym), (w - 1 - m, h - 1 - m)),  # c: bot-right
        ((m, h - 1 - m), (w - 1 - m, h - 1 - m)),   # d: bot
        ((m, ym), (m, h - 1 - m)),            # e: bot-left
        ((m, m), (m, ym)),                    # f: top-left
        ((m, ym), (w - 1 - m, ym)),           # g: mid
    ]
    for active, (p1, p2) in zip(segs, pts):
        if active:
            cv2.line(arr, p1, p2, 255, th, cv2.LINE_AA)
    ys, xs = np.where(arr > 24)
    if len(xs) == 0:
        return arr, w, h
    cropped = arr[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    return cropped, cropped.shape[1], cropped.shape[0]


def _degrade_handwritten_mask(raw28: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Convert raw 28x28 handwritten mask into varied pen/pencil/camera clue strokes."""
    work = raw28.astype(np.uint8)
    # Random mild rotation / slant and aspect squeeze matching handwritten clues
    ang = float(rng.uniform(-9.0, 9.0))
    scale_x = float(rng.uniform(0.76, 1.06))
    scale_y = float(rng.uniform(0.88, 1.06))
    M = cv2.getRotationMatrix2D((14.0, 14.0), ang, 1.0)
    M[0, 0] *= scale_x
    M[0, 1] *= scale_x
    M[1, 0] *= scale_y
    M[1, 1] *= scale_y
    work = cv2.warpAffine(work, M, (28, 28), flags=cv2.INTER_LINEAR, borderValue=0)
    op_u = rng.random()
    k2 = np.ones((2, 2), np.uint8)
    if op_u < 0.34:
        er = cv2.erode(work, k2, iterations=1)
        if np.max(er) > 85:
            work = er
    elif op_u < 0.60:
        work = cv2.dilate(work, k2, iterations=1)
    if rng.random() < 0.35:
        work = cv2.GaussianBlur(work, (3, 3), float(rng.uniform(0.35, 0.70)))
    return work


def load_handwritten_digit_bank(
    per_digit: int = 2000,
    seed: int = 2026,
    cache_root: Optional[str] = None,
    log_cb: Optional[Callable[[str], None]] = print,
) -> Optional[Dict[str, object]]:
    """
    Download/load upright EMNIST('digits') + MNIST digits if `torchvision` is installed.
    Returns train/test tight 0..255 masks per digit class `{0..9}` + degraded clue crops.
    """
    if per_digit <= 0:
        return None
    try:
        from torchvision import datasets  # type: ignore
    except Exception:
        if log_cb:
            log_cb("  [Handwritten] torchvision not installed -> skipping EMNIST/MNIST bank.")
        return None

    root_dir = cache_root or os.path.join(PACKAGE_DIR, "training", "cache", "torchvision_digits")
    os.makedirs(root_dir, exist_ok=True)
    rng = np.random.default_rng(seed + 131)

    train_raw: Dict[int, List[np.ndarray]] = {d: [] for d in range(10)}
    test_raw: Dict[int, List[np.ndarray]] = {d: [] for d in range(10)}

    def _harvest(ds, target: Dict[int, List[np.ndarray]], transpose_emnist: bool, cap_each: int) -> int:
        data_np = ds.data.numpy()
        lbls_np = ds.targets.numpy()
        added = 0
        for d in range(10):
            idxs = np.where(lbls_np == d)[0]
            if len(idxs) == 0:
                continue
            pick = rng.choice(idxs, size=min(len(idxs), cap_each), replace=False)
            for idx in pick:
                arr = data_np[int(idx)].astype(np.uint8)
                # torchvision EMNIST `.data` is transposed relative to human upright view
                if transpose_emnist:
                    arr = arr.T.copy()
                target[d].append(arr)
                added += 1
        return added

    loaded_sources: List[str] = []
    cap_tr = max(20, int(round(per_digit * 0.90)))
    cap_te = max(10, per_digit - cap_tr)
    try:
        em_tr = datasets.EMNIST(root=root_dir, split="digits", train=True, download=True)
        em_te = datasets.EMNIST(root=root_dir, split="digits", train=False, download=True)
        _harvest(em_tr, train_raw, True, int(np.ceil(cap_tr * 0.72)))
        _harvest(em_te, test_raw, True, int(np.ceil(cap_te * 0.72)))
        loaded_sources.append("EMNIST-digits")
    except Exception as exc:
        if log_cb:
            log_cb(f"  [Handwritten] EMNIST load skipped ({exc})")

    try:
        mn_tr = datasets.MNIST(root=root_dir, train=True, download=True)
        mn_te = datasets.MNIST(root=root_dir, train=False, download=True)
        _harvest(mn_tr, train_raw, False, max(10, cap_tr - min(len(v) for v in train_raw.values())))
        _harvest(mn_te, test_raw, False, max(5, cap_te - min(len(v) for v in test_raw.values())))
        loaded_sources.append("MNIST")
    except Exception as exc:
        if log_cb:
            log_cb(f"  [Handwritten] MNIST load skipped ({exc})")

    if not loaded_sources:
        return None

    def _build_split(pool: Dict[int, List[np.ndarray]], cap: int):
        crops: List[Tuple[np.ndarray, int]] = []
        masks_by_d: Dict[int, List[np.ndarray]] = {d: [] for d in range(10)}
        for d in range(10):
            items = pool[d]
            if not items:
                continue
            perm_i = rng.permutation(len(items))[:cap]
            for idx in perm_i:
                deg = _degrade_handwritten_mask(items[int(idx)], rng)
                c = _tight_soft_or_bin_crop(deg, rng, thr=85, is_paired=(rng.random() < 0.20))
                if c is None:
                    continue
                masks_by_d[d].append(c)
                crops.append((_maybe_border_or_strike_u8(c, rng), d))
        return crops, masks_by_d

    tr_crops, tr_masks = _build_split(train_raw, cap_tr)
    te_crops, te_masks = _build_split(test_raw, cap_te)
    if log_cb:
        log_cb(
            f"  [Handwritten] Loaded {'+'.join(loaded_sources)} upright bank: "
            f"train={len(tr_crops)} crops, test={len(te_crops)} crops."
        )
    return {
        "train_crops": tr_crops,
        "test_crops": te_crops,
        "train_masks": tr_masks,
        "test_masks": te_masks,
    }


def _blend_alpha_rgb(
    img: np.ndarray, x: int, y: int, mask_u8: np.ndarray, fg_bgr: Tuple[int, int, int], noise_jitter: bool = False
) -> None:
    """Alpha-composite a rendered digit mask onto `img` in-place at `(x, y)`."""
    mh, mw = mask_u8.shape
    ih, iw = img.shape[:2]
    x0, y0 = max(0, x), max(0, y)
    x1, y1 = min(iw, x + mw), min(ih, y + mh)
    if x1 <= x0 or y1 <= y0:
        return
    sub_mask = mask_u8[y0 - y : y1 - y, x0 - x : x1 - x].astype(np.float32) / 255.0
    roi = img[y0:y1, x0:x1].astype(np.float32)
    fg = np.array(fg_bgr, dtype=np.float32).reshape(1, 1, 3)
    blended = roi * (1.0 - sub_mask[:, :, None]) + fg * sub_mask[:, :, None]
    img[y0:y1, x0:x1] = np.clip(np.round(blended), 0, 255).astype(np.uint8)


def _draw_scribble_fill(
    img: np.ndarray, x0: int, y0: int, x1: int, y1: int, color_bgr: Tuple[int, int, int], rng: np.random.Generator
) -> None:
    """Simulate real human pen/pencil scribbled shading inside a Nonogram cell."""
    cw, ch = x1 - x0, y1 - y0
    if cw < 5 or ch < 5:
        img[y0 + 1 : y1 - 1, x0 + 1 : x1 - 1] = color_bgr
        return
    mode = int(rng.integers(0, 3))
    if mode == 0:
        # Solid marker fill with uneven interior margin & slight corner overshoot
        pad_l = int(rng.integers(0, max(2, cw // 6)))
        pad_r = int(rng.integers(0, max(2, cw // 6)))
        pad_t = int(rng.integers(0, max(2, ch // 6)))
        pad_b = int(rng.integers(0, max(2, ch // 6)))
        cv2.rectangle(
            img,
            (max(0, x0 + pad_l), max(0, y0 + pad_t)),
            (min(img.shape[1] - 1, x1 - pad_r), min(img.shape[0] - 1, y1 - pad_b)),
            color_bgr,
            -1,
        )
    else:
        # Hatching / zig-zag pen strokes (incomplete shading with white paper gaps)
        step = max(2, int(round(min(cw, ch) * float(rng.uniform(0.14, 0.24)))))
        thk = max(1, int(round(min(cw, ch) * float(rng.uniform(0.10, 0.20)))))
        if mode == 1:
            for d in range(-ch, cw + ch, step):
                p1 = (x0 + max(1, min(cw - 2, d)), y0 + max(1, min(ch - 2, -d + int(rng.integers(-1, 2)))))
                p2 = (x0 + max(1, min(cw - 2, d - ch)), y0 + max(1, min(ch - 2, ch + int(rng.integers(-1, 2)))))
                cv2.line(img, p1, p2, color_bgr, thk, cv2.LINE_AA)
        else:
            pts = []
            for k, yy in enumerate(range(y0 + 2, y1 - 1, step)):
                xx = (x0 + int(rng.integers(1, max(2, cw // 4)))) if (k % 2 == 0) else (x1 - int(rng.integers(1, max(2, cw // 4))))
                pts.append((xx, yy + int(rng.integers(-1, 2))))
            if len(pts) >= 2:
                cv2.polylines(img, [np.array(pts, dtype=np.int32)], False, color_bgr, thk, cv2.LINE_AA)


def _draw_x_mark(
    img: np.ndarray,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    color_bgr: Tuple[int, int, int],
    thickness: int,
    rng: np.random.Generator,
    handdrawn_prob: float = 0.25,
) -> None:
    cw, ch = x1 - x0, y1 - y0
    if rng.random() < handdrawn_prob and cw >= 9 and ch >= 9:
        # Asymmetric / jittered / slightly overshooting pen or pencil X
        pad_a = int(round(cw * float(rng.uniform(-0.04, 0.22))))
        pad_b = int(round(cw * float(rng.uniform(0.06, 0.28))))
        mid_jx = int(round(cw * float(rng.uniform(-0.08, 0.08))))
        mid_jy = int(round(ch * float(rng.uniform(-0.08, 0.08))))
        xm = (x0 + x1) // 2 + mid_jx
        ym = (y0 + y1) // 2 + mid_jy
        s1 = np.array(
            [
                (x0 + pad_a + int(rng.integers(-1, 2)), y0 + pad_b + int(rng.integers(-1, 2))),
                (xm, ym),
                (x1 - pad_b + int(rng.integers(-1, 2)), y1 - pad_a + int(rng.integers(-1, 2))),
            ],
            dtype=np.int32,
        )
        s2 = np.array(
            [
                (x1 - pad_a + int(rng.integers(-1, 2)), y0 + pad_b + int(rng.integers(-1, 2))),
                (xm + int(rng.integers(-1, 2)), ym + int(rng.integers(-1, 2))),
                (x0 + pad_b + int(rng.integers(-1, 2)), y1 - pad_a + int(rng.integers(-1, 2))),
            ],
            dtype=np.int32,
        )
        cv2.polylines(img, [s1, s2], False, color_bgr, max(1, thickness), cv2.LINE_AA)
        return
    pad = max(3, int(round(cw * rng.uniform(0.18, 0.28))))
    if cw - 2 * pad < 3 or ch - 2 * pad < 3:
        return
    p1 = (x0 + pad, y0 + pad)
    p2 = (x1 - pad, y1 - pad)
    p3 = (x1 - pad, y0 + pad)
    p4 = (x0 + pad, y1 - pad)
    cv2.line(img, p1, p2, color_bgr, thickness, cv2.LINE_AA)
    cv2.line(img, p3, p4, color_bgr, thickness, cv2.LINE_AA)


def _apply_camera_photo_effect(
    canvas: np.ndarray,
    grid_box: Tuple[int, int, int, int],
    row_box: Tuple[int, int, int, int],
    col_box: Tuple[int, int, int, int],
    rng: np.random.Generator,
    is_lcd: bool = False,
) -> Tuple[np.ndarray, Tuple[int, int, int, int], Tuple[int, int, int, int], Tuple[int, int, int, int]]:
    """Apply real-world camera artifacts (uneven lighting/shadow, optional LCD moire, mild keystone tilt + blur/noise)."""
    h, w = canvas.shape[:2]
    work = canvas.astype(np.float32)

    # 1. Uneven room lighting / hand shadow gradient + optional bright glare spot
    ang = float(rng.uniform(0.0, 2.0 * np.pi))
    xx = np.linspace(-1.0, 1.0, w, dtype=np.float32)[None, :]
    yy = np.linspace(-1.0, 1.0, h, dtype=np.float32)[:, None]
    plane = np.cos(ang) * xx + np.sin(ang) * yy
    illum = 1.0 + float(rng.uniform(0.10, 0.26)) * plane - float(rng.uniform(0.0, 0.08))
    if rng.random() < 0.35:
        gx_c = float(rng.uniform(-0.7, 0.7))
        gy_c = float(rng.uniform(-0.7, 0.7))
        glare = np.exp(-((xx - gx_c) ** 2 + (yy - gy_c) ** 2) / float(rng.uniform(0.18, 0.55)))
        work += glare[:, :, None] * float(rng.uniform(18.0, 48.0))
    work *= illum[:, :, None]

    # 2. Optional TV/monitor moire scanlines
    if is_lcd or rng.random() < 0.25:
        freq_y = float(rng.uniform(0.55, 1.65))
        freq_x = float(rng.uniform(0.45, 1.45))
        moire = 1.0 + float(rng.uniform(0.025, 0.065)) * np.sin(yy * h * freq_y) * np.cos(xx * w * freq_x)
        work *= moire[:, :, None]

    # 3. Mild ISO grain / sensor noise
    if rng.random() < 0.75:
        sigma = float(rng.uniform(2.5, 7.5))
        work += rng.normal(0.0, sigma, size=work.shape).astype(np.float32)

    out = np.clip(np.round(work), 0, 255).astype(np.uint8)

    # 4. Mild perspective keystone tilt (keeping warped L-boxes tight and valid)
    new_gb, new_rb, new_cb = grid_box, row_box, col_box
    if rng.random() < 0.68 and w >= 64 and h >= 64:
        src = np.array([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]], dtype=np.float32)
        dx = float(rng.uniform(0.015, 0.048)) * w
        dy = float(rng.uniform(0.015, 0.048)) * h
        dst = np.array(
            [
                [float(rng.uniform(0.0, dx)), float(rng.uniform(0.0, dy))],
                [w - 1 - float(rng.uniform(0.0, dx)), float(rng.uniform(0.0, dy))],
                [w - 1 - float(rng.uniform(0.0, dx)), h - 1 - float(rng.uniform(0.0, dy))],
                [float(rng.uniform(0.0, dx)), h - 1 - float(rng.uniform(0.0, dy))],
            ],
            dtype=np.float32,
        )
        H_mat = cv2.getPerspectiveTransform(src, dst)
        warped = cv2.warpPerspective(out, H_mat, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

        def _warp_box(b: Tuple[int, int, int, int]) -> Tuple[int, int, int, int]:
            pts = np.array([[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]], dtype=np.float32)
            tp = cv2.perspectiveTransform(pts, H_mat)[0]
            x0 = max(0, min(w - 2, int(np.floor(np.min(tp[:, 0])))))
            y0 = max(0, min(h - 2, int(np.floor(np.min(tp[:, 1])))))
            x1 = max(x0 + 1, min(w, int(np.ceil(np.max(tp[:, 0])))))
            y1 = max(y0 + 1, min(h, int(np.ceil(np.max(tp[:, 1])))))
            return (x0, y0, x1, y1)

        cand_gb = _warp_box(grid_box)
        cand_rb = _warp_box(row_box)
        cand_cb = _warp_box(col_box)
        if cand_gb[2] - cand_gb[0] >= 20 and cand_gb[3] - cand_gb[1] >= 20:
            out = warped
            new_gb, new_rb, new_cb = cand_gb, cand_rb, cand_cb

    if rng.random() < 0.55:
        out = cv2.GaussianBlur(out, (3, 3), float(rng.uniform(0.35, 0.75)))
    return out, new_gb, new_rb, new_cb


def _sample_grid_dims(rng: np.random.Generator, max_dim: int) -> Tuple[int, int]:
    """Sample balanced Nonogram dimensions from 4x4 up to max_dim x max_dim (allowing R != C)."""
    max_dim = max(4, int(max_dim))
    size_bucket = rng.random()
    if size_bucket < 0.07:
        return 4, 4
    if size_bucket < 0.36 or max_dim <= 12:
        hi = min(13, max_dim + 1)
        lo = min(5, hi - 1)
        R = int(rng.integers(lo, hi))
        C = R if rng.random() < 0.70 else int(rng.integers(lo, hi))
    elif size_bucket < 0.76 or max_dim <= 24:
        hi = min(26, max_dim + 1)
        lo = min(12, hi - 1)
        R = int(rng.integers(lo, hi))
        C = R if rng.random() < 0.75 else int(rng.integers(lo, hi))
    else:
        lo_r = min(24, max_dim)
        lo_c = min(20, max_dim)
        R = int(rng.integers(lo_r, max_dim + 1))
        C = R if rng.random() < 0.55 else int(rng.integers(lo_c, max_dim + 1))
    return R, C


def render_synthetic_puzzle(
    rng: np.random.Generator,
    font_paths: List[str],
    max_dim: int = 45,
    camera_photo_prob: float = 0.0,
    hw_digit_masks: Optional[Dict[int, List[np.ndarray]]] = None,
) -> Dict[str, object]:
    """
    Render one full Nonogram board image + exact GT clues + extracted digit crops.
    """
    R, C = _sample_grid_dims(rng, max_dim)

    grid = generate_random_binary_grid(R, C, rng)
    row_clues, col_clues = compute_clues_from_grid(grid)

    max_rc_len = max((len(rc) for rc in row_clues), default=1)
    max_cc_len = max((len(cc) for cc in col_clues), default=1)

    # Adaptive cell resolution based on grid dimensions so 45x45 stays sharp and realistic
    if max(R, C) <= 10:
        cell_px = int(rng.integers(24, 42))
    elif max(R, C) <= 22:
        cell_px = int(rng.integers(18, 30))
    else:
        cell_px = int(rng.integers(13, 21))

    style = str(
        rng.choice(
            [
                "unframed",
                "unframed",
                "subgrid_open",
                "subgrid_closed",
                "pill_badges",
                "dark_theme",
                "meow_dark",
                "closed_cards",
                "rounded_tiles",
                "gradient_headers",
                "colored_cards",
                "paper_handwritten",
                "paper_handwritten",
            ]
        )
    )
    if max(R, C) > 25 and style in ("pill_badges", "rounded_tiles", "colored_cards", "paper_handwritten"):
        style = "unframed"  # Pill badges, paper sketches and wide gapped tiles aren't used on dense >25x25 boards

    font_path = _pick_weighted_font(font_paths, rng)
    font_px = max(8, int(round(cell_px * float(rng.uniform(0.50, 0.72)))))
    bold_bias = int(rng.choice([-1, 0, 0, 1]))
    use_7seg = (style != "paper_handwritten") and (rng.random() < 0.08)
    use_hw_digits = (
        style == "paper_handwritten"
        and hw_digit_masks is not None
        and all(len(hw_digit_masks.get(d, ())) > 0 for d in range(10))
        and rng.random() < 0.78
    )

    # Measure required header extents so clues never clip outside margins
    has_two_digit_r = any(v >= 10 for rc in row_clues for v in rc)
    has_two_digit_c = any(v >= 10 for cc in col_clues for v in cc)
    row_digit_step = max(
        int(round(font_px * (1.48 if has_two_digit_r else 1.15))) + 5,
        int(round(cell_px * (1.02 if has_two_digit_r else 0.80))),
    )
    col_digit_step = max(font_px + 5, int(round(cell_px * 0.84)))
    # Include 15% tightly-cropped boards with 1..4px outer margins (matching cropped user screenshots like #05)
    outer_pad = int(rng.integers(1, 5)) if rng.random() < 0.15 else int(rng.integers(10, 28))

    if style in ("subgrid_open", "subgrid_closed"):
        slot_w = max(cell_px, int(round(font_px * (1.55 if has_two_digit_r else 1.15))))
        slot_h = max(cell_px, int(round(font_px * 1.25)))
        clue_left_w = max(cell_px * 2, max_rc_len * slot_w)
        clue_top_h = max(cell_px * 2, max_cc_len * slot_h)
    else:
        clue_left_w = max(int(cell_px * 2.2), max_rc_len * row_digit_step + 14)
        clue_top_h = max(int(cell_px * 2.2), max_cc_len * col_digit_step + 12)
        slot_w = slot_h = cell_px

    grid_w = C * cell_px
    grid_h = R * cell_px
    gx0 = outer_pad + clue_left_w
    gy0 = outer_pad + clue_top_h
    img_w = gx0 + grid_w + outer_pad
    img_h = gy0 + grid_h + outer_pad

    # Pick color theme (BGR)
    if style == "meow_dark":
        bg_bgr = (68, 48, 42)
        card_bgr = (54, 38, 34)
        line_thin_bgr = (118, 108, 104)
        line_5_bgr = (205, 198, 194)
        clue_bold_bgr = (242, 242, 245)
        clue_two_bgr = (55, 222, 250)  # Signature yellow 2-digit clues (Meow Tower)
        clue_faint_bgr = (128, 122, 125)
        fill_bgr = tuple(int(v) for v in rng.choice([[195, 175, 110], [85, 175, 245], [225, 225, 230]]))
        x_bgr = (150, 145, 165)
    elif style == "dark_theme":
        bg_bgr = tuple(int(v) for v in rng.integers(22, 42, size=3))
        card_bgr = tuple(int(v) for v in rng.integers(28, 48, size=3))
        line_thin_bgr = tuple(int(v) for v in rng.integers(88, 122, size=3))
        line_5_bgr = tuple(int(v) for v in rng.integers(145, 190, size=3))
        clue_bold_bgr = tuple(int(v) for v in rng.choice([[238, 238, 238], [80, 165, 250], [220, 245, 255]]))
        clue_two_bgr = clue_bold_bgr
        clue_faint_bgr = (120, 125, 130)
        fill_bgr = tuple(int(v) for v in rng.choice([[60, 165, 245], [220, 225, 230], [95, 195, 120]]))
        x_bgr = (145, 145, 155)
    elif style == "closed_cards":
        bg_bgr = (224, 220, 216)
        card_bgr = (212, 208, 202)
        line_thin_bgr = (142, 138, 134)
        line_5_bgr = (48, 48, 52)
        ink_v = int(rng.integers(32, 62))
        clue_bold_bgr = (ink_v, ink_v, ink_v)
        clue_two_bgr = clue_bold_bgr
        clue_faint_bgr = (138, 134, 130)
        fill_bgr = (58, 72, 92)
        x_bgr = (115, 115, 125)
    elif style == "rounded_tiles":
        bg_bgr = (242, 240, 234)
        card_bgr = (228, 232, 238)
        line_thin_bgr = (195, 200, 210)
        line_5_bgr = (145, 155, 170)
        clue_bold_bgr = (35, 42, 52)
        clue_two_bgr = clue_bold_bgr
        clue_faint_bgr = (150, 156, 166)
        fill_bgr = tuple(int(v) for v in rng.choice([[190, 115, 65], [65, 125, 195], [70, 145, 95]]))
        x_bgr = (130, 135, 145)
    elif style == "gradient_headers":
        bg_bgr = (232, 224, 214)
        card_bgr = (210, 196, 182)
        line_thin_bgr = (148, 138, 128)
        line_5_bgr = (54, 48, 44)
        ink_v = int(rng.integers(22, 48))
        clue_bold_bgr = (ink_v, ink_v, ink_v)
        clue_two_bgr = clue_bold_bgr
        clue_faint_bgr = (128, 122, 116)
        fill_bgr = (48, 56, 68)
        x_bgr = (115, 110, 105)
    elif style == "colored_cards":
        bg_bgr = tuple(int(v) for v in rng.choice([[215, 232, 248], [242, 226, 208], [220, 242, 225]]))
        card_bgr = (252, 252, 252)
        line_thin_bgr = (165, 175, 185)
        line_5_bgr = (85, 105, 135)
        clue_bold_bgr = tuple(int(v) for v in rng.choice([[215, 118, 25], [35, 105, 215], [45, 145, 55], [155, 55, 165]]))
        clue_two_bgr = clue_bold_bgr
        clue_faint_bgr = (155, 165, 178)
        fill_bgr = clue_bold_bgr
        x_bgr = (135, 145, 155)
    elif style == "paper_handwritten":
        paper_base = int(rng.integers(228, 248))
        bg_bgr = (
            int(np.clip(paper_base - int(rng.integers(4, 16)), 200, 250)),
            int(np.clip(paper_base - int(rng.integers(0, 6)), 205, 252)),
            paper_base,
        )
        card_bgr = bg_bgr
        line_thin_bgr = tuple(int(rng.integers(148, 192)) for _ in range(3))
        line_5_bgr = tuple(int(rng.integers(28, 72)) for _ in range(3))
        # Blue pen, black pen, or dark pencil clues
        clue_bold_bgr = tuple(int(v) for v in rng.choice([[32, 32, 36], [135, 65, 32], [68, 68, 74]]))
        clue_two_bgr = clue_bold_bgr
        clue_faint_bgr = tuple(int(np.clip(v + 48, 85, 175)) for v in clue_bold_bgr)
        fill_bgr = tuple(int(v) for v in rng.choice([[42, 42, 46], [140, 68, 35], [65, 65, 72]]))
        x_bgr = tuple(int(v) for v in rng.choice([[78, 78, 86], [145, 82, 48], [60, 60, 170]]))
    else:
        base_v = int(rng.integers(236, 255))
        tint = int(rng.integers(-10, 8))
        bg_bgr = (
            int(np.clip(base_v + tint, 210, 255)),
            int(np.clip(base_v, 210, 255)),
            int(np.clip(base_v - tint // 2, 210, 255)),
        )
        card_bgr = (
            int(np.clip(bg_bgr[0] - int(rng.integers(0, 18)), 205, 255)),
            int(np.clip(bg_bgr[1] - int(rng.integers(0, 16)), 205, 255)),
            int(np.clip(bg_bgr[2] - int(rng.integers(0, 14)), 205, 255)),
        )
        line_thin_bgr = tuple(int(rng.integers(140, 195)) for _ in range(3))
        line_5_bgr = tuple(int(rng.integers(35, 95)) for _ in range(3))
        ink_v = int(rng.integers(12, 58))
        clue_bold_bgr = (ink_v, ink_v, ink_v)
        clue_two_bgr = clue_bold_bgr
        faint_v = int(rng.integers(145, 188))
        clue_faint_bgr = (faint_v, faint_v, faint_v)
        fill_bgr = tuple(int(v) for v in rng.choice([[28, 30, 35], [55, 65, 82], [45, 105, 175], [40, 40, 40]]))
        xv = int(rng.integers(90, 175))
        x_bgr = (xv, xv, xv)

    canvas = np.full((img_h, img_w, 3), bg_bgr, dtype=np.uint8)
    if style == "paper_handwritten" and rng.random() < 0.60:
        # Subtle notebook graph / ruled grid background (faint blue-gray lines)
        g_col = tuple(int(np.clip(v - int(rng.integers(5, 12)), 185, 244)) for v in bg_bgr)
        step_bg = max(14, cell_px)
        for yy in range(0, img_h, step_bg):
            cv2.line(canvas, (0, yy), (img_w - 1, yy), g_col, 1)
        if rng.random() < 0.65:
            for xx in range(0, img_w, step_bg):
                cv2.line(canvas, (xx, 0), (xx, img_h - 1), g_col, 1)

    # Optional subtle striped/alternating clue strips (like #12 / #15 / #20)
    alt_tint = (
        (
            int(np.clip(card_bgr[0] - 12, 185, 255)),
            int(np.clip(card_bgr[1] - 10, 185, 255)),
            int(np.clip(card_bgr[2] - 8, 185, 255)),
        )
        if style not in ("dark_theme", "meow_dark", "paper_handwritten")
        else bg_bgr
    )
    for r in range(R):
        ry0, ry1 = gy0 + r * cell_px, gy0 + (r + 1) * cell_px
        if style == "gradient_headers" and gx0 > outer_pad + 4:
            w_hdr = gx0 - outer_pad
            t_x = np.linspace(0.0, 1.0, w_hdr, dtype=np.float32)[None, :, None]
            c_left = np.array([156, 142, 128], dtype=np.float32).reshape(1, 1, 3)
            c_right = np.array(card_bgr if r % 2 == 0 else alt_tint, dtype=np.float32).reshape(1, 1, 3)
            grad_row = np.clip(np.round(c_left * (1.0 - t_x) + c_right * t_x), 0, 255).astype(np.uint8)
            canvas[ry0:ry1, outer_pad:gx0] = grad_row
        elif style == "colored_cards":
            canvas[ry0:ry1, outer_pad:gx0] = bg_bgr
            cv2.rectangle(canvas, (outer_pad + 2, ry0 + 2), (max(outer_pad + 5, gx0 - 2), ry1 - 2), card_bgr, -1)
            cv2.rectangle(canvas, (outer_pad + 2, ry0 + 2), (max(outer_pad + 5, gx0 - 2), ry1 - 2), line_thin_bgr, 1)
        elif style != "paper_handwritten":
            col = card_bgr if r % 2 == 0 else alt_tint
            canvas[ry0:ry1, outer_pad:gx0] = col
    for c in range(C):
        cx0, cx1 = gx0 + c * cell_px, gx0 + (c + 1) * cell_px
        if style == "gradient_headers" and gy0 > outer_pad + 4:
            h_hdr = gy0 - outer_pad
            t_y = np.linspace(0.0, 1.0, h_hdr, dtype=np.float32)[:, None, None]
            c_top = np.array([156, 142, 128], dtype=np.float32).reshape(1, 1, 3)
            c_bot = np.array(card_bgr if c % 2 == 0 else alt_tint, dtype=np.float32).reshape(1, 1, 3)
            grad_col = np.clip(np.round(c_top * (1.0 - t_y) + c_bot * t_y), 0, 255).astype(np.uint8)
            canvas[outer_pad:gy0, cx0:cx1] = grad_col
        elif style == "colored_cards":
            canvas[outer_pad:gy0, cx0:cx1] = bg_bgr
            cv2.rectangle(canvas, (cx0 + 2, outer_pad + 2), (cx1 - 2, max(outer_pad + 5, gy0 - 2)), card_bgr, -1)
            cv2.rectangle(canvas, (cx0 + 2, outer_pad + 2), (cx1 - 2, max(outer_pad + 5, gy0 - 2)), line_thin_bgr, 1)
        elif style != "paper_handwritten":
            col = card_bgr if c % 2 == 0 else alt_tint
            canvas[outer_pad:gy0, cx0:cx1] = col

    # Optional grid cells fill (partial game progress + real-world scribbled fills + messy X marks)
    p_fill = float(rng.uniform(0.0, 0.72))
    p_x = float(rng.uniform(0.0, 0.60))
    x_thick = 1 if cell_px < 22 else int(rng.choice([1, 2]))
    scribble_board = (style == "paper_handwritten") or (rng.random() < 0.14)
    hd_x_prob = 0.88 if style == "paper_handwritten" else (0.35 if scribble_board else 0.15)
    for r in range(R):
        for c in range(C):
            ry0, ry1 = gy0 + r * cell_px, gy0 + (r + 1) * cell_px
            cx0, cx1 = gx0 + c * cell_px, gx0 + (c + 1) * cell_px
            if style == "rounded_tiles":
                gap_t = max(2, cell_px // 10)
                tile_col = fill_bgr if (grid[r, c] == 1 and rng.random() < p_fill) else card_bgr
                cv2.rectangle(canvas, (cx0 + gap_t, ry0 + gap_t), (cx1 - gap_t, ry1 - gap_t), tile_col, -1)
                cv2.rectangle(canvas, (cx0 + gap_t, ry0 + gap_t), (cx1 - gap_t, ry1 - gap_t), line_thin_bgr, 1)
                if grid[r, c] == 0 and rng.random() < p_x:
                    _draw_x_mark(canvas, cx0 + gap_t, ry0 + gap_t, cx1 - gap_t, ry1 - gap_t, x_bgr, x_thick, rng, handdrawn_prob=0.10)
            elif grid[r, c] == 1 and rng.random() < p_fill:
                jitter = int(rng.integers(-14, 15))
                cf = tuple(int(np.clip(v + jitter, 0, 255)) for v in fill_bgr)
                if scribble_board and rng.random() < 0.78:
                    _draw_scribble_fill(canvas, cx0, ry0, cx1, ry1, cf, rng)
                else:
                    pad_f = 1
                    canvas[ry0 + pad_f : ry1 - pad_f, cx0 + pad_f : cx1 - pad_f] = cf
            elif grid[r, c] == 0 and rng.random() < p_x:
                jitter = int(rng.integers(-22, 23))
                cx_col = tuple(int(np.clip(v + jitter, 25, 225)) for v in x_bgr)
                _draw_x_mark(canvas, cx0, ry0, cx1, ry1, cx_col, x_thick, rng, handdrawn_prob=hd_x_prob)

    # Draw play grid lines (bold outer border + thicker every 5 cells; skipped for borderless rounded_tiles)
    if style != "rounded_tiles":
        for r in range(R + 1):
            yy = gy0 + r * cell_px
            is_outer = r == 0 or r == R
            col = line_5_bgr if (is_outer or r % 5 == 0) else line_thin_bgr
            thk = 2 if (is_outer or (cell_px >= 18 and r % 5 == 0)) else 1
            cv2.line(canvas, (gx0, yy), (gx0 + grid_w, yy), col, thk)
        for c in range(C + 1):
            xx = gx0 + c * cell_px
            is_outer = c == 0 or c == C
            col = line_5_bgr if (is_outer or c % 5 == 0) else line_thin_bgr
            thk = 2 if (is_outer or (cell_px >= 18 and c % 5 == 0)) else 1
            cv2.line(canvas, (xx, gy0), (xx, gy0 + grid_h), col, thk)

    # Optional clue grid frames
    if style == "closed_cards":
        for r in range(R):
            ry0, ry1 = gy0 + r * cell_px + 1, gy0 + (r + 1) * cell_px - 1
            cv2.rectangle(canvas, (outer_pad, ry0), (max(outer_pad + 4, gx0 - 2), ry1), line_thin_bgr, 1)
        for c in range(C):
            cx0, cx1 = gx0 + c * cell_px + 1, gx0 + (c + 1) * cell_px - 1
            cv2.rectangle(canvas, (cx0, outer_pad), (cx1, max(outer_pad + 4, gy0 - 2)), line_thin_bgr, 1)
    elif style == "meow_dark":
        # Continuous bright grid lines extending straight across both row and col clue strips
        for r in range(R + 1):
            yy = gy0 + r * cell_px
            col = line_5_bgr if (r == 0 or r == R or r % 5 == 0) else line_thin_bgr
            cv2.line(canvas, (outer_pad, yy), (gx0, yy), col, 1)
        for c in range(C + 1):
            xx = gx0 + c * cell_px
            col = line_5_bgr if (c == 0 or c == C or c % 5 == 0) else line_thin_bgr
            cv2.line(canvas, (xx, outer_pad), (xx, gy0), col, 1)
    elif style in ("subgrid_open", "subgrid_closed"):
        for r in range(R + 1):
            yy = gy0 + r * cell_px
            col = line_5_bgr if (r == 0 or r == R or r % 5 == 0) else line_thin_bgr
            x_start = outer_pad if style == "subgrid_closed" else gx0 - clue_left_w
            cv2.line(canvas, (x_start, yy), (gx0, yy), col, 1)
        for c in range(C + 1):
            xx = gx0 + c * cell_px
            col = line_5_bgr if (c == 0 or c == C or c % 5 == 0) else line_thin_bgr
            y_start = outer_pad if style == "subgrid_closed" else gy0 - clue_top_h
            cv2.line(canvas, (xx, y_start), (xx, gy0), col, 1)
        for k in range(max_rc_len + 1):
            xx = gx0 - k * slot_w
            if xx >= outer_pad:
                y_start = outer_pad if style == "subgrid_closed" else gy0
                cv2.line(canvas, (xx, y_start), (xx, gy0 + grid_h), line_thin_bgr, 1)
        for k in range(max_cc_len + 1):
            yy = gy0 - k * slot_h
            if yy >= outer_pad:
                x_start = outer_pad if style == "subgrid_closed" else gx0
                cv2.line(canvas, (x_start, yy), (gx0 + grid_w, yy), line_thin_bgr, 1)
        if style == "subgrid_closed":
            cv2.rectangle(canvas, (outer_pad, outer_pad), (gx0, gy0), line_5_bgr, 1)
    elif style == "unframed" and rng.random() < 0.7:
        # Just row/col divider hairlines aligned with grid
        for r in range(R + 1):
            yy = gy0 + r * cell_px
            col = line_5_bgr if (r % 5 == 0) else line_thin_bgr
            cv2.line(canvas, (outer_pad, yy), (gx0, yy), col, 1)
        for c in range(C + 1):
            xx = gx0 + c * cell_px
            col = line_5_bgr if (c % 5 == 0) else line_thin_bgr
            cv2.line(canvas, (xx, outer_pad), (xx, gy0), col, 1)

    # Render clue numbers & collect exact single-digit uint8 crops
    digit_crops: List[np.ndarray] = []
    digit_labels: List[int] = []

    def _render_clue_char(ch: str) -> Tuple[np.ndarray, int, int]:
        if use_hw_digits and ch.isdigit():
            pool_m = hw_digit_masks[int(ch)]
            raw_m = pool_m[int(rng.integers(0, len(pool_m)))]
            th = max(6, int(round(font_px * float(rng.uniform(0.92, 1.18)))))
            tw = max(3, int(round(raw_m.shape[1] * (th / float(max(1, raw_m.shape[0]))))))
            resized = cv2.resize(raw_m, (tw, th), interpolation=cv2.INTER_AREA if th < raw_m.shape[0] else cv2.INTER_LINEAR)
            return resized, tw, th
        if use_7seg and ch.isdigit():
            return _render_7seg_digit_mask(ch, font_px, bold_bias)
        return _render_digit_mask(ch, font_path, font_px, bold_bias)

    def _draw_clue_number(num: int, cx_mid: int, cy_mid: int, is_dim: bool) -> None:
        s = str(num)
        # Render characters tightly (possibly touching when len == 2)
        char_masks = [_render_clue_char(ch) for ch in s]
        kerning = int(rng.integers(-1, 3)) if len(s) == 2 else 0
        total_w = sum(m[1] for m in char_masks) + (kerning if len(s) == 2 else 0)
        max_h = max(m[2] for m in char_masks)

        if style == "pill_badges":
            dark_pill = rng.random() < 0.50
            if dark_pill:
                pill_col = tuple(int(v) for v in rng.choice([[40, 45, 195], [140, 85, 30], [50, 120, 45], [50, 50, 55]]))
                fg = (248, 248, 248)
            else:
                pill_col = tuple(int(v) for v in rng.choice([[70, 165, 245], [175, 130, 245], [120, 210, 235]]))
                fg = (25, 25, 25)
            pw = max(12, total_w + int(rng.integers(5, 9)))
            ph = max(12, max_h + int(rng.integers(4, 8)))
            px0 = cx_mid - pw // 2
            py0 = cy_mid - ph // 2
            cv2.rectangle(canvas, (px0, py0), (px0 + pw, py0 + ph), pill_col, -1)
            cv2.rectangle(canvas, (px0, py0), (px0 + pw, py0 + ph), pill_col, 1, cv2.LINE_AA)
        else:
            fg = clue_faint_bgr if is_dim else (clue_two_bgr if len(s) >= 2 else clue_bold_bgr)

        cur_x = cx_mid - total_w // 2
        for idx_ch, (cmask, cw, ch_h) in enumerate(char_masks):
            cy = cy_mid - ch_h // 2
            _blend_alpha_rgb(canvas, cur_x, cy, cmask, fg)
            if is_dim and rng.random() < 0.12 and cw >= 5 and ch_h >= 7:
                # Simulate completed clue strikethrough line
                sy0 = int(round(cy + ch_h * rng.uniform(0.25, 0.75)))
                sy1 = int(round(cy + ch_h * rng.uniform(0.25, 0.75)))
                cv2.line(canvas, (cur_x, sy0), (cur_x + cw, sy1), fg, 1, cv2.LINE_AA)
            crop = _tight_soft_or_bin_crop(cmask, rng, thr=95, is_paired=(len(s) >= 2))
            if crop is not None:
                digit_crops.append(_maybe_border_or_strike_u8(crop, rng))
                digit_labels.append(int(s[idx_ch]))
            cur_x += cw + kerning

    # Row clues (right-aligned against gx0)
    for r, rc in enumerate(row_clues):
        row_dim = rng.random() < 0.22
        cy_mid = gy0 + r * cell_px + cell_px // 2
        n_nums = len(rc)
        for i, val in enumerate(rc):
            rev_idx = n_nums - 1 - i
            step = slot_w if style in ("subgrid_open", "subgrid_closed") else row_digit_step
            cx_mid = gx0 - int(round((rev_idx + 0.5) * step)) - (3 if style not in ("subgrid_open", "subgrid_closed") else 0)
            is_dim = row_dim or (rng.random() < 0.14)
            _draw_clue_number(val, cx_mid, cy_mid, is_dim)

    # Col clues (bottom-aligned against gy0)
    for c, cc in enumerate(col_clues):
        col_dim = rng.random() < 0.22
        cx_mid = gx0 + c * cell_px + cell_px // 2
        n_nums = len(cc)
        for i, val in enumerate(cc):
            rev_idx = n_nums - 1 - i
            step = slot_h if style in ("subgrid_open", "subgrid_closed") else col_digit_step
            cy_mid = gy0 - int(round((rev_idx + 0.5) * step)) - (2 if style not in ("subgrid_open", "subgrid_closed") else 0)
            is_dim = col_dim or (rng.random() < 0.14)
            _draw_clue_number(val, cx_mid, cy_mid, is_dim)

    # Inject matched-domain '0' crops in this board's exact font/thickness/contrast style
    # so 10/20/30/40 multi-digit clues aren't under-represented on small grids.
    n_extra_zero = int(rng.integers(4, 9))
    for _ in range(n_extra_zero):
        extra_px = max(8, font_px + int(rng.integers(-1, 2)))
        extra_bias = int(rng.choice([bold_bias, bold_bias, int(rng.choice([-1, 0, 1]))]))
        cm0, _, _ = _render_digit_mask("0", font_path, extra_px, extra_bias)
        z_work = cm0
        if rng.random() < 0.35 and z_work.shape[0] >= 5 and z_work.shape[1] >= 3:
            pad_z = cv2.copyMakeBorder(z_work, 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=0)
            z_work = cv2.GaussianBlur(pad_z, (3, 3), float(rng.uniform(0.35, 0.65)))
        thr_z = int(rng.integers(85, 135))
        z_crop = _tight_soft_or_bin_crop(z_work, rng, thr=thr_z)
        if z_crop is not None:
            digit_crops.append(z_crop)
            digit_labels.append(0)

    # Optional phone/desktop UI wrapper (top status bar / hearts / buttons / D-pad) so
    # LayoutDetector learns to separate the Inverted-L puzzle cleanly from game chrome
    off_x, off_y = 0, 0
    if rng.random() < 0.55:
        top_ui = int(round(img_h * float(rng.uniform(0.14, 0.34))))
        bot_ui = int(round(img_h * float(rng.uniform(0.16, 0.38))))
        side_ui = int(round(img_w * float(rng.uniform(0.00, 0.08))))
        full_w = img_w + 2 * side_ui
        full_h = img_h + top_ui + bot_ui
        wrapped = np.full((full_h, full_w, 3), bg_bgr, dtype=np.uint8)
        off_x, off_y = side_ui, top_ui
        wrapped[off_y : off_y + img_h, off_x : off_x + img_w] = canvas
        is_dark_ui = style in ("dark_theme", "meow_dark")
        ui_fg = (225, 225, 232) if is_dark_ui else (55, 65, 80)
        ui_accent = (125, 130, 235) if is_dark_ui else (210, 145, 75)
        # Top status bar text/icons & hearts row
        if top_ui >= 24:
            cv2.circle(wrapped, (off_x + 22, max(12, top_ui // 2)), max(7, min(16, top_ui // 4)), ui_accent, -1)
            for k in range(3):
                hx = full_w // 2 + (k - 1) * max(16, min(28, full_w // 12))
                cv2.circle(wrapped, (hx, max(12, int(top_ui * 0.65))), max(5, min(10, top_ui // 6)), (120, 120, 230), -1)
            cv2.putText(wrapped, "19:22", (off_x + 12, min(20, max(14, top_ui // 3))), cv2.FONT_HERSHEY_SIMPLEX, 0.45, ui_fg, 1, cv2.LINE_AA)
            cv2.putText(wrapped, f"Lv.{int(rng.integers(1, 99))}", (full_w // 2 - 22, min(28, max(15, top_ui // 2))), cv2.FONT_HERSHEY_SIMPLEX, 0.50, ui_fg, 1, cv2.LINE_AA)
        # Top-left void button inside unused L-corner
        if gx0 >= 28 and gy0 >= 28 and rng.random() < 0.70:
            r_btn = max(6, min(gx0, gy0) // 4)
            cv2.circle(wrapped, (off_x + outer_pad + r_btn, off_y + outer_pad + r_btn), r_btn, ui_accent, -1)
        # Bottom controls / toggle / D-pad / banner strip
        if bot_ui >= 28:
            cy_b = off_y + img_h + bot_ui // 2
            bw_b = max(24, min(64, full_w // 6))
            bh_b = max(16, min(36, bot_ui // 3))
            cv2.rectangle(wrapped, (full_w // 3 - bw_b // 2, cy_b - bh_b // 2), (full_w // 3 + bw_b // 2, cy_b + bh_b // 2), ui_accent, -1)
            cv2.circle(wrapped, (2 * full_w // 3, cy_b), max(8, bh_b // 2), ui_fg, 2)
        # Optional black letterbox/pillarbox mobile bars (like #15 / #16)
        if rng.random() < 0.25:
            bar_x = int(rng.integers(6, 24))
            bar_y = int(rng.integers(10, 36))
            letterboxed = np.zeros((full_h + 2 * bar_y, full_w + 2 * bar_x, 3), dtype=np.uint8)
            letterboxed[bar_y : bar_y + full_h, bar_x : bar_x + full_w] = wrapped
            wrapped = letterboxed
            off_x += bar_x
            off_y += bar_y
            full_w += 2 * bar_x
            full_h += 2 * bar_y
        canvas = wrapped
    else:
        full_w, full_h = img_w, img_h

    gx0_abs = off_x + gx0
    gy0_abs = off_y + gy0
    gx1_abs = gx0_abs + grid_w
    gy1_abs = gy0_abs + grid_h
    rx0_abs = off_x + outer_pad
    cy0_abs = off_y + outer_pad

    grid_box_t = (int(gx0_abs), int(gy0_abs), int(gx1_abs), int(gy1_abs))
    row_box_t = (int(rx0_abs), int(gy0_abs), int(gx0_abs), int(gy1_abs))
    col_box_t = (int(gx0_abs), int(cy0_abs), int(gx1_abs), int(gy0_abs))

    apply_cam = (style == "paper_handwritten" and rng.random() < 0.70) or (
        camera_photo_prob > 0.0 and rng.random() < camera_photo_prob
    )
    if apply_cam:
        canvas, grid_box_t, row_box_t, col_box_t = _apply_camera_photo_effect(
            canvas,
            grid_box_t,
            row_box_t,
            col_box_t,
            rng,
            is_lcd=(use_7seg or (style != "paper_handwritten" and rng.random() < 0.25)),
        )

    # Mild screenshot/compression artifacts on 35% of boards (or always moderate JPEG for camera)
    if apply_cam or rng.random() < 0.35:
        if not apply_cam and rng.random() < 0.5:
            canvas = cv2.GaussianBlur(canvas, (3, 3), float(rng.uniform(0.35, 0.70)))
        q = int(rng.integers(64, 92) if apply_cam else rng.integers(72, 95))
        _, enc = cv2.imencode(".jpg", canvas, [cv2.IMWRITE_JPEG_QUALITY, q])
        canvas = cv2.imdecode(enc, cv2.IMREAD_COLOR)

    full_h, full_w = canvas.shape[:2]
    return {
        "image": canvas,
        "R": R,
        "C": C,
        "row_clues": row_clues,
        "col_clues": col_clues,
        "gt_text": _format_gt_txt(R, C, row_clues, col_clues),
        "crops": digit_crops,
        "labels": digit_labels,
        "style": style,
        "layout": {
            "img_w": int(full_w),
            "img_h": int(full_h),
            "grid_box": list(grid_box_t),
            "row_box": list(row_box_t),
            "col_box": list(col_box_t),
        },
    }


def _sample_balanced_board_crops(
    crops: List[np.ndarray], labels: List[int], max_keep: int, rng: np.random.Generator
) -> List[Tuple[np.ndarray, int]]:
    """Keep up to `max_keep` digit crops per board, downsampling frequent '1'/'2' gently for class balance."""
    if len(labels) <= max_keep:
        return list(zip(crops, labels))
    indices = np.arange(len(labels))
    # Prioritize rarer digits ('0' strongly boosted; 3..9 moderately boosted over abundant '1'/'2')
    weights = np.array(
        [8.0 if y == 0 else (0.45 if y == 1 else (0.75 if y == 2 else 1.5)) for y in labels],
        dtype=np.float64,
    )
    probs = weights / np.sum(weights)
    chosen = rng.choice(indices, size=max_keep, replace=False, p=probs)
    return [(crops[int(i)], int(labels[int(i)])) for i in chosen]


def _render_synthetic_crops_only(
    rng: np.random.Generator,
    font_paths: List[str],
    max_dim: int,
    n_crops: int,
    force_digit: Optional[int] = None,
) -> List[Tuple[np.ndarray, int]]:
    """Fast local clue-crop synthesizer matching `render_synthetic_puzzle` styles without full-board canvas."""
    max_clue = max(_sample_grid_dims(rng, max_dim))

    if max_clue <= 10:
        cell_px = int(rng.integers(24, 42))
    elif max_clue <= 22:
        cell_px = int(rng.integers(18, 30))
    else:
        cell_px = int(rng.integers(13, 21))

    font_path = _pick_weighted_font(font_paths, rng)
    font_px = max(8, int(round(cell_px * float(rng.uniform(0.50, 0.72)))))
    bold_bias = int(rng.choice([-1, 0, 0, 1]))
    use_7seg = rng.random() < 0.06
    apply_blur = rng.random() < 0.35
    thr = int(rng.integers(85, 145))

    out: List[Tuple[np.ndarray, int]] = []
    attempts = 0
    max_attempts = max(8, n_crops * 4 + 4)
    while len(out) < n_crops and attempts < max_attempts:
        attempts += 1
        if force_digit is not None:
            num_str = str(int(force_digit))
        else:
            u = rng.random()
            if u < 0.10:
                num_str = "0"
            elif max_clue >= 10 and u < 0.48:
                num_str = str(int(rng.integers(10, max_clue + 1)))
            else:
                num_str = str(int(rng.integers(1, min(10, max_clue + 1))))
        for ch in num_str:
            cmask, cw, ch_h = _render_7seg_digit_mask(ch, font_px, bold_bias) if use_7seg else _render_digit_mask(ch, font_path, font_px, bold_bias)
            work = cmask
            if apply_blur and work.shape[0] >= 5 and work.shape[1] >= 3:
                pad_w = cv2.copyMakeBorder(work, 2, 2, 2, 2, cv2.BORDER_CONSTANT, value=0)
                work = cv2.GaussianBlur(pad_w, (3, 3), float(rng.uniform(0.35, 0.70)))
            crop = _tight_soft_or_bin_crop(work, rng, thr=thr)
            if crop is not None:
                out.append((_maybe_border_or_strike_u8(crop, rng), int(ch)))
                if len(out) >= n_crops:
                    break
        if len(out) == 0 or force_digit is not None:
            font_path = _pick_weighted_font(font_paths, rng)
            font_px = max(8, int(round(int(rng.integers(13, 36)) * float(rng.uniform(0.50, 0.72)))))
            bold_bias = int(rng.choice([-1, 0, 0, 1]))
            use_7seg = rng.random() < 0.06
            apply_blur = rng.random() < 0.35
    return out


def generate_split_dataset(
    out_dir: str = DEFAULT_SYNTH_OUT_DIR,
    n_train: int = 40000,
    n_test: int = 10000,
    max_dim: int = 45,
    max_crops_per_board: Optional[int] = None,
    target_train_crops: int = 40000,
    target_test_crops: int = 10000,
    max_saved_pngs: Optional[int] = 300,
    handwritten_per_digit: int = 0,
    camera_photo_prob: float = 0.28,
    seed: int = 2026,
    log_cb: Optional[Callable[[str], None]] = print,
    progress_cb: Optional[Callable[[float, str], None]] = None,
) -> Dict[str, object]:
    """Generate full-board multi-crop synthetic `train/` and `test/` splits with font-level separation."""
    rng = np.random.default_rng(seed)
    fonts = discover_digit_fonts()
    if fonts:
        perm_f = rng.permutation(len(fonts))
        fonts = [fonts[int(i)] for i in perm_f]
    if len(fonts) >= 5:
        n_test_fonts = max(1, int(round(0.20 * len(fonts))))
        test_fonts = fonts[:n_test_fonts]
        train_fonts = fonts[n_test_fonts:]
    else:
        train_fonts = fonts
        test_fonts = fonts

    hw_bank = load_handwritten_digit_bank(per_digit=handwritten_per_digit, seed=seed, log_cb=log_cb) if handwritten_per_digit > 0 else None

    if log_cb:
        log_cb(
            f"Discovered {len(fonts)} valid system fonts "
            f"(train_fonts={len(train_fonts)}, heldout test_fonts={len(test_fonts)}, "
            f"camera_photo_prob={camera_photo_prob:.2f})."
        )

    summary: Dict[str, object] = {
        "out_dir": out_dir,
        "fonts_count": len(fonts),
        "train_fonts": len(train_fonts),
        "test_fonts": len(test_fonts),
        "camera_photo_prob": float(camera_photo_prob),
        "handwritten_crops_added": 0,
    }

    for split_idx, (split_name, count) in enumerate((("train", n_train), ("test", n_test))):
        split_dir = os.path.join(out_dir, split_name)
        os.makedirs(split_dir, exist_ok=True)
        for old in os.listdir(split_dir):
            if old.startswith("synth_") and old.endswith((".png", ".txt")):
                os.remove(os.path.join(split_dir, old))

        split_fonts = train_fonts if split_name == "train" else test_fonts
        split_hw_masks = (hw_bank["train_masks"] if split_name == "train" else hw_bank["test_masks"]) if hw_bank else None
        split_hw_crops = (hw_bank["train_crops"] if split_name == "train" else hw_bank["test_crops"]) if hw_bank else []

        target_cap = max(1, target_train_crops if split_name == "train" else target_test_crops)
        total_cap = target_cap + len(split_hw_crops)
        min_pngs = min(count, max_saved_pngs) if max_saved_pngs is not None else count
        eff_per_board = (
            max_crops_per_board
            if max_crops_per_board is not None
            else max(1, min(96, int(np.ceil(target_cap / float(max(1, min_pngs))))))
        )
        max_alloc = total_cap if max_crops_per_board is None else max(total_cap, count * eff_per_board + len(split_hw_crops))
        feat_arr = np.empty((max_alloc, 1044), dtype=np.float32)
        crops_u8_arr = np.empty((max_alloc, 28, 28), dtype=np.uint8)
        lbl_arr = np.empty((max_alloc,), dtype=np.int32)
        is_hw_arr = np.zeros((max_alloc,), dtype=np.uint8)
        write_pos = 0
        zero_count = 0
        zero_target = int(np.ceil(0.085 * target_cap))

        feat_cache: Dict[Tuple[int, int, int, bytes], np.ndarray] = {}
        saved_pngs = 0
        boards_rendered = 0
        layout_records: List[Dict[str, object]] = []
        max_boards = max(min_pngs, count, target_cap)

        def _append_crops(
            sampled_list: List[Tuple[np.ndarray, int]],
            allow_non_zero: bool = True,
            bypass_cap: bool = False,
            hw_flag: int = 0,
        ) -> int:
            nonlocal write_pos, zero_count
            added = 0
            for crop_u8, lbl in sampled_list:
                if write_pos >= max_alloc:
                    break
                reserve_zero = max(0, zero_target - zero_count)
                if (not bypass_cap) and lbl != 0 and (not allow_non_zero or (write_pos + reserve_zero) >= target_cap):
                    continue
                key = (crop_u8.shape[0], crop_u8.shape[1], lbl, crop_u8.tobytes())
                vec = feat_cache.get(key)
                if vec is None:
                    vec = extract_digit_features(crop_u8)
                    if len(feat_cache) < 16000:
                        feat_cache[key] = vec
                c28 = prepare_cnn_digit_canvas(crop_u8, size=28)
                if c28 is None:
                    c28 = cv2.resize(crop_u8, (28, 28), interpolation=cv2.INTER_AREA)
                feat_arr[write_pos] = vec
                crops_u8_arr[write_pos] = c28
                lbl_arr[write_pos] = lbl
                is_hw_arr[write_pos] = hw_flag
                write_pos += 1
                added += 1
                if lbl == 0:
                    zero_count += 1
            return added

        while (write_pos < target_cap or saved_pngs < min_pngs) and boards_rendered < max_boards:
            boards_rendered += 1
            item = render_synthetic_puzzle(
                rng,
                split_fonts,
                max_dim=max_dim,
                camera_photo_prob=camera_photo_prob,
                hw_digit_masks=split_hw_masks,
            )
            if max_saved_pngs is None or saved_pngs < max_saved_pngs:
                saved_pngs += 1
                stem = f"synth_{saved_pngs:05d}"
                cv2.imwrite(os.path.join(split_dir, f"{stem}.png"), item["image"])
                with open(os.path.join(split_dir, f"{stem}.txt"), "w", encoding="utf-8") as f:
                    f.write(str(item["gt_text"]))
                layout_records.append({"file": f"{stem}.png", "style": item["style"], **item["layout"]})

            if write_pos < target_cap:
                sampled = _sample_balanced_board_crops(item["crops"], item["labels"], eff_per_board, rng)
                _append_crops(sampled, allow_non_zero=True)

            if boards_rendered % 250 == 0 or (write_pos >= target_cap and saved_pngs >= min_pngs):
                if log_cb:
                    log_cb(
                        f"  [{split_name}] {boards_rendered} full boards "
                        f"({write_pos}/{target_cap} crops, zeros={zero_count}, {saved_pngs} PNGs)..."
                    )
                if progress_cb:
                    frac = 0.5 * split_idx + 0.5 * min(1.0, write_pos / float(max(1, target_cap)))
                    progress_cb(frac, f"Dang sinh {split_name}: {write_pos}/{target_cap} crops...")

        topup_rounds = 0
        while zero_count < zero_target and write_pos < target_cap and topup_rounds < target_cap:
            topup_rounds += 1
            need_z = min(64, zero_target - zero_count, target_cap - write_pos)
            _append_crops(_render_synthetic_crops_only(rng, split_fonts, max_dim=max_dim, n_crops=need_z, force_digit=0), allow_non_zero=False)

        topup_rounds = 0
        while write_pos < target_cap and topup_rounds < target_cap:
            topup_rounds += 1
            need = min(64, target_cap - write_pos)
            _append_crops(_render_synthetic_crops_only(rng, split_fonts, max_dim=max_dim, n_crops=need), allow_non_zero=True)

        if split_hw_crops:
            added_hw = _append_crops(split_hw_crops, allow_non_zero=True, bypass_cap=True, hw_flag=1)
            summary["handwritten_crops_added"] = int(summary["handwritten_crops_added"]) + int(added_hw)

        feat_cache.clear()
        feat_out = feat_arr[:write_pos]
        crops_u8_out = crops_u8_arr[:write_pos]
        lbl_out = lbl_arr[:write_pos]
        hw_out = is_hw_arr[:write_pos]
        np.savez(
            os.path.join(split_dir, "synth_crops.npz"),
            features=feat_out,
            crops_u8=crops_u8_out,
            labels=lbl_out,
            is_handwritten=hw_out,
        )
        with open(os.path.join(split_dir, "layout_manifest.json"), "w", encoding="utf-8") as lf:
            json.dump(layout_records, lf, indent=2)
        zero_ratio = round(float(zero_count) / float(max(1, write_pos)), 4)
        summary[f"{split_name}_boards"] = boards_rendered
        summary[f"{split_name}_digits"] = int(write_pos)
        summary[f"{split_name}_pngs"] = saved_pngs
        summary[f"{split_name}_zeros"] = int(zero_count)
        summary[f"{split_name}_zero_ratio"] = zero_ratio
        if log_cb:
            log_cb(
                f"  Generated {split_name}: {boards_rendered} full boards ({saved_pngs} PNG/TXT), "
                f"{write_pos} crops (digit 0: {zero_count} = {100*zero_ratio:.1f}%) -> {split_dir}"
            )

    meta = {
        "schema_v": 4,
        "n_train": int(n_train),
        "n_test": int(n_test),
        "target_train_crops": int(target_train_crops),
        "target_test_crops": int(target_test_crops),
        "handwritten_per_digit": int(handwritten_per_digit),
        "camera_photo_prob": float(camera_photo_prob),
        "max_dim": int(max_dim),
        "max_saved_pngs": int(max_saved_pngs) if max_saved_pngs is not None else None,
        "seed": int(seed),
        **{k: v for k, v in summary.items() if k != "out_dir"},
    }
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, "meta.json"), "w", encoding="utf-8") as mf:
        json.dump(meta, mf, indent=2)

    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate synthetic Nonogram train + test dataset.")
    parser.add_argument("--out-dir", default=DEFAULT_SYNTH_OUT_DIR)
    parser.add_argument("--n-train", type=int, default=40000)
    parser.add_argument("--n-test", type=int, default=10000)
    parser.add_argument("--max-dim", type=int, default=45)
    parser.add_argument("--target-train-crops", type=int, default=40000)
    parser.add_argument("--target-test-crops", type=int, default=10000)
    parser.add_argument("--handwritten-per-digit", type=int, default=0)
    parser.add_argument("--camera-photo-prob", type=float, default=0.28)
    parser.add_argument("--max-saved-pngs", type=int, default=300, help="0 = save PNG/TXT for all boards")
    parser.add_argument("--max-crops-per-board", type=int, default=0, help="0 = auto balance for dataset size")
    parser.add_argument("--seed", type=int, default=2026)
    args = parser.parse_args()
    generate_split_dataset(
        out_dir=args.out_dir,
        n_train=args.n_train,
        n_test=args.n_test,
        max_dim=min(45, max(5, args.max_dim)),
        max_crops_per_board=(args.max_crops_per_board if args.max_crops_per_board > 0 else None),
        target_train_crops=args.target_train_crops,
        target_test_crops=args.target_test_crops,
        max_saved_pngs=(args.max_saved_pngs if args.max_saved_pngs > 0 else None),
        handwritten_per_digit=max(0, args.handwritten_per_digit),
        camera_photo_prob=max(0.0, min(1.0, args.camera_photo_prob)),
        seed=args.seed,
    )


if __name__ == "__main__":
    main()
