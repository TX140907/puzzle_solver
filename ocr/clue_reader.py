"""Whole-strip Nonogram clue reader: raw grayscale clue strips -> CNN + CTC (ONNX) -> constraint fusion.

Shared verbatim by the Colab training notebook (evaluation) and the web runtime.
Only needs numpy, OpenCV and onnxruntime.
"""

import math
from typing import Any, Callable, Dict, List, NamedTuple, Optional, Sequence, Tuple

import cv2
import numpy as np

STRIP_H, STRIP_L = 32, 320  # strip thickness (across the line) and length (along the clues)
MAX_CLUE = 56  # class 0 = CTC blank, class n = clue value n
OLD_READ_BONUS = 3.0  # log-prob bonus for the reading of the existing OCR
OLD_READ_FLOOR = -14.0
MAX_TRUSTED_COST = 3.0  # total log-prob the constraints may cost before the board needs a manual check
_NEG = -1e9

Clues = List[List[int]]
Candidate = Tuple[Tuple[int, ...], float]


class FusionResult(NamedTuple):
    rows: Clues
    cols: Clues
    solvable: bool  # the solver accepts the clues
    confident: bool  # solvable without bending the evidence: safe to solve without asking the user
    doubtful_rows: List[int]  # lines to highlight for manual review when not confident
    doubtful_cols: List[int]


def cut_strip(gray: np.ndarray, x0: float, y0: float, x1: float, y1: float, is_col: bool) -> np.ndarray:
    """Crop one clue strip, aligned to the grid side: 32x320 (rows) or 320x32 (columns), uint8."""
    h, w = gray.shape
    xa, ya, xb, yb = (int(round(v)) for v in (x0, y0, x1, y1))
    crop = gray[max(0, ya) : max(0, min(h, yb)), max(0, xa) : max(0, min(w, xb))]
    shape = (STRIP_L, STRIP_H) if is_col else (STRIP_H, STRIP_L)
    if crop.shape[0] < 4 or crop.shape[1] < 4:
        return np.full(shape, 128, np.uint8)
    thick, length = (crop.shape[1], crop.shape[0]) if is_col else crop.shape
    scale = STRIP_H / thick
    n = min(STRIP_L, max(8, int(round(length * scale))))
    interp = cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR
    out = np.full(shape, int(np.median(crop)), np.uint8)
    if is_col:
        out[STRIP_L - n :] = cv2.resize(crop, (STRIP_H, n), interpolation=interp)
    else:
        out[:, STRIP_L - n :] = cv2.resize(crop, (n, STRIP_H), interpolation=interp)
    return out


def cut_board_strips(reg: Dict[str, Any]) -> Tuple[np.ndarray, np.ndarray]:
    """All row strips [R,32,320] and column strips [C,320,32] of a region from detect_nonogram_regions()."""
    gray, ys, xs = reg["work_gray"], reg["y_lines"], reg["x_lines"]
    left, top = reg["x_clue_left"], reg["y_clue_top"]
    ch = (ys[-1] - ys[0]) / (len(ys) - 1)
    cw = (xs[-1] - xs[0]) / (len(xs) - 1)
    rows = [
        cut_strip(gray, left, ys[i] - 0.08 * ch, xs[0] + 0.05 * cw, ys[i + 1] + 0.08 * ch, False)
        for i in range(len(ys) - 1)
    ]
    cols = [
        cut_strip(gray, xs[i] - 0.08 * cw, top, xs[i + 1] + 0.08 * cw, ys[0] + 0.05 * ch, True)
        for i in range(len(xs) - 1)
    ]
    return np.stack(rows), np.stack(cols)


def normalize_strips(strips: np.ndarray) -> np.ndarray:
    """uint8 [N,H,W] -> float32 [N,1,H,W], zero mean / unit deviation per strip."""
    x = strips.astype(np.float32)[:, None] / 255.0
    return (x - x.mean((2, 3), keepdims=True)) / (x.std((2, 3), keepdims=True) + 0.04)


def log_softmax(logits: np.ndarray) -> np.ndarray:
    z = logits - logits.max(-1, keepdims=True)
    return z - np.log(np.exp(z).sum(-1, keepdims=True))


def greedy_decode(lp: np.ndarray) -> List[int]:
    out: List[int] = []
    last = 0
    for k in lp.argmax(-1):
        if k and k != last:
            out.append(int(k))
        last = k
    return out


def _logadd(a: float, b: float) -> float:
    hi, lo = (a, b) if a > b else (b, a)
    return hi if lo < -1e8 else hi + math.log1p(math.exp(lo - hi))


def beam_decode(lp: np.ndarray, width: int = 10, keep: int = 6) -> List[Candidate]:
    """CTC prefix beam search over [T, classes] log-probabilities."""
    beams: Dict[Tuple[int, ...], Tuple[float, float]] = {(): (0.0, _NEG)}
    for frame in lp:
        if frame[0] > -1e-4 and list(beams) == [()]:
            continue
        classes = [int(c) for c in np.argsort(-frame)[:6] if frame[c] > -9.0]
        nxt: Dict[Tuple[int, ...], Tuple[float, float]] = {}

        def add(seq: Tuple[int, ...], blank: float, token: float) -> None:
            old = nxt.get(seq, (_NEG, _NEG))
            nxt[seq] = (_logadd(old[0], blank), _logadd(old[1], token))

        for seq, (pb, pt) in beams.items():
            for c in classes:
                q = float(frame[c])
                if c == 0:
                    add(seq, _logadd(pb, pt) + q, _NEG)
                elif seq and seq[-1] == c:
                    add(seq, _NEG, pt + q)
                    add(seq + (c,), _NEG, pb + q)
                else:
                    add(seq + (c,), _NEG, _logadd(pb, pt) + q)
        beams = dict(sorted(nxt.items(), key=lambda kv: -_logadd(*kv[1]))[:width])
    return [(seq, _logadd(*p)) for seq, p in list(beams.items())[:keep]]


def ctc_log_prob(lp: np.ndarray, seq: Sequence[int]) -> float:
    """log P(seq | strip) by the CTC forward algorithm."""
    if not seq:
        return float(lp[:, 0].sum())
    if any(not 1 <= v < lp.shape[1] for v in seq):
        return _NEG
    ext = np.zeros(2 * len(seq) + 1, dtype=int)
    ext[1::2] = seq
    can_skip = np.zeros(len(ext), dtype=bool)
    can_skip[2:] = (ext[2:] != 0) & (ext[2:] != ext[:-2])
    a = np.full(len(ext), -np.inf)
    a[:2] = lp[0, ext[:2]]
    for frame in lp[1:]:
        b = np.logaddexp(a, np.r_[-np.inf, a[:-1]])
        b = np.where(can_skip, np.logaddexp(b, np.r_[-np.inf, -np.inf, a[:-2]]), b)
        a = b + frame[ext]
    return max(_NEG, float(np.logaddexp(a[-1], a[-2])))


def _line_candidates(lps: np.ndarray, line_len: int, old: Optional[Clues]) -> List[List[Candidate]]:
    """Per line: candidate readings that fit the line, best first (always at least one)."""
    result = []
    for i, lp in enumerate(lps):
        cand = dict(beam_decode(lp))
        if old is not None:
            seq = tuple(int(v) for v in old[i])
            cand[seq] = max(cand.get(seq, _NEG), ctc_log_prob(lp, seq), OLD_READ_FLOOR) + OLD_READ_BONUS
        fit = {s: v for s, v in cand.items() if all(1 <= x <= line_len for x in s) and sum(s) + len(s) - 1 <= line_len}
        if not fit:
            fit = {(): -20.0}
        result.append(sorted(fit.items(), key=lambda kv: -kv[1])[:7])
    return result


def _sum_dp(cands: List[List[Candidate]], max_sum: int) -> Tuple[np.ndarray, List[np.ndarray]]:
    """Best total log-prob for every possible clue sum, with back-pointers."""
    best = np.full(max_sum + 1, -np.inf)
    best[0] = 0.0
    back = []
    for options in cands:
        cur = np.full(max_sum + 1, -np.inf)
        ptr = np.zeros(max_sum + 1, dtype=int)
        for j, (seq, score) in enumerate(options):
            w = sum(seq)
            shifted = np.full(max_sum + 1, -np.inf)
            shifted[w:] = best[: max_sum + 1 - w] + score
            better = shifted > cur
            cur[better], ptr[better] = shifted[better], j
        best = cur
        back.append(ptr)
    return best, back


def _trace(cands: List[List[Candidate]], back: List[np.ndarray], total: int) -> Clues:
    out = []
    for options, ptr in zip(reversed(cands), reversed(back)):
        seq = options[ptr[total]][0]
        out.append(list(seq))
        total -= sum(seq)
    return out[::-1]


def _doubtful_lines(lps: np.ndarray, final: Clues, old: Optional[Clues]) -> Tuple[List[int], int, float]:
    """Lines whose final reading is not what the strip says: (indices, how many the old OCR disagrees with too, cost)."""
    changed, unsupported, cost = [], 0, 0.0
    for i, (lp, clues) in enumerate(zip(lps, final)):
        direct = greedy_decode(lp)
        if direct == clues:
            continue
        changed.append(i)
        cost += max(0.0, ctc_log_prob(lp, direct) - ctc_log_prob(lp, clues))
        if old is None or list(old[i]) != clues:
            unsupported += 1
    return changed, unsupported, cost


def fuse_clues(
    row_lp: np.ndarray,
    col_lp: np.ndarray,
    old_rows: Optional[Clues],
    old_cols: Optional[Clues],
    can_solve: Callable[[Clues, Clues], Optional[bool]],
) -> FusionResult:
    """Combine strip log-probs with the existing OCR reading.

    An existing reading that is already solvable is returned untouched. Otherwise pick the most likely
    readings with sum(rows) == sum(cols), preferring one of the 6 best sums that the solver accepts.
    A wrongly detected grid can still yield some solvable board, so `confident` additionally requires that
    the constraints hardly had to change what the network read.
    """
    has_old = old_rows is not None and old_cols is not None
    if has_old and 0 < sum(map(sum, old_rows)) == sum(map(sum, old_cols)) and can_solve(old_rows, old_cols):
        return FusionResult(old_rows, old_cols, True, True, [], [])
    n_rows, n_cols = len(row_lp), len(col_lp)
    rc = _line_candidates(row_lp, n_cols, old_rows)
    cc = _line_candidates(col_lp, n_rows, old_cols)
    r_best, r_back = _sum_dp(rc, n_rows * n_cols)
    c_best, c_back = _sum_dp(cc, n_rows * n_cols)
    joint = r_best + c_best
    chosen: Optional[Tuple[Clues, Clues]] = None
    solvable = False
    for total in np.argsort(-joint)[:6]:
        if not np.isfinite(joint[total]):
            break
        guess = (_trace(rc, r_back, int(total)), _trace(cc, c_back, int(total)))
        if total > 0 and can_solve(*guess):
            chosen, solvable = guess, True
            break
        chosen = chosen or guess
    if chosen is None:
        chosen = ([list(o[0][0]) for o in rc], [list(o[0][0]) for o in cc])
    d_rows, bad_r, cost_r = _doubtful_lines(row_lp, chosen[0], old_rows)
    d_cols, bad_c, cost_c = _doubtful_lines(col_lp, chosen[1], old_cols)
    confident = solvable and cost_r + cost_c <= MAX_TRUSTED_COST and bad_r + bad_c <= (1 if has_old else 0)
    return FusionResult(chosen[0], chosen[1], solvable, confident, [] if confident else d_rows, [] if confident else d_cols)


class ClueStripReader:
    """onnxruntime wrapper around the row model and the column model."""

    def __init__(self, row_model: str, col_model: str, threads: int = 1) -> None:
        import onnxruntime as ort

        opts = ort.SessionOptions()
        opts.intra_op_num_threads = threads
        opts.inter_op_num_threads = 1
        opts.enable_cpu_mem_arena = False
        self._sessions = [ort.InferenceSession(p, opts, providers=["CPUExecutionProvider"]) for p in (row_model, col_model)]

    def log_probs(self, reg: Dict[str, Any]) -> Tuple[np.ndarray, np.ndarray]:
        """[R,T,57] and [C,T,57] log-probabilities for a detected board."""
        out = [
            log_softmax(sess.run(["logits"], {"strips": normalize_strips(strips)})[0])
            for sess, strips in zip(self._sessions, cut_board_strips(reg))
        ]
        return out[0], out[1]
