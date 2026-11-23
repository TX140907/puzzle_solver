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


def extract_cell_digit_crop(cell_gray: np.ndarray) -> Optional[np.ndarray]:
    """
    Segment a single Sudoku given digit from a warped cell grayscale image.
    Handles both digital screenshots and blurry / unevenly lit newspaper photos.
    Returns a binary uint8 crop (0/255) or None if the cell appears empty.
    """
    if cell_gray is None or cell_gray.size == 0:
        return None
    if len(cell_gray.shape) == 3:
        cell_gray = cv2.cvtColor(cell_gray, cv2.COLOR_BGR2GRAY)

    ch, cw = cell_gray.shape[:2]
    # Estimate smooth paper/background illumination via morphological closing (erases dark strokes without blurring background)
    ksize = max(21, (min(ch, cw) // 2) | 1)
    kernel_bg = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ksize, ksize))
    bg = cv2.morphologyEx(cell_gray, cv2.MORPH_CLOSE, kernel_bg)
    norm = cv2.divide(cell_gray, np.maximum(bg, 1), scale=255)

    y0, y1 = int(round(ch * 0.14)), int(round(ch * 0.88))
    x0, x1 = int(round(cw * 0.16)), int(round(cw * 0.84))
    roi = norm[y0:y1, x0:x1]
    if roi.size == 0:
        return None

    raw_roi = cell_gray[y0:y1, x0:x1]
    ring = np.concatenate([
        raw_roi[:4, :].ravel(),
        raw_roi[-4:, :].ravel(),
        raw_roi[:, :4].ravel(),
        raw_roi[:, -4:].ravel(),
    ])
    bg_med = float(np.median(ring))
    # Handle stylized white-filled dark-outlined digits on shaded cell backgrounds (e.g. colored/gray app themes)
    if bg_med < 232.0 and int(np.sum(raw_roi >= 240)) >= 85:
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
            if bh >= max(14, int(round(ch * 0.22))) and bw >= max(4, int(round(cw * 0.05))) and a >= 36.0 and a > best_a:
                pad_mask = np.zeros_like(bright)
                cv2.drawContours(pad_mask, [k], -1, 255, thickness=7)
                if int(np.sum((pad_mask > 0) & (outline_dark > 0))) >= 25:
                    best_a = a
                    best_c = (k, bx, by, bw, bh)
        if best_c is not None:
            p1 = float(np.percentile(raw_roi, 1))
            if bg_med < 120.0 or p1 > 10.0:
                return None
            k, bx, by, bw, bh = best_c
            strong_dark = (raw_roi <= 35).astype(np.uint8) * 255
            pad_mask = np.zeros_like(bright)
            cv2.drawContours(pad_mask, [k], -1, 255, thickness=7)
            if int(np.sum((pad_mask > 0) & (strong_dark > 0))) < 35:
                return None
            cmask = np.zeros_like(bright)
            cv2.drawContours(cmask, [k], -1, 255, thickness=cv2.FILLED)
            return (cmask[by : by + bh, bx : bx + bw] & bright[by : by + bh, bx : bx + bw]).copy()
        if bg_med < 110.0:
            return None

    raw_span = float(np.percentile(raw_roi, 96) - np.percentile(raw_roi, 4))
    norm_span = float(np.percentile(roi, 96) - np.percentile(roi, 4))
    if norm_span < 35.0 and raw_span < 32.0:
        return None

    # Gentle 3x3 blur suppresses paper grain while keeping blurry digit strokes whole under Otsu
    blur_roi = cv2.GaussianBlur(roi, (3, 3), 0)
    otsu_thr, th = cv2.threshold(blur_roi, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    if norm_span < 32.0 or (otsu_thr > 235 and float(np.percentile(roi, 5)) > 205):
        return None

    # Clear residual outer grid border segments touching outer 3px edges of roi
    rh, rw = th.shape
    for r_idx in range(min(3, rh)):
        if float(np.mean(th[r_idx, :] > 0)) > 0.55:
            th[r_idx, :] = 0
        if float(np.mean(th[rh - 1 - r_idx, :] > 0)) > 0.55:
            th[rh - 1 - r_idx, :] = 0
    for c_idx in range(min(3, rw)):
        if float(np.mean(th[:, c_idx] > 0)) > 0.55:
            th[:, c_idx] = 0
        if float(np.mean(th[:, rw - 1 - c_idx] > 0)) > 0.55:
            th[:, rw - 1 - c_idx] = 0

    cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return None

    min_h = max(12, int(round(ch * 0.28)))
    max_h = max(min_h + 4, int(round(ch * 0.78)))
    min_w = max(4, int(round(cw * 0.05)))
    max_w = max(min_w + 4, int(round(cw * 0.68)))

    best_box = None
    best_score = -1e9
    cx_target, cy_target = rw * 0.5, rh * 0.5

    for k in cnts:
        x, y, w, h = cv2.boundingRect(k)
        if not (min_h <= h <= max_h and min_w <= w <= max_w):
            continue
        area = cv2.contourArea(k)
        if area < 18:
            continue
        cx = x + w * 0.5
        cy = y + h * 0.5
        dist_norm = np.hypot((cx - cx_target) / max(1.0, rw), (cy - cy_target) / max(1.0, rh))
        if dist_norm > 0.48:
            continue
        score = (h / float(ch)) - 0.8 * dist_norm
        if score > best_score:
            best_score = score
            best_box = (x, y, w, h)

    if best_box is None:
        return None

    x, y, w, h = best_box
    crop = th[y : y + h, x : x + w].copy()
    return crop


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
