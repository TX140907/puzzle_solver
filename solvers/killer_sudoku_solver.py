"""Killer Sudoku and Classic Sudoku solver (C++ subprocess with Python Bitmask+MRV fallback)."""

import os
import shutil
import subprocess
import time
from typing import Any, Dict, List, Optional, Tuple
import numpy as np


def export_puzzle_for_cpp(
    given_grid: np.ndarray,
    cages: List[Dict[str, Any]],
    output_txt_path: str,
) -> str:
    """Export puzzle givens and cages into the input format expected by killer_sudoku_solver.cpp."""
    lines = []
    for r in range(9):
        lines.append(" ".join(str(int(given_grid[r, c])) for c in range(9)))

    lines.append(str(len(cages)))
    for cage in cages:
        cells = cage["cells"]
        coords_str = " ".join(f"{r} {c}" for r, c in cells)
        cage_sum = int(cage.get("sum") or 0)
        lines.append(f"{cage_sum} {len(cells)} {coords_str}")

    content = "\n".join(lines) + "\n"
    with open(output_txt_path, "w", encoding="utf-8") as f:
        f.write(content)
    return content


SOLVER_TIMEOUT_SECONDS = 4.0


def solve_killer_sudoku_bitmask_py(
    given_grid: np.ndarray,
    cages: List[Dict[str, Any]],
    timeout_sec: float = SOLVER_TIMEOUT_SECONDS,
) -> Optional[np.ndarray]:
    """Pure-Python Bitmask + MRV + Cage Subset Pruning solver equivalent to killer_sudoku_solver.cpp."""
    t0 = time.perf_counter()
    nodes = 0
    subsets_by_count_sum: List[List[List[int]]] = [[[] for _ in range(46)] for _ in range(10)]
    popcount = [0] * 512
    lowest_digit = [0] * 512

    for mask in range(512):
        cnt = 0
        s = 0
        first_d = 0
        for d in range(1, 10):
            if mask & (1 << (d - 1)):
                cnt += 1
                s += d
                if first_d == 0:
                    first_d = d
        popcount[mask] = cnt
        lowest_digit[mask] = first_d
        if cnt <= 9 and s <= 45:
            subsets_by_count_sum[cnt][s].append(mask)

    grid = given_grid.copy().astype(int).tolist()
    row_mask = [0] * 9
    col_mask = [0] * 9
    box_mask = [0] * 9
    cage_id_map = [[-1] * 9 for _ in range(9)]

    cage_target_sum = [int(c.get("sum") or 0) for c in cages]
    cage_rem_sum = list(cage_target_sum)
    cage_rem_cells = [len(c["cells"]) for c in cages]
    cage_used_mask = [0] * len(cages)

    for cid, cage in enumerate(cages):
        for r, c in cage["cells"]:
            if cage_id_map[r][c] != -1:
                return None
            cage_id_map[r][c] = cid

    empty_count = 0
    for r in range(9):
        for c in range(9):
            d = grid[r][c]
            if d == 0:
                empty_count += 1
            else:
                bit = 1 << (d - 1)
                b = (r // 3) * 3 + (c // 3)
                cid = cage_id_map[r][c]
                if (row_mask[r] & bit) or (col_mask[c] & bit) or (box_mask[b] & bit):
                    return None
                if cid != -1 and (cage_used_mask[cid] & bit):
                    return None
                row_mask[r] |= bit
                col_mask[c] |= bit
                box_mask[b] |= bit
                if cid != -1:
                    cage_used_mask[cid] |= bit
                    cage_rem_sum[cid] -= d
                    cage_rem_cells[cid] -= 1
                    if cage_rem_sum[cid] < 0 or cage_rem_cells[cid] < 0:
                        return None

    def get_cage_valid_digits(cid: int) -> int:
        rc = cage_rem_cells[cid]
        rs = cage_rem_sum[cid]
        if rc == 0:
            return 0 if rs == 0 else -1
        if rs <= 0 or rc > 9 or rs > 45:
            return -1
        used = cage_used_mask[cid]
        valid = 0
        for sub_mask in subsets_by_count_sum[rc][rs]:
            if (sub_mask & used) == 0:
                valid |= sub_mask
        return valid

    def backtrack(rem_empty: int) -> bool:
        nonlocal nodes
        nodes += 1
        if (nodes & 2047) == 0 and (time.perf_counter() - t0) > timeout_sec:
            raise TimeoutError("Bitmask+MRV solver timed out")
        if rem_empty == 0:
            return True

        best_r, best_c = -1, -1
        best_mask = 0
        min_cand = 10

        for r in range(9):
            for c in range(9):
                if grid[r][c] != 0:
                    continue
                b = (r // 3) * 3 + (c // 3)
                cand = (~(row_mask[r] | col_mask[c] | box_mask[b])) & 0x1FF
                cid = cage_id_map[r][c]
                if cid != -1:
                    cage_valid = get_cage_valid_digits(cid)
                    if cage_valid <= 0:
                        return False
                    cand &= cage_valid

                cnt = popcount[cand]
                if cnt == 0:
                    return False
                if cnt < min_cand:
                    min_cand = cnt
                    best_r, best_c = r, c
                    best_mask = cand
                    if cnt == 1:
                        break
            if min_cand == 1:
                break

        b = (best_r // 3) * 3 + (best_c // 3)
        cid = cage_id_map[best_r][best_c]
        m = best_mask
        while m:
            lsb = m & -m
            d = lowest_digit[lsb]
            m ^= lsb
            bit = 1 << (d - 1)

            grid[best_r][best_c] = d
            row_mask[best_r] |= bit
            col_mask[best_c] |= bit
            box_mask[b] |= bit
            if cid != -1:
                cage_used_mask[cid] |= bit
                cage_rem_sum[cid] -= d
                cage_rem_cells[cid] -= 1

            if backtrack(rem_empty - 1):
                return True

            grid[best_r][best_c] = 0
            row_mask[best_r] &= ~bit
            col_mask[best_c] &= ~bit
            box_mask[b] &= ~bit
            if cid != -1:
                cage_used_mask[cid] &= ~bit
                cage_rem_sum[cid] += d
                cage_rem_cells[cid] += 1

        return False

    if backtrack(empty_count):
        return np.array(grid, dtype=np.int32)
    return None


def solve_puzzle(
    given_grid: np.ndarray,
    cages: List[Dict[str, Any]],
    puzzle_txt_path: str,
    timeout_sec: float = SOLVER_TIMEOUT_SECONDS,
) -> Tuple[Optional[np.ndarray], str, float]:
    """Solve Killer Sudoku or Classic Sudoku via compiled C++ binary, falling back to Python Bitmask+MRV."""
    export_puzzle_for_cpp(given_grid, cages, puzzle_txt_path)

    solver_dir = os.path.dirname(os.path.abspath(__file__))
    cpp_path = os.path.join(solver_dir, "killer_sudoku_solver.cpp")
    exe_name = "killer_sudoku_solver.exe" if os.name == "nt" else "killer_sudoku_solver"
    exe_path = os.path.join(solver_dir, exe_name)

    if not os.path.exists(exe_path) and os.path.exists(cpp_path) and shutil.which("g++") is not None:
        subprocess.run(
            ["g++", "-O3", "-std=c++17", cpp_path, "-o", exe_path],
            check=False,
            capture_output=True,
        )

    t0 = time.perf_counter()
    if os.path.exists(exe_path):
        try:
            proc = subprocess.run(
                [exe_path, puzzle_txt_path],
                capture_output=True,
                text=True,
                timeout=timeout_sec,
                check=False,
            )
        except subprocess.TimeoutExpired:
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return None, f"C++ ({exe_name}) [timeout]", elapsed_ms

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        out = proc.stdout.strip()
        if proc.returncode == 0 and "NO_SOLUTION" not in out:
            rows = [[int(x) for x in line.split()] for line in out.splitlines() if line.strip()]
            if len(rows) == 9 and all(len(r) == 9 and all(1 <= v <= 9 for v in r) for r in rows):
                return np.array(rows, dtype=np.int32), f"C++ ({exe_name})", elapsed_ms
        if "NO_SOLUTION" in out:
            return None, f"C++ ({exe_name})", elapsed_ms

    try:
        solution = solve_killer_sudoku_bitmask_py(given_grid, cages, timeout_sec=timeout_sec)
    except TimeoutError:
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return None, "Bitmask+MRV Solver [timeout]", elapsed_ms
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return solution, "Bitmask+MRV Solver", elapsed_ms
