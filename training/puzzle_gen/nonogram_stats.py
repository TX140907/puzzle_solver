"""Line-logic statistics of a Nonogram, the same counting as nono_grade.cpp:
in a pass every line is read on the same grid, then everything found is written down."""


def clue(bits):
    return [len(run) for run in bits.split("0") if run]


def read_line(blocks, cells):
    """cells: string of '1', '0', '?'. Returns the line with every cell that is the same in all arrangements."""
    n, k = len(cells), len(blocks)
    fits = [[False] * (n + 2) for _ in range(k + 1)]        # fits[j][i]: blocks j.. can be placed in cells i..
    for i in range(n, -1, -1):
        fits[k][i] = "1" not in cells[i:]
    for j in range(k - 1, -1, -1):
        b = blocks[j]
        for i in range(n - b, -1, -1):
            put = "0" not in cells[i:i + b] and (i + b == n or cells[i + b] != "1") and fits[j + 1][min(n, i + b + 1)]
            fits[j][i] = put or (cells[i] != "1" and fits[j][i + 1])
    can = [set() for _ in range(n)]
    seen, todo = set(), [(0, 0)]
    while todo:
        j, i = todo.pop()
        if (j, i) in seen or i >= n:
            continue
        seen.add((j, i))
        if cells[i] != "1" and fits[j][i + 1 if j < k else min(n, i + 1)]:
            can[i].add("0")
            todo.append((j, i + 1))
        if j < k:
            b = blocks[j]
            if i + b <= n and "0" not in cells[i:i + b] and (i + b == n or cells[i + b] != "1") and fits[j + 1][min(n, i + b + 1)]:
                for t in range(i, i + b):
                    can[t].add("1")
                if i + b < n:
                    can[i + b].add("0")
                todo.append((j + 1, i + b + 1))
    return "".join(next(iter(c)) if len(c) == 1 else "?" for c in can)


def line_passes(rows):
    """(passes until line logic stops, cells still open, lines fixed by their clue alone, lines)"""
    cols = ["".join(c) for c in zip(*rows)]
    h, w = len(rows), len(cols)
    rc, cc = [clue(r) for r in rows], [clue(c) for c in cols]
    tight = sum(not b or sum(b) + len(b) - 1 == n for b, n in [(b, w) for b in rc] + [(b, h) for b in cc])
    grid = [["?"] * w for _ in range(h)]
    passes = 0
    while True:
        new = {}
        for r in range(h):
            line = "".join(grid[r])
            if "?" in line:
                new.update({(r, c): v for c, v in enumerate(read_line(rc[r], line)) if v != "?" and line[c] == "?"})
        for c in range(w):
            line = "".join(grid[r][c] for r in range(h))
            if "?" in line:
                new.update({(r, c): v for r, v in enumerate(read_line(cc[c], line)) if v != "?" and line[r] == "?"})
        if not new:
            break
        passes += 1
        for (r, c), v in new.items():
            assert v == rows[r][c]
            grid[r][c] = v
    return passes, sum(row.count("?") for row in grid), tight, h + w


if __name__ == "__main__":
    import json, sys
    from statistics import median
    d = json.load(open(sys.argv[1], encoding="utf8"))["levels"]
    for l, ps in d.items():
        q = [line_passes(p["p"]) for p in ps]
        print(l, "passes", min(a[0] for a in q), median(a[0] for a in q), max(a[0] for a in q), "left", min(a[1] for a in q), max(a[1] for a in q), "untouched", sum(a[0] == 0 for a in q), "tight %.3f" % (sum(a[2] for a in q) / sum(a[3] for a in q)), "median tight", median(a[2]/a[3] for a in q))
