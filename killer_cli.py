"""CLI runner & visual debugger for Killer Sudoku pipeline."""

import os
import sys
import time
import cv2
import numpy as np

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from vision.sudoku_board import extract_killer_sudoku_board
from vision.cage_detector import detect_cages, visualize_cages
from ocr.sudoku_ocr import KillerSudokuOCR
from solvers.killer_sudoku_solver import solve_puzzle


def render_solution_on_board(
    board_color: np.ndarray,
    given_grid: np.ndarray,
    solution_grid: np.ndarray,
) -> np.ndarray:
    """
    Vẽ các con số giải được lên ảnh bảng 900x900 (màu xanh dương đậm cho các ô điền mới).
    """
    vis = board_color.copy()
    cell_size = 100
    for r in range(9):
        for c in range(9):
            if given_grid[r, c] == 0 and solution_grid[r, c] > 0:
                val_str = str(int(solution_grid[r, c]))
                x = c * cell_size + 33
                y = r * cell_size + 74
                cv2.putText(
                    vis,
                    val_str,
                    (x, y),
                    cv2.FONT_HERSHEY_SIMPLEX,
                    1.6,
                    (200, 60, 0),
                    3,
                    cv2.LINE_AA,
                )
    return vis


def process_screenshot(image_path: str, ocr: KillerSudokuOCR, output_dir: str) -> None:
    base_name = os.path.splitext(os.path.basename(image_path))[0]
    print("=" * 68)
    print(f"[*] ĐANG XỬ LÝ ẢNH: {os.path.basename(image_path)}")

    t_start = time.perf_counter()

    # Bước 1: Tách bảng & chia 81 ô
    board_color, cells_9x9, quad, _ = extract_killer_sudoku_board(image_path, board_size=900)
    if board_color is None or cells_9x9 is None:
        print("[-] Thất bại ở Bước 1: Không tìm thấy bảng Killer Sudoku hợp lệ!")
        return
    print(f"[1] Tách bảng thành công: BBox={cv2.boundingRect(quad)} -> chuẩn hóa 900x900 (81 ô 100x100)")

    # Bước 2: Nhận diện nét đứt và gom lồng
    cage_map, cages = detect_cages(board_color)
    max_cage_size = max((len(c["cells"]) for c in cages), default=0)
    print(f"[2] Gom lồng (Cages): Phát hiện {len(cages)} lồng (Tổng số ô = {sum(len(c['cells']) for c in cages)})")
    if len(cages) < 9 or max_cage_size > 9:
        print("[-] Thất bại ở Bước 2: Ảnh không phải bảng Killer Sudoku hợp lệ (thiếu nét đứt chia vùng hoặc bị mờ).")
        return

    # Bước 3: Đọc số tổng (Sum clue) và số điền sẵn (Given digits)
    cages, total_cage_sum = ocr.read_all_cage_sums(cells_9x9, cages)
    given_grid = ocr.read_given_digits(cells_9x9)
    num_givens = int(np.sum(given_grid > 0))
    print(f"[3] Đọc OCR: Tổng các lồng = {total_cage_sum}/405 | Số điền sẵn = {num_givens} ô")
    invalid_sum_cages = sum(1 for c in cages if not (1 <= int(c.get("sum") or 0) <= 45))
    if invalid_sum_cages > 3 or total_cage_sum < 200:
        print("[-] Thất bại ở Bước 3: Không đọc được các số tổng (Sum clue) ở góc vùng.")
        return

    # Bước 4: Xuất file dữ liệu cho C++ và giải
    puzzle_txt_path = os.path.join(output_dir, f"{base_name}_input.txt")
    solution, engine_name, solve_ms = solve_puzzle(given_grid, cages, puzzle_txt_path)
    total_ms = (time.perf_counter() - t_start) * 1000.0

    if solution is not None:
        print(f"[4] Giải thành công bằng [{engine_name}] trong {solve_ms:.2f} ms (Tổng pipeline: {total_ms:.1f} ms):")
        for r in range(9):
            row_str = " ".join(str(int(solution[r, c])) for c in range(9))
            print(f"    {row_str}")

        # Lưu ảnh trực quan hóa lồng và ảnh lời giải
        vis_cages = visualize_cages(board_color, cage_map, cages)
        vis_solved = render_solution_on_board(board_color, given_grid, solution)
        cv2.imwrite(os.path.join(output_dir, f"{base_name}_cages.png"), vis_cages)
        cv2.imwrite(os.path.join(output_dir, f"{base_name}_solved.png"), vis_solved)
        print(f"    -> File dữ liệu cho C++: {puzzle_txt_path}")
        print(f"    -> Ảnh lời giải đã lưu : {os.path.join(output_dir, f'{base_name}_solved.png')}")
    else:
        print("[-] Không tìm thấy lời giải hợp lệ!")


if __name__ == "__main__":
    samples_dir = os.path.join(BASE_DIR, "samples")
    output_dir = os.path.join(BASE_DIR, "debug_output")
    os.makedirs(output_dir, exist_ok=True)

    ocr_engine = KillerSudokuOCR()

    if len(sys.argv) > 1:
        target_images = [sys.argv[1]]
    else:
        target_images = [
            os.path.join(samples_dir, f)
            for f in sorted(os.listdir(samples_dir))
            if f.lower().endswith((".png", ".jpg", ".jpeg"))
        ]

    for img_p in target_images:
        process_screenshot(img_p, ocr_engine, output_dir)
