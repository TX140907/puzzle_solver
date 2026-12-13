import os
import cv2
import numpy as np
from typing import Tuple, List, Optional, Dict, Any


def preprocess_image(gray: np.ndarray) -> np.ndarray:
    """
    Bước 1: Tiền xử lý ảnh grayscale.
    Làm mờ nhẹ với GaussianBlur(5, 5) và nhị phân hóa bằng adaptiveThreshold.
    """
    blurred = cv2.GaussianBlur(gray, (5, 5), 0)
    thresh = cv2.adaptiveThreshold(
        blurred,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        blockSize=11,
        C=2,
    )
    return thresh


def order_points(pts: np.ndarray) -> np.ndarray:
    """
    Sắp xếp 4 đỉnh tứ giác theo thứ tự:
    top-left, top-right, bottom-right, bottom-left.
    """
    rect = np.zeros((4, 2), dtype="float32")
    s = pts.sum(axis=1)
    rect[0] = pts[np.argmin(s)]
    rect[2] = pts[np.argmax(s)]

    diff = np.diff(pts, axis=1)
    rect[1] = pts[np.argmin(diff)]
    rect[3] = pts[np.argmax(diff)]
    return rect


def warp_board(image: np.ndarray, quad: np.ndarray, board_size: int = 900) -> np.ndarray:
    """
    Cắt và biến đổi phối cảnh (hoặc crop chuẩn) tứ giác ứng viên về kích thước chuẩn board_size x board_size.
    Mặc định dùng 900x900 (mỗi ô 100x100 px) để giữ độ nét cho số tổng (Sum clue) và nét đứt.
    """
    rect = order_points(quad.reshape(4, 2).astype("float32"))
    dst = np.array(
        [
            [0, 0],
            [board_size - 1, 0],
            [board_size - 1, board_size - 1],
            [0, board_size - 1],
        ],
        dtype="float32",
    )
    M = cv2.getPerspectiveTransform(rect, dst)
    warped = cv2.warpPerspective(image, M, (board_size, board_size), flags=cv2.INTER_CUBIC)
    return warped


def find_candidate_quads(thresh: np.ndarray, min_area_ratio: float = 0.03, max_area_ratio: float = 1.0) -> List[np.ndarray]:
    """
    Bước 2: Lọc hình học (Geometric Filtering).
    Lấy top 15 contour có diện tích lớn nhất, giữ lại các tứ giác lồi gần vuông (0.92 <= W/H <= 1.08).
    """
    img_h, img_w = thresh.shape[:2]
    img_area = float(img_h * img_w)

    # Đóng nhẹ các khe hở 1-2 px trên viền ngoài (do highlight ô)
    kernel_close = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    closed = cv2.morphologyEx(thresh, cv2.MORPH_CLOSE, kernel_close)

    contours, _ = cv2.findContours(closed, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)
    # Sắp xếp giảm dần theo diện tích và lấy top 15 contour trong ngưỡng diện tích
    valid_area_contours = [
        cnt for cnt in contours
        if (min_area_ratio * img_area) <= cv2.contourArea(cnt) <= (max_area_ratio * img_area)
    ]
    valid_area_contours = sorted(valid_area_contours, key=cv2.contourArea, reverse=True)[:15]

    candidates: List[np.ndarray] = []
    for cnt in valid_area_contours:
        peri = cv2.arcLength(cnt, True)
        approx = cv2.approxPolyDP(cnt, 0.02 * peri, True)

        # Nếu approxPolyDP chưa ra đúng 4 đỉnh do viền có gờ nhẹ, thử lấy bounding box từ convexHull
        if len(approx) != 4:
            hull = cv2.convexHull(cnt)
            peri_hull = cv2.arcLength(hull, True)
            approx = cv2.approxPolyDP(hull, 0.02 * peri_hull, True)

        if len(approx) == 4 and cv2.isContourConvex(approx):
            x, y, w, h = cv2.boundingRect(approx)
            aspect_ratio = float(w) / float(h) if h > 0 else 0.0
            # Kiểm tra tỷ lệ gần vuông và độ lấp đầy diện tích (tránh tứ giác méo)
            rect_area = float(w * h)
            fill_ratio = cv2.contourArea(approx) / rect_area if rect_area > 0 else 0.0

            if 0.92 <= aspect_ratio <= 1.08 and fill_ratio >= 0.85:
                # Tránh thêm 2 contour trùng nhau (viền ngoài và viền trong của cùng 1 bảng)
                is_duplicate = False
                for existing in candidates:
                    ex, ey, ew, eh = cv2.boundingRect(existing)
                    if abs(x - ex) < 15 and abs(y - ey) < 15 and abs(w - ew) < 25 and abs(h - eh) < 25:
                        is_duplicate = True
                        break
                if not is_duplicate:
                    candidates.append(approx)

    return candidates


def verify_sudoku_grid(warped_gray: np.ndarray) -> Tuple[bool, Dict[str, Any]]:
    """
    Bước 3: Xác thực lưới 9x9 (Grid Verification).
    - Resize bản kiểm tra về 450x450 theo đúng đặc tả để tách đường thẳng bằng morphologyEx (45x1) và (1x45).
    - Kiểm tra đường kẻ khối 3x3 tại 1/3 (px 150) và 2/3 (px 300) với sai số +-10 px kéo dài > 50% bảng.
    - Bổ sung kiểm tra cấu trúc nội bộ 9x9 (đường kẻ con hoặc nét đứt lồng tại các vị trí k/9) để loại bỏ
      hoàn toàn bàn phím số 3x3 hoặc quảng cáo vuông.
    """
    check_size = 450
    resized = cv2.resize(warped_gray, (check_size, check_size), interpolation=cv2.INTER_AREA)
    bin_img = preprocess_image(resized)

    # Tách đường thẳng ngang và dọc bằng MORPH_OPEN với kernel (45x1) và (1x45)
    horiz_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (45, 1))
    vert_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 45))

    horiz_lines = cv2.morphologyEx(bin_img, cv2.MORPH_OPEN, horiz_kernel)
    vert_lines = cv2.morphologyEx(bin_img, cv2.MORPH_OPEN, vert_kernel)

    # Tính tổng số pixel trắng (giá trị > 0) theo từng hàng và từng cột
    row_counts = np.sum(horiz_lines > 0, axis=1) / float(check_size)
    col_counts = np.sum(vert_lines > 0, axis=0) / float(check_size)

    # Vị trí 1/3 (150) và 2/3 (300) với sai số +-10 px
    pos_1_3 = check_size // 3       # 150
    pos_2_3 = (check_size * 2) // 3 # 300
    tol = 10

    h_1_3 = float(np.max(row_counts[pos_1_3 - tol : pos_1_3 + tol + 1]))
    h_2_3 = float(np.max(row_counts[pos_2_3 - tol : pos_2_3 + tol + 1]))
    v_1_3 = float(np.max(col_counts[pos_1_3 - tol : pos_1_3 + tol + 1]))
    v_2_3 = float(np.max(col_counts[pos_2_3 - tol : pos_2_3 + tol + 1]))

    has_main_3x3_lines = (h_1_3 > 0.50 and h_2_3 > 0.50 and v_1_3 > 0.50 and v_2_3 > 0.50)

    # Kiểm tra thêm các đường chia 9x9 (tại 50, 100, 200, 250, 350, 400 px) bằng lọc nét ngang/dọc >= 5 px
    # (giữ được các nét đứt 5+ px của Killer Sudoku nhưng loại bỏ nhiễu moiré/chữ số trên một khối 3x3 đơn lẻ).
    sub_positions = [50, 100, 200, 250, 350, 400]
    sub_tol = 8
    h_sub_k = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 1))
    v_sub_k = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 5))
    h_sub = cv2.morphologyEx(bin_img, cv2.MORPH_OPEN, h_sub_k)
    v_sub = cv2.morphologyEx(bin_img, cv2.MORPH_OPEN, v_sub_k)
    row_line_density = np.sum(h_sub > 0, axis=1) / float(check_size)
    col_line_density = np.sum(v_sub > 0, axis=0) / float(check_size)

    active_sub_rows = sum(
        1 for p in sub_positions if np.max(row_line_density[p - sub_tol : p + sub_tol + 1]) > 0.18
    )
    active_sub_cols = sum(
        1 for p in sub_positions if np.max(col_line_density[p - sub_tol : p + sub_tol + 1]) > 0.18
    )

    if active_sub_rows < 5 or active_sub_cols < 5:
        bin_thin = cv2.adaptiveThreshold(
            cv2.GaussianBlur(resized, (3, 3), 0),
            255,
            cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
            cv2.THRESH_BINARY_INV,
            15,
            1,
        )
        h_thin = cv2.morphologyEx(bin_thin, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (19, 1)))
        v_thin = cv2.morphologyEx(bin_thin, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, 19)))
        row_thin_density = np.sum(h_thin > 0, axis=1) / float(check_size)
        col_thin_density = np.sum(v_thin > 0, axis=0) / float(check_size)
        thin_rows = sum(
            1 for p in sub_positions if np.max(row_thin_density[p - 10 : p + 11]) > 0.22
        )
        thin_cols = sum(
            1 for p in sub_positions if np.max(col_thin_density[p - 10 : p + 11]) > 0.22
        )
        active_sub_rows = max(active_sub_rows, thin_rows)
        active_sub_cols = max(active_sub_cols, thin_cols)

    is_9x9_grid = has_main_3x3_lines and (active_sub_rows >= 5) and (active_sub_cols >= 5)

    # Fallback cho trang sách cong (như ảnh chụp quyển Sudoku): các vạch 1/3 và 2/3 bị uốn cong +-18 px
    if not is_9x9_grid and (active_sub_rows >= 5) and (active_sub_cols >= 5):
        h_k25 = cv2.morphologyEx(bin_img, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (25, 1)))
        v_k25 = cv2.morphologyEx(bin_img, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, 25)))
        band = check_size // 3  # 150 px
        curve_tol = 18

        def _curved_ok(lines_img: np.ndarray, pos: int, is_row: bool) -> bool:
            strip_peaks = []
            for s_idx in range(3):
                a, b = s_idx * band, (s_idx + 1) * band
                sl = lines_img[max(0, pos - curve_tol) : min(check_size, pos + curve_tol + 1), a:b] if is_row else lines_img[a:b, max(0, pos - curve_tol) : min(check_size, pos + curve_tol + 1)]
                axis_sum = np.mean(sl > 0, axis=1 if is_row else 0)
                strip_peaks.append(float(np.max(axis_sum)) if axis_sum.size > 0 else 0.0)
            return min(strip_peaks) >= 0.35 and float(np.median(strip_peaks)) >= 0.48

        if (
            _curved_ok(h_k25, pos_1_3, True)
            and _curved_ok(h_k25, pos_2_3, True)
            and _curved_ok(v_k25, pos_1_3, False)
            and _curved_ok(v_k25, pos_2_3, False)
        ):
            is_9x9_grid = True

    info = {
        "h_1_3": round(h_1_3, 3),
        "h_2_3": round(h_2_3, 3),
        "v_1_3": round(v_1_3, 3),
        "v_2_3": round(v_2_3, 3),
        "active_sub_rows": active_sub_rows,
        "active_sub_cols": active_sub_cols,
    }
    return is_9x9_grid, info


def _rectify_warped_grid(board_color: np.ndarray, min_dev: float = 14.0) -> np.ndarray:
    """
    Nắn thẳng cục bộ lưới 9x9 cho bảng 900x900 (trang sách cong hoặc mép ngoài bị lệch).
    Nếu mọi đường kẻ đã trùng khớp (<= min_dev px) như ảnh chụp màn hình, trả về nguyên bản không nội suy lại.
    """
    h, w = board_color.shape[:2]
    if h != 900 or w != 900:
        return board_color

    gray = cv2.cvtColor(board_color, cv2.COLOR_BGR2GRAY) if len(board_color.shape) == 3 else board_color
    med = float(np.median(gray))
    if med < 135.0 and (float(np.percentile(gray, 97)) - med) > (med - float(np.percentile(gray, 3))) * 1.35:
        gray = 255 - gray

    th = cv2.adaptiveThreshold(
        cv2.GaussianBlur(gray, (3, 3), 0),
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        15,
        3,
    )
    hl = cv2.morphologyEx(th, cv2.MORPH_OPEN, np.ones((1, 29), np.uint8))
    vl = cv2.morphologyEx(th, cv2.MORPH_OPEN, np.ones((29, 1), np.uint8))

    def _find_global_lines(line_img: np.ndarray, axis_mean: int) -> List[Optional[float]]:
        res: List[Optional[float]] = []
        for k in range(10):
            ideal = k * 100 if k < 9 else 899
            lo, hi = max(0, ideal - 36), min(900, ideal + 37)
            sl = line_img[:, lo:hi] if axis_mean == 0 else line_img[lo:hi, :]
            prof = (sl > 0).mean(axis=axis_mean)
            if prof.size > 0 and float(np.max(prof)) >= 0.28:
                pk = int(np.argmax(prof))
                s0, s1 = max(0, pk - 3), min(len(prof), pk + 4)
                wts = prof[s0:s1]
                pos = lo + float(np.sum(np.arange(s0, s1) * wts) / max(1e-6, np.sum(wts)))
                res.append(pos)
            else:
                res.append(None)
        return res

    def _fill_line_1d(vals: List[Optional[float]]) -> List[float]:
        known = [(i, v) for i, v in enumerate(vals) if v is not None]
        if len(known) < 4:
            return [k * 100.0 if k < 9 else 899.0 for k in range(10)]
        xs = np.array([i for i, _ in known], dtype=np.float32)
        ys = np.array([v for _, v in known], dtype=np.float32)
        out: List[float] = []
        for k in range(10):
            v = vals[k]
            if v is None:
                if k < xs[0]:
                    slope = (ys[1] - ys[0]) / max(1.0, xs[1] - xs[0])
                    v = float(ys[0] + (k - xs[0]) * slope)
                elif k > xs[-1]:
                    slope = (ys[-1] - ys[-2]) / max(1.0, xs[-1] - xs[-2])
                    v = float(ys[-1] + (k - xs[-1]) * slope)
                else:
                    v = float(np.interp(k, xs, ys))
            out.append(float(np.clip(v, 0.0, 899.0)))
        return out

    vg = _fill_line_1d(_find_global_lines(vl, 0))
    hg = _fill_line_1d(_find_global_lines(hl, 1))

    v_grid = np.zeros((9, 10), dtype=np.float32)
    h_grid = np.zeros((10, 9), dtype=np.float32)
    for s in range(9):
        a, b = s * 100, (s + 1) * 100
        for k in range(10):
            est_v = vg[k]
            lo_v, hi_v = max(0, int(round(est_v - 18))), min(900, int(round(est_v + 19)))
            prof_v = (vl[a:b, lo_v:hi_v] > 0).mean(axis=0)
            if prof_v.size > 0 and float(np.max(prof_v)) >= 0.36:
                pk = int(np.argmax(prof_v))
                s0, s1 = max(0, pk - 2), min(len(prof_v), pk + 3)
                wts = prof_v[s0:s1]
                v_grid[s, k] = lo_v + float(np.sum(np.arange(s0, s1) * wts) / max(1e-6, np.sum(wts)))
            else:
                v_grid[s, k] = est_v

            est_h = hg[k]
            lo_h, hi_h = max(0, int(round(est_h - 18))), min(900, int(round(est_h + 19)))
            prof_h = (hl[lo_h:hi_h, a:b] > 0).mean(axis=1)
            if prof_h.size > 0 and float(np.max(prof_h)) >= 0.36:
                pk = int(np.argmax(prof_h))
                s0, s1 = max(0, pk - 2), min(len(prof_h), pk + 3)
                wts = prof_h[s0:s1]
                h_grid[k, s] = lo_h + float(np.sum(np.arange(s0, s1) * wts) / max(1e-6, np.sum(wts)))
            else:
                h_grid[k, s] = est_h

    ideal_arr = np.array([k * 100.0 if k < 9 else 899.0 for k in range(10)], dtype=np.float32)
    max_dev = max(
        float(np.max(np.abs(v_grid - ideal_arr[None, :]))),
        float(np.max(np.abs(h_grid - ideal_arr[:, None]))),
    )
    if max_dev <= min_dev:
        return board_color

    vx_10x10 = np.zeros((10, 10), dtype=np.float32)
    hy_10x10 = np.zeros((10, 10), dtype=np.float32)
    strip_centers = np.array([s * 100.0 + 50.0 for s in range(9)], dtype=np.float32)
    for k in range(10):
        vx_10x10[:, k] = np.interp(ideal_arr, strip_centers, v_grid[:, k])
        hy_10x10[k, :] = np.interp(ideal_arr, strip_centers, h_grid[k, :])

    for r in range(10):
        if np.any(np.diff(vx_10x10[r, :]) < 55.0):
            return board_color
    for c in range(10):
        if np.any(np.diff(hy_10x10[:, c]) < 55.0):
            return board_color

    map_x = np.zeros((900, 900), dtype=np.float32)
    map_y = np.zeros((900, 900), dtype=np.float32)
    u = (np.arange(100, dtype=np.float32) / 100.0)[None, :]
    v = (np.arange(100, dtype=np.float32) / 100.0)[:, None]
    for r in range(9):
        y0, y1 = r * 100, (r + 1) * 100
        for c in range(9):
            x0, x1 = c * 100, (c + 1) * 100
            map_x[y0:y1, x0:x1] = (
                (1.0 - v) * (1.0 - u) * vx_10x10[r, c]
                + (1.0 - v) * u * vx_10x10[r, c + 1]
                + v * (1.0 - u) * vx_10x10[r + 1, c]
                + v * u * vx_10x10[r + 1, c + 1]
            )
            map_y[y0:y1, x0:x1] = (
                (1.0 - v) * (1.0 - u) * hy_10x10[r, c]
                + (1.0 - v) * u * hy_10x10[r, c + 1]
                + v * (1.0 - u) * hy_10x10[r + 1, c]
                + v * u * hy_10x10[r + 1, c + 1]
            )

    return cv2.remap(board_color, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def split_cells(board_img: np.ndarray, grid_size: int = 9) -> np.ndarray:
    """
    Bước 4: Chia bảng Sudoku đã cắt chuẩn thành mảng 2 chiều 9x9 các ô nhỏ.
    Nếu board_img là 450x450 -> mỗi ô 50x50.
    Nếu board_img là 900x900 -> mỗi ô 100x100.
    """
    h, w = board_img.shape[:2]
    cell_h = h // grid_size
    cell_w = w // grid_size

    cells = []
    for r in range(grid_size):
        row_cells = []
        for c in range(grid_size):
            y1, y2 = r * cell_h, (r + 1) * cell_h
            x1, x2 = c * cell_w, (c + 1) * cell_w
            row_cells.append(board_img[y1:y2, x1:x2].copy())
        cells.append(row_cells)

    return np.array(cells)


def _eval_warped_9x9_lines(
    src_gray: np.ndarray, blur_k: int, c_val: int, line_len: int = 35
) -> Tuple[int, int, float, List[float], List[float]]:
    b_img = cv2.adaptiveThreshold(
        cv2.GaussianBlur(src_gray, (blur_k, blur_k), 0),
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        15,
        c_val,
    )
    hl = cv2.morphologyEx(b_img, cv2.MORPH_OPEN, np.ones((1, line_len), np.uint8))
    vl = cv2.morphologyEx(b_img, cv2.MORPH_OPEN, np.ones((line_len, 1), np.uint8))
    rc = np.mean(hl > 0, axis=1)
    cc = np.mean(vl > 0, axis=0)

    tol = 14
    h_hits: List[float] = []
    v_hits: List[float] = []
    align_bonus = 0.0
    for k in range(1, 9):
        ideal = k * 50
        r_slice = rc[ideal - tol : ideal + tol + 1]
        c_slice = cc[ideal - tol : ideal + tol + 1]
        rh = float(np.max(r_slice))
        vh = float(np.max(c_slice))
        h_hits.append(rh)
        v_hits.append(vh)
        if rh > 0.22:
            r_off = abs(int(np.argmax(r_slice)) - tol)
            align_bonus += max(0.0, 0.35 * (1.0 - r_off / float(tol + 1)))
        if vh > 0.22:
            c_off = abs(int(np.argmax(c_slice)) - tol)
            align_bonus += max(0.0, 0.35 * (1.0 - c_off / float(tol + 1)))
    n_h = sum(x > 0.22 for x in h_hits)
    n_v = sum(x > 0.22 for x in v_hits)
    score = float(sum(h_hits) + sum(v_hits)) + align_bonus
    return n_h, n_v, score, h_hits, v_hits


def _score_warped_9x9_grid(warped_gray: np.ndarray) -> Tuple[bool, float, Dict[str, Any]]:
    """
    Score alignment of 8 internal horizontal & vertical 9x9 lines (k * 50 px) on a 450x450 warped grid.
    Designed for camera/newspaper photos where lines may be thin, slightly curved, or under uneven lighting.
    """
    n_h, n_v, score, h_hits, v_hits = _eval_warped_9x9_lines(warped_gray, 5, 3, 35)
    has_main_boxes = h_hits[2] > 0.25 and h_hits[5] > 0.25 and v_hits[2] > 0.25 and v_hits[5] > 0.25
    is_valid = (n_h >= 5 and n_v >= 5 and has_main_boxes) or (n_h >= 6 and n_v >= 6)
    if is_valid:
        tier_score = score + 4.0
        return True, tier_score, {"h_hits": n_h, "v_hits": n_v, "grid_score": round(tier_score, 3)}

    # Fallback for thin/faint grid lines (e.g. phone photos of screens like sudoku.com) and Dark Mode grids
    candidates = [(warped_gray, 3, 1, 29), (warped_gray, 3, 1, 23)]
    if float(np.median(warped_gray)) < 125.0:
        inv_gray = 255 - warped_gray
        candidates.append((inv_gray, 5, 3, 35))
        candidates.append((inv_gray, 3, 1, 29))
    for src_g, bk, cv, llen in candidates:
        cn_h, cn_v, c_score, ch, cv_h = _eval_warped_9x9_lines(src_g, bk, cv, llen)
        c_main_strong = ch[2] > 0.65 and ch[5] > 0.65 and cv_h[2] > 0.65 and cv_h[5] > 0.65
        c_main_ok = ch[2] > 0.45 and ch[5] > 0.45 and cv_h[2] > 0.45 and cv_h[5] > 0.45
        if llen >= 29 and ((cn_h >= 6 and cn_v >= 6 and c_main_ok) or (cn_h >= 5 and cn_v >= 5 and c_main_strong)):
            return True, c_score, {"h_hits": cn_h, "v_hits": cn_v, "grid_score": round(c_score, 3)}
        if llen < 29 and cn_h >= 5 and cn_v >= 5 and c_main_strong:
            return True, c_score, {"h_hits": cn_h, "v_hits": cn_v, "grid_score": round(c_score, 3)}

    return False, score, {"h_hits": n_h, "v_hits": n_v, "grid_score": round(score, 3)}


def _find_perspective_board_at_scale(
    img_color: np.ndarray,
    orig_gray: np.ndarray,
    detect_gray: np.ndarray,
    max_work_dim: float,
    board_size: int,
) -> Tuple[Optional[np.ndarray], Optional[np.ndarray], Optional[np.ndarray], List[Dict[str, Any]]]:
    h, w = detect_gray.shape
    scale = max_work_dim / max(h, w) if max(h, w) > (max_work_dim + 100.0) else 1.0
    small = cv2.resize(detect_gray, (0, 0), fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale != 1.0 else detect_gray
    sh, sw = small.shape
    s_area = float(sh * sw)

    candidate_quads: List[np.ndarray] = []
    blurred = cv2.GaussianBlur(small, (5, 5), 0)

    for bsz, c_val, k_close in [(15, 2, 5), (15, 3, 3), (25, 4, 5), (35, 5, 5), (45, 7, 5)]:
        th = cv2.adaptiveThreshold(blurred, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, bsz, c_val)
        closed = cv2.morphologyEx(th, cv2.MORPH_CLOSE, np.ones((k_close, k_close), np.uint8))
        cnts, _ = cv2.findContours(closed, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)
        valid_cnts = sorted(
            [c for c in cnts if (0.015 * s_area) <= cv2.contourArea(c) <= (0.96 * s_area)],
            key=cv2.contourArea,
            reverse=True,
        )[:14]

        for cnt in valid_cnts:
            extracted_quads: List[np.ndarray] = []
            for src in (cnt, cv2.convexHull(cnt)):
                peri = cv2.arcLength(src, True)
                for eps in (0.015, 0.025, 0.04, 0.06):
                    approx = cv2.approxPolyDP(src, eps * peri, True)
                    if len(approx) == 4 and cv2.isContourConvex(approx):
                        extracted_quads.append(approx.reshape(4, 2).astype(np.float32))
                        break
                if extracted_quads:
                    break

            pts = cnt.reshape(-1, 2).astype(np.float32)
            extracted_quads.append(order_points(pts))
            extracted_quads.append(cv2.boxPoints(cv2.minAreaRect(cnt)).astype(np.float32))

            for raw_q in extracted_quads:
                rect = order_points(raw_q) / scale
                sides = [float(np.linalg.norm(rect[(i + 1) % 4] - rect[i])) for i in range(4)]
                if min(sides) < 50.0 or (min(sides) / max(sides)) < 0.55:
                    continue
                is_dup = any(np.max(np.abs(rect - eq)) < 12.0 for eq in candidate_quads)
                if not is_dup:
                    candidate_quads.append(rect)

    best_quad: Optional[np.ndarray] = None
    best_score = -1.0
    checked: List[Dict[str, Any]] = []

    for idx, quad in enumerate(candidate_quads):
        warped_gray = warp_board(orig_gray, quad, board_size=450)
        is_valid, score, metrics = _score_warped_9x9_grid(warped_gray)
        checked.append({"index": idx, "is_valid": is_valid, "metrics": metrics})
        if is_valid and score > best_score:
            best_score = score
            best_quad = quad

    if best_quad is not None:
        board_color = warp_board(img_color, best_quad, board_size=board_size)
        cells_9x9 = split_cells(board_color, grid_size=9)
        return board_color, cells_9x9, best_quad.astype(np.int32).reshape(4, 1, 2), checked

    return None, None, None, checked


def _extract_perspective_sudoku_board(
    img_color: np.ndarray,
    gray: np.ndarray,
    board_size: int = 900,
) -> Tuple[Optional[np.ndarray], Optional[np.ndarray], Optional[np.ndarray], List[Dict[str, Any]]]:
    """
    Multi-scale perspective fallback for tilted, curved, or unevenly lit camera/newspaper Sudoku photos.
    """
    all_checked: List[Dict[str, Any]] = []
    h, w = gray.shape
    work_dims = [800.0]
    if max(h, w) > 950:
        work_dims.append(1350.0)

    best_res: Optional[Tuple[np.ndarray, np.ndarray, np.ndarray, float]] = None
    for idx_wd, wd in enumerate(work_dims):
        bc, c9, q, chk = _find_perspective_board_at_scale(img_color, gray, gray, wd, board_size)
        all_checked.extend(chk)
        if bc is not None and q is not None:
            top_sc = max((c["metrics"].get("grid_score", 0.0) for c in chk if c["is_valid"]), default=0.0)
            if best_res is None or top_sc > best_res[3]:
                best_res = (bc, c9, q, top_sc)
            # Only refine at 1350px if the 800px match has modest alignment score (e.g. small board or outer margin)
            if idx_wd == 0 and top_sc >= 15.0:
                return bc, c9, q, all_checked

    if best_res is not None:
        return best_res[0], best_res[1], best_res[2], all_checked

    if float(np.median(gray)) < 125.0 or float(np.percentile(gray, 25)) < 75.0:
        inv_gray = 255 - gray
        for wd in work_dims:
            bc, c9, q, chk = _find_perspective_board_at_scale(img_color, gray, inv_gray, wd, board_size)
            all_checked.extend(chk)
            if bc is not None:
                return bc, c9, q, all_checked

    return None, None, None, all_checked


def extract_killer_sudoku_board(
    image_path: str,
    board_size: int = 900,
) -> Tuple[Optional[np.ndarray], Optional[np.ndarray], Optional[np.ndarray], Dict[str, Any]]:
    """
    Hàm chính kết hợp tuần tự 4 bước để trích xuất bảng Sudoku / Killer Sudoku từ ảnh chụp màn hình hoặc ảnh chụp giấy/sách báo:
    Trả về:
        - board_color: Ảnh màu bảng Sudoku đã cắt chuẩn (board_size x board_size)
        - cells_9x9: Mảng 2 chiều (9, 9, cell_size, cell_size, 3) chứa 81 ô
        - detected_quad: Tọa độ 4 đỉnh bảng trên ảnh gốc
        - debug_info: Thông tin chi tiết quá trình lọc
    """
    img_color = cv2.imread(image_path)
    if img_color is None:
        raise FileNotFoundError(f"Không thể đọc ảnh tại đường dẫn: {image_path}")

    gray = cv2.cvtColor(img_color, cv2.COLOR_BGR2GRAY)

    # Bước 1: Tiền xử lý
    thresh = preprocess_image(gray)

    # Bước 2: Lọc hình học chuẩn (tối ưu cho screenshot)
    candidates = find_candidate_quads(thresh)

    debug_info: Dict[str, Any] = {
        "image_shape": img_color.shape,
        "num_candidates": len(candidates),
        "candidates_checked": [],
    }

    # Bước 3: Xác thực lưới 9x9 trên từng tứ giác ứng viên và ưu tiên khung lưới khớp đường chia 9x9 nhất
    valid_matches: List[Tuple[float, float, np.ndarray]] = []
    for idx, quad in enumerate(candidates):
        warped_gray = warp_board(gray, quad, board_size=450)
        is_valid, grid_metrics = verify_sudoku_grid(warped_gray)
        x, y, w, h = cv2.boundingRect(quad)
        debug_info["candidates_checked"].append(
            {
                "index": idx,
                "bbox": (x, y, w, h),
                "is_valid": is_valid,
                "metrics": grid_metrics,
            }
        )

        if is_valid:
            _, align_score, _ = _score_warped_9x9_grid(warped_gray)
            quad_area = float(cv2.contourArea(quad))
            valid_matches.append((quad_area, align_score, quad))

    if valid_matches:
        max_valid_area = max(a for a, _, _ in valid_matches)
        full_sized = [m for m in valid_matches if m[0] >= 0.45 * max_valid_area]
        chosen_quad = max(full_sized, key=lambda m: (m[1], m[0]))[2]
        board_color = warp_board(img_color, chosen_quad, board_size=board_size)
        cells_9x9 = split_cells(board_color, grid_size=9)
        return board_color, cells_9x9, chosen_quad, debug_info

    # Bước 5 (Fallback cho ảnh chụp nghiêng/mờ/sách báo): Tìm 4 góc phối cảnh đa tỷ lệ
    p_board, p_cells, p_quad, p_checked = _extract_perspective_sudoku_board(img_color, gray, board_size=board_size)
    debug_info["perspective_checked"] = p_checked
    if p_board is not None and p_cells is not None:
        return p_board, p_cells, p_quad, debug_info

    return None, None, None, debug_info


if __name__ == "__main__":
    import sys

    samples_dir = os.path.join(os.path.dirname(__file__), "samples")
    output_dir = os.path.join(os.path.dirname(__file__), "debug_output")
    os.makedirs(output_dir, exist_ok=True)

    # Nếu truyền đường dẫn ảnh qua tham số dòng lệnh thì chạy ảnh đó, ngược lại chạy toàn bộ ảnh trong samples/
    if len(sys.argv) > 1:
        test_files = [sys.argv[1]]
    else:
        test_files = [
            os.path.join(samples_dir, f)
            for f in sorted(os.listdir(samples_dir))
            if f.lower().endswith((".png", ".jpg", ".jpeg"))
        ]

    for img_path in test_files:
        print("=" * 60)
        print(f"Đang xử lý: {os.path.basename(img_path)}")
        # Cắt ở cả 450x450 (50x50/ô theo prompt) hoặc 900x900 (100x100/ô tối ưu cho OCR số tổng)
        board_img, cells, quad, info = extract_killer_sudoku_board(img_path, board_size=900)
        print(f"Kích thước ảnh gốc: {info['image_shape']}")
        print(f"Số ứng viên tứ giác gần vuông tìm được: {info['num_candidates']}")
        for c_info in info["candidates_checked"]:
            print(f"  - Ứng viên #{c_info['index']} bbox={c_info['bbox']}: valid={c_info['is_valid']} | {c_info['metrics']}")

        if board_img is not None and cells is not None:
            base_name = os.path.splitext(os.path.basename(img_path))[0]
            # Vẽ khung xanh lên ảnh gốc để kiểm chứng
            orig = cv2.imread(img_path)
            cv2.polylines(orig, [quad], isClosed=True, color=(0, 255, 0), thickness=4)
            cv2.imwrite(os.path.join(output_dir, f"{base_name}_detected.png"), orig)
            cv2.imwrite(os.path.join(output_dir, f"{base_name}_board_900x900.png"), board_img)
            print(f"=> THÀNH CÔNG! Đã tách bảng {board_img.shape} và mảng ô {cells.shape}")
            print(f"=> Đã lưu ảnh kiểm chứng tại: {output_dir}")
        else:
            print("=> THẤT BẠI: Không tìm thấy bảng Killer Sudoku hợp lệ!")
