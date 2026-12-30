"""Neural Nonogram board locator: photo or screenshot -> straight board with known cell lines.

Stage 1 (corner network, 384x384): key points of the grid and of the clue areas, repeated on a crop around the board.
Stage 2 (line network, 576x576): grid lines in 18 bands of the rectified board. Every band counts the lines and the
majority wins; the positions per band also describe how curved paper bends, so the board can be flattened.
Only needs numpy, OpenCV and onnxruntime.
"""

from typing import Any, Dict, List, NamedTuple, Optional, Tuple

import cv2
import numpy as np

CORNER_SIZE = 384
LINE_SIZE = 576
BANDS = 18
MARGIN = 0.125  # space around the grid in the rectified image, as a share of LINE_SIZE
CLUE_PAD = 0.6  # cells added to the clue areas so the outermost digit is never cut


class BoardCandidate(NamedTuple):
    score: float  # share of bands that agree on the number of lines
    lattice: np.ndarray  # [rows + 1, cols + 1, 2] line crossings in the rectified image
    homography: np.ndarray  # original image -> rectified image
    clue_cols: float  # width of the row clue area in cells
    clue_rows: float  # height of the column clue area in cells


def _normalize(gray: np.ndarray) -> np.ndarray:
    x = gray.astype(np.float32)[None, None] / 255.0
    return (x - x.mean()) / (x.std() + 0.04)


def _sigmoid(z: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(z, -30, 30)))


def _transform(points: np.ndarray, matrix: np.ndarray) -> np.ndarray:
    points = np.asarray(points, float)
    return cv2.perspectiveTransform(points.reshape(1, -1, 2), matrix).reshape(points.shape)


def _letterbox(gray: np.ndarray) -> Tuple[np.ndarray, float]:
    h, w = gray.shape
    scale = CORNER_SIZE / max(h, w)
    canvas = np.full((CORNER_SIZE, CORNER_SIZE), int(np.median(gray)), np.uint8)
    size = (max(1, round(w * scale)), max(1, round(h * scale)))
    small = cv2.resize(gray, size, interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR)
    canvas[: small.shape[0], : small.shape[1]] = small
    return canvas, scale


def _heatmap_peaks(logits: np.ndarray) -> np.ndarray:
    """Sub-pixel maximum of every heat map, in input pixels of the corner network."""
    points = []
    for z in logits:
        p = _sigmoid(z)
        y, x = divmod(int(p.argmax()), p.shape[1])
        y0, x0 = max(0, y - 2), max(0, x - 2)
        w = p[y0 : y + 3, x0 : x + 3] ** 2
        yy, xx = np.mgrid[y0 : y0 + w.shape[0], x0 : x0 + w.shape[1]]
        points.append([(w * xx).sum() / w.sum() * 4 + 1.5, (w * yy).sum() / w.sum() * 4 + 1.5])
    return np.array(points)


def _rectifying_homography(corners: np.ndarray) -> np.ndarray:
    a, b = MARGIN * LINE_SIZE, (1 - MARGIN) * LINE_SIZE
    return cv2.getPerspectiveTransform(np.float32(corners), np.float32([[a, a], [b, a], [b, b], [a, b]])).astype(float)


def _rectify(gray: np.ndarray, matrix: np.ndarray) -> np.ndarray:
    lo, hi = 0.2 * LINE_SIZE, 0.8 * LINE_SIZE
    c = _transform([[lo, lo], [hi, lo], [hi, hi]], np.linalg.inv(matrix))
    shrink = max(np.linalg.norm(c[1] - c[0]), np.linalg.norm(c[2] - c[1])) / (hi - lo)
    if shrink > 1.25:  # thin lines would alias away
        gray = cv2.GaussianBlur(gray, (0, 0), 0.42 * shrink)
    return cv2.warpPerspective(gray, matrix, (LINE_SIZE, LINE_SIZE), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def _band_lines(line: np.ndarray, inside: np.ndarray, threshold: float = 0.35) -> Optional[np.ndarray]:
    """Line positions in one band; holes in the lattice are filled and spurious lines dropped."""
    p = line * (inside > 0.35)
    idx = np.flatnonzero((p > threshold) & (p >= np.r_[0, p[:-1]]) & (p > np.r_[p[1:], 0]))
    if len(idx) < 3:
        return None
    pos = []
    for j in idx:
        w = line[max(0, j - 2) : j + 3]
        pos.append(max(0, j - 2) + (w * np.arange(len(w))).sum() / w.sum())
    x, conf = np.array(pos), line[idx]
    gaps = np.diff(x)
    step = np.median(gaps[gaps > 4]) if (gaps > 4).any() else np.median(gaps)
    keep = [0]
    for a in range(1, len(x)):
        if x[a] - x[keep[-1]] >= 0.55 * step:
            keep.append(a)
        elif conf[a] > conf[keep[-1]]:
            keep[-1] = a
    x = x[keep]
    if len(x) < 2:
        return None
    gaps = np.diff(x)
    step = np.median(gaps)
    out = [x[0]]
    for right, gap in zip(x[1:], gaps):
        n = max(1, int(round(gap / step)))
        out += list(right - gap + gap * np.arange(1, n + 1) / n)
    return np.array(out)


def _axis_lines(logits: np.ndarray) -> List[Tuple[float, np.ndarray]]:
    """[2, BANDS, LINE_SIZE] logits -> (share of bands, quadratic per line [n, 3]), best first."""
    line, inside = _sigmoid(logits[0]), _sigmoid(logits[1])
    found = {b: x for b in range(BANDS) if (x := _band_lines(line[b], inside[b])) is not None}
    if len(found) < 4:
        return []
    centre = (np.arange(BANDS) + 0.5) / BANDS * 2 - 1
    votes: Dict[int, int] = {}
    for x in found.values():
        votes[len(x)] = votes.get(len(x), 0) + 1
    out = []
    for n, _ in sorted(votes.items(), key=lambda kv: -kv[1])[:3]:
        bands = [b for b, x in found.items() if len(x) == n]
        if len(bands) < 3:
            continue
        pos, y = np.stack([found[b] for b in bands]), centre[bands]  # [bands, n]
        degree = 2 if len(bands) >= 7 and np.ptp(y) > 0.9 else 1 if np.ptp(y) > 0.5 else 0
        design = np.stack([y**k for k in range(degree + 1)], 1)
        weight = np.ones(len(bands))
        for _ in range(3):
            coef = np.linalg.lstsq(design * weight[:, None], pos * weight[:, None], rcond=None)[0]
            err = np.abs(design @ coef - pos).max(1)
            good = err < max(2.5, 1.5 * np.median(err))
            if good.sum() > degree + 2:
                weight = good.astype(float)
        poly = np.concatenate([coef, np.zeros((2 - degree, n))]).T
        if n >= 6:  # neighbouring lines bend alike
            t = np.linspace(-1, 1, n)
            for k in (1, 2):
                poly[:, k] = np.polyval(np.polyfit(t, poly[:, k], 2), t)
        out.append((len(bands) / len(found), poly))
    return out


def _crossings(vertical: np.ndarray, horizontal: np.ndarray) -> np.ndarray:
    """Crossings of the fitted lines, [rows + 1, cols + 1, 2] in the rectified image."""
    x = np.repeat(vertical[:, 0][None], len(horizontal), 0)
    y = np.repeat(horizontal[:, 0][:, None], len(vertical), 1)
    for _ in range(12):
        t = y / LINE_SIZE * 2 - 1
        new_x = vertical[:, 0] + vertical[:, 1] * t + vertical[:, 2] * t * t
        t = x / LINE_SIZE * 2 - 1
        y = horizontal[:, 0][:, None] + horizontal[:, 1][:, None] * t + horizontal[:, 2][:, None] * t * t
        x = new_x
    return np.stack([x, y], -1)


class NonogramBoardLocator:
    """onnxruntime wrapper around the corner network and the line network."""

    def __init__(self, corner_model: str, line_model: str, threads: int = 1) -> None:
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        opts.enable_cpu_mem_arena = False
        self._corner, self._line = (
            ort.InferenceSession(p, opts, providers=["CPUExecutionProvider"]) for p in (corner_model, line_model)
        )

    def _key_points(self, gray: np.ndarray) -> np.ndarray:
        """Grid corners TL TR BR BL, left edge of the row clues (2), top edge of the column clues (2)."""
        h, w = gray.shape
        image, scale = _letterbox(gray)
        points = _heatmap_peaks(self._corner.run(None, {"x": _normalize(image)})[0][0]) / scale
        for _ in range(2):  # look again at the board only
            lo, hi = points.min(0), points.max(0)
            pad = np.maximum((hi - lo) * 0.12, 4)
            x0, y0 = np.maximum(0, lo - pad).astype(int)
            x1, y1 = np.minimum([w, h], hi + pad).astype(int)
            if x1 - x0 < 24 or y1 - y0 < 24:
                break
            image, scale = _letterbox(gray[y0:y1, x0:x1])
            closer = _heatmap_peaks(self._corner.run(None, {"x": _normalize(image)})[0][0]) / scale + [x0, y0]
            moved = np.abs(closer - points).max() / max(hi - lo)
            points = closer
            if moved < 0.04:
                break
        return points

    def locate(self, bgr: np.ndarray) -> List[BoardCandidate]:
        """Possible boards, most likely first; empty when there is none."""
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY) if bgr.ndim == 3 else bgr
        points = self._key_points(gray)
        corners = points[:4]
        ideal = np.float32([[MARGIN, MARGIN], [1 - MARGIN, MARGIN], [1 - MARGIN, 1 - MARGIN], [MARGIN, 1 - MARGIN]]) * LINE_SIZE
        for _ in range(3):
            if cv2.contourArea(np.float32(corners)) < 200 or not cv2.isContourConvex(np.float32(corners)):
                return []
            matrix = _rectifying_homography(corners)
            image = _rectify(gray, matrix)
            vertical = _axis_lines(self._line.run(None, {"x": _normalize(image)})[0][0])
            horizontal = _axis_lines(self._line.run(None, {"x": _normalize(image.T)})[0][0])
            if not vertical or not horizontal:
                return []
            grid = _crossings(vertical[0][1], horizontal[0][1])
            found = np.array([grid[0, 0], grid[0, -1], grid[-1, -1], grid[-1, 0]])
            if np.abs(found - ideal).max() < 0.012 * LINE_SIZE:
                break
            corners = _transform(found, np.linalg.inv(matrix))

        clue_edges = _transform(points[4:], matrix)
        out = []
        for a, (share_v, lines_v) in enumerate(vertical):
            for b, (share_h, lines_h) in enumerate(horizontal):
                if a and b:
                    continue
                grid = _crossings(lines_v, lines_h)
                cell_w = np.median(np.diff(grid[..., 0], axis=1))
                cell_h = np.median(np.diff(grid[..., 1], axis=0))
                if cell_w < 3 or cell_h < 3:
                    continue
                left = (grid[:, 0, 0].mean() - clue_edges[:2, 0].mean()) / cell_w + CLUE_PAD
                top = (grid[0, :, 1].mean() - clue_edges[2:, 1].mean()) / cell_h + CLUE_PAD
                score = share_v * share_h * (0.999 if a or b else 1.0)
                out.append(BoardCandidate(score, grid, matrix, float(np.clip(left, 0.8, 30)), float(np.clip(top, 0.8, 30))))
        return sorted(out, key=lambda c: -c.score)


def _extend(points: np.ndarray, left: int, top: int) -> np.ndarray:
    """Continue the lattice in a straight line over the clue areas."""
    k = min(4, points.shape[1] - 1)
    d = (points[:, k] - points[:, 0]) / k
    points = np.concatenate([points[:, :1] - (j * d)[:, None] for j in range(left, 0, -1)] + [points], 1)
    k = min(4, points.shape[0] - 1)
    d = (points[k] - points[0]) / k
    return np.concatenate([points[:1] - (j * d)[None] for j in range(top, 0, -1)] + [points], 0)


def straighten_board(gray: np.ndarray, board: BoardCandidate) -> Dict[str, Any]:
    """Flatten the board; the result has the keys that clue_reader.cut_board_strips() needs."""
    n_rows, n_cols = board.lattice.shape[0] - 1, board.lattice.shape[1] - 1
    left, top = int(np.ceil(board.clue_cols)) + 1, int(np.ceil(board.clue_rows)) + 1
    points = _transform(_extend(board.lattice, left, top), np.linalg.inv(board.homography))
    src_w = np.median(np.linalg.norm(np.diff(points, axis=1), axis=-1))
    src_h = np.median(np.linalg.norm(np.diff(points, axis=0), axis=-1))
    cell_w, cell_h = (float(np.clip(v, 12, 56)) for v in (src_w, src_h))
    width, height = int((n_cols + left) * cell_w) + 1, int((n_rows + top) * cell_h) + 1
    u, v = np.meshgrid(np.arange(width, dtype=np.float32) / cell_w, np.arange(height, dtype=np.float32) / cell_h)
    source = cv2.remap(points.astype(np.float32), u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    shrink = max(src_w / cell_w, src_h / cell_h)
    smooth = cv2.GaussianBlur(gray, (0, 0), 0.42 * shrink) if shrink > 1.25 else gray
    flat = cv2.remap(smooth, source[..., 0], source[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    return {
        "work_gray": 255 - flat if np.median(gray) < 127 else flat,
        "x_lines": [(left + i) * cell_w for i in range(n_cols + 1)],
        "y_lines": [(top + i) * cell_h for i in range(n_rows + 1)],
        "x_clue_left": (left - board.clue_cols) * cell_w,
        "y_clue_top": (top - board.clue_rows) * cell_h,
    }
