"""Find short worked examples in the Sudoku pack for the level pages (used by build_level_pages.py).

Master:  the puzzle after all singles. The notes are what the visible board allows.
Extreme: the puzzle after all singles, locked candidates and pairs. Every forced step is a cell
         with one note left, so the notes printed in the figure are enough to check it.
Each example is found by search and then checked again against the rules and the solution.
"""
from itertools import combinations

UNITS = ([[r * 9 + c for c in range(9)] for r in range(9)]
         + [[r * 9 + c for r in range(9)] for c in range(9)]
         + [[(b // 3 * 3 + i // 3) * 9 + b % 3 * 3 + i % 3 for i in range(9)] for b in range(9)])
UNIT_NAME = [f"row {i + 1}" for i in range(9)] + [f"column {i + 1}" for i in range(9)] + [f"box {i + 1}" for i in range(9)]
PEERS = [set().union(*(u for u in UNITS if x in u)) - {x} for x in range(81)]


def name(x):
    return f"r{x // 9 + 1}c{x % 9 + 1}"


def notes(board):
    return [set() if board[x] else set(range(1, 10)) - {board[p] for p in PEERS[x]} for x in range(81)]


def fill_singles(givens):
    """The board after all naked and hidden singles."""
    board = [int(ch) for ch in givens]
    while True:
        cand, move = notes(board), None
        for x in range(81):
            if len(cand[x]) == 1:
                move = (x, next(iter(cand[x])))
        for unit in UNITS:
            for d in range(1, 10):
                spots = [x for x in unit if d in cand[x]]
                if len(spots) == 1:
                    move = (spots[0], d)
        if not move:
            return board, cand
        board[move[0]] = move[1]


def easy_eliminations(cand):
    """(cell, digit) pairs that locked candidates or a pair remove right now."""
    out = set()
    for u, unit in enumerate(UNITS):
        for d in range(1, 10):
            spots = {x for x in unit if d in cand[x]}
            for v, other in enumerate(UNITS):
                if spots and v != u and spots <= set(other):
                    out |= {(x, d) for x in other if x not in spots and d in cand[x]}
        cells = [x for x in unit if cand[x]]
        for a, b in combinations(cells, 2):
            if len(cand[a] | cand[b]) == 2:
                out |= {(x, d) for x in cells if x not in (a, b) for d in cand[x] & (cand[a] | cand[b])}
        for d, e in combinations(range(1, 10), 2):
            spots = {x for x in cells if cand[x] & {d, e}}
            if len(spots) == 2 and all(any(q in cand[x] for x in spots) for q in (d, e)):
                out |= {(x, q) for x in spots for q in cand[x] - {d, e}}
    return out


def has_easy_elimination(cand):
    return bool(easy_eliminations(cand))


def reduce_board(p):
    """Singles, locked candidates and pairs until they stop. Returns (board, notes)."""
    board = [int(ch) for ch in p["g"]]
    cand = notes(board)
    while True:
        move = None
        for x in range(81):
            if len(cand[x]) == 1:
                move = (x, next(iter(cand[x])))
        for unit in UNITS:
            for d in range(1, 10):
                spots = [x for x in unit if d in cand[x]]
                if len(spots) == 1:
                    move = (spots[0], d)
        if move:
            x, d = move
            assert int(p["s"][x]) == d
            board[x], cand[x] = d, set()
            for y in PEERS[x]:
                cand[y].discard(d)
            continue
        gone = easy_eliminations(cand)
        if not gone:
            return board, cand
        for x, d in gone:
            assert int(p["s"][x]) != d
            cand[x].discard(d)


def contradiction(cand, start, digit, limit=7):
    """Assume start = digit and fill cells that have one note left until some cell has none.
    Returns ([(cell, digit), ...], empty cell) with only the steps that are needed, or None."""
    placed, needs, order = {start: digit}, {start: frozenset([start])}, [start]
    while True:
        moves, ends = [], []
        for x in {y for p in order for y in PEERS[p] if cand[y] and y not in placed}:
            need, left = {x}, []
            for d in cand[x]:
                hits = [needs[p] for p in order if placed[p] == d and p in PEERS[x]]
                if hits:
                    need |= min(hits, key=len)
                else:
                    left.append(d)
            if not left:
                ends.append((len(need), x, need))
            elif len(left) == 1:
                moves.append((len(need), x, left[0], need))
        if ends:
            size, x, need = min(ends, key=lambda e: e[:2])
            return [(y, placed[y]) for y in order if y in need], x
        moves = [m for m in moves if m[0] <= limit]
        if not moves:
            return None
        size, x, d, need = min(moves, key=lambda m: m[:2])
        placed[x], needs[x] = d, frozenset(need)
        order.append(x)


def extreme_example(puzzles):
    """Shortest contradiction with 4 to 6 forced digits, all of them cells with one note left."""
    best = None
    for n, p in enumerate(puzzles, 1):
        if p.get("k") != "Contradiction Chain":
            continue
        board, cand = reduce_board(p)
        for x in range(81):
            for d in sorted(cand[x]):
                res = contradiction(cand, x, d)
                if not res or not 5 <= len(res[0]) <= 7:   # the assumption and the forced digits
                    continue
                steps, end = res
                shown = [c for c, _ in steps] + [end]
                score = (len(cand[x]) > 2, len(steps), sum(len(cand[c]) for c in shown), n, x, d)
                if best is None or score < best[0]:
                    best = (score, dict(n=n, board=board, givens=p["g"], cand=cand, start=x, digit=d, steps=steps, end=end, solution=p["s"]))
    if best:
        check_contradiction(best[1])
    return best and best[1]


def check_contradiction(ex):
    """Replay on the printed notes: every step must be the only note left in its cell."""
    cand = [set(c) for c in ex["cand"]]
    assert int(ex["solution"][ex["start"]]) != ex["digit"] and ex["digit"] in cand[ex["start"]]
    for i, (x, d) in enumerate(ex["steps"]):
        assert cand[x] == {d} if i else d in cand[x], (ex["n"], name(x), d)
        cand[x] = {d}
        for y in PEERS[x]:
            cand[y].discard(d)
    assert ex["cand"][ex["end"]] and not cand[ex["end"]]


def master_example(puzzles):
    """An XY-Chain of four two-digit cells that removes a digit."""
    best = None
    for n, p in enumerate(puzzles, 1):
        board, cand = fill_singles(p["g"])
        two = [x for x in range(81) if len(cand[x]) == 2]

        def grow(path, out):
            nonlocal best
            if len(path) == 4:
                z = out
                if z != first:
                    return
                hits = [x for x in range(81) if z in cand[x] and x not in path and path[0] in PEERS[x] and path[-1] in PEERS[x]]
                if hits:
                    assert all(int(p["s"][x]) != z for x in hits)
                    solves = any(len(cand[x]) == 2 for x in hits)
                    score = (has_easy_elimination(cand), p.get("k") != "XY-Chain", not solves, len(hits), n)
                    if best is None or score < best[0]:
                        best = (score, dict(n=n, board=board, givens=p["g"], cand=cand, path=list(path), digit=z, hits=hits))
                return
            for y in two:
                if y not in path and y in PEERS[path[-1]] and out in cand[y]:
                    grow(path + [y], next(iter(cand[y] - {out})))

        for a in two:
            for first in cand[a]:
                grow([a], next(iter(cand[a] - {first})))
    return best and best[1]


if __name__ == "__main__":
    import json, sys, time
    d = json.load(open(sys.argv[1], encoding="utf8"))["levels"]
    t = time.time()
    e = extreme_example(d["extreme"])
    if e:
        print("extreme", e["n"], name(e["start"]), e["cand"][e["start"]], e["digit"], [(name(x), e["cand"][x], v) for x, v in e["steps"]], name(e["end"]), e["cand"][e["end"]])
    m = master_example(d["master"])
    if m:
        print("master", m["n"], d["master"][m["n"]-1]["k"], [(name(x), m["cand"][x]) for x in m["path"]], m["digit"], [(name(x), m["cand"][x]) for x in m["hits"]], has_easy_elimination(m["cand"]))
    print(sum(not has_easy_elimination(fill_singles(p["g"])[1]) for p in d["extreme"]), sum(not has_easy_elimination(fill_singles(p["g"])[1]) for p in d["master"]), time.time() - t)
