"""
Lightweight CNN Digit Classifier for Nonogram clues (ONNX Runtime CPU inference).

Accepts soft-grayscale or binary digit crops, normalizes them with aspect-ratio
preservation onto a centered 28x28 canvas, and returns calibrated 10-class softmax
probabilities via `nonogram_digit_cnn.onnx` when present.
"""

import os
from typing import Dict, Optional

import cv2
import numpy as np

from ocr.features import crop_to_active_digit

MODELS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "models")
NONOGRAM_CNN_ONNX_PATH = os.path.join(MODELS_DIR, "nonogram_digit_cnn.onnx")
CNN_INPUT_SIZE = 28


def prepare_cnn_digit_canvas(crop_u8: np.ndarray, size: int = CNN_INPUT_SIZE) -> Optional[np.ndarray]:
    """
    Center-fit a uint8 digit crop (soft anti-aliased grayscale or binary, foreground > 0)
    onto a `(size, size)` uint8 canvas with a 3px quiet margin.
    """
    tight = crop_to_active_digit(crop_u8)
    if tight is None or tight.size == 0:
        return None
    h, w = tight.shape[:2]
    inner = size - 6
    scale = inner / float(max(h, w))
    nw = max(1, min(inner, int(round(w * scale))))
    nh = max(1, min(inner, int(round(h * scale))))
    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR
    resized = cv2.resize(tight, (nw, nh), interpolation=interp)
    canvas = np.zeros((size, size), dtype=np.uint8)
    y0 = (size - nh) // 2
    x0 = (size - nw) // 2
    canvas[y0 : y0 + nh, x0 : x0 + nw] = resized
    return canvas


class NonogramDigitCNN:
    """ONNX Runtime wrapper for the compact 28x28 soft-grayscale Nonogram digit CNN."""

    def __init__(self, model_path: str = NONOGRAM_CNN_ONNX_PATH) -> None:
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

    def predict_proba(self, crop_u8: np.ndarray, allow_zero: bool = True) -> Optional[Dict[int, float]]:
        """Return `{digit: prob}` over `0..9` (or `1..9` when `allow_zero=False`)."""
        if not self.available:
            return None
        canvas = prepare_cnn_digit_canvas(crop_u8, size=CNN_INPUT_SIZE)
        if canvas is None:
            return None
        inp = (canvas.astype(np.float32) / 255.0)[None, None, ...]
        try:
            logits = self.session.run(None, {self.input_name: inp})[0][0].astype(np.float64)
        except Exception:
            return None
        if logits.shape[0] != 10:
            return None
        logits = logits - np.max(logits)
        probs = np.exp(logits)
        if not allow_zero:
            probs[0] = 0.0
        total = float(np.sum(probs))
        if total <= 1e-12:
            return None
        probs /= total
        digits = range(10) if allow_zero else range(1, 10)
        return {int(d): float(probs[d]) for d in digits}
