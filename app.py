import base64
import binascii
import contextlib
from html import escape as html_escape
import ipaddress
import json
import os
import re
import socket
import subprocess
import sys
import time
import uuid
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, Iterator, List, Optional, Tuple
from urllib.parse import urlparse
import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from vision.sudoku_board import (
    extract_killer_sudoku_board,
    split_cells,
    _rectify_warped_grid,
)
from vision.cage_detector import detect_cages
from ocr.sudoku_ocr import KillerSudokuOCR
from ocr.layout_detector import get_layout_detector
from ocr.nonogram_ocr import NonogramOCR
from solvers.killer_sudoku_solver import solve_puzzle

WEB_DIR = os.path.join(BASE_DIR, "web")
DEBUG_DIR = os.path.join(BASE_DIR, "debug_output")
os.makedirs(WEB_DIR, exist_ok=True)
os.makedirs(DEBUG_DIR, exist_ok=True)

# Giới hạn tài nguyên & kích thước chống DoS / Decompression Bomb / OOM trên container 512MB
MAX_IMAGE_BODY_BYTES = 15 * 1024 * 1024   # 15 MB cho payload base64
MAX_RAW_IMAGE_BYTES = 10 * 1024 * 1024    # 10 MB cho file ảnh sau decode
MAX_MANUAL_BODY_BYTES = 256 * 1024        # 256 KB cho bảng nhập tay
MAX_IMAGE_WIDTH = 8000
MAX_IMAGE_HEIGHT = 8000
MAX_IMAGE_PIXELS = 25_000_000
MAX_PROCESSING_IMAGE_DIM = max(1200, int(os.environ.get("MAX_PROCESSING_IMAGE_DIM", "2200")))
SOCKET_TIMEOUT_SECONDS = 15
SOLVER_TIMEOUT_SECONDS = 4
ALLOWED_IMAGE_FORMATS = {"PNG", "JPEG", "WEBP", "BMP"}
SOLVER_ERROR_MESSAGE = "An error occurred while solving the puzzle."

MAX_CONCURRENT_IMAGE_UPLOADS = max(1, int(os.environ.get("MAX_CONCURRENT_IMAGE_UPLOADS", "4")))
MAX_CONCURRENT_IMAGE_JOBS = max(1, int(os.environ.get("MAX_CONCURRENT_IMAGE_JOBS", "2")))
IMAGE_UPLOAD_WAIT_SECONDS = float(os.environ.get("IMAGE_UPLOAD_WAIT_SECONDS", "2.0"))
IMAGE_JOB_WAIT_SECONDS = float(os.environ.get("IMAGE_JOB_WAIT_SECONDS", "5.0"))

Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

OCR_ENGINE = KillerSudokuOCR()
NONOGRAM_OCR = NonogramOCR()
NONOGRAM_SOLVER_EXE = os.path.join(
    BASE_DIR, "solvers", "nonogram_solver.exe" if os.name == "nt" else "nonogram_solver"
)
OCR_LOCK = threading.Lock()
IMAGE_UPLOAD_SEMAPHORE = threading.BoundedSemaphore(MAX_CONCURRENT_IMAGE_UPLOADS)
IMAGE_JOB_SEMAPHORE = threading.BoundedSemaphore(MAX_CONCURRENT_IMAGE_JOBS)
ALLOWED_HOSTS_ENV = {
    h.strip().lower() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()
}
CORS_ORIGINS_ENV = {
    o.strip().rstrip("/").lower() for o in os.environ.get("CORS_ORIGINS", "").split(",") if o.strip()
}
_HOST_HEADER_RE = re.compile(r"^[a-z0-9.-]+(?::\d{1,5})?$")

RATE_LIMIT_LOCK = threading.Lock()
RATE_LIMIT_HISTORY: Dict[str, List[float]] = {}
IMAGE_RATE_LIMIT_HISTORY: Dict[str, List[float]] = {}
RATE_LIMIT_WINDOW_SEC = 60.0
RATE_LIMIT_MAX_POSTS = 45
RATE_LIMIT_MAX_IMAGE_POSTS = max(6, int(os.environ.get("RATE_LIMIT_MAX_IMAGE_POSTS", "18")))
RATE_LIMIT_MAX_TRACKED_IPS = 4096
_LAST_RATE_SWEEP_TIME = 0.0
_LAST_CLEANUP_TIME = 0.0
_CLEANUP_LOCK = threading.Lock()
_STATIC_CACHE_LOCK = threading.Lock()
_STATIC_FILE_CACHE: Dict[str, Tuple[float, bytes]] = {}
_INDEX_SEO_CACHE_LOCK = threading.Lock()
_INDEX_SEO_CACHE: Dict[str, Tuple[float, bytes]] = {}

def _build_route_jsonld(name: str, url: str, description: str) -> str:
    payload = {
        "@context": "https://schema.org",
        "@graph": [
            {
                "@type": "WebApplication",
                "name": name,
                "url": url,
                "applicationCategory": "GameApplication",
                "operatingSystem": "Web",
                "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
                "description": description,
            },
        ],
    }
    return json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")


INDEX_ROUTE_SEO_META: Dict[str, Dict[str, Any]] = {
    "/killer-sudoku-solver": {
        "mode": "killer",
        "canonical": "https://puzzlesolver.xyz/killer-sudoku-solver",
        "title": "Killer Sudoku Solver from a Photo, Cages & Sums | PuzzleSolver",
        "description": "Upload a photo or screenshot of a Killer Sudoku: the solver reads the dashed cages, corner sums and digits, then solves it or gives step-by-step hints. Free.",
        "h1": "Killer Sudoku Solver: from photo to solution",
        "intro": "Upload a screenshot or photo. We read the cages, sums and digits, then solve the puzzle or guide you step by step.",
        "upload_title": "Upload a Killer Sudoku Screenshot",
        "json_ld": _build_route_jsonld(
            "PuzzleSolver Killer Sudoku Solver",
            "https://puzzlesolver.xyz/killer-sudoku-solver",
            "Free Killer Sudoku solver. Enter dashed cages manually or upload a Killer Sudoku screenshot for instant C++ solving and Rule of 45 hints.",
        ),
    },
    "/sudoku-solver": {
        "mode": "classic",
        "canonical": "https://puzzlesolver.xyz/sudoku-solver",
        "title": "Sudoku Solver from Image or Photo, Step by Step | PuzzleSolver",
        "description": "Upload a Sudoku photo, screenshot or newspaper grid, or type the digits. Get the full solution or hints that explain each step. Free, no sign-up.",
        "h1": "Sudoku Solver: from photo to solution",
        "intro": "Upload a screenshot, a photo or a newspaper grid. We read the digits, then solve the puzzle or guide you step by step.",
        "upload_title": "Upload a Classic Sudoku Screenshot",
        "json_ld": _build_route_jsonld(
            "PuzzleSolver Classic Sudoku Solver",
            "https://puzzlesolver.xyz/sudoku-solver",
            "Free online 9x9 Sudoku solver. Enter given digits manually or upload a Sudoku screenshot for instant solving, pencil notes, and logical hints.",
        ),
    },
    "/nonogram-solver": {
        "mode": "nonogram",
        "canonical": "https://puzzlesolver.xyz/nonogram-solver",
        "title": "Nonogram Solver from Image, Picross Too | PuzzleSolver",
        "description": "Upload a Nonogram or Picross screenshot and the solver reads the row and column clues. See the picture or get hints line by line. Grids up to 35x35.",
        "h1": "Nonogram Solver: from photo to picture",
        "intro": "Upload a Nonogram or Picross puzzle. We read the row and column clues, then reveal the picture or guide you line by line.",
        "upload_title": "Upload a Nonogram Screenshot",
        "json_ld": _build_route_jsonld(
            "PuzzleSolver Nonogram & Picross Solver",
            "https://puzzlesolver.xyz/nonogram-solver",
            "Free Nonogram and Picross solver supporting screenshot OCR and manual entry for grids from 4x4 up to 35x35+, progressive hints, and PNG export.",
        ),
    },
}


def render_index_for_route(route_path: str) -> Optional[bytes]:
    """Return `index.html` with route-specific SEO tags, JSON-LD, and only the route's guide/overview."""
    clean_path = (route_path.split("?", 1)[0].rstrip("/") or "/")
    if clean_path.endswith(".html"):
        clean_path = clean_path[:-5] or "/"
    meta = INDEX_ROUTE_SEO_META.get(clean_path)
    if meta is None and clean_path != "/":
        return read_static_file_cached("index.html")

    file_path = os.path.join(WEB_DIR, "index.html")
    try:
        mtime = os.path.getmtime(file_path)
    except OSError:
        return None
    with _INDEX_SEO_CACHE_LOCK:
        cached = _INDEX_SEO_CACHE.get(clean_path)
        if cached is not None and cached[0] == mtime:
            return cached[1]

    raw = read_static_file_cached("index.html")
    if raw is None:
        return None
    text = raw.decode("utf-8")

    if meta is None:
        for m_name in ("killer", "classic", "nonogram"):
            text = re.sub(
                rf"<!--\s*guide:{m_name}:start\s*-->.*?<!--\s*guide:{m_name}:end\s*-->",
                "",
                text,
                count=1,
                flags=re.DOTALL,
            )
        out = text.encode("utf-8")
        with _INDEX_SEO_CACHE_LOCK:
            _INDEX_SEO_CACHE[clean_path] = (mtime, out)
        return out

    t_esc = html_escape(meta["title"], quote=True)
    d_esc = html_escape(meta["description"], quote=True)
    c_esc = html_escape(meta["canonical"], quote=True)
    h1_esc = html_escape(meta["h1"], quote=True)
    intro_esc = html_escape(meta["intro"], quote=True)
    u_esc = html_escape(meta["upload_title"], quote=True)

    text = re.sub(r"<title>.*?</title>", f"<title>{t_esc}</title>", text, count=1, flags=re.DOTALL)
    text = re.sub(
        r'<meta name="description" content="[^"]*">',
        f'<meta name="description" content="{d_esc}">',
        text,
        count=1,
    )
    text = re.sub(
        r'<link rel="canonical" href="[^"]*">',
        f'<link rel="canonical" href="{c_esc}">',
        text,
        count=1,
    )
    text = re.sub(
        r'<meta property="og:title" content="[^"]*">',
        f'<meta property="og:title" content="{t_esc}">',
        text,
        count=1,
    )
    text = re.sub(
        r'<meta property="og:description" content="[^"]*">',
        f'<meta property="og:description" content="{d_esc}">',
        text,
        count=1,
    )
    text = re.sub(
        r'<meta property="og:url" content="[^"]*">',
        f'<meta property="og:url" content="{c_esc}">',
        text,
        count=1,
    )
    text = re.sub(
        r'<meta name="twitter:title" content="[^"]*">',
        f'<meta name="twitter:title" content="{t_esc}">',
        text,
        count=1,
    )
    text = re.sub(
        r'<meta name="twitter:description" content="[^"]*">',
        f'<meta name="twitter:description" content="{d_esc}">',
        text,
        count=1,
    )
    text = re.sub(
        r'(<script id="page-jsonld" type="application/ld\+json">).*?(</script>)',
        lambda m: f"{m.group(1)}\n    {meta['json_ld']}\n    {m.group(2)}",
        text,
        count=1,
        flags=re.DOTALL,
    )
    text = re.sub(
        r'(<h1 id="page-seo-h1"[^>]*>).*?(</h1>)',
        rf"\g<1>{h1_esc}\g<2>",
        text,
        count=1,
    )
    text = re.sub(
        r'(<p id="page-seo-intro"[^>]*>).*?(</p>)',
        rf"\g<1>{intro_esc}\g<2>",
        text,
        count=1,
    )
    text = re.sub(
        r'(<h3 id="upload-title"[^>]*>).*?(</h3>)',
        rf"\g<1>{u_esc}\g<2>",
        text,
        count=1,
    )
    target_mode = meta["mode"]
    text = re.sub(
        r'(<section id="hero"[^>]*?data-mode=")[^"]*(")',
        rf"\g<1>{target_mode}\g<2>",
        text,
        count=1,
    )
    active_mode_cls = "px-2 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all bg-white text-indigo-700 shadow-sm whitespace-nowrap text-center"
    inactive_mode_cls = "px-2 sm:px-4 py-1.5 rounded-lg text-xs sm:text-sm font-medium transition-all text-slate-600 hover:text-slate-900 whitespace-nowrap text-center"

    for m_name in ("killer", "classic", "nonogram"):
        is_on = m_name == target_mode
        m_cls = active_mode_cls if is_on else inactive_mode_cls
        sel_s = "true" if is_on else "false"
        text = re.sub(
            rf'(<a id="btn-mode-{m_name}"[^>]*?aria-selected=")(?:true|false)("[^>]*?class=")[^"]*(")',
            rf"\g<1>{sel_s}\g<2>{m_cls}\g<3>",
            text,
            count=1,
            flags=re.DOTALL,
        )
        if is_on:
            text = re.sub(
                rf'(<div id="guide-panel-{m_name}" class=")[^"]*(")',
                r'\g<1>space-y-4\g<2>',
                text,
                count=1,
            )
        else:
            text = re.sub(
                rf"<!--\s*guide:{m_name}:start\s*-->.*?<!--\s*guide:{m_name}:end\s*-->",
                "",
                text,
                count=1,
                flags=re.DOTALL,
            )

    text = re.sub(
        r"<!--\s*home-overview:start\s*-->.*?<!--\s*home-overview:end\s*-->",
        "",
        text,
        count=1,
        flags=re.DOTALL,
    )

    out = text.encode("utf-8")
    with _INDEX_SEO_CACHE_LOCK:
        _INDEX_SEO_CACHE[clean_path] = (mtime, out)
    return out


@contextlib.contextmanager
def acquire_bounded_slot(
    semaphore: threading.BoundedSemaphore,
    timeout_sec: float,
    busy_message: str,
) -> Iterator[None]:
    """Acquire a concurrency slot with bounded wait, raising 503 if server stays saturated."""
    acquired = semaphore.acquire(timeout=timeout_sec)
    if not acquired:
        raise RequestError(503, busy_message)
    try:
        yield
    finally:
        semaphore.release()


def read_static_file_cached(rel_name: str) -> Optional[bytes]:
    """Serve static files from an mtime-checked in-memory cache to avoid repeated disk reads."""
    file_path = os.path.join(WEB_DIR, rel_name)
    try:
        mtime = os.path.getmtime(file_path)
    except OSError:
        return None
    with _STATIC_CACHE_LOCK:
        cached = _STATIC_FILE_CACHE.get(rel_name)
        if cached is not None and cached[0] == mtime:
            return cached[1]
    try:
        with open(file_path, "rb") as f:
            data = f.read()
    except OSError:
        return None
    with _STATIC_CACHE_LOCK:
        _STATIC_FILE_CACHE[rel_name] = (mtime, data)
    return data


def detect_killer_cages_and_ocr(
    board_color: np.ndarray,
    cells_9x9: List[List[np.ndarray]],
) -> Tuple[np.ndarray, List[List[np.ndarray]], List[Dict[str, Any]], int, np.ndarray, List[Dict[str, Any]], int]:
    """Run Killer cage detection + OCR, using grid rectification as fallback for warped paper photos."""
    _, cages = detect_cages(board_color)
    max_cage_size = max((len(c["cells"]) for c in cages), default=0)
    used_rectified = False

    if len(cages) < 9 or max_cage_size > 9:
        rect_board = _rectify_warped_grid(board_color)
        if rect_board is not board_color:
            _, rect_cages = detect_cages(rect_board)
            rect_max_size = max((len(c["cells"]) for c in rect_cages), default=0)
            if len(rect_cages) >= 9 and rect_max_size <= 9:
                board_color = rect_board
                cells_9x9 = split_cells(rect_board, grid_size=9)
                cages = rect_cages
                max_cage_size = rect_max_size
                used_rectified = True

    if len(cages) < 9 or max_cage_size > 9:
        return board_color, cells_9x9, cages, 0, np.zeros((9, 9), dtype=int), [], max_cage_size

    with OCR_LOCK:
        cages, total_cage_sum = OCR_ENGINE.read_all_cage_sums(cells_9x9, cages)
        if total_cage_sum != 405 and not used_rectified:
            rect_board = _rectify_warped_grid(board_color)
            if rect_board is not board_color:
                _, rect_cages = detect_cages(rect_board)
                rect_max_size = max((len(c["cells"]) for c in rect_cages), default=0)
                if len(rect_cages) >= 9 and rect_max_size <= 9:
                    rect_cells = split_cells(rect_board, grid_size=9)
                    rect_cages, rect_sum = OCR_ENGINE.read_all_cage_sums(rect_cells, rect_cages)
                    if (abs(rect_sum - 405), -len(rect_cages)) < (abs(total_cage_sum - 405), -len(cages)):
                        board_color = rect_board
                        cells_9x9 = rect_cells
                        cages = rect_cages
                        total_cage_sum = rect_sum
                        max_cage_size = rect_max_size

        cage_heads = {(int(c["head"][0]), int(c["head"][1])) for c in cages}
        given_grid, uncertain_cells, _ = OCR_ENGINE.read_given_digits_with_uncertainty(
            cells_9x9, cage_heads=cage_heads
        )

    return board_color, cells_9x9, cages, total_cage_sum, given_grid, uncertain_cells, max_cage_size


def detect_classic_sudoku_and_ocr(
    board_color: np.ndarray,
    cells_9x9: Any,
) -> Tuple[np.ndarray, Any, np.ndarray, List[List[int]], List[Tuple[float, int, int]], bool]:
    """Run Classic Sudoku OCR, proactively rectifying severely curved boards when it improves validity/recall."""
    with OCR_LOCK:
        given_grid, uncertain_cells, scored_cells = OCR_ENGINE.read_given_digits_with_uncertainty(cells_9x9)

    used_rectified = False
    rect_board = _rectify_warped_grid(board_color, min_dev=18.0)
    if rect_board is not board_color:
        rect_cells = split_cells(rect_board, grid_size=9)
        with OCR_LOCK:
            rect_grid, rect_unc, rect_scored = OCR_ENGINE.read_given_digits_with_uncertainty(rect_cells)
        orig_err = validate_manual_puzzle(given_grid, [])
        rect_err = validate_manual_puzzle(rect_grid, [])
        if (orig_err and not rect_err) or (
            not rect_err and int(np.sum(rect_grid > 0)) > int(np.sum(given_grid > 0))
        ):
            board_color = rect_board
            cells_9x9 = rect_cells
            given_grid = rect_grid
            uncertain_cells = rect_unc
            scored_cells = rect_scored
            used_rectified = True

    return board_color, cells_9x9, given_grid, uncertain_cells, scored_cells, used_rectified


def cleanup_stale_debug_files(max_age_sec: float = 600.0) -> None:
    """Remove leftover temporary upload/solver files older than max_age_sec from DEBUG_DIR."""
    global _LAST_CLEANUP_TIME
    now = time.time()
    with _CLEANUP_LOCK:
        if now - _LAST_CLEANUP_TIME < 60.0:
            return
        _LAST_CLEANUP_TIME = now

    prefixes = ("_upload_", "_manual_", "_nono_")
    try:
        entries = os.listdir(DEBUG_DIR)
    except OSError:
        return
    for name in entries:
        if not name.startswith(prefixes):
            continue
        p = os.path.join(DEBUG_DIR, name)
        try:
            if os.path.isfile(p) and (now - os.path.getmtime(p) > max_age_sec):
                os.remove(p)
        except OSError:
            pass


def check_rate_limit(client_ip: str, is_image_upload: bool = False) -> bool:
    """Sliding-window POST request limiter per client IP with stricter cap for heavy image OCR endpoints."""
    global _LAST_RATE_SWEEP_TIME
    now = time.time()
    cutoff = now - RATE_LIMIT_WINDOW_SEC

    def _evict_stale(store: Dict[str, List[float]]) -> None:
        stale_ips = [ip for ip, timestamps in store.items() if not timestamps or timestamps[-1] < cutoff]
        for ip in stale_ips:
            del store[ip]
        if len(store) > RATE_LIMIT_MAX_TRACKED_IPS:
            overflow = len(store) - RATE_LIMIT_MAX_TRACKED_IPS
            for ip in list(store.keys())[:overflow]:
                del store[ip]

    with RATE_LIMIT_LOCK:
        if (
            (now - _LAST_RATE_SWEEP_TIME >= RATE_LIMIT_WINDOW_SEC)
            or len(RATE_LIMIT_HISTORY) > RATE_LIMIT_MAX_TRACKED_IPS
            or len(IMAGE_RATE_LIMIT_HISTORY) > RATE_LIMIT_MAX_TRACKED_IPS
        ):
            _LAST_RATE_SWEEP_TIME = now
            _evict_stale(RATE_LIMIT_HISTORY)
            _evict_stale(IMAGE_RATE_LIMIT_HISTORY)

        hist = [ts for ts in RATE_LIMIT_HISTORY.get(client_ip, []) if ts >= cutoff]
        if len(hist) >= RATE_LIMIT_MAX_POSTS:
            RATE_LIMIT_HISTORY[client_ip] = hist
            return False

        if is_image_upload:
            img_hist = [ts for ts in IMAGE_RATE_LIMIT_HISTORY.get(client_ip, []) if ts >= cutoff]
            if len(img_hist) >= RATE_LIMIT_MAX_IMAGE_POSTS:
                IMAGE_RATE_LIMIT_HISTORY[client_ip] = img_hist
                return False
            img_hist.append(now)
            IMAGE_RATE_LIMIT_HISTORY[client_ip] = img_hist

        hist.append(now)
        RATE_LIMIT_HISTORY[client_ip] = hist
        return True


cleanup_stale_debug_files()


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
        timeout=SOLVER_TIMEOUT_SECONDS,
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


def find_unreasonable_cage_heads(
    given_grid: np.ndarray, cages: List[Dict[str, Any]]
) -> List[List[int]]:
    """Return sorted unique [r, c] head coordinates for cages with missing, out-of-range, or impossible sums."""
    unreasonable: set = set()
    for cage in cages:
        cells = cage.get("cells") or []
        if not cells:
            continue
        head = cage.get("head") or sorted(cells, key=lambda rc: (int(rc[0]), int(rc[1])))[0]
        hr, hc = int(head[0]), int(head[1])
        n = len(cells)
        s_val = int(cage.get("sum") or 0)
        if n < 1 or n > 9 or not (1 <= s_val <= 45):
            unreasonable.add((hr, hc))
            continue
        min_possible = n * (n + 1) // 2
        max_possible = n * (19 - n) // 2
        if s_val < min_possible or s_val > max_possible:
            unreasonable.add((hr, hc))
            continue
        filled = [
            int(given_grid[int(r), int(col)])
            for r, col in cells
            if int(given_grid[int(r), int(col)]) > 0
        ]
        if len(set(filled)) != len(filled):
            unreasonable.add((hr, hc))
            continue
        filled_sum = sum(filled)
        if filled_sum > s_val or (len(filled) == n and filled_sum != s_val):
            unreasonable.add((hr, hc))
            continue
        rem = n - len(filled)
        if rem > 0 and filled:
            used_set = set(filled)
            avail = [d for d in range(1, 10) if d not in used_set]
            if len(avail) < rem or s_val < filled_sum + sum(avail[:rem]) or s_val > filled_sum + sum(avail[-rem:]):
                unreasonable.add((hr, hc))
    return [[int(r), int(c)] for r, c in sorted(unreasonable)]


def find_conflicting_cells(
    given_grid: np.ndarray, cages: List[Dict[str, Any]]
) -> List[List[int]]:
    """Return sorted unique [r, c] coordinates of given digits that violate Sudoku or cage uniqueness."""
    conflicts: set = set()
    groups: List[List[Tuple[int, int]]] = []
    for r in range(9):
        groups.append([(r, c) for c in range(9)])
    for c in range(9):
        groups.append([(r, c) for r in range(9)])
    for br in range(3):
        for bc in range(3):
            groups.append([(r, c) for r in range(br * 3, br * 3 + 3) for c in range(bc * 3, bc * 3 + 3)])
    for cage in cages:
        cells = cage.get("cells", [])
        if cells:
            groups.append([(int(r), int(c)) for r, c in cells])

    for grp in groups:
        by_val: Dict[int, List[Tuple[int, int]]] = {}
        for r, c in grp:
            val = int(given_grid[r, c])
            if val > 0:
                by_val.setdefault(val, []).append((r, c))
        for coords in by_val.values():
            if len(coords) > 1:
                conflicts.update(coords)

    return [[int(r), int(c)] for r, c in sorted(conflicts)]


def _detect_nonogram_fallback(tmp_img_path: str) -> bool:
    """Return True if the uploaded image appears to contain a valid Nonogram grid."""
    try:
        with OCR_LOCK:
            res = NONOGRAM_OCR.extract_clues(tmp_img_path, retry_grid=False)
        return bool(res.get("success"))
    except Exception:
        return False


def _detect_sudoku_fallback(tmp_img_path: str) -> Optional[str]:
    """Return 'killer' or 'classic' if an uploaded image contains a Sudoku grid, else None."""
    try:
        board_color, cells_9x9, _, _ = extract_killer_sudoku_board(tmp_img_path, board_size=900)
        if board_color is None or cells_9x9 is None:
            return None
        _, cages = detect_cages(board_color)
        max_cage_size = max((len(c["cells"]) for c in cages), default=0)
        with OCR_LOCK:
            given_grid = OCR_ENGINE.read_given_digits(cells_9x9)
            num_givens = int(np.sum(given_grid > 0))
            if len(cages) >= 9 and max_cage_size <= 9 and num_givens < 15:
                _, total_sum = OCR_ENGINE.read_all_cage_sums(cells_9x9, cages)
                if total_sum >= 200:
                    return "killer"
        if num_givens >= 10:
            return "classic"
        if len(cages) >= 9 and max_cage_size <= 9:
            return "killer"
    except Exception:
        return None
    return None


class KillerSudokuHandler(BaseHTTPRequestHandler):
    """HTTP handler phục vụ giao diện web và API giải Sudoku/Killer Sudoku & Nonogram."""

    server_version = "PuzzleSolver"
    sys_version = ""

    def setup(self) -> None:
        super().setup()
        self.connection.settimeout(SOCKET_TIMEOUT_SECONDS)

    def log_message(self, format: str, *args: Any) -> None:
        sys.stdout.write(f"[HTTP] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()

    def _is_api_subdomain(self) -> bool:
        req_host = (self.headers.get("Host") or "").strip().lower().split(":", 1)[0]
        return req_host.startswith("api.")

    def _send_security_headers(self, is_html: bool = False) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "same-origin")
        if self._is_api_subdomain():
            self.send_header("X-Robots-Tag", "noindex, nofollow")
        corp = "cross-origin" if (not is_html and self._resolve_cors_origin()) else "same-origin"
        self.send_header("Cross-Origin-Resource-Policy", corp)
        if is_html:
            csp = (
                "default-src 'self'; "
                "script-src 'self' 'unsafe-inline'; "
                "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
                "font-src 'self' https://fonts.gstatic.com data:; "
                "img-src 'self' data: blob:; "
                "worker-src 'self' blob:; "
                "connect-src 'self'; "
                "manifest-src 'self'; "
                "object-src 'none'; "
                "base-uri 'self'; "
                "form-action 'none'; "
                "frame-ancestors 'none'"
            )
        else:
            csp = "default-src 'none'; frame-ancestors 'none'"
        self.send_header("Content-Security-Policy", csp)

    def _resolve_cors_origin(self) -> Optional[str]:
        if not CORS_ORIGINS_ENV:
            return None
        origin = (self.headers.get("Origin") or "").strip().rstrip("/")
        if not origin:
            return None
        if "*" in CORS_ORIGINS_ENV:
            return "*"
        if origin.lower() in CORS_ORIGINS_ENV:
            return origin
        return None

    def _send_cors_headers(self) -> None:
        allow_origin = self._resolve_cors_origin()
        if not allow_origin:
            return
        self.send_header("Access-Control-Allow-Origin", allow_origin)
        if allow_origin != "*":
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "86400")

    def _send_json(self, status_code: int, payload: Dict[str, Any], include_body: bool = True) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._send_cors_headers()
        self._send_security_headers(is_html=False)
        self.end_headers()
        if include_body:
            self.wfile.write(body)

    @staticmethod
    def _is_private_or_loopback(ip: str) -> bool:
        try:
            addr = ipaddress.ip_address(ip)
            return addr.is_private or addr.is_loopback or addr.is_link_local
        except ValueError:
            return ip in ("127.0.0.1", "::1") or ip.startswith(("10.", "192.168."))

    def _get_client_ip(self) -> str:
        peer_ip = self.client_address[0]
        xff = (self.headers.get("X-Forwarded-For") or "").strip()
        if xff and self._is_private_or_loopback(peer_ip):
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            for candidate in reversed(parts):
                if not self._is_private_or_loopback(candidate):
                    return candidate
            if parts:
                return parts[-1]
        return peer_ip

    def _validate_host_header(self) -> bool:
        """Chống DNS Rebinding: khóa localhost khi chạy local, hoặc cho phép domain hợp lệ/ALLOWED_HOSTS khi deploy."""
        host = (self.headers.get("Host") or "").strip().lower()
        if not host or not _HOST_HEADER_RE.match(host):
            return False
        host_only = host.split(":", 1)[0]
        if ALLOWED_HOSTS_ENV:
            return host in ALLOWED_HOSTS_ENV or host_only in ALLOWED_HOSTS_ENV
        bind_ip = str(self.server.server_address[0])
        if bind_ip in ("127.0.0.1", "localhost", "::1"):
            server_port = self.server.server_address[1]
            return host in {
                f"127.0.0.1:{server_port}",
                f"localhost:{server_port}",
                "127.0.0.1",
                "localhost",
            }
        return True

    def _validate_same_origin(self) -> bool:
        """Chống CSRF: Origin/Referer phải khớp Host của server."""
        req_host = (self.headers.get("Host") or "").strip().lower().split(":", 1)[0]
        bind_ip = str(self.server.server_address[0])
        server_port = self.server.server_address[1]

        def _origin_matches(raw_url: str) -> bool:
            parsed = urlparse(raw_url)
            if parsed.scheme not in ("http", "https"):
                return False
            origin_norm = f"{parsed.scheme}://{parsed.netloc}".lower()
            if "*" in CORS_ORIGINS_ENV or origin_norm in CORS_ORIGINS_ENV:
                return True
            hostname = (parsed.hostname or "").lower()
            if not hostname:
                return False
            if ALLOWED_HOSTS_ENV:
                if hostname not in ALLOWED_HOSTS_ENV and (parsed.netloc or "").lower() not in ALLOWED_HOSTS_ENV:
                    return False
            elif bind_ip in ("127.0.0.1", "localhost", "::1"):
                port = parsed.port or (443 if parsed.scheme == "https" else 80)
                return hostname in ("127.0.0.1", "localhost") and port == server_port
            return hostname == req_host or hostname in ("127.0.0.1", "localhost")

        origin = (self.headers.get("Origin") or "").strip().lower()
        if origin:
            return _origin_matches(origin)

        referer = (self.headers.get("Referer") or "").strip().lower()
        if referer:
            return _origin_matches(referer)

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

    def _serve_get_or_head(self, include_body: bool) -> None:
        if not self._validate_host_header():
            self._send_json(403, {"success": False, "error": "Forbidden host."}, include_body=include_body)
            return

        static_routes = {
            "/": ("index.html", "text/html; charset=utf-8", True),
            "/sudoku-solver": ("index.html", "text/html; charset=utf-8", True),
            "/killer-sudoku-solver": ("index.html", "text/html; charset=utf-8", True),
            "/nonogram-solver": ("index.html", "text/html; charset=utf-8", True),
            "/killer-sudoku-combinations": ("killer-sudoku-combinations.html", "text/html; charset=utf-8", True),
            "/daily": ("daily.html", "text/html; charset=utf-8", True),
            "/guides": ("guides.html", "text/html; charset=utf-8", True),
            "/play-sudoku": ("play-sudoku.html", "text/html; charset=utf-8", True),
            "/play-killer-sudoku": ("play-killer-sudoku.html", "text/html; charset=utf-8", True),
            "/play-nonograms": ("play-nonograms.html", "text/html; charset=utf-8", True),
            "/easy-sudoku": ("easy-sudoku.html", "text/html; charset=utf-8", True),
            "/medium-sudoku": ("medium-sudoku.html", "text/html; charset=utf-8", True),
            "/hard-sudoku": ("hard-sudoku.html", "text/html; charset=utf-8", True),
            "/expert-sudoku": ("expert-sudoku.html", "text/html; charset=utf-8", True),
            "/master-sudoku": ("master-sudoku.html", "text/html; charset=utf-8", True),
            "/extreme-sudoku": ("extreme-sudoku.html", "text/html; charset=utf-8", True),
            "/easy-killer-sudoku": ("easy-killer-sudoku.html", "text/html; charset=utf-8", True),
            "/medium-killer-sudoku": ("medium-killer-sudoku.html", "text/html; charset=utf-8", True),
            "/hard-killer-sudoku": ("hard-killer-sudoku.html", "text/html; charset=utf-8", True),
            "/expert-killer-sudoku": ("expert-killer-sudoku.html", "text/html; charset=utf-8", True),
            "/easy-nonograms": ("easy-nonograms.html", "text/html; charset=utf-8", True),
            "/medium-nonograms": ("medium-nonograms.html", "text/html; charset=utf-8", True),
            "/hard-nonograms": ("hard-nonograms.html", "text/html; charset=utf-8", True),
            "/expert-nonograms": ("expert-nonograms.html", "text/html; charset=utf-8", True),
            "/insane-nonograms": ("insane-nonograms.html", "text/html; charset=utf-8", True),
            "/nonogram-maker": ("nonogram-maker.html", "text/html; charset=utf-8", True),
            "/sudoku-techniques": ("sudoku-techniques.html", "text/html; charset=utf-8", True),
            "/killer-sudoku-rule-of-45": ("killer-sudoku-rule-of-45.html", "text/html; charset=utf-8", True),
            "/how-to-solve-nonograms": ("how-to-solve-nonograms.html", "text/html; charset=utf-8", True),
            "/printable-puzzles": ("printable-puzzles.html", "text/html; charset=utf-8", True),
            "/printable-killer-sudoku": ("printable-killer-sudoku.html", "text/html; charset=utf-8", True),
            "/about": ("about.html", "text/html; charset=utf-8", True),
            "/privacy": ("privacy.html", "text/html; charset=utf-8", True),
            "/terms": ("terms.html", "text/html; charset=utf-8", True),
            "/contact": ("contact.html", "text/html; charset=utf-8", True),
            "/robots.txt": ("robots.txt", "text/plain; charset=utf-8", False),
            "/sitemap.xml": ("sitemap.xml", "application/xml; charset=utf-8", False),
            "/ads.txt": ("ads.txt", "text/plain; charset=utf-8", False),
            "/favicon.ico": ("favicon.ico", "image/x-icon", False),
            "/favicon.svg": ("favicon.svg", "image/svg+xml", False),
            "/icon-96.png": ("icon-96.png", "image/png", False),
            "/icon-192.png": ("icon-192.png", "image/png", False),
            "/icon-512.png": ("icon-512.png", "image/png", False),
            "/icon-maskable-512.png": ("icon-maskable-512.png", "image/png", False),
            "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json", False),
            "/apple-touch-icon.png": ("apple-touch-icon.png", "image/png", False),
            "/og-image.png": ("og-image.png", "image/png", False),
            "/sample-puzzles/killer.png": ("sample-puzzles/killer.png", "image/png", False),
            "/sample-puzzles/classic.png": ("sample-puzzles/classic.png", "image/png", False),
            "/sample-puzzles/nonogram.png": ("sample-puzzles/nonogram.png", "image/png", False),
            "/sample-puzzles/hero-killer-before.webp": ("sample-puzzles/hero-killer-before.webp", "image/webp", False),
            "/sample-puzzles/hero-killer-after.webp": ("sample-puzzles/hero-killer-after.webp", "image/webp", False),
            "/sample-puzzles/hero-classic-before.webp": ("sample-puzzles/hero-classic-before.webp", "image/webp", False),
            "/sample-puzzles/hero-classic-after.webp": ("sample-puzzles/hero-classic-after.webp", "image/webp", False),
            "/sample-puzzles/hero-nonogram-before.webp": ("sample-puzzles/hero-nonogram-before.webp", "image/webp", False),
            "/sample-puzzles/hero-nonogram-after.webp": ("sample-puzzles/hero-nonogram-after.webp", "image/webp", False),
            "/app.js": ("app.js", "application/javascript; charset=utf-8", False),
            "/cage-calculator.js": ("cage-calculator.js", "application/javascript; charset=utf-8", False),
            "/daily.js": ("daily.js", "application/javascript; charset=utf-8", False),
            "/printable.js": ("printable.js", "application/javascript; charset=utf-8", False),
            "/play.js": ("play.js", "application/javascript; charset=utf-8", False),
            "/nonogram-maker.js": ("nonogram-maker.js", "application/javascript; charset=utf-8", False),
            "/styles.css": ("styles.css", "text/css; charset=utf-8", False),
            "/guide.css": ("guide.css", "text/css; charset=utf-8", False),
            "/play.css": ("play.css", "text/css; charset=utf-8", False),
            "/nonogram-maker.css": ("nonogram-maker.css", "text/css; charset=utf-8", False),
            "/printable-packs/killer.json": ("printable-packs/killer.json", "application/json; charset=utf-8", False),
            "/play-packs/classic.json": ("play-packs/classic.json", "application/json; charset=utf-8", False),
            "/play-packs/killer.json": ("play-packs/killer.json", "application/json; charset=utf-8", False),
            "/play-packs/nonogram.json": ("play-packs/nonogram.json", "application/json; charset=utf-8", False),
            **{
                f"/daily-data/{ym}.json": (f"daily-data/{ym}.json", "application/json; charset=utf-8", False)
                for ym in ["2026-12", *(f"2027-{m:02d}" for m in range(1, 13))]
            },
        }

        raw_path, _, query_str = self.path.partition("?")
        if raw_path.lower() in ("/", "/index.html") and query_str:
            mode_redirects = {
                "killer": "/killer-sudoku-solver",
                "classic": "/sudoku-solver",
                "nonogram": "/nonogram-solver",
            }
            for part in query_str.split("&"):
                k, _, v = part.partition("=")
                if k.lower() == "mode" and v.lower() in mode_redirects:
                    self.send_response(301)
                    self.send_header("Location", mode_redirects[v.lower()])
                    self.send_header("Content-Length", "0")
                    self._send_security_headers(is_html=False)
                    self.end_headers()
                    return

        norm_path = raw_path.rstrip("/").lower() or "/"
        if norm_path.endswith(".html"):
            norm_path = norm_path[:-5] or "/"
            if norm_path == "/index":
                norm_path = "/"
        if norm_path in static_routes and raw_path != norm_path and static_routes[norm_path][2]:
            loc = norm_path + (f"?{query_str}" if query_str else "")
            self.send_response(301)
            self.send_header("Location", loc)
            self.send_header("Content-Length", "0")
            self._send_security_headers(is_html=False)
            self.end_headers()
            return

        path = raw_path
        if path in static_routes:
            rel_name, content_type, is_html = static_routes[path]
            if path == "/robots.txt" and self._is_api_subdomain():
                data = b"User-agent: *\nAllow: /\n"
            elif rel_name == "index.html":
                data = render_index_for_route(path)
            else:
                data = read_static_file_cached(rel_name)
            if data is None:
                self._send_json(404, {"success": False, "error": "Not found."}, include_body=include_body)
                return
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            if content_type.startswith("image/"):
                cache_ctrl = "public, max-age=86400"
            elif content_type == "application/manifest+json":
                cache_ctrl = "public, max-age=86400"
            elif content_type.startswith(("application/javascript", "text/css")):
                cache_ctrl = "public, max-age=3600"
            else:
                cache_ctrl = "no-store"
            self.send_header("Cache-Control", cache_ctrl)
            self._send_security_headers(is_html=is_html)
            self.end_headers()
            if include_body:
                self.wfile.write(data)
            return

        if path == "/api/health":
            self._send_json(
                200,
                {
                    "status": "ok",
                    "models": {
                        "layout": bool(get_layout_detector().available),
                        "cnn": bool(NONOGRAM_OCR.cnn_clf and NONOGRAM_OCR.cnn_clf.available),
                        "mlp": bool(NONOGRAM_OCR._has_nonogram_model),
                    },
                },
                include_body=include_body,
            )
            return

        self._send_json(404, {"success": False, "error": "Not found."}, include_body=include_body)

    def do_GET(self) -> None:
        self._serve_get_or_head(include_body=True)

    def do_HEAD(self) -> None:
        self._serve_get_or_head(include_body=False)

    def do_OPTIONS(self) -> None:
        if not self._validate_host_header():
            self._send_json(403, {"success": False, "error": "Forbidden host."})
            return
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self._send_cors_headers()
        self._send_security_headers(is_html=False)
        self.end_headers()

    def do_POST(self) -> None:
        cleanup_stale_debug_files()
        if not self._validate_host_header():
            self._send_json(403, {"success": False, "error": "Forbidden host."})
            return
        if not self._validate_same_origin():
            self._send_json(403, {"success": False, "error": "Cross-origin requests are not allowed."})
            return
        path = self.path.split("?")[0]
        is_image_upload = path in ("/api/solve-image", "/api/nonogram/solve-image")
        if not check_rate_limit(self._get_client_ip(), is_image_upload=is_image_upload):
            self._send_json(429, {"success": False, "error": "Too many requests. Please wait a moment and try again."})
            return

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

        # Kiểm tra định dạng, giải mã 1 lần bằng Pillow (chặn Decompression Bomb) và thu nhỏ ảnh quá lớn để tiết kiệm RAM
        try:
            with Image.open(tmp_img_path) as pil_img:
                if pil_img.format not in ALLOWED_IMAGE_FORMATS:
                    raise RequestError(400, "Unsupported image format. Please use PNG, JPG, or WEBP.")
                w, h = pil_img.size
                if w <= 0 or h <= 0 or w > MAX_IMAGE_WIDTH or h > MAX_IMAGE_HEIGHT or (w * h) > MAX_IMAGE_PIXELS:
                    raise RequestError(400, "Image dimensions exceed allowed limits.")
                pil_img.load()
                if max(w, h) > MAX_PROCESSING_IMAGE_DIM:
                    pil_img = ImageOps.exif_transpose(pil_img)
                    if pil_img.mode not in ("RGB", "L"):
                        pil_img = pil_img.convert("RGB")
                    pil_img.thumbnail(
                        (MAX_PROCESSING_IMAGE_DIM, MAX_PROCESSING_IMAGE_DIM),
                        Image.Resampling.LANCZOS,
                    )
                    pil_img.save(tmp_img_path, format="PNG", compress_level=1)
        except RequestError:
            raise
        except Image.DecompressionBombError:
            raise RequestError(400, "Image dimensions exceed allowed limits.")
        except (UnidentifiedImageError, OSError, SyntaxError, ValueError):
            raise RequestError(400, "The image file is corrupted or unreadable.")

    def _handle_solve_image(self) -> None:
        uid = uuid.uuid4().hex
        tmp_img_path = os.path.join(DEBUG_DIR, f"_upload_{uid}.png")
        tmp_txt_path = os.path.join(DEBUG_DIR, f"_upload_{uid}_input.txt")
        job_stack = contextlib.ExitStack()

        try:
            with acquire_bounded_slot(
                IMAGE_UPLOAD_SEMAPHORE,
                IMAGE_UPLOAD_WAIT_SECONDS,
                "Server is busy receiving other images. Please try again in a few seconds.",
            ):
                data = self._read_json_body(MAX_IMAGE_BODY_BYTES)
                mode = str(data.get("mode", "killer")).lower()
                if mode not in ("killer", "classic"):
                    mode = "killer"
                extract_only = bool(data.get("extract_only", False))
                self._decode_and_save_image(data, tmp_img_path)
            del data

            job_stack.enter_context(
                acquire_bounded_slot(
                    IMAGE_JOB_SEMAPHORE,
                    IMAGE_JOB_WAIT_SECONDS,
                    "Server is busy processing other puzzle images. Please try again in a few seconds.",
                )
            )

            board_color, cells_9x9, _, _ = extract_killer_sudoku_board(tmp_img_path, board_size=900)
            if board_color is None or cells_9x9 is None:
                if _detect_nonogram_fallback(tmp_img_path):
                    self._send_json(
                        400,
                        {
                            "success": False,
                            "suggested_mode": "nonogram",
                            "error": (
                                "This image looks like a Nonogram puzzle rather than a 9x9 Sudoku board. "
                                "Click the button below to switch to Nonogram mode and solve it!"
                            ),
                        },
                    )
                    return
                self._send_json(
                    400,
                    {
                        "success": False,
                        "error": "Could not find a valid 9x9 Sudoku grid in the image. Please try a clearer screenshot.",
                    },
                )
                return

            def _merge_coords(*lists: List[List[int]]) -> List[List[int]]:
                seen = set()
                merged: List[List[int]] = []
                for lst in lists:
                    for item in lst:
                        key = (int(item[0]), int(item[1]))
                        if key not in seen:
                            seen.add(key)
                            merged.append([key[0], key[1]])
                return sorted(merged)

            if mode == "classic":
                board_color, cells_9x9, given_grid, uncertain_cells, scored_cells, used_rectified = (
                    detect_classic_sudoku_and_ocr(board_color, cells_9x9)
                )

                num_givens = int(np.sum(given_grid > 0))
                if num_givens < 10:
                    _, cages_check = detect_cages(board_color)
                    max_cage_size = max((len(c["cells"]) for c in cages_check), default=0)
                    if len(cages_check) >= 9 and max_cage_size <= 9:
                        self._send_json(
                            400,
                            {
                                "success": False,
                                "suggested_mode": "killer",
                                "error": (
                                    "This looks like a Killer Sudoku board (with dashed cages and few or no given digits). "
                                    "Switch to Killer Sudoku mode!"
                                ),
                            },
                        )
                        return
                    if _detect_nonogram_fallback(tmp_img_path):
                        self._send_json(
                            400,
                            {
                                "success": False,
                                "suggested_mode": "nonogram",
                                "error": (
                                    "This image looks like a Nonogram puzzle rather than Classic Sudoku. "
                                    "Switch to Nonogram mode!"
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
                if err_msg and not used_rectified:
                    rect_board = _rectify_warped_grid(board_color, min_dev=14.0)
                    if rect_board is not board_color:
                        rect_cells = split_cells(rect_board, grid_size=9)
                        with OCR_LOCK:
                            rect_grid, rect_unc, rect_scored = OCR_ENGINE.read_given_digits_with_uncertainty(rect_cells)
                        rect_err = validate_manual_puzzle(rect_grid, [])
                        if not rect_err and int(np.sum(rect_grid > 0)) >= 10:
                            board_color = rect_board
                            cells_9x9 = rect_cells
                            given_grid = rect_grid
                            uncertain_cells = rect_unc
                            scored_cells = rect_scored
                            num_givens = int(np.sum(given_grid > 0))
                            err_msg = ""
                            used_rectified = True

                if extract_only:
                    merged_uncertain = _merge_coords(
                        uncertain_cells,
                        find_conflicting_cells(given_grid, []) if err_msg else [],
                    )
                    warn_msg = (
                        f"Detected digits contain a conflict ({err_msg}). Review the yellow-highlighted cells on the board."
                        if err_msg
                        else None
                    )
                    self._send_json(
                        200,
                        {
                            "success": True,
                            "extracted_only": True,
                            "mode": "classic",
                            "given_grid": given_grid.astype(int).tolist(),
                            "uncertain_cells": merged_uncertain,
                            "solution_grid": None,
                            "cages": [],
                            "num_givens": num_givens,
                            "warning": warn_msg,
                        },
                    )
                    return

                if err_msg:
                    conflicting_cells = find_conflicting_cells(given_grid, [])
                    merged_uncertain = _merge_coords(uncertain_cells, conflicting_cells)
                    self._send_json(
                        400,
                        {
                            "success": False,
                            "error": f"Detected digits contain a conflict ({err_msg}). Review the yellow-highlighted cells on the board and fix them directly.",
                            "given_grid": given_grid.astype(int).tolist(),
                            "uncertain_cells": merged_uncertain,
                            "cages": [],
                        },
                    )
                    return

                solution, engine_name, solve_ms = solve_puzzle(given_grid, [], tmp_txt_path, timeout_sec=SOLVER_TIMEOUT_SECONDS)
                if "[timeout]" in engine_name:
                    self._send_json(500, {"success": False, "error": SOLVER_ERROR_MESSAGE})
                    return
                if solution is None and not used_rectified:
                    rect_board = _rectify_warped_grid(board_color, min_dev=14.0)
                    if rect_board is not board_color:
                        rect_cells = split_cells(rect_board, grid_size=9)
                        with OCR_LOCK:
                            rect_grid, rect_unc, rect_scored = OCR_ENGINE.read_given_digits_with_uncertainty(rect_cells)
                        if not validate_manual_puzzle(rect_grid, []) and int(np.sum(rect_grid > 0)) >= 10:
                            rect_sol, rect_eng, rect_ms = solve_puzzle(
                                rect_grid, [], tmp_txt_path, timeout_sec=SOLVER_TIMEOUT_SECONDS
                            )
                            if "[timeout]" in rect_eng:
                                self._send_json(500, {"success": False, "error": SOLVER_ERROR_MESSAGE})
                                return
                            if rect_sol is not None:
                                given_grid = rect_grid
                                uncertain_cells = rect_unc
                                scored_cells = rect_scored
                                num_givens = int(np.sum(given_grid > 0))
                                solution = rect_sol
                                engine_name = rect_eng
                                solve_ms = rect_ms
                                used_rectified = True
                if solution is None:
                    if not uncertain_cells and scored_cells:
                        uncertain_cells = [[int(r), int(c)] for _, r, c in scored_cells[:2]]
                    self._send_json(
                        200,
                        {
                            "success": False,
                            "mode": "classic",
                            "error": (
                                f"Detected {num_givens} given digits, but the puzzle has no valid solution. "
                                "Please check the yellow-highlighted candidate cells and edit any misread digits on the board."
                            ),
                            "given_grid": given_grid.astype(int).tolist(),
                            "uncertain_cells": uncertain_cells,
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
                        "uncertain_cells": uncertain_cells,
                        "solution_grid": solution.astype(int).tolist(),
                        "cages": [],
                        "num_givens": num_givens,
                        "engine": engine_name,
                        "solve_ms": round(float(solve_ms), 2),
                    },
                )
                return

            board_color, cells_9x9, cages, total_cage_sum, given_grid, uncertain_cells, max_cage_size = (
                detect_killer_cages_and_ocr(board_color, cells_9x9)
            )
            if len(cages) < 9 or max_cage_size > 9:
                with OCR_LOCK:
                    given_grid_chk = OCR_ENGINE.read_given_digits(cells_9x9)
                if int(np.sum(given_grid_chk > 0)) >= 15:
                    self._send_json(
                        400,
                        {
                            "success": False,
                            "suggested_mode": "classic",
                            "error": (
                                "This looks like a Classic Sudoku board without dashed cages. "
                                "Click below to switch to Classic Sudoku mode and solve it!"
                            ),
                        },
                    )
                    return
                if _detect_nonogram_fallback(tmp_img_path):
                    self._send_json(
                        400,
                        {
                            "success": False,
                            "suggested_mode": "nonogram",
                            "error": (
                                "This looks like a Nonogram puzzle rather than Killer Sudoku. "
                                "Click below to switch to Nonogram mode and solve it!"
                            ),
                        },
                    )
                    return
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

            invalid_sum_cages = sum(1 for c in cages if not (1 <= int(c.get("sum") or 0) <= 45))
            if invalid_sum_cages > 3 or total_cage_sum < 200:
                payload_err: Dict[str, Any] = {
                    "success": False,
                    "error": "Could not read the cage sum clues cleanly. Please ensure this is a sharp Killer Sudoku screenshot.",
                }
                if int(np.sum(given_grid > 0)) >= 15:
                    payload_err["suggested_mode"] = "classic"
                    payload_err["error"] = (
                        "Could not read dashed cage sums, and this board has many given digits like a Classic Sudoku. "
                        "Click below to switch to Classic Sudoku mode and solve it!"
                    )
                self._send_json(400, payload_err)
                return

            cages_payload = [
                {
                    "id": int(c["id"]),
                    "sum": int(c["sum"]) if c.get("sum") else None,
                    "cells": [[int(r), int(col)] for r, col in c["cells"]],
                    "head": [int(c["head"][0]), int(c["head"][1])],
                }
                for c in cages
            ]

            if extract_only:
                bad_cage_heads = find_unreasonable_cage_heads(given_grid, cages)
                conflicting_cells = find_conflicting_cells(given_grid, cages)
                merged_uncertain = _merge_coords(uncertain_cells, bad_cage_heads, conflicting_cells)
                warn_msg = None
                if bad_cage_heads:
                    warn_msg = (
                        f"Detected {len(bad_cage_heads)} cage(s) with missing or unreasonable sums "
                        "(highlighted in yellow). Please verify and edit them before solving."
                    )
                elif total_cage_sum != 405:
                    warn_msg = (
                        f"Detected {len(cages)} cages, total sum was {total_cage_sum}/405 "
                        f"(off by {total_cage_sum - 405:+d}). Inspect or edit cage sums before solving."
                    )
                elif conflicting_cells:
                    warn_msg = "Detected possible digit/cage conflicts (highlighted in yellow). Please review before solving."
                self._send_json(
                    200,
                    {
                        "success": True,
                        "extracted_only": True,
                        "mode": "killer",
                        "given_grid": given_grid.astype(int).tolist(),
                        "uncertain_cells": merged_uncertain,
                        "unreasonable_cage_heads": bad_cage_heads,
                        "solution_grid": None,
                        "cages": cages_payload,
                        "total_cage_sum": int(total_cage_sum),
                        "warning": warn_msg,
                    },
                )
                return

            solution, engine_name, solve_ms = solve_puzzle(given_grid, cages, tmp_txt_path, timeout_sec=SOLVER_TIMEOUT_SECONDS)
            if "[timeout]" in engine_name:
                self._send_json(500, {"success": False, "error": SOLVER_ERROR_MESSAGE})
                return

            if solution is None:
                bad_cage_heads = find_unreasonable_cage_heads(given_grid, cages)
                conflicting_cells = find_conflicting_cells(given_grid, cages)
                uncertain_cells = _merge_coords(uncertain_cells, bad_cage_heads, conflicting_cells)
                if bad_cage_heads:
                    err_msg = (
                        f"Detected {len(cages)} cages ({total_cage_sum}/405), with {len(bad_cage_heads)} cage(s) "
                        "having missing or impossible corner sums highlighted in yellow. Please fix them manually."
                    )
                elif total_cage_sum != 405:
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
                        "uncertain_cells": uncertain_cells,
                        "unreasonable_cage_heads": bad_cage_heads,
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
                    "uncertain_cells": uncertain_cells,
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
            job_stack.close()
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

            solution, engine_name, solve_ms = solve_puzzle(given_grid, normalized_cages, tmp_txt_path, timeout_sec=SOLVER_TIMEOUT_SECONDS)
            if "[timeout]" in engine_name:
                self._send_json(500, {"success": False, "error": SOLVER_ERROR_MESSAGE})
                return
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
            with acquire_bounded_slot(
                IMAGE_UPLOAD_SEMAPHORE,
                IMAGE_UPLOAD_WAIT_SECONDS,
                "Server is busy receiving other images. Please try again in a few seconds.",
            ):
                data = self._read_json_body(MAX_IMAGE_BODY_BYTES)
                extract_only = bool(data.get("extract_only", False))
                self._decode_and_save_image(data, tmp_img_path)
            del data

            with acquire_bounded_slot(
                IMAGE_JOB_SEMAPHORE,
                IMAGE_JOB_WAIT_SECONDS,
                "Server is busy processing other puzzle images. Please try again in a few seconds.",
            ):
                with OCR_LOCK:
                    ocr_res = NONOGRAM_OCR.extract_clues(tmp_img_path)

                if not ocr_res.get("success"):
                    alt_mode = _detect_sudoku_fallback(tmp_img_path)
                    if alt_mode in ("killer", "classic"):
                        label = "Killer Sudoku" if alt_mode == "killer" else "Classic Sudoku"
                        self._send_json(
                            400,
                            {
                                "success": False,
                                "suggested_mode": alt_mode,
                                "error": (
                                    f"This image looks like a {label} board rather than a Nonogram. "
                                    f"Click below to switch to {label} mode and solve it!"
                                ),
                            },
                        )
                        return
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

                can_auto_solve = (not extract_only) and is_valid and len(uncertain_rows) == 0 and len(uncertain_cols) == 0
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
                else None
            )

            self._send_json(
                200,
                {
                    "success": True,
                    "extracted_only": extract_only,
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
            self._send_json(500, {"success": False, "error": SOLVER_ERROR_MESSAGE})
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
            self._send_json(500, {"success": False, "error": SOLVER_ERROR_MESSAGE})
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
    """HTTP server đa luồng; tránh bind trùng cổng khi chạy local trên Windows và cho phép reuse khi deploy container."""

    allow_reuse_address = os.name != "nt"
    daemon_threads = True
    request_queue_size = 32

    def server_bind(self) -> None:
        if os.name == "nt" and self.server_address[0] in ("127.0.0.1", "localhost") and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def start_server(preferred_ports: Tuple[int, ...] = (8000, 8080, 5000, 8888)) -> None:
    bind_host = os.environ.get("HOST") or ("0.0.0.0" if os.environ.get("PORT") else "127.0.0.1")
    env_port = os.environ.get("PORT")
    if env_port and env_port.isdigit():
        preferred_ports = (int(env_port),)

    server: Optional[ThreadingHTTPServer] = None
    chosen_port = None
    for port in preferred_ports:
        try:
            server = StrictHTTPServer((bind_host, port), KillerSudokuHandler)
            chosen_port = port
            break
        except OSError:
            continue

    if server is None or chosen_port is None:
        raise RuntimeError(f"No available HTTP port found ({preferred_ports}).")

    display_host = "127.0.0.1" if bind_host == "0.0.0.0" else bind_host
    print(f"PuzzleSolver Web Server running at: http://{display_host}:{chosen_port} (bind={bind_host})")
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
        start_server((port_arg,))
    else:
        start_server()
