import os
import sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from typing import List, Dict, Tuple, Any, Optional

PACKAGE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from ocr.features import (
    TrainedDigitClassifier,
    build_digit_template_bank,
    extract_cell_digit_crop,
)


class KillerSudokuOCR:
    """
    Bước 3: Đọc số tổng (Sum clue) ở góc trên-trái của ô đầu lồng và số điền sẵn (Given digit) ở tâm ô.
    Kết hợp Template Bank đa font và bộ phân loại neural (HOG + MLP) khi đã có model được train.
    """

    def __init__(self, use_neural_model: bool = True) -> None:
        self.templates: Dict[int, List[np.ndarray]] = {d: [] for d in range(10)}
        self._build_template_bank()
        self.neural_clf: Optional[TrainedDigitClassifier] = (
            TrainedDigitClassifier() if use_neural_model else None
        )

    def _build_template_bank(self) -> None:
        self.templates = build_digit_template_bank()

    def classify_digit_with_info(
        self, crop_bin: np.ndarray, allow_zero: bool = True, use_neural: bool = True
    ) -> Tuple[int, float, float]:
        """Classify a single binary digit crop and return (digit, best_score, margin)."""
        ys, xs = np.where(crop_bin > 0)
        if len(xs) == 0:
            return 1, 0.0, 0.0
        crop = crop_bin[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
        h, w = crop.shape

        # Chữ số '1' không chân rất hẹp
        if w / float(h) < 0.42:
            return 1, 0.94, 0.35

        # Chữ số '1' có gạch chân ngang (serif): phần thân giữa (28%..78% chiều cao) chỉ là 1 cột dọc hẹp
        mid = crop[int(h * 0.28) : int(h * 0.78), :]
        _, m_xs = np.where(mid > 0)
        if len(m_xs) > 0 and (np.ptp(m_xs) + 1) / float(h) < 0.25:
            return 1, 0.94, 0.35

        # Serif '7' (nhánh ngang trên đầy, chân dưới hẹp lệch tâm, góc giữa-trái trống) khi chưa nạp model neural
        if not allow_zero and h >= 22 and w / float(h) >= 0.48:
            if self.neural_clf is None or not self.neural_clf.reload_if_needed():
                top = crop[: max(1, int(h * 0.25)), :]
                bot = crop[int(h * 0.78) :, :]
                mid_left = crop[int(h * 0.35) : int(h * 0.78), : max(1, int(w * 0.35))]
                _, t_xs = np.where(top > 0)
                _, b_xs = np.where(bot > 0)
                top_span = (np.ptp(t_xs) + 1) / float(w) if len(t_xs) > 0 else 0.0
                bot_span = (np.ptp(b_xs) + 1) / float(w) if len(b_xs) > 0 else 0.0
                if (
                    top_span >= 0.82
                    and bot_span <= 0.56
                    and float(np.mean(top > 0)) >= 0.50
                    and float(np.mean(mid_left > 0)) <= 0.08
                ):
                    return 7, 0.90, 0.25

        norm = cv2.resize(crop, (20, 28), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
        digits = list(range(10) if allow_zero else range(1, 10))
        norm_energy = float(np.sum(norm ** 2))
        digit_scores: Dict[int, float] = {}
        for d in digits:
            best_for_d = -1e9
            for tmpl in self.templates[d]:
                denom = np.sqrt(norm_energy * float(np.sum(tmpl ** 2))) + 1e-6
                score = float(np.sum(norm * tmpl)) / denom
                if score > best_for_d:
                    best_for_d = score
            digit_scores[d] = best_for_d

        best_tmpl_score = max(digit_scores.values())
        if self.neural_clf is not None and (use_neural or best_tmpl_score < 0.72):
            proba_map = self.neural_clf.predict_proba(crop, allow_zero=allow_zero)
            if proba_map is not None:
                w_ml = 0.70 if not allow_zero else 0.45
                for d in digits:
                    digit_scores[d] = w_ml * proba_map[d] + (1.0 - w_ml) * digit_scores[d]

        ranked = sorted(digit_scores.items(), key=lambda kv: kv[1], reverse=True)
        best_d, best_s = ranked[0]
        ru_s = ranked[1][1] if len(ranked) > 1 else 0.0
        return int(best_d), float(best_s), float(best_s - ru_s)

    def classify_digit(self, crop_bin: np.ndarray, allow_zero: bool = True, use_neural: bool = True) -> int:
        return self.classify_digit_with_info(crop_bin, allow_zero=allow_zero, use_neural=use_neural)[0]

    def _read_single_cage_sum(self, cell_gray: np.ndarray, thr_ratio: float = 0.62) -> int:
        """
        Cắt vùng góc trên-trái của ô đầu lồng (head cell 100x100 px) để đọc số tổng (Sum clue).
        """
        roi = cell_gray[2:34, 2:46].copy()
        p_min, p_max = np.percentile(roi, 2), np.percentile(roi, 90)
        if p_max - p_min < 25:
            return 0

        thr_val = p_min + thr_ratio * (p_max - p_min)
        th = (roi < thr_val).astype(np.uint8) * 255

        # Loại bỏ các vạch viền hoặc nét đứt sát mép trên (rr=0..4) và mép trái (cc=0..4)
        for rr in range(5):
            if np.mean(th[rr, :] > 0) > 0.50:
                th[rr, :] = 0
        for cc in range(5):
            # Chỉ xóa cột cc nếu cách nó 3 px về bên phải là khoảng trắng (tức cc là nét viền dọc, không phải thân chữ số)
            if np.mean(th[:, cc] > 0) > 0.50 and np.mean(th[:, cc + 3] > 0) < 0.25:
                th[:, cc] = 0

        cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        boxes = sorted(
            [
                cv2.boundingRect(k)
                for k in cnts
                if 11 <= cv2.boundingRect(k)[3] <= 24
                and cv2.boundingRect(k)[2] >= 2
                and cv2.boundingRect(k)[1] <= 14
            ],
            key=lambda b: b[0],
        )

        digit_crops: List[np.ndarray] = []
        for x, y, w, h in boxes:
            sub = th[y : y + h, x : x + w]
            # Nếu bounding box quá rộng (2 chữ số dính nhau), tách đôi tại điểm thung lũng theo cột
            if w / float(h) > 0.85 and w >= 15:
                col_sum = np.sum(sub > 0, axis=0)
                s_min = max(4, int(w * 0.30))
                s_max = min(w - 4, int(w * 0.65))
                split_x = s_min + int(np.argmin(col_sum[s_min:s_max]))
                digit_crops.append(sub[:, :split_x])
                digit_crops.append(sub[:, split_x:])
            else:
                digit_crops.append(sub)

        val = 0
        for i_d, dc in enumerate(digit_crops[:2]):
            # Crisp corner cage sums rely on multi-font template matching first (falls back to ML if score < 0.72)
            d = self.classify_digit(dc, allow_zero=(i_d > 0), use_neural=False)
            val = val * 10 + d
        return val

    def read_all_cage_sums(self, cells_9x9: np.ndarray, cages: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int]:
        """
        Đọc số tổng cho toàn bộ các lồng.
        Sử dụng quy tắc bất biến của Killer Sudoku: Tổng tất cả các lồng trên bảng 9x9 = 405.
        Tự động thử các ngưỡng nhị phân hóa gần nhau để chọn kết quả đạt chính xác tổng = 405.
        """
        best_sums: List[int] = []
        best_diff = 10**9

        for ratio in [0.62, 0.58, 0.65, 0.54]:
            current_sums = []
            for cage in cages:
                r, c = cage["head"]
                cell_img = cells_9x9[r, c]
                cell_gray = cv2.cvtColor(cell_img, cv2.COLOR_BGR2GRAY) if len(cell_img.shape) == 3 else cell_img
                s_val = self._read_single_cage_sum(cell_gray, thr_ratio=ratio)
                current_sums.append(s_val)

            total = sum(current_sums)
            diff = abs(total - 405)
            if diff < best_diff:
                best_diff = diff
                best_sums = current_sums
            if diff == 0:
                break

        for cage, s_val in zip(cages, best_sums):
            cage["sum"] = s_val

        return cages, sum(best_sums)

    def read_given_digits_with_uncertainty(
        self, cells_9x9: np.ndarray
    ) -> Tuple[np.ndarray, List[List[int]], List[Tuple[float, int, int]]]:
        """
        Đọc các chữ số điền sẵn (Given digits) kèm danh sách các ô có độ tin cậy OCR thấp.
        Trả về (grid, uncertain_cells [[r, c], ...], scored_cells [(margin, r, c), ...]).
        """
        grid = np.zeros((9, 9), dtype=np.int32)
        uncertain_cells: List[List[int]] = []
        scored_cells: List[Tuple[float, int, int]] = []
        for r in range(9):
            for c in range(9):
                cell_img = cells_9x9[r, c]
                cell_gray = cv2.cvtColor(cell_img, cv2.COLOR_BGR2GRAY) if len(cell_img.shape) == 3 else cell_img
                crop = extract_cell_digit_crop(cell_gray)
                if crop is not None:
                    d, score, margin = self.classify_digit_with_info(crop, allow_zero=False, use_neural=True)
                    grid[r, c] = d
                    scored_cells.append((margin, r, c))
                    if score < 0.66 or margin < 0.055:
                        uncertain_cells.append([int(r), int(c)])
        return grid, uncertain_cells, sorted(scored_cells, key=lambda x: x[0])

    def read_given_digits(self, cells_9x9: np.ndarray) -> np.ndarray:
        """
        Đọc các chữ số lớn đã điền sẵn (Given digits) ở vùng tâm của 81 ô.
        Hỗ trợ cả ảnh màn hình sắc nét lẫn ảnh chụp giấy/sách báo mờ hoặc chiếu sáng không đều.
        Trả về ma trận (9, 9) chứa các số 0..9 (0 là ô trống).
        """
        return self.read_given_digits_with_uncertainty(cells_9x9)[0]
