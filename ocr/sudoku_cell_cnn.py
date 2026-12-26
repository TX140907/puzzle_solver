"""
Lightweight CNN Cell Classifier for Sudoku / Killer Sudoku (ONNX Runtime CPU inference).

Classifies each of the 81 warped board cells into 10 classes (0 = empty, 1..9 = digits)
in a single batch via `sudoku_cell_cnn.onnx` when present.
"""

import os
from typing import Optional

import cv2
import numpy as np

MODELS_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "models")
SUDOKU_CELL_CNN_ONNX_PATH = os.path.join(MODELS_DIR, "sudoku_cell_cnn.onnx")
CNN_INPUT_SIZE = 40
CNN_STD_EPS = 0.04


class SudokuCellCNN:
    """ONNX Runtime wrapper for the 40x40 Sudoku cell classifier CNN."""

    def __init__(self, model_path: str = SUDOKU_CELL_CNN_ONNX_PATH) -> None:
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

    def _preprocess_cell(self, cell: np.ndarray) -> Optional[np.ndarray]:
        if cell is None or cell.size == 0:
            return None
        if cell.ndim == 3:
            channels = cell.shape[2]
            if channels == 4:
                gray = cv2.cvtColor(cell, cv2.COLOR_BGRA2GRAY)
            elif channels == 3:
                gray = cv2.cvtColor(cell, cv2.COLOR_BGR2GRAY)
            elif channels == 1:
                gray = cell[:, :, 0]
            else:
                return None
        elif cell.ndim == 2:
            gray = cell
        else:
            return None
        if gray.shape[:2] != (CNN_INPUT_SIZE, CNN_INPUT_SIZE):
            gray = cv2.resize(gray, (CNN_INPUT_SIZE, CNN_INPUT_SIZE), interpolation=cv2.INTER_AREA)
        gray = gray.astype(np.uint8, copy=False)
        x = gray.astype(np.float32) / np.float32(255.0)
        mean = x.mean()
        std = x.std(ddof=0)
        return (x - mean) / (std + CNN_STD_EPS)

    def predict_board_proba(self, cells_9x9) -> Optional[np.ndarray]:
        """Return float array `(9, 9, 10)` of softmax probabilities, or `None` on failure."""
        if not self.available:
            return None
        try:
            batch = np.empty((81, 1, CNN_INPUT_SIZE, CNN_INPUT_SIZE), dtype=np.float32)
            for r in range(9):
                for c in range(9):
                    norm = self._preprocess_cell(cells_9x9[r][c])
                    if norm is None:
                        return None
                    batch[r * 9 + c, 0] = norm
            logits = np.asarray(self.session.run(None, {self.input_name: batch})[0])
            if logits.shape != (81, 10):
                return None
            logits = logits.astype(np.float64)
            logits = logits - np.max(logits, axis=1, keepdims=True)
            exp = np.exp(logits)
            denom = np.sum(exp, axis=1, keepdims=True)
            if not np.all(np.isfinite(denom)) or np.any(denom <= 1e-12):
                return None
            probs = exp / denom
            return probs.reshape(9, 9, 10)
        except Exception:
            return None
