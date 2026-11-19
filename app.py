import base64
import binascii
import json
import os
import socket
import subprocess
import sys
import time
import uuid
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse
import cv2
import numpy as np
from PIL import Image, UnidentifiedImageError

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from vision.sudoku_board import extract_killer_sudoku_board
from vision.cage_detector import detect_cages
from ocr.sudoku_ocr import KillerSudokuOCR
from ocr.nonogram_ocr import NonogramOCR
from solvers.killer_sudoku_solver import solve_puzzle

WEB_DIR = os.path.join(BASE_DIR, "web")
DEBUG_DIR = os.path.join(BASE_DIR, "debug_output")
os.makedirs(WEB_DIR, exist_ok=True)
os.makedirs(DEBUG_DIR, exist_ok=True)

# Giới hạn tài nguyên & kích thước chống DoS / Decompression Bomb
MAX_IMAGE_BODY_BYTES = 15 * 1024 * 1024   # 15 MB cho payload base64
MAX_RAW_IMAGE_BYTES = 10 * 1024 * 1024    # 10 MB cho file ảnh sau decode
MAX_MANUAL_BODY_BYTES = 256 * 1024        # 256 KB cho bảng nhập tay
MAX_IMAGE_WIDTH = 8000
MAX_IMAGE_HEIGHT = 8000
MAX_IMAGE_PIXELS = 25_000_000
ALLOWED_IMAGE_FORMATS = {"PNG", "JPEG", "WEBP", "BMP"}
SOCKET_TIMEOUT_SECONDS = 15

Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

OCR_ENGINE = KillerSudokuOCR()
NONOGRAM_OCR = NonogramOCR()
NONOGRAM_SOLVER_EXE = os.path.join(BASE_DIR, "solvers", "nonogram_solver.exe")
OCR_LOCK = threading.Lock()


def validate_nonogram_clues(
    rows: Any,
    cols: Any,
    raw_row_clues: Any,
    raw_col_clues: Any,
) -> Tuple[
    bool,
    Optional[str],
    List[List[int]],
    List[List[int]],
    List[int],
    List[int],
    int,
    int,
]:
    """Validate and normalize Nonogram grid dimensions and row/column clues."""
    if isinstance(rows, bool) or not isinstance(rows, int) or isinstance(cols, bool) or not isinstance(cols, int):
        return False, "Grid rows and columns must be integers.", [], [], [], [], 0, 0
    if not (1 <= rows <= 55 and 1 <= cols <= 55):
        return False, "Grid dimensions must be between 1x1 and 55x55.", [], [], [], [], 0, 0
    if not isinstance(raw_row_clues, list) or len(raw_row_clues) != rows:
        return False, f"Expected {rows} row clue lists.", [], [], [], [], 0, 0
    if not isinstance(raw_col_clues, list) or len(raw_col_clues) != cols:
        return False, f"Expected {cols} column clue lists.", [], [], [], [], 0, 0

    def _normalize_lines(lines: List[Any], line_len: int, axis_name: str) -> Tuple[List[List[int]], List[int], Optional[str]]:
        norm_lines: List[List[int]] = []
        invalid_idxs: List[int] = []
        first_err: Optional[str] = None
        for idx, line in enumerate(lines):
            if not isinstance(line, list):
                return [], [], f"Invalid clue format in {axis_name} {idx + 1}."
            clean: List[int] = []
            line_bad = False
            for val in line:
                if isinstance(val, bool) or not isinstance(val, int) or val < 0:
                    line_bad = True
                    break
                if val > 0:
                    clean.append(val)
            if not line_bad and clean:
                min_span = sum(clean) + (len(clean) - 1)
                if min_span > line_len:
                    line_bad = True
                    if first_err is None:
                        first_err = f"{axis_name.capitalize()} {idx + 1} requires at least {min_span} cells (limit is {line_len})."
            elif line_bad and first_err is None:
                first_err = f"{axis_name.capitalize()} {idx + 1} contains invalid negative or non-integer clue values."
            if line_bad:
                invalid_idxs.append(idx)
            norm_lines.append(clean)
        return norm_lines, invalid_idxs, first_err

    norm_rows, invalid_rows, err_r = _normalize_lines(raw_row_clues, cols, "row")
    if err_r and not norm_rows:
        return False, err_r, [], [], [], [], 0, 0
    norm_cols, invalid_cols, err_c = _normalize_lines(raw_col_clues, rows, "column")
    if err_c and not norm_cols:
        return False, err_c, [], [], [], [], 0, 0

    row_total = sum(sum(r) for r in norm_rows)
    col_total = sum(sum(c) for c in norm_cols)

    if invalid_rows or invalid_cols:
        return (
            False,
            err_r or err_c or "Some row or column clues exceed the grid dimensions.",
            norm_rows,
            norm_cols,
            invalid_rows,
            invalid_cols,
            row_total,
            col_total,
        )

    if row_total != col_total:
        return (
            False,
            f"Total black cells in rows ({row_total}) does not match columns ({col_total}).",
            norm_rows,
            norm_cols,
            [],
            [],
            row_total,
            col_total,
        )

    return True, None, norm_rows, norm_cols, [], [], row_total, col_total


def solve_nonogram_puzzle(
    rows: int,
    cols: int,
    row_clues: List[List[int]],
    col_clues: List[List[int]],
    tmp_txt_path: str,
) -> Tuple[Optional[List[List[int]]], int, float]:
    """Invoke compiled C++ Nonogram solver; returns (grid_or_none, steps, solve_ms)."""
    lines = [f"{rows} {cols}"]
    for r in row_clues:
        clean = [x for x in r if x > 0]
        lines.append(f"{len(clean)} " + " ".join(map(str, clean)) if clean else "0")
    for c in col_clues:
        clean = [x for x in c if x > 0]
        lines.append(f"{len(clean)} " + " ".join(map(str, clean)) if clean else "0")

    with open(tmp_txt_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")

    t0 = time.perf_counter()
    res = subprocess.run(
        [NONOGRAM_SOLVER_EXE, tmp_txt_path],
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    solve_ms = (time.perf_counter() - t0) * 1000.0

    out_lines = [ln.strip() for ln in res.stdout.splitlines() if ln.strip()]
    if not out_lines:
        return None, 0, solve_ms

    parts = out_lines[0].split()
    status = parts[0]
    steps = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
    if status != "SOLVED" or len(out_lines) < rows + 1:
        return None, steps, solve_ms

    grid: List[List[int]] = []
    for r_idx in range(rows):
        vals = [int(v) for v in out_lines[1 + r_idx].split()]
        if len(vals) != cols:
            return None, steps, solve_ms
        grid.append(vals)
    return grid, steps, solve_ms


class RequestError(Exception):
    """Lỗi validate HTTP request kèm status code an toàn để trả về client."""

    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def validate_manual_puzzle(
    given_grid: np.ndarray, cages: List[Dict[str, Any]]
) -> Optional[str]:
    """Validate manual puzzle inputs before invoking the solver."""
    for r in range(9):
        seen = set()
        for c in range(9):
            val = int(given_grid[r, c])
            if val < 0 or val > 9:
                return f"Invalid value at cell ({r + 1}, {c + 1}): {val}."
            if val != 0:
                if val in seen:
                    return f"Duplicate digit {val} in row {r + 1}."
                seen.add(val)

    for c in range(9):
        seen = set()
        for r in range(9):
            val = int(given_grid[r, c])
            if val != 0:
                if val in seen:
                    return f"Duplicate digit {val} in column {c + 1}."
                seen.add(val)

    for br in range(3):
        for bc in range(3):
            seen = set()
            for r in range(br * 3, br * 3 + 3):
                for c in range(bc * 3, bc * 3 + 3):
                    val = int(given_grid[r, c])
                    if val != 0:
                        if val in seen:
                            return f"Duplicate digit {val} in 3x3 box ({br + 1}, {bc + 1})."
                        seen.add(val)

    used_cells = set()
    for idx, cage in enumerate(cages):
        cells = cage.get("cells", [])
        if not cells:
            continue
        if len(cells) > 9:
            return f"Cage #{idx + 1} has {len(cells)} cells (maximum 9 distinct digits allowed)."
        cage_digits = set()
        given_sum = 0
        for r, c in cells:
            if not (0 <= r < 9 and 0 <= c < 9):
                return f"Invalid cell coordinates ({r}, {c})."
            if (r, c) in used_cells:
                return f"Cell ({r + 1}, {c + 1}) belongs to more than one cage."
            used_cells.add((r, c))
            val = int(given_grid[r, c])
            if val != 0:
                if val in cage_digits:
                    return f"Duplicate digit {val} within the same cage at cell ({r + 1}, {c + 1})."
                cage_digits.add(val)
                given_sum += val

        cage_sum = int(cage.get("sum") or 0)
        if cage_sum > 0:
            n = len(cells)
            min_possible = n * (n + 1) // 2
            max_possible = sum(range(10 - n, 10))
            if cage_sum < min_possible or cage_sum > max_possible:
                return (
                    f"Sum {cage_sum} is impossible for a {n}-cell cage "
                    f"(valid range: {min_possible}–{max_possible})."
                )
            if len(cage_digits) == n and given_sum != cage_sum:
                return f"Given digits in the cage sum to {given_sum}, which differs from the assigned sum {cage_sum}."
            if given_sum > cage_sum:
                return f"Sum of given digits ({given_sum}) exceeds the cage sum ({cage_sum})."

    return None


class KillerSudokuHandler(BaseHTTPRequestHandler):
    """HTTP handler phục vụ giao diện web và API giải Sudoku/Killer Sudoku."""

    server_version = "SudokuSolver"
    sys_version = ""

    def setup(self) -> None:
        super().setup()
        self.connection.settimeout(SOCKET_TIMEOUT_SECONDS)

    def log_message(self, format: str, *args: Any) -> None:
        sys.stdout.write(f"[HTTP] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()

    def _send_security_headers(self, is_html: bool = False) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        if is_html:
            csp = (
                "default-src 'self'; "
                "script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com; "
                "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
                "font-src 'self' https://fonts.gstatic.com data:; "
                "img-src 'self' data: blob:; "
                "connect-src 'self'; "
                "object-src 'none'; "
                "base-uri 'self'; "
                "form-action 'none'; "
                "frame-ancestors 'none'"
            )
        else:
            csp = "default-src 'none'; frame-ancestors 'none'"
        self.send_header("Content-Security-Policy", csp)

    def _send_json(self, status_code: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._send_security_headers(is_html=False)
        self.end_headers()
        self.wfile.write(body)

    def _validate_host_header(self) -> bool:
        """Chống DNS Rebinding: chỉ chấp nhận Host là localhost hoặc 127.0.0.1 đúng cổng server."""
        host = (self.headers.get("Host") or "").strip().lower()
        if not host:
            return False
        server_port = self.server.server_address[1]
        allowed_hosts = {
            f"127.0.0.1:{server_port}",
            f"localhost:{server_port}",
            "127.0.0.1",
            "localhost",
        }
        return host in allowed_hosts

    def _validate_same_origin(self) -> bool:
        """Chống CSRF từ trang web khác gọi POST API về localhost."""
        origin = (self.headers.get("Origin") or "").strip().lower()
        if origin:
            parsed = urlparse(origin)
            if parsed.scheme not in ("http", "https"):
                return False
            hostname = (parsed.hostname or "").lower()
            server_port = self.server.server_address[1]
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
            return hostname in ("127.0.0.1", "localhost") and port == server_port

        referer = (self.headers.get("Referer") or "").strip().lower()
        if referer:
            parsed = urlparse(referer)
            hostname = (parsed.hostname or "").lower()
            server_port = self.server.server_address[1]
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
            return hostname in ("127.0.0.1", "localhost") and port == server_port

        return True

    def _read_json_body(self, max_bytes: int) -> Dict[str, Any]:
        content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if content_type != "application/json":
            raise RequestError(415, "Content-Type must be application/json.")

        raw_len = self.headers.get("Content-Length")
        if raw_len is None:
            raise RequestError(411, "Content-Length header is required.")
        try:
            length = int(raw_len)
        except ValueError:
            raise RequestError(400, "Invalid Content-Length header.")

        if length <= 0:
            return {}
        if length > max_bytes:
            raise RequestError(413, "Request payload is too large.")

        raw = self.rfile.read(length)
        if len(raw) != length:
            raise RequestError(400, "Incomplete request body.")

        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise RequestError(400, "Invalid JSON payload.")

        if not isinstance(data, dict):
            raise RequestError(400, "JSON root payload must be an object.")
        return data

    def do_GET(self) -> None:
        if not self._validate_host_header():
            self._send_json(403, {"success": False, "error": "Forbidden host."})
            return

        path = self.path.split("?")[0]
        if path in ("/", "/index.html"):
            index_path = os.path.join(WEB_DIR, "index.html")
            if not os.path.exists(index_path):
                self._send_json(404, {"success": False, "error": "Not found."})
                return
            with open(index_path, "rb") as f:
                data = f.read()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self._send_security_headers(is_html=True)
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/api/health":
            self._send_json(200, {"status": "ok"})
            return

        self._send_json(404, {"success": False, "error": "Not found."})

    def do_POST(self) -> None:
        if not self._validate_host_header():
            self._send_json(403, {"success": False, "error": "Forbidden host."})
            return
        if not self._validate_same_origin():
            self._send_json(403, {"success": False, "error": "Cross-origin requests are not allowed."})
            return

        path = self.path.split("?")[0]
        if path == "/api/solve-image":
            self._handle_solve_image()
            return
        if path == "/api/solve-manual":
            self._handle_solve_manual()
            return
        if path == "/api/nonogram/solve-image":
            self._handle_nonogram_solve_image()
            return
        if path == "/api/nonogram/solve-manual":
            self._handle_nonogram_solve_manual()
            return
        self._send_json(404, {"success": False, "error": "Not found."})

    def _decode_and_save_image(self, data: Dict[str, Any], tmp_img_path: str) -> None:
        img_b64 = data.get("image_base64", "")
        if not isinstance(img_b64, str) or not img_b64:
            raise RequestError(400, "No image data received.")

        if "," in img_b64:
            img_b64 = img_b64.split(",", 1)[1]

        if len(img_b64) > (MAX_RAW_IMAGE_BYTES * 4) // 3 + 16:
            raise RequestError(413, "Image file is too large (maximum 10 MB).")

        try:
            img_bytes = base64.b64decode(img_b64, validate=True)
        except (binascii.Error, ValueError):
            raise RequestError(400, "The image file is corrupted or unreadable.")

        if len(img_bytes) == 0 or len(img_bytes) > MAX_RAW_IMAGE_BYTES:
            raise RequestError(413, "Image file is too large (maximum 10 MB).")

        with open(tmp_img_path, "wb") as f:
            f.write(img_bytes)

        # Kiểm tra định dạng & kích thước ảnh trước bằng Pillow để chặn Decompression Bomb
        try:
            with Image.open(tmp_img_path) as pil_img:
                if pil_img.format not in ALLOWED_IMAGE_FORMATS:
                    raise RequestError(400, "Unsupported image format. Please use PNG, JPG, or WEBP.")
                w, h = pil_img.size
                if w <= 0 or h <= 0 or w > MAX_IMAGE_WIDTH or h > MAX_IMAGE_HEIGHT or (w * h) > MAX_IMAGE_PIXELS:
                    raise RequestError(400, "Image dimensions exceed allowed limits.")
        except Image.DecompressionBombError:
            raise RequestError(400, "Image dimensions exceed allowed limits.")
        except (UnidentifiedImageError, OSError):
            raise RequestError(400, "The image file is corrupted or unreadable.")

        if cv2.imread(tmp_img_path) is None:
            raise RequestError(400, "The image file is corrupted or unreadable.")

    def _handle_solve_image(self) -> None:
        uid = uuid.uuid4().hex
        tmp_img_path = os.path.join(DEBUG_DIR, f"_upload_{uid}.png")
        tmp_txt_path = os.path.join(DEBUG_DIR, f"_upload_{uid}_input.txt")

        try:
            data = self._read_json_body(MAX_IMAGE_BODY_BYTES)
            mode = str(data.get("mode", "killer")).lower()
            if mode not in ("killer", "classic"):
                mode = "killer"

            self._decode_and_save_image(data, tmp_img_path)

            board_color, cells_9x9, _, _ = extract_killer_sudoku_board(tmp_img_path, board_size=900)
            if board_color is None or cells_9x9 is None:
                self._send_json(
                    400,
                    {
                        "success": False,
                        "error": "Could not find a valid 9x9 Sudoku grid in the image. Please try a clearer screenshot.",
                    },
                )
                return

            if mode == "classic":
                with OCR_LOCK:
                    given_grid = OCR_ENGINE.read_given_digits(cells_9x9)

                num_givens = int(np.sum(given_grid > 0))
                if num_givens < 10:
                    _, cages_check = detect_cages(board_color)
                    max_cage_size = max((len(c["cells"]) for c in cages_check), default=0)
                    if len(cages_check) >= 9 and max_cage_size <= 9:
                        self._send_json(
                            400,
                            {
                                "success": False,
                                "error": (
                                    "This looks like a Killer Sudoku board (with dashed cages and few or no given digits). "
                                    "Switch to Killer Sudoku mode in the top bar!"
                                ),
                            },
                        )
                        return
                    self._send_json(
                        400,
                        {
                            "success": False,
                            "error": (
                                f"Could not detect enough given digits for Classic Sudoku "
                                f"(only {num_givens} found). Please upload a clearer image."
                            ),
                        },
                    )
                    return

                err_msg = validate_manual_puzzle(given_grid, [])
                if err_msg:
                    self._send_json(
                        400,
                        {
                            "success": False,
                            "error": f"Detected digits contain a conflict ({err_msg}). Try a clearer image or fix the digits directly on the board.",
                            "given_grid": given_grid.astype(int).tolist(),
                            "cages": [],
                        },
                    )
                    return

                solution, engine_name, solve_ms = solve_puzzle(given_grid, [], tmp_txt_path)
                if solution is None:
                    self._send_json(
                        200,
                        {
                            "success": False,
                            "mode": "classic",
                            "error": (
                                f"Detected {num_givens} given digits, but the puzzle has no valid solution. "
                                "Please check and edit any misread digits on the board."
                            ),
                            "given_grid": given_grid.astype(int).tolist(),
                            "solution_grid": None,
                            "cages": [],
                            "num_givens": num_givens,
                            "engine": engine_name,
                            "solve_ms": round(float(solve_ms), 2),
                        },
                    )
                    return

                self._send_json(
                    200,
                    {
                        "success": True,
                        "mode": "classic",
                        "given_grid": given_grid.astype(int).tolist(),
                        "solution_grid": solution.astype(int).tolist(),
                        "cages": [],
                        "num_givens": num_givens,
                        "engine": engine_name,
                        "solve_ms": round(float(solve_ms), 2),
                    },
                )
                return

            _, cages = detect_cages(board_color)
            max_cage_size = max((len(c["cells"]) for c in cages), default=0)
            if len(cages) < 9 or max_cage_size > 9:
                self._send_json(
                    400,
                    {
                        "success": False,
                        "error": (
                            "This image does not appear to be a valid Killer Sudoku board "
                            "(it may be a Classic Sudoku without dashed cage borders, or the dashed lines are too blurry)."
                        ),
                    },
                )
                return

            with OCR_LOCK:
                cages, total_cage_sum = OCR_ENGINE.read_all_cage_sums(cells_9x9, cages)
                given_grid = OCR_ENGINE.read_given_digits(cells_9x9)

            invalid_sum_cages = sum(1 for c in cages if not (1 <= int(c.get("sum") or 0) <= 45))
            if invalid_sum_cages > 3 or total_cage_sum < 200:
                self._send_json(
                    400,
                    {
                        "success": False,
                        "error": "Could not read the cage sum clues cleanly. Please ensure this is a sharp Killer Sudoku screenshot.",
                    },
                )
                return

            solution, engine_name, solve_ms = solve_puzzle(given_grid, cages, tmp_txt_path)

            cages_payload = [
                {
                    "id": int(c["id"]),
                    "sum": int(c["sum"]) if c.get("sum") else None,
                    "cells": [[int(r), int(col)] for r, col in c["cells"]],
                    "head": [int(c["head"][0]), int(c["head"][1])],
                }
                for c in cages
            ]

            if solution is None:
                if total_cage_sum != 405:
                    err_msg = (
                        f"Detected {len(cages)} cages, but the sum of clues was {total_cage_sum}/405 "
                        f"(off by {total_cage_sum - 405:+d} due to blur or glare). "
                        "You can inspect and fix the misread cage sum directly on the board."
                    )
                else:
                    err_msg = (
                        f"Detected {len(cages)} cages (total = 405/405), "
                        "but no valid solution was found. Please check the cages and sums on the board."
                    )
                self._send_json(
                    200,
                    {
                        "success": False,
                        "mode": "killer",
                        "error": err_msg,
                        "given_grid": given_grid.astype(int).tolist(),
                        "solution_grid": None,
                        "cages": cages_payload,
                        "total_cage_sum": int(total_cage_sum),
                        "engine": engine_name,
                        "solve_ms": round(float(solve_ms), 2),
                    },
                )
                return

            self._send_json(
                200,
                {
                    "success": True,
                    "mode": "killer",
                    "given_grid": given_grid.astype(int).tolist(),
                    "solution_grid": solution.astype(int).tolist(),
                    "cages": cages_payload,
                    "total_cage_sum": int(total_cage_sum),
                    "engine": engine_name,
                    "solve_ms": round(float(solve_ms), 2),
                },
            )
        except RequestError as req_err:
            self._send_json(req_err.status_code, {"success": False, "error": req_err.message})
        except Exception as exc:
            sys.stderr.write(f"[ERROR] _handle_solve_image: {exc!r}\n")
            sys.stderr.flush()
            self._send_json(500, {"success": False, "error": "An unexpected error occurred while processing the image."})
        finally:
            for p in (tmp_img_path, tmp_txt_path):
                if os.path.exists(p):
                    try:
                        os.remove(p)
                    except OSError:
                        pass

    def _handle_solve_manual(self) -> None:
        uid = uuid.uuid4().hex
        tmp_txt_path = os.path.join(DEBUG_DIR, f"_manual_{uid}_input.txt")

        try:
            data = self._read_json_body(MAX_MANUAL_BODY_BYTES)
            raw_grid = data.get("given_grid")
            raw_cages = data.get("cages", [])

            if not isinstance(raw_grid, list) or len(raw_grid) != 9:
                self._send_json(400, {"success": False, "error": "Invalid 9x9 grid data."})
                return

            parsed_grid: List[List[int]] = []
            for r_idx, row in enumerate(raw_grid):
                if not isinstance(row, list) or len(row) != 9:
                    self._send_json(400, {"success": False, "error": "Grid dimensions must be 9x9."})
                    return
                parsed_row: List[int] = []
                for c_idx, val in enumerate(row):
                    if type(val) is not int or val < 0 or val > 9:
                        self._send_json(400, {"success": False, "error": f"Invalid cell value at ({r_idx + 1}, {c_idx + 1})."})
                        return
                    parsed_row.append(val)
                parsed_grid.append(parsed_row)

            given_grid = np.array(parsed_grid, dtype=np.int32)

            if not isinstance(raw_cages, list) or len(raw_cages) > 81:
                self._send_json(400, {"success": False, "error": "Invalid cages payload."})
                return

            normalized_cages: List[Dict[str, Any]] = []
            for idx, c in enumerate(raw_cages):
                if not isinstance(c, dict):
                    self._send_json(400, {"success": False, "error": "Invalid cage entry."})
                    return
                raw_cells = c.get("cells", [])
                if not isinstance(raw_cells, list):
                    self._send_json(400, {"success": False, "error": "Invalid cage cells list."})
                    return
                if not raw_cells:
                    continue
                if len(raw_cells) > 9:
                    self._send_json(400, {"success": False, "error": f"Cage #{idx + 1} cannot exceed 9 cells."})
                    return

                cells: List[List[int]] = []
                for pair in raw_cells:
                    if not isinstance(pair, list) or len(pair) != 2 or type(pair[0]) is not int or type(pair[1]) is not int:
                        self._send_json(400, {"success": False, "error": "Invalid cell coordinate in cage."})
                        return
                    r_val, c_val = pair[0], pair[1]
                    if not (0 <= r_val < 9 and 0 <= c_val < 9):
                        self._send_json(400, {"success": False, "error": f"Invalid cell coordinates ({r_val}, {c_val})."})
                        return
                    cells.append([r_val, c_val])

                cells_sorted = sorted(cells, key=lambda x: (x[0], x[1]))
                s_val = c.get("sum")
                if s_val in (None, "", 0, "0"):
                    cage_sum = 0
                elif type(s_val) is int and 1 <= s_val <= 45:
                    cage_sum = s_val
                else:
                    self._send_json(400, {"success": False, "error": "Cage sum must be an integer between 1 and 45."})
                    return

                normalized_cages.append(
                    {
                        "id": idx,
                        "sum": cage_sum,
                        "cells": [(r, col) for r, col in cells_sorted],
                        "head": (cells_sorted[0][0], cells_sorted[0][1]),
                    }
                )

            err_msg = validate_manual_puzzle(given_grid, normalized_cages)
            if err_msg:
                self._send_json(400, {"success": False, "error": err_msg})
                return

            solution, engine_name, solve_ms = solve_puzzle(given_grid, normalized_cages, tmp_txt_path)
            if solution is None:
                self._send_json(
                    200,
                    {
                        "success": False,
                        "error": "The current puzzle has no valid solution. Please check your given digits and cage sums.",
                        "engine": engine_name,
                        "solve_ms": round(float(solve_ms), 2),
                    },
                )
                return

            self._send_json(
                200,
                {
                    "success": True,
                    "given_grid": given_grid.astype(int).tolist(),
                    "solution_grid": solution.astype(int).tolist(),
                    "engine": engine_name,
                    "solve_ms": round(float(solve_ms), 2),
                },
            )
        except RequestError as req_err:
            self._send_json(req_err.status_code, {"success": False, "error": req_err.message})
        except Exception as exc:
            sys.stderr.write(f"[ERROR] _handle_solve_manual: {exc!r}\n")
            sys.stderr.flush()
            self._send_json(500, {"success": False, "error": "An unexpected error occurred while solving the puzzle."})
        finally:
            if os.path.exists(tmp_txt_path):
                try:
                    os.remove(tmp_txt_path)
                except OSError:
                    pass

    def _handle_nonogram_solve_image(self) -> None:
        uid = uuid.uuid4().hex
        tmp_img_path = os.path.join(DEBUG_DIR, f"_nono_{uid}.png")
        tmp_txt_path = os.path.join(DEBUG_DIR, f"_nono_{uid}_input.txt")

        try:
            data = self._read_json_body(MAX_IMAGE_BODY_BYTES)
            self._decode_and_save_image(data, tmp_img_path)

            with OCR_LOCK:
                ocr_res = NONOGRAM_OCR.extract_clues(tmp_img_path)

            if not ocr_res.get("success"):
                self._send_json(
                    400,
                    {"success": False, "error": ocr_res.get("error", "Could not detect a Nonogram puzzle in this image.")},
                )
                return

            rows = ocr_res["rows"]
            cols = ocr_res["cols"]
            uncertain_rows = ocr_res["uncertain_rows"]
            uncertain_cols = ocr_res["uncertain_cols"]

            is_valid, err_msg, norm_rows, norm_cols, invalid_rows, invalid_cols, row_total, col_total = (
                validate_nonogram_clues(rows, cols, ocr_res["row_clues"], ocr_res["col_clues"])
            )

            can_auto_solve = is_valid and len(uncertain_rows) == 0 and len(uncertain_cols) == 0
            if can_auto_solve:
                solution_grid, steps, solve_ms = solve_nonogram_puzzle(
                    rows, cols, norm_rows, norm_cols, tmp_txt_path
                )
                if solution_grid is not None:
                    self._send_json(
                        200,
                        {
                            "success": True,
                            "auto_solved": True,
                            "rows": rows,
                            "cols": cols,
                            "row_clues": norm_rows,
                            "col_clues": norm_cols,
                            "uncertain_rows": [],
                            "uncertain_cols": [],
                            "invalid_rows": [],
                            "invalid_cols": [],
                            "row_total": row_total,
                            "col_total": col_total,
                            "solution_grid": solution_grid,
                            "steps": steps,
                            "solve_ms": round(float(solve_ms), 2),
                        },
                    )
                    return

                self._send_json(
                    200,
                    {
                        "success": True,
                        "auto_solved": False,
                        "rows": rows,
                        "cols": cols,
                        "row_clues": norm_rows,
                        "col_clues": norm_cols,
                        "uncertain_rows": [],
                        "uncertain_cols": [],
                        "invalid_rows": [],
                        "invalid_cols": [],
                        "row_total": row_total,
                        "col_total": col_total,
                        "solution_grid": None,
                        "steps": steps,
                        "solve_ms": round(float(solve_ms), 2),
                        "warning": "Extracted clues are inconsistent or have no solution. Please inspect and edit any misread clues before solving.",
                    },
                )
                return

            reasons: List[str] = []
            if uncertain_rows or uncertain_cols:
                reasons.append("some clues had low OCR confidence (highlighted in yellow)")
            if not is_valid and err_msg:
                reasons.append(err_msg)
            warning_msg = (
                "Needs manual review before solving: " + "; ".join(reasons) + "."
                if reasons
                else "Please review the highlighted clues and click Solve Puzzle."
            )

            self._send_json(
                200,
                {
                    "success": True,
                    "auto_solved": False,
                    "rows": rows,
                    "cols": cols,
                    "row_clues": norm_rows,
                    "col_clues": norm_cols,
                    "uncertain_rows": uncertain_rows,
                    "uncertain_cols": uncertain_cols,
                    "invalid_rows": invalid_rows,
                    "invalid_cols": invalid_cols,
                    "row_total": row_total,
                    "col_total": col_total,
                    "solution_grid": None,
                    "steps": 0,
                    "solve_ms": 0.0,
                    "warning": warning_msg,
                },
            )
        except RequestError as req_err:
            self._send_json(req_err.status_code, {"success": False, "error": req_err.message})
        except subprocess.TimeoutExpired:
            self._send_json(500, {"success": False, "error": "Nonogram solver timed out on this puzzle."})
        except Exception as exc:
            sys.stderr.write(f"[ERROR] _handle_nonogram_solve_image: {exc!r}\n")
            sys.stderr.flush()
            self._send_json(500, {"success": False, "error": "An unexpected error occurred while processing the Nonogram image."})
        finally:
            for p in (tmp_img_path, tmp_txt_path):
                if os.path.exists(p):
                    try:
                        os.remove(p)
                    except OSError:
                        pass

    def _handle_nonogram_solve_manual(self) -> None:
        uid = uuid.uuid4().hex
        tmp_txt_path = os.path.join(DEBUG_DIR, f"_nono_man_{uid}_input.txt")

        try:
            data = self._read_json_body(MAX_MANUAL_BODY_BYTES)
            rows = data.get("rows")
            cols = data.get("cols")
            raw_rows = data.get("row_clues")
            raw_cols = data.get("col_clues")

            is_valid, err_msg, norm_rows, norm_cols, invalid_rows, invalid_cols, row_total, col_total = (
                validate_nonogram_clues(rows, cols, raw_rows, raw_cols)
            )
            if not is_valid:
                self._send_json(
                    400,
                    {
                        "success": False,
                        "error": err_msg or "Invalid Nonogram clues.",
                        "invalid_rows": invalid_rows,
                        "invalid_cols": invalid_cols,
                        "row_total": row_total,
                        "col_total": col_total,
                    },
                )
                return

            solution_grid, steps, solve_ms = solve_nonogram_puzzle(
                rows, cols, norm_rows, norm_cols, tmp_txt_path
            )
            if solution_grid is None:
                self._send_json(
                    200,
                    {
                        "success": False,
                        "error": "No valid Nonogram solution exists for the given clues.",
                        "solution_grid": None,
                        "steps": steps,
                        "solve_ms": round(float(solve_ms), 2),
                        "row_total": row_total,
                        "col_total": col_total,
                    },
                )
                return

            self._send_json(
                200,
                {
                    "success": True,
                    "solution_grid": solution_grid,
                    "steps": steps,
                    "solve_ms": round(float(solve_ms), 2),
                    "row_total": row_total,
                    "col_total": col_total,
                },
            )
        except RequestError as req_err:
            self._send_json(req_err.status_code, {"success": False, "error": req_err.message})
        except subprocess.TimeoutExpired:
            self._send_json(500, {"success": False, "error": "Nonogram solver timed out on this puzzle."})
        except Exception as exc:
            sys.stderr.write(f"[ERROR] _handle_nonogram_solve_manual: {exc!r}\n")
            sys.stderr.flush()
            self._send_json(500, {"success": False, "error": "An unexpected error occurred while solving the Nonogram puzzle."})
        finally:
            if os.path.exists(tmp_txt_path):
                try:
                    os.remove(tmp_txt_path)
                except OSError:
                    pass


class StrictHTTPServer(ThreadingHTTPServer):
    """Ngăn bind trùng cổng trên Windows để tránh tranh chấp với tiến trình server cũ."""

    allow_reuse_address = False

    def server_bind(self) -> None:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def start_server(preferred_ports: Tuple[int, ...] = (8000, 8080, 5000, 8888)) -> None:
    server: Optional[ThreadingHTTPServer] = None
    chosen_port = None
    for port in preferred_ports:
        try:
            server = StrictHTTPServer(("127.0.0.1", port), KillerSudokuHandler)
            chosen_port = port
            break
        except OSError:
            continue

    if server is None or chosen_port is None:
        raise RuntimeError("No available HTTP port found (8000, 8080, 5000, 8888).")

    print(f"PuzzleSolver Web Server running at: http://127.0.0.1:{chosen_port}")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    port_arg = int(sys.argv[1]) if len(sys.argv) > 1 else None
    if port_arg:
        start_server((port_arg, 8000, 8080, 5000))
    else:
        start_server()
