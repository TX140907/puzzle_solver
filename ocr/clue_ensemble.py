"""Several clue strip readers vote on whole-line readings, then the board constraints pick one reading per line."""

import math
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

from .clue_reader import Candidate, Clues, ClueStripReader, FusionResult, _sum_dp, _trace, beam_decode, ctc_log_prob

SPLIT_COST = 2.5  # log-prob cost of reading "11" as the two close clues "1 1"
MAX_TRUSTED_COST = 3.0
SOLVER_SECONDS = 2.0
_MISSING = -20.0

Solver = Callable[[Clues, Clues, float], Optional[bool]]
Scores = Dict[Tuple[int, ...], float]


def _digits(value: int) -> Optional[List[int]]:
    """12 -> [1, 2]; None when the number cannot be two or more separate clues."""
    digits = [int(c) for c in str(value)]
    return digits if len(digits) > 1 and all(digits) else None


def _all_digits(clues: Sequence[int]) -> List[int]:
    return [d for v in clues for d in (_digits(v) or [v])]


def _line_scores(readers_lp: np.ndarray, line_len: int) -> Scores:
    """Candidate readings of one line -> log of the mean probability over the readers [M, T, classes]."""
    seqs = {seq for lp in readers_lp for seq, _ in beam_decode(lp, 8, 5)}
    scores: Scores = {}

    def add(seq: Tuple[int, ...], score: float) -> None:
        scores[seq] = max(scores.get(seq, -math.inf), score)

    for seq in seqs:
        score = float(np.logaddexp.reduce([ctc_log_prob(lp, seq) for lp in readers_lp])) - math.log(len(readers_lp))
        # A number longer than the line can only be close clues that were read as one
        fixed = tuple(d for v in seq for d in ((_digits(v) or [v]) if v > line_len else [v]))
        add(fixed, score)
        for k, v in enumerate(fixed):
            parts = _digits(v)
            if parts:
                add(fixed[:k] + tuple(parts) + fixed[k + 1 :], score - SPLIT_COST)
    return scores


def _fitting(scores: Scores, line_len: int) -> List[Candidate]:
    fit = {s: p for s, p in scores.items() if all(1 <= v <= line_len for v in s) and sum(s) + len(s) - 1 <= line_len}
    return sorted((fit or {(): _MISSING}).items(), key=lambda kv: -kv[1])[:8]


def _doubts(lines: List[Scores], final: Clues) -> Tuple[List[int], int, float]:
    """Lines not read as the readers prefer: (indices, how many differ by more than close digits, total cost)."""
    changed, unsupported, cost = [], 0, 0.0
    for i, (scores, clues) in enumerate(zip(lines, final)):
        best = max(scores, key=lambda s: scores[s])
        if list(best) == clues:
            continue
        changed.append(i)
        cost += max(0.0, scores[best] - scores.get(tuple(clues), _MISSING))
        unsupported += _all_digits(best) != _all_digits(clues)
    return changed, unsupported, cost


def fuse_ensemble(row_lp: np.ndarray, col_lp: np.ndarray, can_solve: Solver) -> FusionResult:
    """Most likely clues with equal row and column sums that the solver accepts.

    `confident` means solvable without bending what the readers saw. A solver time-out does not speak against a
    reading, but such a board is never called confident.
    """
    n_rows, n_cols = len(row_lp), len(col_lp)
    row_scores = [_line_scores(lp, n_cols) for lp in row_lp]
    col_scores = [_line_scores(lp, n_rows) for lp in col_lp]
    rows, cols = [_fitting(s, n_cols) for s in row_scores], [_fitting(s, n_rows) for s in col_scores]
    row_best, row_back = _sum_dp(rows, n_rows * n_cols)
    col_best, col_back = _sum_dp(cols, n_rows * n_cols)
    joint = row_best + col_best
    chosen: Optional[Tuple[Clues, Clues]] = None
    solvable = False
    for total in np.argsort(-joint)[:6]:
        if not np.isfinite(joint[total]):
            break
        guess = (_trace(rows, row_back, int(total)), _trace(cols, col_back, int(total)))
        verdict = can_solve(guess[0], guess[1], SOLVER_SECONDS) if total > 0 else False
        if verdict is None or verdict:
            chosen, solvable = guess, bool(verdict)
            break
        chosen = chosen or guess
    if chosen is None:
        chosen = ([list(o[0][0]) for o in rows], [list(o[0][0]) for o in cols])
    doubt_rows, bad_rows, cost_rows = _doubts(row_scores, chosen[0])
    doubt_cols, bad_cols, cost_cols = _doubts(col_scores, chosen[1])
    confident = solvable and cost_rows + cost_cols <= MAX_TRUSTED_COST and bad_rows + bad_cols == 0
    return FusionResult(chosen[0], chosen[1], solvable, confident, [] if confident else doubt_rows, [] if confident else doubt_cols)


class ClueEnsemble:
    """Reads the strips of a board with every reader."""

    def __init__(self, readers: Sequence[ClueStripReader]) -> None:
        self._readers = list(readers)

    def log_probs(self, reg: Dict[str, Any]) -> Tuple[np.ndarray, np.ndarray]:
        """[R, readers, T, classes] and [C, readers, T, classes] log-probabilities."""
        parts = [reader.log_probs(reg) for reader in self._readers]
        return np.stack([p[0] for p in parts], 1), np.stack([p[1] for p in parts], 1)
