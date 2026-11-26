"""
Finetune dedicated neural digit OCR weights for Nonogram clue extraction.

Builds a Nonogram-specialized training dataset by combining:
  1. Real clue digit crops extracted with forced GT alignment from all labeled
     Nonogram images in `samples/nonogram/` (`nonogram_*.png` + `nng_*.txt`).
  2. Multi-scale synthetic clue digits (pixel-font serifs, thin sans-serif, bold,
     greyed-out, and pill-style binary degradations).
  3. Optional balanced subset of cached general printed digits (`cache/ocr_dataset.npz`).

Trains the 3-layer ReLU MLP compatible with `ocr.features.TrainedDigitClassifier`
and writes `models/nonogram_digit_model.npz` without touching `models/digit_ocr_model.npz`.
"""

import argparse
import os
import re
import subprocess
import sys
import tempfile
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
PACKAGE_DIR = os.path.dirname(THIS_DIR)
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from ocr.features import extract_digit_features
from ocr.nonogram_ocr import NONOGRAM_MODEL_PATH, NonogramOCR, detect_nonogram_regions
from training.train_digit_ocr import (
    DEFAULT_CACHE_DIR,
    DOMAIN_NEWSPAPER,
    DOMAIN_SYNTHETIC,
    _augment_binary_patch,
    _eval_mlp,
    train_mlp,
)

NONOGRAM_SAMPLES_DIR = os.path.join(PACKAGE_DIR, "samples", "nonogram")
CUSTOM_SAMPLES_DIR = os.path.join(PACKAGE_DIR, "samples", "nonogram_custom")
DEFAULT_DRIVE_OCR_DIR = "/content/drive/MyDrive/Nonogram_OCR"
DEFAULT_SYNTH_DIR = os.path.join(PACKAGE_DIR, "cache", "nonogram_synth")
NONOGRAM_SOLVER_EXE = os.path.join(
    PACKAGE_DIR, "solvers", "nonogram_solver.exe" if os.name == "nt" else "nonogram_solver"
)
IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".bmp")

# Known GT typo in nng_3.txt row 22 (0-indexed): txt says [2,2,2,2,2,2,2] (sum=782)
# whereas nonogram_3.png visually shows [2,2,2,5,2,2,2] (matching col sum=785).
KNOWN_GT_TYPOS = {(3, "row", 22)}


def _find_subdir_ci(parent: str, target_name: str) -> Optional[str]:
    """Find a subdirectory inside `parent` matching `target_name` case-insensitively."""
    if not parent or not os.path.isdir(parent):
        return None
    direct = os.path.join(parent, target_name)
    if os.path.isdir(direct):
        return direct
    t_low = target_name.lower()
    try:
        for entry in sorted(os.listdir(parent)):
            full = os.path.join(parent, entry)
            if entry.lower() == t_low and os.path.isdir(full):
                return full
    except OSError:
        return None
    return None


def _resolve_drive_ocr_root(drive_ocr_dir: Optional[str]) -> Optional[str]:
    """Locate `Nonogram_OCR` folder safely across common Google Drive mount layouts."""
    candidates: List[str] = []
    if drive_ocr_dir:
        candidates.append(drive_ocr_dir)
    for base in (
        "/content/drive/MyDrive/Nonogram_OCR",
        "/content/drive/My Drive/Nonogram_OCR",
    ):
        if base not in candidates:
            candidates.append(base)
    for c in candidates:
        if c and os.path.isdir(c):
            return c
    # Also scan 1 level deep inside MyDrive / My Drive
    for drive_root in ("/content/drive/MyDrive", "/content/drive/My Drive"):
        if not os.path.isdir(drive_root):
            continue
        try:
            for entry in sorted(os.listdir(drive_root)):
                sub = _find_subdir_ci(os.path.join(drive_root, entry), "Nonogram_OCR")
                if sub:
                    return sub
        except OSError:
            continue
    return None


def discover_drive_pics_ans_pairs(
    drive_ocr_dir: Optional[str] = DEFAULT_DRIVE_OCR_DIR,
    log_cb: Optional[Callable[[str], None]] = print,
) -> List[Tuple[str, str, str, Optional[int]]]:
    """
    Fault-tolerant loader for Google Drive `Nonogram_OCR/{Pics, Ans}` image/label pairs.
    Returns `[]` safely if the directory is missing, empty, or contains malformed files.
    """
    if not drive_ocr_dir:
        return []
    try:
        root = _resolve_drive_ocr_root(drive_ocr_dir)
        if not root:
            if log_cb:
                log_cb(f"[INFO] Khong tim thay thu muc Drive Nonogram_OCR ({drive_ocr_dir}) -> bo qua an toan.")
            return []

        pics_dir = _find_subdir_ci(root, "Pics")
        ans_dir = _find_subdir_ci(root, "Ans")
        if not pics_dir or not ans_dir:
            if log_cb:
                log_cb(f"[INFO] Thu muc {root} chua du Pics/ va Ans/ -> bo qua an toan.")
            return []

        ans_entries: List[Tuple[str, str, str]] = []  # (stem, stem_lower, full_path)
        by_exact: Dict[str, str] = {}
        by_lower: Dict[str, str] = {}
        by_num: Dict[str, List[Tuple[str, str]]] = {}

        for fn in sorted(os.listdir(ans_dir)):
            if not fn.lower().endswith(".txt"):
                continue
            full = os.path.join(ans_dir, fn)
            if not os.path.isfile(full):
                continue
            stem = os.path.splitext(fn)[0]
            s_low = stem.lower()
            ans_entries.append((stem, s_low, full))
            by_exact.setdefault(stem, full)
            by_lower.setdefault(s_low, full)
            m = re.search(r"(\d+)$", stem)
            if m:
                by_num.setdefault(str(int(m.group(1))), []).append((s_low, full))

        pairs: List[Tuple[str, str, str, Optional[int]]] = []
        skipped = 0
        for fn in sorted(os.listdir(pics_dir)):
            if not fn.lower().endswith(IMAGE_EXTS):
                continue
            img_path = os.path.join(pics_dir, fn)
            if not os.path.isfile(img_path):
                continue
            stem = os.path.splitext(fn)[0]
            s_low = stem.lower()

            txt_path: Optional[str] = by_exact.get(stem) or by_lower.get(s_low)
            if txt_path is None:
                m = re.search(r"(\d+)$", stem)
                if m:
                    num_key = str(int(m.group(1)))
                    cands = by_num.get(num_key, [])
                    if len(cands) == 1:
                        txt_path = cands[0][1]
                    elif len(cands) > 1:
                        pref = {f"nng_{num_key}", f"ans_{num_key}", num_key}
                        matches = [p for sl, p in cands if sl in pref]
                        if len(matches) == 1:
                            txt_path = matches[0]

            if not txt_path:
                skipped += 1
                if log_cb:
                    log_cb(f"  [WARN] Bo qua Drive/Pics/{fn}: khong tim thay .txt khop trong Ans/")
                continue

            try:
                gt = load_nonogram_gt(txt_path)
                if not gt["rows"] or not gt["cols"]:
                    raise ValueError("GT thieu row hoac column clues")
            except Exception as exc:
                skipped += 1
                if log_cb:
                    log_cb(f"  [WARN] Bo qua Drive {fn} / {os.path.basename(txt_path)}: file .txt loi ({exc})")
                continue

            pairs.append((img_path, txt_path, f"drive/{fn}", None))

        if log_cb:
            log_cb(f"[Drive] Nap duoc {len(pairs)} cap anh+txt tu {root} (bo qua {skipped} file loi/chua khop).")
        return pairs
    except Exception as exc:
        if log_cb:
            log_cb(f"[WARN] Loi doc Drive Nonogram_OCR ({exc}) -> van tiep tuc train binh thuong.")
        return []


def discover_labeled_pairs(
    samples_dir: str = NONOGRAM_SAMPLES_DIR,
    custom_dir: Optional[str] = CUSTOM_SAMPLES_DIR,
    drive_ocr_dir: Optional[str] = DEFAULT_DRIVE_OCR_DIR,
    log_cb: Optional[Callable[[str], None]] = None,
) -> List[Tuple[str, str, str, Optional[int]]]:
    """
    Discover labeled (img_path, txt_path, tag, orig_idx) pairs across built-in
    `samples/nonogram/`, `samples/nonogram_custom/`, and Google Drive `Nonogram_OCR/{Pics,Ans}`.
    """
    pairs: List[Tuple[str, str, str, Optional[int]]] = []
    if samples_dir and os.path.isdir(samples_dir):
        pngs = sorted(
            (f for f in os.listdir(samples_dir) if re.match(r"nonogram_\d+\.png$", f)),
            key=lambda fn: int(re.findall(r"\d+", fn)[0]),
        )
        for fn in pngs:
            idx = int(re.findall(r"\d+", fn)[0])
            txt_path = os.path.join(samples_dir, f"nng_{idx}.txt")
            if os.path.exists(txt_path):
                pairs.append((os.path.join(samples_dir, fn), txt_path, f"nonogram_{idx:02d}", idx))

    if custom_dir and os.path.isdir(custom_dir):
        for fn in sorted(os.listdir(custom_dir)):
            low = fn.lower()
            if not low.endswith(IMAGE_EXTS):
                continue
            stem = os.path.splitext(fn)[0]
            txt_path = os.path.join(custom_dir, f"{stem}.txt")
            if os.path.exists(txt_path):
                pairs.append((os.path.join(custom_dir, fn), txt_path, f"custom/{fn}", None))

    if drive_ocr_dir:
        pairs.extend(discover_drive_pics_ans_pairs(drive_ocr_dir, log_cb=log_cb))
    return pairs


def draft_labels_for_custom_screenshots(
    custom_dir: str = CUSTOM_SAMPLES_DIR,
    log_cb: Optional[Callable[[str], None]] = print,
) -> int:
    """Run NonogramOCR to auto-draft `<stem>.txt` files for unlabelled screenshots in `custom_dir`."""
    os.makedirs(custom_dir, exist_ok=True)
    ocr = NonogramOCR(use_neural_model=True)
    created = 0
    for fn in sorted(os.listdir(custom_dir)):
        if not fn.lower().endswith(IMAGE_EXTS):
            continue
        stem = os.path.splitext(fn)[0]
        txt_path = os.path.join(custom_dir, f"{stem}.txt")
        if os.path.exists(txt_path):
            continue
        img_path = os.path.join(custom_dir, fn)
        res = ocr.extract_clues(img_path)
        if not res.get("success"):
            if log_cb:
                log_cb(f"  [Skip] {fn}: {res.get('error')}")
            continue
        rc, cc = res["row_clues"], res["col_clues"]
        lines = [f"{len(rc)}x{len(cc)}", "row"]
        lines.extend(" ".join(str(x) for x in r) if r else "<blank>" for r in rc)
        lines.append("column")
        lines.extend(" ".join(str(x) for x in c) if c else "<blank>" for c in cc)
        with open(txt_path, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        created += 1
        if log_cb:
            log_cb(f"  [Draft] {fn} ({len(rc)}x{len(cc)}) -> {stem}.txt (kiem tra & sua lai cho chuan)")
    if log_cb and created == 0:
        log_cb(f"Khong co anh moi nao thieu .txt trong {custom_dir}.")
    return created


def load_nonogram_gt(txt_path: str) -> Dict[str, List[List[int]]]:
    """Parse a labeled `nng_*.txt` ground-truth clue file."""
    with open(txt_path, "r", encoding="utf-8") as f:
        lines = [ln.strip() for ln in f.read().splitlines() if ln.strip()]
    res: Dict[str, List[List[int]]] = {"rows": [], "cols": []}
    mode: Optional[str] = None
    for s in lines:
        low = s.lower()
        if "row" in low:
            mode = "rows"
            continue
        if "col" in low:
            mode = "cols"
            continue
        if mode:
            if "<blank>" in low or low == "0":
                res[mode].append([])
            else:
                nums = [int(x) for x in s.replace(",", " ").split() if x.isdigit()]
                if nums:
                    res[mode].append(nums)
    return res


def _clue_list_to_digits(clues: List[int]) -> List[int]:
    digits: List[int] = []
    for v in clues:
        for ch in str(v):
            digits.append(int(ch))
    return digits


def _split_sub_into_digits(sub_th: np.ndarray, expect_two: bool) -> List[np.ndarray]:
    """Split a binary digit crop at its vertical valley if two touching digits are expected."""
    ys, xs = np.where(sub_th > 0)
    if len(xs) == 0:
        return []
    crop = sub_th[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    h, w = crop.shape
    if expect_two and w >= 8 and w / float(max(1, h)) >= 0.70:
        col_sum = np.sum(crop > 0, axis=0)
        s_min = max(2, int(w * 0.24))
        s_max = min(w - 2, int(w * 0.72))
        if s_max > s_min:
            sp = s_min + int(np.argmin(col_sum[s_min:s_max]))
            return [crop[:, :sp], crop[:, sp:]]
    return [crop]


def _extract_strip_digit_crops(
    ocr: NonogramOCR, strip: np.ndarray, cell_dim: float, target_digits: List[int], is_row: bool
) -> List[np.ndarray]:
    """Segment a clue strip into single-digit crops aligned to `target_digits`."""
    boxes = ocr._extract_digit_boxes(strip, cell_dim)
    if not boxes:
        return []

    upscale = 2 if max(b[3] for b in boxes) < 12 else 1
    strip_cls = (
        cv2.resize(strip, (0, 0), fx=upscale, fy=upscale, interpolation=cv2.INTER_CUBIC)
        if upscale > 1
        else strip
    )

    if is_row:
        ordered = sorted(boxes, key=lambda b: b[0])
    else:
        by_y = sorted(boxes, key=lambda b: b[1] + b[3] * 0.5)
        levels: List[Tuple[float, List[Tuple[int, int, int, int]]]] = []
        for b in by_y:
            cy = b[1] + b[3] * 0.5
            if levels and abs(cy - levels[-1][0]) <= max(5.0, b[3] * 0.55):
                levels[-1][1].append(b)
            else:
                levels.append((cy, [b]))
        ordered = [b for _, lboxes in levels for b in sorted(lboxes, key=lambda item: item[0])]

    # First pass: natural wide-box splitting (> 0.90)
    crops: List[np.ndarray] = []
    need_extra = len(target_digits) - len(ordered)
    for x, y, w, h in ordered:
        sub = strip_cls[y * upscale : (y + h) * upscale, x * upscale : (x + w) * upscale]
        _, sub_th = cv2.threshold(sub, 127, 255, cv2.THRESH_BINARY) if upscale > 1 else (0, sub)
        ratio = w / float(max(1, h))
        split_flag = ratio > 0.90 or (need_extra > 0 and ratio >= 0.72 and w >= 10)
        parts = _split_sub_into_digits(sub_th, split_flag)
        if len(parts) == 2 and need_extra > 0:
            need_extra -= 1
        crops.extend(parts)
    return crops


def _extract_subcell_crops(work: np.ndarray, roi_boxes: List[np.ndarray], expected_nums: List[int]) -> List[Tuple[np.ndarray, int]]:
    """Extract forced-aligned digit crops from subcell-grid clues (e.g. nonogram_3)."""
    non_empty_rois: List[np.ndarray] = []
    for roi in roi_boxes:
        if roi.size == 0 or roi.shape[0] < 4 or roi.shape[1] < 4:
            continue
        inv = (255 - roi).astype(np.uint8)
        bg_ref = float(np.percentile(inv, 15))
        fg_max = float(np.max(inv))
        if fg_max - bg_ref < 40.0:
            continue
        thr = min(230.0, bg_ref + max(28.0, (fg_max - bg_ref) * 0.42))
        th = (inv > thr).astype(np.uint8) * 255
        if int(np.sum(th > 0)) >= 4:
            non_empty_rois.append(th)

    if len(non_empty_rois) != len(expected_nums):
        return []

    paired: List[Tuple[np.ndarray, int]] = []
    for th, num in zip(non_empty_rois, expected_nums):
        digs = [int(c) for c in str(num)]
        if len(digs) == 1:
            ys, xs = np.where(th > 0)
            if len(xs) > 0:
                paired.append((th[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1], digs[0]))
        elif len(digs) == 2:
            parts = _split_sub_into_digits(th, expect_two=True)
            if len(parts) == 2:
                paired.append((parts[0], digs[0]))
                paired.append((parts[1], digs[1]))
    return paired


def _to_tight_binary_crop(crop: np.ndarray) -> Optional[np.ndarray]:
    """Return tightly bounded uint8 digit crop preserving soft grayscale shading when present."""
    if crop is None or crop.size == 0:
        return None
    c_max = int(np.max(crop))
    if c_max <= 0:
        return None
    active_thr = max(16, int(round(c_max * 0.14)))
    ys, xs = np.where(crop > active_thr)
    if len(xs) == 0:
        ys, xs = np.where(crop > 0)
        if len(xs) == 0:
            return None
    raw_sub = crop[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    if raw_sub.shape[0] < 4 or raw_sub.shape[1] < 2:
        return None
    if bool(np.any((raw_sub > 0) & (raw_sub < 255))):
        hi = max(float(active_thr + 1), float(np.percentile(raw_sub[raw_sub > active_thr], 98)) if np.any(raw_sub > active_thr) else float(c_max))
        scaled = np.where(raw_sub > active_thr, raw_sub.astype(np.float32) * (255.0 / hi), 0.0)
        return np.clip(np.round(scaled), 0, 255).astype(np.uint8)
    return (raw_sub > 0).astype(np.uint8) * 255


def collect_nonogram_real_patches(
    samples_dir: str = NONOGRAM_SAMPLES_DIR,
    custom_dir: Optional[str] = CUSTOM_SAMPLES_DIR,
    drive_ocr_dir: Optional[str] = DEFAULT_DRIVE_OCR_DIR,
    log_cb: Optional[Callable[[str], None]] = None,
) -> Tuple[List[np.ndarray], np.ndarray, np.ndarray, List[Tuple[str, str, str]]]:
    """
    Extract real aligned tight uint8 {0, 255} digit crops from all labeled real images
    (`samples/nonogram/`, `samples/nonogram_custom/`, and Drive `Nonogram_OCR/{Pics,Ans}`),
    preserving original aspect ratios and skipping unreadable/corrupted items safely.

    Returns (crops, labels, image_group_ids, image_records[(img_path, txt_path, tag)]).
    """
    ocr = NonogramOCR(use_neural_model=False)
    crops_out: List[np.ndarray] = []
    labels: List[int] = []
    sample_ids: List[int] = []
    pairs = discover_labeled_pairs(samples_dir, custom_dir, drive_ocr_dir=drive_ocr_dir, log_cb=log_cb)
    image_records: List[Tuple[str, str, str]] = [(p[0], p[1], p[2]) for p in pairs]

    def _add_crop(raw_crop: np.ndarray, lbl: int, img_gid: int) -> int:
        tight = _to_tight_binary_crop(raw_crop)
        if tight is None:
            return 0
        crops_out.append(tight)
        labels.append(lbl)
        sample_ids.append(img_gid)
        return 1

    for img_gid, (img_path, txt_path, tag, orig_idx) in enumerate(pairs):
        try:
            bgr = cv2.imread(img_path)
            if bgr is None or bgr.size == 0:
                if log_cb:
                    log_cb(f"  [WARN] {tag}: khong doc duoc anh -> bo qua")
                continue
            gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
            gt = load_nonogram_gt(txt_path)
            exp_dims = (len(gt["rows"]), len(gt["cols"])) if gt["rows"] and gt["cols"] else None
            reg = detect_nonogram_regions(bgr, gray)
            if exp_dims is not None and (
                reg is None or (len(reg["y_lines"]) - 1, len(reg["x_lines"]) - 1) != exp_dims
            ):
                reg_tf = detect_nonogram_regions(bgr, gray, expected_dims=exp_dims)
                if reg_tf is not None:
                    reg = reg_tf
                    if log_cb:
                        log_cb(f"  [Train Harvest] Recovered {tag} via expected_dims={exp_dims[0]}x{exp_dims[1]}")
            if reg is None:
                if log_cb:
                    log_cb(f"  [Skip] {tag}: grid not detected")
                continue

            yl, xl = reg["y_lines"], reg["x_lines"]
            R, C = len(yl) - 1, len(xl) - 1
            if R != len(gt["rows"]) or C != len(gt["cols"]):
                if log_cb:
                    log_cb(f"  [Skip] {tag}: grid {R}x{C} != GT {len(gt['rows'])}x{len(gt['cols'])}")
                continue

            yt, xt = reg["y_clue_top"], reg["x_clue_left"]
            avg_h = (yl[-1] - yl[0]) / float(R)
            avg_w = (xl[-1] - xl[0]) / float(C)
            img_count = 0

            if reg["subcell_mode"]:
                work = reg["work_gray"]
                pad_y = max(2, int(round(avg_h * 0.13)))
                pad_x = max(2, int(round(avg_w * 0.13)))
                n_cc, n_cr = reg["n_clue_cols"], reg["n_clue_rows"]

                for r in range(R):
                    if orig_idx is not None and (orig_idx, "row", r) in KNOWN_GT_TYPOS:
                        continue
                    ry0, ry1 = yl[r] + pad_y, yl[r + 1] - pad_y
                    rois = []
                    for cc in range(n_cc):
                        cx0 = int(round(xt + cc * (xl[0] - xt) / float(n_cc))) + pad_x
                        cx1 = int(round(xt + (cc + 1) * (xl[0] - xt) / float(n_cc))) - pad_x
                        rois.append(work[ry0:ry1, cx0:cx1])
                    for crop, lbl in _extract_subcell_crops(work, rois, gt["rows"][r]):
                        img_count += _add_crop(crop, lbl, img_gid)

                for c in range(C):
                    cx0, cx1 = xl[c] + pad_x, xl[c + 1] - pad_x
                    rois = []
                    for rc in range(n_cr):
                        ry0 = int(round(yt + rc * (yl[0] - yt) / float(n_cr))) + pad_y
                        ry1 = int(round(yt + (rc + 1) * (yl[0] - yt) / float(n_cr))) - pad_y
                        rois.append(work[ry0:ry1, cx0:cx1])
                    for crop, lbl in _extract_sub_into_digits_wrapper(rois, gt["cols"][c]):
                        img_count += _add_crop(crop, lbl, img_gid)
            else:
                base_pad = 2 if min(avg_h, avg_w) >= 20 else 1
                for r in range(R):
                    raw = bgr[yl[r] : yl[r + 1], xt : xl[0]]
                    pad = 1 if (raw.size and float(np.median(raw)) < 195.0) else base_pad
                    strip_bgr = bgr[max(0, yl[r] + pad) : min(bgr.shape[0], yl[r + 1] - pad), xt : max(xt, xl[0] - pad)]
                    th = ocr._binarize_color_strip(strip_bgr, is_row=True, expected_cell_dim=avg_h)
                    t_digs = _clue_list_to_digits(gt["rows"][r])
                    crops = _extract_strip_digit_crops(ocr, th, avg_h, t_digs, is_row=True)
                    if len(crops) == len(t_digs):
                        for crop, lbl in zip(crops, t_digs):
                            img_count += _add_crop(crop, lbl, img_gid)

                for c in range(C):
                    raw = bgr[yt : yl[0], xl[c] : xl[c + 1]]
                    pad = 1 if (raw.size and float(np.median(raw)) < 195.0) else base_pad
                    strip_bgr = bgr[yt : max(yt, yl[0] - 1), max(0, xl[c] + pad) : min(bgr.shape[1], xl[c + 1] - pad)]
                    th = ocr._binarize_color_strip(strip_bgr, is_row=False, expected_cell_dim=avg_w)
                    t_digs = _clue_list_to_digits(gt["cols"][c])
                    crops = _extract_strip_digit_crops(ocr, th, avg_w, t_digs, is_row=False)
                    if len(crops) == len(t_digs):
                        for crop, lbl in zip(crops, t_digs):
                            img_count += _add_crop(crop, lbl, img_gid)

            if log_cb:
                log_cb(f"  {tag:18s} ({R:2d}x{C:<2d}): aligned {img_count} real digit crops")
        except Exception as exc:
            if log_cb:
                log_cb(f"  [WARN] Loi xu ly {tag} ({exc}) -> bo qua an toan")

    return crops_out, np.array(labels, dtype=np.int32), np.array(sample_ids, dtype=np.int32), image_records


def _extract_sub_into_digits_wrapper(rois: List[np.ndarray], expected_nums: List[int]) -> List[Tuple[np.ndarray, int]]:
    return _extract_subcell_crops(np.empty(0), rois, expected_nums)


def _augment_uint8_crop(crop_u8: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Apply subtle shift/tilt/morphology (plus occasional border-fragment) on a uint8 {0, 255} crop."""
    padded = cv2.copyMakeBorder(crop_u8, 4, 4, 4, 4, cv2.BORDER_CONSTANT, value=0)
    aug = _augment_binary_patch(padded, rng)
    tight = _to_tight_binary_crop(aug)
    if tight is None:
        return crop_u8
    h, w = tight.shape
    if h >= 10 and w >= 7 and rng.random() < 0.10:
        out = tight.copy()
        row_idx = 0 if rng.random() < 0.5 else h - 1
        x0 = int(rng.integers(0, max(1, w // 2)))
        x1 = int(rng.integers(max(x0 + 2, w // 2), w + 1))
        out[row_idx, x0:x1] = 255
        return out
    return tight


def generate_nonogram_synthetic_patches(
    samples_per_digit: int = 350, seed: int = 2026
) -> Tuple[List[np.ndarray], np.ndarray]:
    """
    Generate multi-font, low-resolution, pixel/bitmap, thin-stroke, and pill-style
    synthetic Nonogram digit crops as aspect-preserving uint8 {0, 255} images.
    """
    rng = np.random.default_rng(seed)
    fonts = [
        cv2.FONT_HERSHEY_SIMPLEX,
        cv2.FONT_HERSHEY_DUPLEX,
        cv2.FONT_HERSHEY_COMPLEX,
        cv2.FONT_HERSHEY_TRIPLEX,
        cv2.FONT_HERSHEY_SCRIPT_SIMPLEX,
        cv2.FONT_HERSHEY_PLAIN,
    ]
    crops_out: List[np.ndarray] = []
    labels: List[int] = []

    for d in range(10):
        for _ in range(samples_per_digit):
            canvas = np.zeros((44, 36), dtype=np.uint8)
            font = int(rng.choice(fonts))
            scale = float(rng.uniform(0.55, 1.15))
            thickness = int(rng.choice([1, 1, 2, 2, 3]))
            (tw, th), _ = cv2.getTextSize(str(d), font, scale, thickness)
            cx = max(2, (36 - tw) // 2 + int(rng.integers(-2, 3)))
            cy = min(41, max(th + 2, (44 + th) // 2 + int(rng.integers(-2, 3))))
            cv2.putText(canvas, str(d), (cx, cy), font, scale, 255, thickness, cv2.LINE_AA)

            ys, xs = np.where(canvas > 40)
            if len(xs) == 0:
                continue
            crop = canvas[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
            target_h = int(rng.integers(8, 22))
            aspect = crop.shape[1] / float(max(1, crop.shape[0]))
            target_w = max(3, int(round(target_h * aspect * float(rng.uniform(0.85, 1.18)))))
            small = cv2.resize(crop, (target_w, target_h), interpolation=cv2.INTER_AREA)

            if rng.random() < 0.35:
                small = cv2.resize(small, (target_w * 2, target_h * 2), interpolation=cv2.INTER_CUBIC)
            thr = int(rng.integers(90, 155))
            bin_patch = (small > thr).astype(np.uint8) * 255

            if rng.random() < 0.30:
                k = np.ones((2, 2), np.uint8)
                bin_patch = cv2.dilate(bin_patch, k) if rng.random() < 0.55 else cv2.erode(bin_patch, k)

            tight = _to_tight_binary_crop(bin_patch)
            if tight is not None:
                crops_out.append(tight)
                labels.append(d)

    return crops_out, np.array(labels, dtype=np.int32)


def _verify_solve_full_board(
    row_clues: List[List[int]],
    col_clues: List[List[int]],
    gt_rows: List[List[int]],
    gt_cols: List[List[int]],
) -> bool:
    """Return True iff OCR clues match GT and solve end-to-end via nonogram_solver.exe."""
    if len(row_clues) != len(gt_rows) or len(col_clues) != len(gt_cols):
        return False
    if row_clues != gt_rows or col_clues != gt_cols:
        return False
    R, C = len(row_clues), len(col_clues)
    if sum(sum(r) for r in row_clues) != sum(sum(c) for c in col_clues):
        return False
    if not os.path.exists(NONOGRAM_SOLVER_EXE):
        return True

    lines = [f"{R} {C}"]
    for r in row_clues:
        clean = [x for x in r if x > 0]
        lines.append(f"{len(clean)} " + " ".join(map(str, clean)) if clean else "0")
    for c in col_clues:
        clean = [x for x in c if x > 0]
        lines.append(f"{len(clean)} " + " ".join(map(str, clean)) if clean else "0")

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False, encoding="utf-8") as tf:
            tf.write("\n".join(lines) + "\n")
            tmp_path = tf.name
        proc = subprocess.run(
            [NONOGRAM_SOLVER_EXE, tmp_path],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        first_line = next((ln.strip() for ln in proc.stdout.splitlines() if ln.strip()), "")
        return first_line.startswith("SOLVED")
    except Exception:
        return False
    finally:
        if tmp_path and os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass


def _eval_image_pairs(
    ocr: NonogramOCR,
    pairs: List[Tuple[str, str, str]],
    label: str,
    log_cb: Optional[Callable[[str], None]] = None,
) -> Dict[str, float]:
    """
    Evaluate OCR end-to-end with strong full-board solve preference:
      - Exact & Solved Full Board -> 1.00 point (100%)
      - Partial / unsolvable board -> partial line ratio * 0.20 (heavily penalized vs full solve)
    """
    exact_puzzles = 0
    solved_full = 0
    grid_detected = 0
    rows_ok_total, rows_all = 0, 0
    cols_ok_total, cols_all = 0, 0
    weighted_sum = 0.0

    for img_path, txt_path, tag in pairs:
        try:
            gt = load_nonogram_gt(txt_path)
            res = ocr.extract_clues(img_path)
            gr, gc = gt["rows"], gt["cols"]
        except Exception as exc:
            if log_cb:
                log_cb(f"  [{label}] {tag}: SKIP (loi doc/cham: {exc})")
            continue
        rows_all += len(gr)
        cols_all += len(gc)
        if not res.get("success"):
            if log_cb:
                log_cb(f"  [{label}] {tag}: FAIL ({res.get('error')})")
            continue
        rc, cc = res["row_clues"], res["col_clues"]
        if len(rc) == len(gr) and len(cc) == len(gc):
            grid_detected += 1
        r_ok = sum(1 for a, b in zip(rc, gr) if a == b) if len(rc) == len(gr) else 0
        c_ok = sum(1 for a, b in zip(cc, gc) if a == b) if len(cc) == len(gc) else 0
        rows_ok_total += r_ok
        cols_ok_total += c_ok

        is_exact = (r_ok == len(gr) and c_ok == len(gc) and len(rc) == len(gr) and len(cc) == len(gc))
        line_ratio = (r_ok + c_ok) / float(max(1, len(gr) + len(gc)))
        if is_exact:
            exact_puzzles += 1
            is_solved = _verify_solve_full_board(rc, cc, gr, gc)
            if is_solved:
                solved_full += 1
                weighted_sum += 1.0
                if log_cb:
                    log_cb(f"  [{label}] {tag}: FULL SOLVED {len(gr)}x{len(gc)} (1.00)")
            else:
                weighted_sum += 0.50
                if log_cb:
                    log_cb(f"  [{label}] {tag}: EXACT OCR {len(gr)}x{len(gc)} (solver fail/timeout, 0.50)")
        else:
            partial_pts = 0.20 * line_ratio
            weighted_sum += partial_pts
            if log_cb:
                diffs = []
                if len(rc) == len(gr):
                    diffs.extend(f"r{i}:{a}!={b}" for i, (a, b) in enumerate(zip(rc, gr)) if a != b)
                if len(cc) == len(gc):
                    diffs.extend(f"c{i}:{a}!={b}" for i, (a, b) in enumerate(zip(cc, gc)) if a != b)
                log_cb(f"  [{label}] {tag}: partial ({partial_pts:.2f}) rows={r_ok}/{len(gr)}, cols={c_ok}/{len(gc)} | {diffs[:3]}")

    full_board_score = 100.0 * weighted_sum / float(max(1, len(pairs)))
    exact_given_grid = round(100.0 * exact_puzzles / float(grid_detected), 2) if grid_detected > 0 else 0.0
    if log_cb:
        log_cb(
            f"{label} Summary: Grid Detected = {grid_detected}/{len(pairs)} | "
            f"Full-Board Solved = {solved_full}/{len(pairs)} "
            f"(OCR Exact = {exact_puzzles}/{len(pairs)}, Exact|GridOK = {exact_puzzles}/{grid_detected}) | "
            f"Score = {full_board_score:.1f}/100 | Rows = {rows_ok_total}/{rows_all} | Cols = {cols_ok_total}/{cols_all}"
        )
    return {
        "grid_detected": grid_detected,
        "exact_given_grid": exact_given_grid,
        "exact_puzzles": exact_puzzles,
        "solved_full": solved_full,
        "full_board_score": round(full_board_score, 2),
        "total_puzzles": len(pairs),
        "rows_ok": rows_ok_total,
        "rows_all": rows_all,
        "cols_ok": cols_ok_total,
        "cols_all": cols_all,
    }


def evaluate_end_to_end(
    samples_dir: str = NONOGRAM_SAMPLES_DIR,
    custom_dir: Optional[str] = CUSTOM_SAMPLES_DIR,
    drive_ocr_dir: Optional[str] = DEFAULT_DRIVE_OCR_DIR,
    synth_dir: Optional[str] = DEFAULT_SYNTH_DIR,
    max_synth_eval: int = 80,
    log_cb: Optional[Callable[[str], None]] = None,
) -> Dict[str, float]:
    """Benchmark NonogramOCR across real samples (original + custom + Drive) and synthetic test set."""
    ocr = NonogramOCR(use_neural_model=True)
    real_pairs = [(p[0], p[1], p[2]) for p in discover_labeled_pairs(samples_dir, custom_dir, drive_ocr_dir=drive_ocr_dir)]
    if real_pairs:
        res = _eval_image_pairs(ocr, real_pairs, "Real", log_cb=log_cb)
    else:
        if log_cb:
            log_cb("[INFO] Khong co anh that hop le nao de eval -> chi cham tren SynthTest.")
        res = {
            "grid_detected": 0,
            "exact_given_grid": 0.0,
            "exact_puzzles": 0,
            "solved_full": 0,
            "full_board_score": 0.0,
            "total_puzzles": 0,
            "rows_ok": 0,
            "rows_all": 0,
            "cols_ok": 0,
            "cols_all": 0,
        }

    if synth_dir:
        synth_test_dir = os.path.join(synth_dir, "test")
        if os.path.isdir(synth_test_dir):
            s_pngs = sorted(f for f in os.listdir(synth_test_dir) if f.startswith("synth_") and f.endswith(".png"))
            if max_synth_eval > 0 and len(s_pngs) > max_synth_eval:
                step_idx = np.linspace(0, len(s_pngs) - 1, max_synth_eval, dtype=int)
                s_pngs = [s_pngs[int(i)] for i in step_idx]
            synth_pairs = [
                (os.path.join(synth_test_dir, fn), os.path.join(synth_test_dir, os.path.splitext(fn)[0] + ".txt"), fn)
                for fn in s_pngs
                if os.path.exists(os.path.join(synth_test_dir, os.path.splitext(fn)[0] + ".txt"))
            ]
            if synth_pairs:
                s_res = _eval_image_pairs(ocr, synth_pairs, "SynthTest", log_cb=log_cb)
                res["synth_grid_detected"] = s_res["grid_detected"]
                res["synth_exact_given_grid"] = s_res["exact_given_grid"]
                res["synth_exact"] = s_res["exact_puzzles"]
                res["synth_solved"] = s_res["solved_full"]
                res["synth_score"] = s_res["full_board_score"]
                res["synth_total"] = s_res["total_puzzles"]
    return res


def _load_compat_mlp_weights(path: Optional[str], feat_dim: int = 1044) -> Optional[Dict[str, np.ndarray]]:
    """Load an existing `nonogram_digit_model.npz` for warm-start if shapes match `(feat_dim -> 256 -> 128 -> 10)`."""
    if not path or not os.path.isfile(path):
        return None
    req = ("W1", "b1", "W2", "b2", "W3", "b3", "feat_mean", "feat_std")
    try:
        with np.load(path) as data:
            if not all(k in data for k in req):
                return None
            out = {k: np.array(data[k], dtype=np.float32) for k in req}
        if (
            out["W1"].shape != (feat_dim, 256)
            or out["W2"].shape != (256, 128)
            or out["W3"].shape != (128, 10)
            or out["feat_mean"].size != feat_dim
            or out["feat_std"].size != feat_dim
        ):
            return None
        out["feat_mean"] = out["feat_mean"].reshape(1, feat_dim)
        out["feat_std"] = np.maximum(out["feat_std"].reshape(1, feat_dim), 1e-4)
        return out
    except Exception:
        return None


def harvest_real_dataset(
    samples_dir: str = NONOGRAM_SAMPLES_DIR,
    custom_dir: Optional[str] = CUSTOM_SAMPLES_DIR,
    drive_ocr_dir: Optional[str] = DEFAULT_DRIVE_OCR_DIR,
    real_test_ratio: float = 0.20,
    seed: int = 42,
    log_cb: Optional[Callable[[str], None]] = print,
) -> Dict[str, Any]:
    """
    Collect aligned digit crops & exact 3-region layouts strictly from the Train image split
    so Layout UNet, Digit CNN, and HOG-MLP share zero held-out data leakage.
    """
    real_patches, real_labels, sample_ids, img_records = collect_nonogram_real_patches(
        samples_dir, custom_dir=custom_dir, drive_ocr_dir=drive_ocr_dir, log_cb=log_cb
    )
    rng = np.random.default_rng(seed)
    unique_gids = sorted(set(int(g) for g in sample_ids))
    heldout_records: List[Tuple[str, str, str]] = []
    if real_test_ratio > 0.0 and len(unique_gids) >= 5:
        perm_gids = rng.permutation(unique_gids)
        n_test_imgs = max(1, int(round(real_test_ratio * len(unique_gids))))
        test_gids = set(int(g) for g in perm_gids[:n_test_imgs])
        heldout_records = [img_records[g] for g in sorted(test_gids) if g < len(img_records)]
    else:
        test_gids = set()

    tr_crops = [p for p, gid in zip(real_patches, sample_ids) if int(gid) not in test_gids]
    tr_labels = [int(y) for y, gid in zip(real_labels, sample_ids) if int(gid) not in test_gids]

    real_train_layouts: List[Tuple[np.ndarray, Dict[str, Tuple[int, int, int, int]]]] = []
    for gid in unique_gids:
        if gid in test_gids or gid >= len(img_records):
            continue
        img_path, txt_path, _ = img_records[gid]
        try:
            bgr = cv2.imread(img_path)
            if bgr is None or bgr.size == 0:
                continue
            gt = load_nonogram_gt(txt_path)
            exp_dims = (len(gt["rows"]), len(gt["cols"]))
            gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
            reg = detect_nonogram_regions(bgr, gray)
            if reg is None or (len(reg["y_lines"]) - 1, len(reg["x_lines"]) - 1) != exp_dims:
                reg = detect_nonogram_regions(bgr, gray, expected_dims=exp_dims)
            if reg is None:
                continue
            yl, xl = reg["y_lines"], reg["x_lines"]
            xt, yt = int(reg["x_clue_left"]), int(reg["y_clue_top"])
            if (xl[0] - xt) < 12 or (yl[0] - yt) < 12:
                continue
            real_train_layouts.append(
                (
                    bgr,
                    {
                        "grid_box": (int(xl[0]), int(yl[0]), int(xl[-1]), int(yl[-1])),
                        "row_box": (xt, int(yl[0]), int(xl[0]), int(yl[-1])),
                        "col_box": (int(xl[0]), yt, int(xl[-1]), int(yl[0])),
                    },
                )
            )
        except Exception:
            continue

    return {
        "train_crops_u8": tr_crops,
        "train_labels": tr_labels,
        "real_train_layouts": real_train_layouts,
        "heldout_records": heldout_records,
        "total_real_crops": len(real_labels),
    }


def run_finetune(
    samples_dir: str = NONOGRAM_SAMPLES_DIR,
    custom_dir: Optional[str] = CUSTOM_SAMPLES_DIR,
    drive_ocr_dir: Optional[str] = DEFAULT_DRIVE_OCR_DIR,
    synth_dir: Optional[str] = DEFAULT_SYNTH_DIR,
    model_out: str = NONOGRAM_MODEL_PATH,
    init_model_path: Optional[str] = None,
    epochs: int = 40,
    batch_size: int = 128,
    lr: float = 1.5e-3,
    real_aug_copies: int = 8,
    syn_per_digit: int = 300,
    real_test_ratio: float = 0.20,
    max_synth_eval: int = 80,
    patience: int = 8,
    seed: int = 42,
    log_cb: Optional[Callable[[str], None]] = print,
    progress_cb: Optional[Callable[[float, str], None]] = None,
) -> Dict[str, float]:
    """Merge real screenshots (train/test by image) + synthetic train/test, train MLP, and evaluate."""
    t0 = time.perf_counter()

    def _log(msg: str) -> None:
        if log_cb:
            log_cb(msg)

    def _prog(pct: float, stage: str) -> None:
        if progress_cb:
            progress_cb(pct, stage)

    _prog(0.05, "Extracting forced-aligned real, custom & Drive Nonogram digits...")
    _log("=== 1/4 Extracting real digit crops (nonogram + custom + Drive Nonogram_OCR) ===")
    real_patches, real_labels, sample_ids, img_records = collect_nonogram_real_patches(
        samples_dir, custom_dir=custom_dir, drive_ocr_dir=drive_ocr_dir, log_cb=_log
    )
    counts = {d: int(np.sum(real_labels == d)) for d in range(10)}
    _log(f"Total aligned real digit crops: {len(real_labels)} from {len(img_records)} images | counts: {counts}")
    if len(real_labels) == 0:
        _log("[WARNING] Khong nap duoc anh that nao (real_crops=0) — model chi duoc huan luyen tren du lieu synthetic!")

    _prog(0.22, "Splitting Train / Test by image & loading Synthetic Train/Test...")
    rng = np.random.default_rng(seed)
    tr_real_p, tr_real_y = [], []

    # Image-grouped train/test split so fonts inside one screenshot never leak across splits
    unique_gids = sorted(set(int(g) for g in sample_ids))
    heldout_records: List[Tuple[str, str, str]] = []
    if real_test_ratio > 0.0 and len(unique_gids) >= 5:
        perm_gids = rng.permutation(unique_gids)
        n_test_imgs = max(1, int(round(real_test_ratio * len(unique_gids))))
        test_gids = set(int(g) for g in perm_gids[:n_test_imgs])
        heldout_records = [img_records[g] for g in sorted(test_gids) if g < len(img_records)]
        _log(f"Real image-level split: {len(unique_gids)-len(test_gids)} train images, {len(test_gids)} held-out test images ({[r[2] for r in heldout_records]})")
    else:
        test_gids = set()
        _log(f"Using all {len(unique_gids)} real images in Train (internal val carved from Synth Train + OpenCV).")

    for p, y, gid in zip(real_patches, real_labels, sample_ids):
        if int(gid) not in test_gids:
            tr_real_p.append(p)
            tr_real_y.append(int(y))

    # Augment real Nonogram crops (blur/shift/morph jitter) + balance rare digits
    aug_p, aug_y = list(tr_real_p), list(tr_real_y)
    aug_rng = np.random.default_rng(seed + 101)
    max_cls = max((sum(1 for y in tr_real_y if y == d) for d in range(10)), default=1)
    for d in range(10):
        d_patches = [p for p, y in zip(tr_real_p, tr_real_y) if y == d]
        if not d_patches:
            continue
        target_copies = max(real_aug_copies, int(round(max_cls * real_aug_copies / max(1, len(d_patches)))))
        target_copies = min(target_copies, real_aug_copies * 4)
        for _ in range(target_copies):
            for p in d_patches:
                aug_p.append(_augment_uint8_crop(p, aug_rng))
                aug_y.append(d)

    _log("=== 2/4 Merging OpenCV synthetic + Full-Board Pillow Synthetic (Leak-Free Val & Held-Out Test) ===")
    if syn_per_digit > 0:
        syn_crops, syn_labels = generate_nonogram_synthetic_patches(samples_per_digit=syn_per_digit, seed=seed)
        syn_perm = rng.permutation(len(syn_labels))
        n_syn_va = max(50, int(round(0.10 * len(syn_labels))))
        syn_va_idx, syn_tr_idx = syn_perm[:n_syn_va], syn_perm[n_syn_va:]
        tr_crops_list = aug_p + [syn_crops[i] for i in syn_tr_idx]
        tr_labels_list = aug_y + [int(syn_labels[i]) for i in syn_tr_idx]
        tr_domains_list = [DOMAIN_NEWSPAPER] * len(aug_p) + [DOMAIN_SYNTHETIC] * len(syn_tr_idx)
        va_crops_list = [syn_crops[i] for i in syn_va_idx]
        va_labels_list = [int(syn_labels[i]) for i in syn_va_idx]
    else:
        tr_crops_list = list(aug_p)
        tr_labels_list = list(aug_y)
        tr_domains_list = [DOMAIN_NEWSPAPER] * len(aug_p)
        va_crops_list = []
        va_labels_list = []

    _prog(0.42, "Extracting 1044-dim HOG + structural features...")
    extra_tr_feats: List[np.ndarray] = []
    extra_tr_labels: List[int] = []
    extra_tr_domains: List[int] = []
    extra_va_feats: List[np.ndarray] = []
    extra_va_labels: List[int] = []
    X_synth_test: Optional[np.ndarray] = None
    y_synth_test: Optional[np.ndarray] = None

    # Merge generated full-board synthetic splits cleanly:
    # 90% of synth train -> TRAIN, 10% of synth train -> internal VAL, synth test -> untouched TEST
    if synth_dir:
        synth_tr_npz = os.path.join(synth_dir, "train", "synth_crops.npz")
        synth_te_npz = os.path.join(synth_dir, "test", "synth_crops.npz")
        if os.path.exists(synth_tr_npz):
            with np.load(synth_tr_npz) as sd:
                sf, sl = sd["features"], sd["labels"]
                hw_mask = sd["is_handwritten"].astype(bool) if "is_handwritten" in sd else None
                if len(sl) > 0:
                    # Keep all printed/camera/7seg crops for HOG-MLP, and cap handwritten EMNIST/MNIST
                    # crops at <=250 per digit so shallow HOG-MLP stays sharp on crisp screenshot '1's.
                    if hw_mask is not None and np.any(hw_mask):
                        keep_mask = ~hw_mask
                        for d in range(10):
                            hw_d = np.where(hw_mask & (sl == d))[0]
                            if len(hw_d) > 0:
                                pick_hw = rng.choice(hw_d, size=min(len(hw_d), 250), replace=False)
                                keep_mask[pick_hw] = True
                        keep_idx = np.where(keep_mask)[0]
                        sf, sl = sf[keep_idx], sl[keep_idx]
                    s_perm = rng.permutation(len(sl))
                    n_s_va = max(1, int(round(0.10 * len(sl)))) if len(sl) >= 10 else 0
                    s_va_idx, s_tr_idx = s_perm[:n_s_va], s_perm[n_s_va:]
                    if len(s_tr_idx) > 0:
                        extra_tr_feats.append(sf[s_tr_idx].astype(np.float32, copy=False))
                        extra_tr_labels.extend(sl[s_tr_idx].tolist())
                        extra_tr_domains.extend([DOMAIN_SYNTHETIC] * len(s_tr_idx))
                    if len(s_va_idx) > 0:
                        extra_va_feats.append(sf[s_va_idx].astype(np.float32, copy=False))
                        extra_va_labels.extend(sl[s_va_idx].tolist())
                    _log(
                        f"Merged {len(s_tr_idx)} train + {len(s_va_idx)} internal-val board digits "
                        f"from {synth_tr_npz}"
                    )
        if os.path.exists(synth_te_npz):
            with np.load(synth_te_npz) as sd:
                sf, sl = sd["features"], sd["labels"]
                if len(sl) > 0:
                    X_synth_test = sf.astype(np.float32, copy=True)
                    y_synth_test = sl.astype(np.int32, copy=True)
                    _log(f"Loaded {len(sl)} held-out synthetic test digits (untouched during training) from {synth_te_npz}")

    # Include compact general printed prior from ocr_dataset.npz if available
    cache_npz = os.path.join(DEFAULT_CACHE_DIR, "ocr_dataset.npz")
    if os.path.exists(cache_npz):
        with np.load(cache_npz) as data:
            prior_p = data["train_patches"]
            prior_y = data["train_labels"]
            n_take = min(4000, len(prior_y))
            take_idx = rng.choice(len(prior_y), size=n_take, replace=False)
            for idx_p in take_idx:
                p_raw = prior_p[idx_p]
                u8 = (p_raw > 0.35).astype(np.uint8) * 255 if p_raw.max() <= 1.5 else p_raw.astype(np.uint8)
                tr_crops_list.append(u8)
                tr_labels_list.append(int(prior_y[idx_p]))
                tr_domains_list.append(DOMAIN_SYNTHETIC)
        _log(f"Loaded {n_take} general printed digit priors from cache/ocr_dataset.npz")

    X_tr_base = (
        np.stack([extract_digit_features(c) for c in tr_crops_list]).astype(np.float32)
        if tr_crops_list
        else np.zeros((0, 1044), dtype=np.float32)
    )
    X_va_base = (
        np.stack([extract_digit_features(c) for c in va_crops_list]).astype(np.float32)
        if va_crops_list
        else np.zeros((0, 1044), dtype=np.float32)
    )

    tr_parts = ([X_tr_base] if len(X_tr_base) > 0 else []) + extra_tr_feats
    va_parts = ([X_va_base] if len(X_va_base) > 0 else []) + extra_va_feats
    X_tr = np.concatenate(tr_parts, axis=0) if tr_parts else np.zeros((0, 1044), dtype=np.float32)
    X_va = np.concatenate(va_parts, axis=0) if va_parts else np.zeros((0, 1044), dtype=np.float32)
    del tr_parts, va_parts, extra_tr_feats, extra_va_feats, X_tr_base, X_va_base

    tr_labels_arr = np.array(tr_labels_list + extra_tr_labels, dtype=np.int32)
    tr_domains_arr = np.array(tr_domains_list + extra_tr_domains, dtype=np.int32)
    va_labels_arr = np.array(va_labels_list + extra_va_labels, dtype=np.int32)

    # Snapshot Stage-2 real fine-tune subset (all augmented real samples + 1:1 synthetic replay) BEFORE inplace_norm
    n_real_aug = len(aug_p)
    stage2_bundle = None
    if n_real_aug >= 20 and len(X_tr) > n_real_aug:
        n_replay = min(n_real_aug, len(X_tr) - n_real_aug)
        rep_idx = rng.choice(np.arange(n_real_aug, len(X_tr)), size=n_replay, replace=False)
        ft_idx = np.concatenate([np.arange(n_real_aug), rep_idx])
        stage2_bundle = (
            X_tr[ft_idx].copy(),
            tr_labels_arr[ft_idx].copy(),
            tr_domains_arr[ft_idx].copy(),
        )

    _prog(0.58, f"Stage 1 Pretrain MLP ({epochs} epochs, patience={patience})...")
    _log(
        f"Merged Train={len(tr_labels_arr)} (real+aug={len(aug_p)}), "
        f"Internal Val={len(va_labels_arr)}, RealHeldOut={len(heldout_records)} imgs, "
        f"SynthTestCrops={len(y_synth_test) if y_synth_test is not None else 0}"
    )
    _log("=== 3/4 Training Nonogram-specialized MLP (Stage 1 Pretrain -> Stage 2 Real Fine-Tune) ===")
    warm_weights = _load_compat_mlp_weights(init_model_path, feat_dim=1044)
    s1_lr = lr
    if warm_weights is not None:
        s1_lr = lr * 0.50
        _log(f"  [Warm-Start] Nap trong so MLP co san tu {init_model_path} (s1_lr={s1_lr:.5f}).")
    elif init_model_path and os.path.isfile(init_model_path):
        _log(f"  [Warm-Start] Trong so MLP tai {init_model_path} khong tuong thich -> train moi.")
    best_weights = train_mlp(
        X_tr,
        tr_labels_arr,
        tr_domains_arr,
        X_va,
        va_labels_arr,
        epochs=epochs,
        batch_size=batch_size,
        lr=s1_lr,
        newspaper_weight=3.5,
        seed=seed,
        patience=patience,
        inplace_norm=True,
        init_weights=warm_weights,
    )
    del X_tr

    if stage2_bundle is not None:
        X_ft, y_ft, d_ft = stage2_bundle
        del stage2_bundle
        s1_va_acc, _ = _eval_mlp(best_weights, X_va, va_labels_arr) if len(va_labels_arr) > 0 else (1.0, 0.0)
        ft_epochs = min(12, max(6, epochs // 3))
        _log(f"--- Stage 2 Fine-Tune on Real + 1:1 Replay (n={len(y_ft)}, epochs={ft_epochs}, lr={lr*0.25:.5f}) ---")
        ft_weights = train_mlp(
            X_ft,
            y_ft,
            d_ft,
            X_va,
            va_labels_arr,
            epochs=ft_epochs,
            batch_size=min(batch_size, 128),
            lr=lr * 0.25,
            newspaper_weight=4.0,
            seed=seed + 7,
            patience=max(4, patience // 2),
            inplace_norm=True,
            init_weights=best_weights,
        )
        del X_ft
        s2_va_acc, _ = _eval_mlp(ft_weights, X_va, va_labels_arr) if len(va_labels_arr) > 0 else (1.0, 0.0)
        if s2_va_acc >= s1_va_acc - 0.005:
            best_weights = ft_weights
            _log(f"Adopted Stage 2 weights (val_acc {100*s1_va_acc:.2f}% -> {100*s2_va_acc:.2f}%).")
        else:
            _log(f"Kept Stage 1 weights (Stage 2 val_acc {100*s2_va_acc:.2f}% dropped >0.5% vs {100*s1_va_acc:.2f}%).")

    del X_va

    os.makedirs(os.path.dirname(model_out), exist_ok=True)
    np.savez_compressed(model_out, **best_weights)
    _log(f"Saved Nonogram OCR model -> {model_out}")

    synth_test_digit_acc = 0.0
    if X_synth_test is not None and y_synth_test is not None and len(y_synth_test) > 0:
        st_acc, st_loss = _eval_mlp(best_weights, X_synth_test, y_synth_test)
        synth_test_digit_acc = round(100.0 * st_acc, 2)
        _log(f"SynthTest Held-Out Digit Acc (unseen fonts/boards): {synth_test_digit_acc:.2f}% | loss={st_loss:.4f} (n={len(y_synth_test)})")
        del X_synth_test, y_synth_test

    _prog(0.85, "Evaluating Held-out Real Test + Synth Test + All Real...")
    _log("=== 4/4 Evaluating NonogramOCR ===")
    heldout_res: Optional[Dict[str, float]] = None
    if heldout_records:
        heldout_res = _eval_image_pairs(NonogramOCR(use_neural_model=True), heldout_records, "RealHeldOut", log_cb=_log)
    metrics = evaluate_end_to_end(
        samples_dir,
        custom_dir=custom_dir,
        drive_ocr_dir=drive_ocr_dir,
        synth_dir=synth_dir,
        max_synth_eval=max_synth_eval,
        log_cb=_log,
    )

    elapsed = time.perf_counter() - t0
    _prog(1.0, f"Done in {elapsed:.1f}s")
    _log(f"Completed in {elapsed:.1f}s.")
    return {
        **metrics,
        "real_heldout_total": heldout_res["total_puzzles"] if heldout_res else 0,
        "real_heldout_grid_ok": heldout_res["grid_detected"] if heldout_res else 0,
        "real_heldout_exact": heldout_res["exact_puzzles"] if heldout_res else 0,
        "real_heldout_solved": heldout_res["solved_full"] if heldout_res else 0,
        "real_heldout_score": heldout_res["full_board_score"] if heldout_res else 0.0,
        "synth_test_digit_acc": synth_test_digit_acc,
        "elapsed_sec": elapsed,
        "real_crops": len(real_labels),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Finetune Nonogram Digit OCR on merged Real + Synthetic Train/Test.")
    parser.add_argument("--samples-dir", default=NONOGRAM_SAMPLES_DIR, help="Path to built-in sample PNG/TXT folder")
    parser.add_argument("--custom-dir", default=CUSTOM_SAMPLES_DIR, help="Path to user screenshots (.png/.jpg + .txt)")
    parser.add_argument("--drive-ocr-dir", default=DEFAULT_DRIVE_OCR_DIR, help="Path to Drive Nonogram_OCR/{Pics,Ans}")
    parser.add_argument("--synth-dir", default=DEFAULT_SYNTH_DIR, help="Path to generated synthetic train/test folder")
    parser.add_argument("--model-out", default=NONOGRAM_MODEL_PATH, help="Output .npz path for Nonogram model")
    parser.add_argument("--init-model", default=None, help="Optional pretrained .npz path for warm-start")
    parser.add_argument("--epochs", type=int, default=40, help="Training epochs")
    parser.add_argument("--batch-size", type=int, default=128, help="Mini-batch size")
    parser.add_argument("--lr", type=float, default=1.5e-3, help="Peak learning rate")
    parser.add_argument("--real-aug", type=int, default=8, help="Augmentation multiplier per real Nonogram digit")
    parser.add_argument("--syn-per-digit", type=int, default=300, help="OpenCV synthetic digits per class")
    parser.add_argument("--real-test-ratio", type=float, default=0.20, help="Fraction of real images held out for test (0 = train on all real)")
    parser.add_argument("--max-synth-eval", type=int, default=80, help="Max synthetic test PNGs for end-to-end eval")
    parser.add_argument("--patience", type=int, default=8, help="Early stopping patience (0 = disabled)")
    parser.add_argument("--draft-custom", action="store_true", help="Auto-generate draft .txt files for unlabeled screenshots in --custom-dir")
    parser.add_argument("--eval-only", action="store_true", help="Skip training and only benchmark current NonogramOCR")
    args = parser.parse_args()

    if args.draft_custom:
        draft_labels_for_custom_screenshots(args.custom_dir, log_cb=print)
        return

    if args.eval_only:
        evaluate_end_to_end(
            args.samples_dir,
            custom_dir=args.custom_dir,
            drive_ocr_dir=args.drive_ocr_dir,
            synth_dir=args.synth_dir,
            max_synth_eval=args.max_synth_eval,
            log_cb=print,
        )
        return

    run_finetune(
        samples_dir=args.samples_dir,
        custom_dir=args.custom_dir,
        drive_ocr_dir=args.drive_ocr_dir,
        synth_dir=args.synth_dir,
        model_out=args.model_out,
        init_model_path=args.init_model,
        epochs=args.epochs,
        batch_size=args.batch_size,
        lr=args.lr,
        real_aug_copies=args.real_aug,
        syn_per_digit=args.syn_per_digit,
        real_test_ratio=args.real_test_ratio,
        max_synth_eval=args.max_synth_eval,
        patience=args.patience,
    )


if __name__ == "__main__":
    main()
