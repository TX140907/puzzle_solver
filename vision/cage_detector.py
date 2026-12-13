import os
import cv2
import numpy as np
from typing import List, Tuple, Dict, Any


class DisjointSet:
    """Cấu trúc dữ liệu Disjoint Set (Union-Find) để gom các ô cùng lồng (Cage)."""

    def __init__(self, n: int):
        self.parent = list(range(n))

    def find(self, i: int) -> int:
        if self.parent[i] != i:
            self.parent[i] = self.find(self.parent[i])
        return self.parent[i]

    def union(self, i: int, j: int) -> None:
        root_i = self.find(i)
        root_j = self.find(j)
        if root_i != root_j:
            # Luôn chọn ô có chỉ số nhỏ hơn (tức ưu tiên hàng nhỏ hơn, rồi cột nhỏ hơn) làm gốc đại diện
            if root_i < root_j:
                self.parent[root_j] = root_i
            else:
                self.parent[root_i] = root_j


def has_dashed_wall(profile_1d: np.ndarray) -> bool:
    """
    Phân tích mặt cắt ngang 1 chiều (dài 33 px: từ -16 đến +16 quanh vách ngăn giữa 2 ô).
    - Ở chính giữa luôn có 1 đỉnh cao (~255) là đường kẻ lưới liền (solid grid line).
    - Nếu 2 ô kề nhau thuộc KHÁC lồng: ở 2 bên đường kẻ lưới (cách một khe trắng 2-5 px)
      sẽ có 2 đường nét đứt song song của 2 lồng -> tạo ra 2 đỉnh phụ có giá trị trung bình ~120..220.
    - Nếu 2 ô kề nhau thuộc CÙNG lồng: 2 bên đường kẻ lưới hoàn toàn trống (xấp xỉ 0).
    """
    center_idx = len(profile_1d) // 2  # 16
    n_len = len(profile_1d)

    # Tìm đỉnh đường kẻ lưới chính quanh tâm [-2..+2] trước để tránh nhảy nhầm sang mép vách nét đứt
    # khi đường kẻ lưới gốc (#bec6d4 trên sudoku.com) mờ hơn nét đứt dưới camera điện thoại.
    near_start = max(0, center_idx - 2)
    near_end = min(n_len, center_idx + 3)
    grid_peak_idx = near_start + int(np.argmax(profile_1d[near_start:near_end]))
    center_core_max = float(np.max(profile_1d[max(0, center_idx - 1) : min(n_len, center_idx + 2)]))
    if center_core_max < 110:
        # Nếu vùng lõi chính giữa mờ/mất hoặc bị lệch nhẹ, kiểm tra xem hai bên vách ngăn có 2 đỉnh nét đứt rõ đối xứng không
        l_start, l_end = max(0, center_idx - 13), max(0, center_idx - 2)
        r_start, r_end = min(n_len, center_idx + 3), min(n_len, center_idx + 14)
        if l_end > l_start and r_end > r_start:
            l_idx = l_start + int(np.argmax(profile_1d[l_start:l_end]))
            r_idx = r_start + int(np.argmax(profile_1d[r_start:r_end]))
            left_bmax = float(profile_1d[l_idx])
            right_bmax = float(profile_1d[r_idx])
            if (r_idx - l_idx) >= 9 and left_bmax > 95 and right_bmax > 95:
                trough = float(np.min(profile_1d[l_idx + 1 : r_idx]))
                if trough <= 0.55 * min(left_bmax, right_bmax):
                    return True

    if profile_1d[grid_peak_idx] < 110:
        wide_start = max(0, center_idx - 10)
        wide_end = min(n_len, center_idx + 11)
        wide_peak = wide_start + int(np.argmax(profile_1d[wide_start:wide_end]))
        if profile_1d[wide_peak] > profile_1d[grid_peak_idx]:
            grid_peak_idx = wide_peak

    # Mở rộng sang 2 bên để xác định toàn bộ bề dày đường kẻ lưới chính (khi giá trị > 80)
    # Cho phép vượt qua khe rỗng <= 1 px do adaptiveThreshold làm rỗng lõi vạch kẻ hộp 3x3 dày (>= 200 ở cả 2 bên khe)
    left_bound = grid_peak_idx
    while left_bound > 0:
        if profile_1d[left_bound - 1] > 80:
            left_bound -= 1
        elif left_bound >= 2 and profile_1d[left_bound] >= 200 and profile_1d[left_bound - 2] >= 200:
            left_bound -= 2
        else:
            break

    right_bound = grid_peak_idx
    while right_bound < len(profile_1d) - 1:
        if profile_1d[right_bound + 1] > 80:
            right_bound += 1
        elif (
            right_bound <= len(profile_1d) - 3
            and profile_1d[right_bound] >= 200
            and profile_1d[right_bound + 2] >= 200
        ):
            right_bound += 2
        else:
            break

    # Chừa thêm 1 px đệm mỗi bên đường kẻ lưới và giới hạn vùng tìm nét đứt trong bán kính 11 px
    # (nét đứt thực tế luôn nằm cách vạch lưới 3..10 px; giới hạn này tránh chạm vào ghi chú bút chì sâu bên trong ô)
    left_end = max(0, left_bound - 1)
    left_start = max(0, left_bound - 11)
    right_start = min(len(profile_1d), right_bound + 2)
    right_end = min(len(profile_1d), right_bound + 12)
    left_region = profile_1d[left_start:left_end]
    right_region = profile_1d[right_start:right_end]

    left_max = float(np.max(left_region)) if len(left_region) > 0 else 0.0
    right_max = float(np.max(right_region)) if len(right_region) > 0 else 0.0

    # Nếu có vách ngăn lồng, cả 2 phía (hoặc trung bình 2 phía) đều có đỉnh của nét đứt (> 90)
    return (left_max > 90 and right_max > 90) or ((left_max + right_max) / 2.0 > 110)


def detect_cages(board_color: np.ndarray) -> Tuple[np.ndarray, List[Dict[str, Any]]]:
    """
    Bước 2: Xác định các lồng (Cages) từ ảnh bảng Sudoku 900x900 (mỗi ô 100x100 px).
    - Kiểm tra 72 vách dọc và 72 vách ngang giữa các ô kề nhau.
    - Chỉ quét đoạn [44..86] px của mỗi cạnh (bỏ qua 44% đầu góc trên-trái để không bao giờ
      chạm vào con số tổng Sum clue ở góc trên-trái).
    - Dùng DisjointSet để gom các ô thông nhau thành từng lồng.
    Trả về:
        - cage_map: Ma trận (9, 9) chứa ID lồng (0..num_cages-1) của từng ô
        - cages: Danh sách các dict {"id": int, "cells": [(r, c), ...], "head": (r, c)}
    """
    if board_color.shape[0] != 900 or board_color.shape[1] != 900:
        board_img = cv2.resize(board_color, (900, 900), interpolation=cv2.INTER_CUBIC)
    else:
        board_img = board_color

    gray = cv2.cvtColor(board_img, cv2.COLOR_BGR2GRAY) if len(board_img.shape) == 3 else board_img
    gray_med = float(np.median(gray))
    if gray_med < 135.0:
        bright_c = float(np.percentile(gray, 97)) - gray_med
        dark_c = gray_med - float(np.percentile(gray, 3))
        if bright_c > max(24.0, dark_c * 1.35):
            gray = 255 - gray
    thresh = cv2.adaptiveThreshold(
        cv2.GaussianBlur(gray, (3, 3), 0),
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        blockSize=11,
        C=3,
    )

    cell_size = 100
    half_win = 16
    seg_start = 44
    seg_end = 86

    dsu = DisjointSet(81)

    # 1. Kiểm tra vách ngăn dọc giữa (r, c) và (r, c+1)
    for r in range(9):
        y1 = r * cell_size + seg_start
        y2 = r * cell_size + seg_end
        for c in range(8):
            x_wall = (c + 1) * cell_size
            strip = thresh[y1:y2, x_wall - half_win : x_wall + half_win + 1]
            profile = strip.mean(axis=0)
            if not has_dashed_wall(profile):
                dsu.union(r * 9 + c, r * 9 + (c + 1))

    # 2. Kiểm tra vách ngăn ngang giữa (r, c) và (r+1, c)
    for r in range(8):
        y_wall = (r + 1) * cell_size
        for c in range(9):
            x1 = c * cell_size + seg_start
            x2 = c * cell_size + seg_end
            strip = thresh[y_wall - half_win : y_wall + half_win + 1, x1:x2]
            profile = strip.mean(axis=1)
            if not has_dashed_wall(profile):
                dsu.union(r * 9 + c, (r + 1) * 9 + c)

    # Gom nhóm các ô theo gốc đại diện
    groups: Dict[int, List[Tuple[int, int]]] = {}
    for idx in range(81):
        root = dsu.find(idx)
        r, c = divmod(idx, 9)
        groups.setdefault(root, []).append((r, c))

    # Sắp xếp danh sách lồng theo thứ tự ô đầu lồng (từ trên xuống dưới, trái sang phải)
    sorted_roots = sorted(groups.keys())
    cage_map = np.zeros((9, 9), dtype=np.int32)
    cages: List[Dict[str, Any]] = []

    for cage_id, root in enumerate(sorted_roots):
        cells = sorted(groups[root])
        head = cells[0]  # Ô có (row, col) nhỏ nhất luôn là nơi đặt số tổng (Sum clue)
        for r, c in cells:
            cage_map[r, c] = cage_id
        cages.append(
            {
                "id": cage_id,
                "cells": cells,
                "head": head,
                "sum": 0,  # Sẽ được điền ở Bước 3 (OCR)
            }
        )

    return cage_map, cages


def visualize_cages(board_color: np.ndarray, cage_map: np.ndarray, cages: List[Dict[str, Any]]) -> np.ndarray:
    """
    Vẽ màu phân biệt từng lồng và đánh dấu ô đầu lồng (head) để kiểm tra trực quan.
    """
    vis = board_color.copy()
    if vis.shape[0] != 900 or vis.shape[1] != 900:
        vis = cv2.resize(vis, (900, 900))

    np.random.seed(42)
    palette = np.random.randint(80, 240, size=(len(cages) + 5, 3), dtype=np.uint8)

    overlay = vis.copy()
    cell_size = 100
    for r in range(9):
        for c in range(9):
            cid = cage_map[r, c]
            color = tuple(int(v) for v in palette[cid])
            y1, y2 = r * cell_size, (r + 1) * cell_size
            x1, x2 = c * cell_size, (c + 1) * cell_size
            cv2.rectangle(overlay, (x1, y1), (x2, y2), color, -1)

    vis = cv2.addWeighted(overlay, 0.35, vis, 0.65, 0)

    # Vẽ đường viền đậm bao quanh từng lồng
    for r in range(9):
        for c in range(9):
            y1, y2 = r * cell_size, (r + 1) * cell_size
            x1, x2 = c * cell_size, (c + 1) * cell_size
            if r == 0 or cage_map[r - 1, c] != cage_map[r, c]:
                cv2.line(vis, (x1, y1), (x2, y1), (0, 0, 220), 3)
            if r == 8 or cage_map[r + 1, c] != cage_map[r, c]:
                cv2.line(vis, (x1, y2), (x2, y2), (0, 0, 220), 3)
            if c == 0 or cage_map[r, c - 1] != cage_map[r, c]:
                cv2.line(vis, (x1, y1), (x1, y2), (0, 0, 220), 3)
            if c == 8 or cage_map[r, c + 1] != cage_map[r, c]:
                cv2.line(vis, (x2, y1), (x2, y2), (0, 0, 220), 3)

    # Đánh dấu khoanh tròn đỏ nhỏ tại góc trên-trái của ô đầu lồng (head)
    for cage in cages:
        hr, hc = cage["head"]
        cx, cy = hc * cell_size + 18, hr * cell_size + 18
        cv2.circle(vis, (cx, cy), 16, (255, 0, 0), 2)

    return vis


if __name__ == "__main__":
    from board_extractor import extract_killer_sudoku_board

    samples_dir = os.path.join(os.path.dirname(__file__), "samples")
    output_dir = os.path.join(os.path.dirname(__file__), "debug_output")
    os.makedirs(output_dir, exist_ok=True)

    for fname in sorted(os.listdir(samples_dir)):
        if not fname.lower().endswith((".png", ".jpg", ".jpeg")):
            continue
        img_path = os.path.join(samples_dir, fname)
        board_img, _, _, _ = extract_killer_sudoku_board(img_path, board_size=900)
        if board_img is not None:
            cage_map, cages = detect_cages(board_img)
            vis = visualize_cages(board_img, cage_map, cages)
            base = os.path.splitext(fname)[0]
            out_path = os.path.join(output_dir, f"{base}_cages.png")
            cv2.imwrite(out_path, vis)
            sizes = [len(c["cells"]) for c in cages]
            print(f"{fname}: Phát hiện {len(cages)} lồng | Tổng số ô = {sum(sizes)} | Kích thước lồng min={min(sizes)}, max={max(sizes)}")
