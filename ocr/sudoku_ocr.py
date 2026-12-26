import os
import sys
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from typing import List, Dict, Tuple, Any, Optional, Iterable, Set

PACKAGE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACKAGE_DIR not in sys.path:
    sys.path.insert(0, PACKAGE_DIR)

from ocr.features import (
    TrainedDigitClassifier,
    extract_cell_digit_crop_with_meta,
    extract_digit_features,
    get_digit_template_bank,
    get_digit_template_matrices,
)
from ocr.sudoku_cell_cnn import SudokuCellCNN

# Below this top-1 probability a cell keeps the legacy OCR result and is flagged uncertain.
CNN_MIN_CONF = 0.74
# Fallback to legacy OCR for the whole board when too many cells look unfamiliar to the CNN (e.g. hollow digits).
CNN_MAX_LOW_CONF_CELLS = 8
# Require higher CNN confidence to fill cells legacy OCR left empty, avoiding erased pencil ghosts.
CNN_FILL_EMPTY_CONF = 0.90


def _has_sudoku_duplicate(grid: np.ndarray) -> bool:
    """Return True if any nonzero digit repeats in a row, column, or 3x3 box."""
    for i in range(9):
        br = (i // 3) * 3
        bc = (i % 3) * 3
        for unit in (grid[i, :], grid[:, i], grid[br : br + 3, bc : bc + 3].ravel()):
            seen = 0
            for val in unit:
                d = int(val)
                if d > 0:
                    bit = 1 << d
                    if seen & bit:
                        return True
                    seen |= bit
    return False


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
        self.cell_cnn: Optional[SudokuCellCNN] = SudokuCellCNN() if use_neural_model else None
        self.hw_clfs: List[Tuple[float, TrainedDigitClassifier]] = []
        if use_neural_model:
            models_dir = os.path.join(PACKAGE_DIR, "models")
            for weight, fname in ((0.25, "digit_ocr_hw1.npz"), (0.30, "digit_ocr_hw2.npz")):
                mpath = os.path.join(models_dir, fname)
                if os.path.exists(mpath):
                    clf = TrainedDigitClassifier(model_path=mpath)
                    if clf.reload_if_needed():
                        self.hw_clfs.append((weight, clf))

    def _build_template_bank(self) -> None:
        self.templates = get_digit_template_bank()
        self.template_mats = get_digit_template_matrices()

    def classify_digit_with_info(
        self, crop_bin: np.ndarray, allow_zero: bool = True, use_neural: bool = True
    ) -> Tuple[int, float, float]:
        """Classify a single binary digit crop and return (digit, best_score, margin)."""
        ys, xs = np.where(crop_bin > 0)
        if len(xs) == 0:
            return 1, 0.0, 0.0
        crop = crop_bin[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
        h, w = crop.shape

        has_neural = use_neural and self.neural_clf is not None and self.neural_clf.reload_if_needed()

        # Chữ số '1' dạng nét dọc cực mảnh (vạch thẳng đứng, không thể là 3/6/8/9 viết tay)
        if w / float(h) < 0.28:
            return 1, 0.94, 0.35

        # Chữ số '1' viết tay/serif có nét mũ trên hoặc gạch chân nhưng phần thân giữa (38%..82% chiều cao) chỉ là 1 cột dọc rất hẹp
        if w / float(h) < 0.40:
            mid = crop[int(h * 0.38) : int(h * 0.82), :]
            _, m_xs = np.where(mid > 0)
            if len(m_xs) > 0 and (np.ptp(m_xs) + 1) / float(h) < 0.16:
                return 1, 0.94, 0.35

        # Khi không dùng model neural (ví dụ fallback template cho tổng lồng), giữ heuristic nhận '1' hẹp / có chân
        if not has_neural:
            if w / float(h) < 0.42:
                return 1, 0.94, 0.35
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
        norm_vec = norm.reshape(-1)
        norm_vec = norm_vec / (np.sqrt(float(np.sum(norm_vec * norm_vec))) + 1e-6)
        digit_scores: Dict[int, float] = {}
        for d in digits:
            mat = self.template_mats.get(d)
            digit_scores[d] = float(np.max(mat @ norm_vec)) if (mat is not None and len(mat) > 0) else -1e9

        best_tmpl_score = max(digit_scores.values())
        if self.neural_clf is not None and (use_neural or best_tmpl_score < 0.72):
            if self.neural_clf.reload_if_needed():
                feat = extract_digit_features(crop)
                probs = self.neural_clf.predict_proba_from_features(feat, allow_zero=allow_zero)
                proba_map: Optional[Dict[int, float]] = {d: float(probs[d]) for d in digits}
                if self.hw_clfs:
                    active_hw = [(w, c) for w, c in self.hw_clfs if c.reload_if_needed()]
                    if active_hw:
                        hw_w_sum = sum(w for w, _ in active_hw)
                        base_w = max(0.0, 1.0 - hw_w_sum)
                        total_w = base_w + hw_w_sum
                        blended = {d: (base_w / total_w) * proba_map[d] for d in digits}
                        for w, hw_clf in active_hw:
                            hw_probs = hw_clf.predict_proba_from_features(feat, allow_zero=allow_zero)
                            for d in digits:
                                blended[d] += (w / total_w) * float(hw_probs[d])
                        proba_map = blended
            else:
                proba_map = None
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

    def _read_single_cage_sum(
        self, cell_gray: np.ndarray, thr_ratio: float = 0.62, cage_size: int = 0, use_neural: bool = False
    ) -> int:
        """
        Cắt vùng góc trên-trái của ô đầu lồng (head cell 100x100 px) để đọc số tổng (Sum clue).
        Hỗ trợ cả Dark Mode, lọc nhiễu ghi chú/chữ viết tay lớn chạm góc và ràng buộc biên tổng theo số ô của lồng.
        """
        work_cell = cell_gray
        if work_cell.size > 0:
            inner = work_cell[6:-6, 6:-6] if min(work_cell.shape[:2]) >= 20 else work_cell
            bg_med = float(np.median(inner))
            tl_probe = work_cell[2:34, 2:46]
            if tl_probe.size > 0 and bg_med < 155.0:
                bright_c = float(np.percentile(tl_probe, 98.5) - bg_med)
                dark_c = float(bg_med - np.percentile(tl_probe, 1.5))
                if bright_c > 28.0 and dark_c < 25.0 and bright_c > dark_c * 1.5:
                    work_cell = 255 - work_cell

        roi = work_cell[2:34, 2:46].copy()
        p_min, p_max = np.percentile(roi, 2), np.percentile(roi, 90)
        if p_max - p_min < 25:
            return 0

        thr_val = p_min + thr_ratio * (p_max - p_min)
        th = (roi < thr_val).astype(np.uint8) * 255

        # Loại bỏ các vạch viền hoặc nét đứt sát mép trên (kể cả khi viền ngoài bị dịch xuống rr=0..12) và mép trái
        th_h, th_w = th.shape[:2]
        for rr in range(min(13, th_h)):
            r_dens = float(np.mean(th[rr, :] > 0))
            if r_dens > 0.78 or (
                rr < 3 and r_dens > 0.50 and rr + 3 < th_h and float(np.mean(th[rr + 3, :] > 0)) < 0.25
            ):
                th[rr, :] = 0
        for cc in range(min(10, th_w)):
            c_dens = float(np.mean(th[:, cc] > 0))
            if c_dens > 0.78 or (
                cc < 5 and c_dens > 0.50 and cc + 3 < th_w and float(np.mean(th[:, cc + 3] > 0)) < 0.25
            ):
                th[:, cc] = 0

        cnts, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        raw_boxes = []
        for k in cnts:
            bx, by, bw, bh = cv2.boundingRect(k)
            if 10 <= bh <= 24 and bw >= 2 and by <= 18:
                bpx = int(np.sum(th[by : by + bh, bx : bx + bw] > 0))
                if bpx >= 12:
                    raw_boxes.append((bx, by, bw, bh, bpx))

        # Loại mảnh nét đứt dọc/ngang nhỏ nằm ngay dưới hoặc chồng lên vùng x của chữ số chính to hơn
        kept_boxes = []
        for bx, by, bw, bh, bpx in raw_boxes:
            subsumed_tick = False
            for ox, oy, ow, oh, opx in raw_boxes:
                if (bx, by, bw, bh) == (ox, oy, ow, oh):
                    continue
                x_ov = min(bx + bw, ox + ow) - max(bx, ox)
                if bw <= 4 and x_ov >= max(1, bw * 0.5) and opx >= bpx * 2.5 and by >= oy + oh // 3:
                    subsumed_tick = True
                    break
            if not subsumed_tick:
                kept_boxes.append((bx, by, bw, bh))

        boxes = sorted(kept_boxes, key=lambda b: b[0])
        if not boxes:
            return 0

        # Chọn 1 hoặc cặp 2 chữ số nằm cùng hàng/cỡ ở góc trên-trái; bỏ qua mảnh vạch thừa đứng lẻ trước cặp chính
        def _is_digit_pair(b0, b1) -> bool:
            x0, y0, w0, h0 = b0
            x1, y1, w1, h1 = b1
            same_baseline = abs(y1 - y0) <= 5 and abs((y1 + h1) - (y0 + h0)) <= 6
            same_size = 0.68 <= (h1 / float(max(1, h0))) <= 1.45
            close_pair = (x1 - (x0 + w0)) <= 10
            return close_pair and same_baseline and same_size

        filtered_boxes = [boxes[0]]
        if len(boxes) >= 2:
            if _is_digit_pair(boxes[0], boxes[1]):
                filtered_boxes = [boxes[0], boxes[1]]
            elif len(boxes) >= 3 and boxes[0][2] <= 4 and _is_digit_pair(boxes[1], boxes[2]):
                filtered_boxes = [boxes[1], boxes[2]]

        digit_crops: List[np.ndarray] = []
        for x, y, w, h in filtered_boxes:
            sub = th[y : y + h, x : x + w]
            # Nếu bounding box quá rộng (2 chữ số dính nhau), tách đôi tại điểm thung lũng theo cột
            if w / float(h) > 0.85 and w >= 9:
                col_sum = np.sum(sub > 0, axis=0)
                s_min = max(3, int(w * 0.28))
                s_max = min(w - 3, int(w * 0.68))
                if s_max > s_min:
                    split_x = s_min + int(np.argmin(col_sum[s_min:s_max]))
                    if int(col_sum[split_x]) <= max(2, int(round(h * 0.20))):
                        digit_crops.append(sub[:, :split_x])
                        digit_crops.append(sub[:, split_x:])
                        continue
            digit_crops.append(sub)

        digits_read: List[int] = []
        for i_d, dc in enumerate(digit_crops[:2]):
            # Crisp corner cage sums rely on multi-font template matching first (falls back to ML if score < 0.72 or on retry)
            d = self.classify_digit(dc, allow_zero=(i_d > 0), use_neural=use_neural)
            digits_read.append(d)

        val = 0
        for d in digits_read:
            val = val * 10 + d
        return val

    def read_all_cage_sums(self, cells_9x9: np.ndarray, cages: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int]:
        """
        Đọc số tổng cho toàn bộ các lồng.
        Sử dụng quy tắc bất biến của Killer Sudoku: Tổng tất cả các lồng trên bảng 9x9 = 405.
        Tự động thử các ngưỡng nhị phân hóa gần nhau (và chế độ neural nếu template chưa đạt 405) để chọn kết quả đạt chính xác tổng = 405.
        """
        best_sums: List[int] = []
        best_diff = 10**9

        attempts = [
            (False, 0.62),
            (False, 0.58),
            (False, 0.65),
            (False, 0.54),
            (True, 0.62),
            (True, 0.58),
            (True, 0.65),
            (True, 0.54),
        ]
        for use_ml, ratio in attempts:
            current_sums = []
            for cage in cages:
                r, c = cage["head"]
                cell_img = cells_9x9[r, c]
                cell_gray = cv2.cvtColor(cell_img, cv2.COLOR_BGR2GRAY) if len(cell_img.shape) == 3 else cell_img
                s_val = self._read_single_cage_sum(
                    cell_gray, thr_ratio=ratio, cage_size=len(cage.get("cells", [])), use_neural=use_ml
                )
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

    def _read_given_digits_legacy(
        self,
        cells_9x9: np.ndarray,
        cage_heads: Optional[Iterable[Tuple[int, int]]] = None,
    ) -> Tuple[np.ndarray, List[List[int]], List[Tuple[float, int, int]]]:
        """
        Đọc các chữ số điền sẵn (Given digits) kèm danh sách các ô có độ tin cậy OCR thấp.
        Trả về (grid, uncertain_cells [[r, c], ...], scored_cells [(margin, r, c), ...]).
        """
        head_set: Set[Tuple[int, int]] = {(int(hr), int(hc)) for hr, hc in cage_heads} if cage_heads else set()
        candidates: Dict[Tuple[int, int], Tuple[np.ndarray, Dict[str, float]]] = {}
        for r in range(9):
            for c in range(9):
                cell_img = cells_9x9[r, c]
                cell_gray = cv2.cvtColor(cell_img, cv2.COLOR_BGR2GRAY) if len(cell_img.shape) == 3 else cell_img
                crop, meta = extract_cell_digit_crop_with_meta(cell_gray, has_cage_sum=((r, c) in head_set))
                if crop is not None and meta is not None:
                    candidates[(r, c)] = (crop, meta)

        # Lọc vết tẩy mờ, chữ in mặt sau xuyên giấy và ghi chú nhiều chữ số bằng chì nhạt
        # theo ngưỡng tương đối so với độ tương phản chữ thật trên cùng bảng (tránh ảnh hưởng giấy báo mờ).
        if len(candidates) >= 12:
            ref_sep = float(np.percentile([m["csep"] for _, m in candidates.values()], 75))
            if ref_sep >= 70.0:
                to_drop = []
                for rc, (_, m) in candidates.items():
                    rel_sep = m["csep"] / ref_sep
                    is_faint_ghost = m["csep"] < 42.0 and rel_sep < 0.46 and m["fg_med"] >= 185.0
                    is_frag_ghost = rel_sep < 0.62 and m["fg_med"] >= 182.0 and m["largest_cc_frac"] < 0.65
                    is_faint_wide_note = rel_sep < 0.45 and m["fg_med"] >= 182.0 and m["wh"] >= 0.88
                    if is_faint_ghost or is_frag_ghost or is_faint_wide_note:
                        to_drop.append(rc)
                for rc in to_drop:
                    del candidates[rc]

        grid = np.zeros((9, 9), dtype=np.int32)
        uncertain_cells: List[List[int]] = []
        scored_cells: List[Tuple[float, int, int]] = []
        for r in range(9):
            for c in range(9):
                item = candidates.get((r, c))
                if item is not None:
                    crop, _ = item
                    d, score, margin = self.classify_digit_with_info(crop, allow_zero=False, use_neural=True)
                    grid[r, c] = d
                    scored_cells.append((margin, r, c))
                    if score < 0.66 or margin < 0.055:
                        uncertain_cells.append([int(r), int(c)])
        return grid, uncertain_cells, sorted(scored_cells, key=lambda x: x[0])

    def read_given_digits_with_uncertainty(
        self,
        cells_9x9: np.ndarray,
        cage_heads: Optional[Iterable[Tuple[int, int]]] = None,
    ) -> Tuple[np.ndarray, List[List[int]], List[Tuple[float, int, int]]]:
        """Fuse the batched 40x40 Sudoku cell CNN with the legacy OCR pipeline."""
        legacy_grid, legacy_uncertain, legacy_scored = self._read_given_digits_legacy(
            cells_9x9, cage_heads=cage_heads
        )
        probs = self.cell_cnn.predict_board_proba(cells_9x9) if self.cell_cnn is not None else None
        if probs is None:
            return legacy_grid, legacy_uncertain, legacy_scored

        pred_cls = np.argmax(probs, axis=2).astype(np.int32)
        max_prob = np.max(probs, axis=2)
        low_mask = max_prob < CNN_MIN_CONF
        if int(np.count_nonzero(low_mask)) > CNN_MAX_LOW_CONF_CELLS:
            return legacy_grid, legacy_uncertain, legacy_scored

        keep_legacy = low_mask | ((pred_cls > 0) & (legacy_grid == 0) & (max_prob < CNN_FILL_EMPTY_CONF))
        final_grid = np.where(keep_legacy, legacy_grid, pred_cls).astype(np.int32)
        uncertain_mask = low_mask | (pred_cls != legacy_grid)

        if _has_sudoku_duplicate(final_grid) and not _has_sudoku_duplicate(legacy_grid):
            final_grid = legacy_grid
            for lr, lc in legacy_uncertain:
                uncertain_mask[int(lr), int(lc)] = True

        uncertain_cells: List[List[int]] = [
            [int(r), int(c)] for r in range(9) for c in range(9) if uncertain_mask[r, c]
        ]
        scored_cells: List[Tuple[float, int, int]] = []
        for r in range(9):
            for c in range(9):
                d = int(final_grid[r, c])
                if d > 0:
                    row_p = probs[r, c]
                    other_max = float(np.max(np.delete(row_p, d)))
                    margin = float(row_p[d] - other_max)
                    scored_cells.append((margin, r, c))
        return final_grid, uncertain_cells, sorted(scored_cells, key=lambda x: x[0])

    def read_given_digits(
        self,
        cells_9x9: np.ndarray,
        cage_heads: Optional[Iterable[Tuple[int, int]]] = None,
    ) -> np.ndarray:
        """
        Đọc các chữ số lớn đã điền sẵn (Given digits) ở vùng tâm của 81 ô.
        Hỗ trợ cả ảnh màn hình sắc nét lẫn ảnh chụp giấy/sách báo mờ hoặc chiếu sáng không đều.
        Trả về ma trận (9, 9) chứa các số 0..9 (0 là ô trống).
        """
        return self.read_given_digits_with_uncertainty(cells_9x9, cage_heads=cage_heads)[0]
