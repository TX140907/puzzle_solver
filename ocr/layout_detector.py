"""
Lightweight 3-Region Nonogram Layout Detector (ONNX Runtime CPU inference).

Predicts 3 pixel-level probability maps `[play_grid, row_clues, col_clues]` on a
letterboxed 256x256 RGB image and enforces the universal Nonogram Inverted-L
geometry invariant (`row_clues` left of `play_grid`, `col_clues` above `play_grid`).
Gracefully returns None if `nonogram_layout.onnx` or `onnxruntime` is unavailable.
"""

import os
from typing import Any, Dict, Optional, Tuple

import cv2
import numpy as np

MODELS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "models")
NONOGRAM_LAYOUT_ONNX_PATH = os.path.join(MODELS_DIR, "nonogram_layout.onnx")
LAYOUT_INPUT_SIZE = 256


def letterbox_rgb(
    bgr: np.ndarray, size: int = LAYOUT_INPUT_SIZE
) -> Tuple[np.ndarray, float, int, int]:
    """Resize BGR image preserving aspect ratio into a `(size, size, 3)` RGB canvas."""
    h, w = bgr.shape[:2]
    scale = min(size / float(max(1, w)), size / float(max(1, h)))
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR
    resized = cv2.resize(bgr, (nw, nh), interpolation=interp)
    rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
    canvas = np.zeros((size, size, 3), dtype=np.uint8)
    pad_x = (size - nw) // 2
    pad_y = (size - nh) // 2
    canvas[pad_y : pad_y + nh, pad_x : pad_x + nw] = rgb
    return canvas, scale, pad_x, pad_y


def _largest_mask_box(
    prob_map: np.ndarray, thr: float = 0.45, min_area: int = 40
) -> Optional[Tuple[int, int, int, int, float]]:
    """Return `(x0, y0, x1, y1, mean_conf)` of the largest connected region above `thr`."""
    bw = (prob_map >= thr).astype(np.uint8)
    num_cc, labels, stats, _ = cv2.connectedComponentsWithStats(bw, 8)
    best_lbl = -1
    best_area = 0
    for lbl in range(1, num_cc):
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        if area > best_area:
            best_area = area
            best_lbl = lbl
    if best_lbl < 0 or best_area < min_area:
        return None
    x0 = int(stats[best_lbl, cv2.CC_STAT_LEFT])
    y0 = int(stats[best_lbl, cv2.CC_STAT_TOP])
    w = int(stats[best_lbl, cv2.CC_STAT_WIDTH])
    h = int(stats[best_lbl, cv2.CC_STAT_HEIGHT])
    conf = float(np.mean(prob_map[labels == best_lbl]))
    return x0, y0, x0 + w, y0 + h, conf


def _unletterbox_box(
    box: Tuple[int, int, int, int],
    scale: float,
    pad_x: int,
    pad_y: int,
    img_w: int,
    img_h: int,
) -> Tuple[int, int, int, int]:
    x0 = max(0, min(img_w - 1, int(round((box[0] - pad_x) / scale))))
    y0 = max(0, min(img_h - 1, int(round((box[1] - pad_y) / scale))))
    x1 = max(x0 + 1, min(img_w, int(round((box[2] - pad_x) / scale))))
    y1 = max(y0 + 1, min(img_h, int(round((box[3] - pad_y) / scale))))
    return x0, y0, x1, y1


def decode_inverted_l_boxes(
    probs: np.ndarray,
    scale: float,
    pad_x: int,
    pad_y: int,
    img_w: int,
    img_h: int,
    thr: float = 0.45,
) -> Optional[Dict[str, Any]]:
    """
    Decode 3-channel probability map `(3, H, W)` = `[play_grid, row_clues, col_clues]`
    into full-resolution boxes validated against the Inverted-L Nonogram layout invariant.
    """
    if probs.ndim != 3 or probs.shape[0] != 3:
        return None

    grid_m = _largest_mask_box(probs[0], thr=thr, min_area=120)
    row_m = _largest_mask_box(probs[1], thr=thr, min_area=32)
    col_m = _largest_mask_box(probs[2], thr=thr, min_area=32)
    if grid_m is None or row_m is None or col_m is None:
        return None

    gx0, gy0, gx1, gy1 = _unletterbox_box(grid_m[:4], scale, pad_x, pad_y, img_w, img_h)
    rx0, ry0, rx1, ry1 = _unletterbox_box(row_m[:4], scale, pad_x, pad_y, img_w, img_h)
    cx0, cy0, cx1, cy1 = _unletterbox_box(col_m[:4], scale, pad_x, pad_y, img_w, img_h)

    gw, gh = gx1 - gx0, gy1 - gy0
    if gw < 40 or gh < 40:
        return None

    # Enforce Inverted-L spatial geometry:
    # 1. row_clues must sit left of play_grid with strong vertical overlap
    y_overlap = max(0, min(gy1, ry1) - max(gy0, ry0)) / float(max(1, gh))
    if y_overlap < 0.55 or rx0 >= gx0 - 6:
        return None

    # 2. col_clues must sit above play_grid with strong horizontal overlap
    x_overlap = max(0, min(gx1, cx1) - max(gx0, cx0)) / float(max(1, gw))
    if x_overlap < 0.55 or cy0 >= gy0 - 6:
        return None

    pad_clue_x = max(4, int(round(gw * 0.025)))
    pad_clue_y = max(4, int(round(gh * 0.025)))
    x_clue_left = max(0, rx0 - pad_clue_x)
    y_clue_top = max(0, cy0 - pad_clue_y)

    if gx0 - x_clue_left < 12 or gy0 - y_clue_top < 12:
        return None

    conf = float(0.50 * grid_m[4] + 0.25 * row_m[4] + 0.25 * col_m[4])
    return {
        "grid_box": (gx0, gy0, gx1, gy1),
        "row_box": (x_clue_left, gy0, gx0, gy1),
        "col_box": (gx0, y_clue_top, gx1, gy0),
        "x_clue_left": int(x_clue_left),
        "y_clue_top": int(y_clue_top),
        "confidence": conf,
    }


class NonogramLayoutDetector:
    """ONNX Runtime CPU wrapper for the 3-region Nonogram layout UNet."""

    def __init__(self, model_path: str = NONOGRAM_LAYOUT_ONNX_PATH) -> None:
        self.model_path = model_path
        self.session = None
        self.input_name: Optional[str] = None
        self._load()

    def _load(self) -> None:
        if not self.model_path or not os.path.isfile(self.model_path):
            return
        try:
            import onnxruntime as ort

            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 2
            opts.inter_op_num_threads = 1
            self.session = ort.InferenceSession(
                self.model_path, sess_options=opts, providers=["CPUExecutionProvider"]
            )
            self.input_name = self.session.get_inputs()[0].name
        except Exception:
            self.session = None
            self.input_name = None

    @property
    def available(self) -> bool:
        return self.session is not None and self.input_name is not None

    def predict(self, bgr: np.ndarray, min_conf: float = 0.62) -> Optional[Dict[str, Any]]:
        """Predict Inverted-L `(grid_box, x_clue_left, y_clue_top)` on a BGR image."""
        if not self.available or bgr is None or bgr.size == 0:
            return None
        img_h, img_w = bgr.shape[:2]
        canvas, scale, pad_x, pad_y = letterbox_rgb(bgr, size=LAYOUT_INPUT_SIZE)
        inp = (canvas.astype(np.float32) / 255.0).transpose(2, 0, 1)[None, ...]
        try:
            logits = self.session.run(None, {self.input_name: inp})[0]
        except Exception:
            return None
        if logits.ndim != 4 or logits.shape[1] != 3:
            return None
        x = np.clip(logits[0].astype(np.float32), -20.0, 20.0)
        probs = 1.0 / (1.0 + np.exp(-x))
        decoded = decode_inverted_l_boxes(probs, scale, pad_x, pad_y, img_w, img_h, thr=0.45)
        if decoded is None or decoded["confidence"] < min_conf:
            return None
        return decoded


_GLOBAL_LAYOUT_DETECTOR: Optional[NonogramLayoutDetector] = None
_GLOBAL_LAYOUT_MTIME: float = -1.0


def get_layout_detector(model_path: str = NONOGRAM_LAYOUT_ONNX_PATH) -> NonogramLayoutDetector:
    """Return cached layout detector, auto-reloading if the ONNX file on disk changes."""
    global _GLOBAL_LAYOUT_DETECTOR, _GLOBAL_LAYOUT_MTIME
    mtime = os.path.getmtime(model_path) if os.path.isfile(model_path) else -1.0
    if (
        _GLOBAL_LAYOUT_DETECTOR is None
        or _GLOBAL_LAYOUT_DETECTOR.model_path != model_path
        or mtime != _GLOBAL_LAYOUT_MTIME
    ):
        _GLOBAL_LAYOUT_DETECTOR = NonogramLayoutDetector(model_path=model_path)
        _GLOBAL_LAYOUT_MTIME = mtime
    return _GLOBAL_LAYOUT_DETECTOR
