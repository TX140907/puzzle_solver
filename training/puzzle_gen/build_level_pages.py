#!/usr/bin/env python3
"""Write the level pages and the three play hubs from the puzzle packs.

Usage (from the repository root, no third-party packages needed):

  python training/puzzle_gen/build_level_pages.py
      reads web/play-packs/{classic,killer,nonogram}.json, writes web/*.html

  python training/puzzle_gen/build_level_pages.py --data-dir DIR
      reads DIR/{classic,killer,nono}/{classic,killer,nonogram}.json plus meta.json

  --classic/--killer/--nonogram FILE   use this pack instead
  --meta-classic/--meta-killer/--meta-nonogram FILE   use this meta.json instead
  --out DIR   --date YYYY-MM-DD   --version V   --check (build, write nothing)

Every number, grid size and technique name on the pages is computed from the
packs, except the longest chain and the lookahead counts, which come from
meta.json. A pack and a meta.json that differ stop the build. Without --data-dir
the copies meta_{classic,killer,nonogram}.json beside this script are used;
--data-dir refreshes them. worked_examples.py finds the examples on the Master
and Extreme pages, nonogram_stats.py counts passes. The build also stops when a pack no longer fits a sentence (for example a "no givens"
level with givens), so the wording has to be changed first.
"""
import argparse
import json
import re
import sys
from collections import Counter
from html import escape
from pathlib import Path
from statistics import median

from nonogram_stats import line_passes
from worked_examples import extreme_example, master_example, name as cell_name

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SITE = "https://puzzlesolver.xyz"
PACK_FILE = {"classic": "classic", "killer": "killer", "nonogram": "nonogram"}
DATA_SUBDIR = {"classic": "classic", "killer": "killer", "nonogram": "nono"}
OLD_SIZES = ("5x5", "10x10", "15x15", "20x20")

GAMES = {
    "classic": {
        "levels": ["easy", "medium", "hard", "expert", "master", "extreme"],
        "name": "Sudoku", "noun": "Sudoku", "suffix": "sudoku",
        "hub": "/play-sudoku", "hub_name": "Play Sudoku", "solver": "/sudoku-solver",
    },
    "killer": {
        "levels": ["easy", "medium", "hard", "expert"],
        "name": "Killer Sudoku", "noun": "Killer Sudoku", "suffix": "killer-sudoku",
        "hub": "/play-killer-sudoku", "hub_name": "Play Killer Sudoku", "solver": "/killer-sudoku-solver",
    },
    "nonogram": {
        "levels": ["easy", "medium", "hard", "expert", "insane"],
        "name": "Nonograms", "noun": "Nonogram", "suffix": "nonograms",
        "hub": "/play-nonograms", "hub_name": "Play Nonograms", "solver": "/nonogram-solver",
    },
}

SINGLES = {"Naked Single", "Hidden Single", "Singles", "Full House"}

# First matching pattern wins. Shown only for techniques that occur in the pack.
TECH_NOTES = [
    (r"^Locked Candidates|^Pointing|^Claiming", "a digit held to one line inside a box, or to one box inside a line"),
    (r"^Naked Pair", "two cells of a unit that share the same two candidates"),
    (r"^Hidden Pair", "two digits that fit only the same two cells of a unit"),
    (r"^Naked Triple", "three cells of a unit that hold only three candidates between them"),
    (r"^Hidden Triple", "three digits that fit only the same three cells of a unit"),
    (r"^X-Wing", "a digit held to the same two columns in two rows, or the reverse"),
    (r"^Skyscraper", "two lines with two places each for a digit, joined at one end"),
    (r"^XY-Wing", "a two-candidate cell that sees two others, which share a third digit"),
    (r"^XYZ-Wing", "an XY-Wing whose middle cell also holds the shared digit"),
    (r"^Swordfish", "the X-Wing idea spread over three rows and three columns"),
    (r"^W-Wing", "two cells with the same pair, tied together by a strong link"),
    (r"^X-Chain", "a chain of links that stays on one digit"),
    (r"^(Simple )?Colou?ring", "one digit followed through its two-place units in two colours"),
    (r"^XY-Chain", "a run of two-candidate cells, each sharing a digit with the next"),
    (r"^Long (Chain|AIC)", "strong and weak links in turn, longer than anything in Master"),
    (r"^(Chain|AIC|Alternating)", "strong and weak links in turn, across different digits"),
    (r"^(Contradiction|Forcing)", "assume one candidate, follow singles, reach an impossible board"),
    (r"^Cage Splitting", "part of a cage has a known sum, so the rest gets its own sum too"),
    (r"^Cage Comb", "the few digit sets that can add up to a cage&rsquo;s sum"),
    (r"^Rule of 45 .*(row|col|line|band)", "45 per line, set against the cages across neighbouring lines"),
    (r"^Rule of 45 .*cells", "that many cells left over in one house, with a known sum"),
    (r"^Rule of 45", "45 per house, set against the cages that cover it"),
    (r"Virtual Cage Mandatory", "a digit that every option for a set of leftover cells contains"),
    (r"Mandatory Digit", "a digit that every remaining set of a cage contains"),
    (r"(?i)virtual|innie|outie", "leftover cells of a house treated as a cage of their own"),
    (r"^Killer (Pair|Triple|Subset)", "cage sums that tie up the same digits as other cells in the unit"),
    (r"^Lookahead", "assume one cell, follow the lines, reach a line that cannot be finished"),
    (r"(?i)overlap", "push each block to both ends of its room and fill what it covers either way"),
    (r"(?i)^full line", "compare every arrangement of a line that still fits its clue"),
    (r"^Edge", "a block pinned by a filled cell near the border"),
    (r"^Line", "one row or column at a time, compared with its clue"),
]


class BuildError(Exception):
    pass


def need(cond, message):
    if not cond:
        raise BuildError(message)


def rng(lo, hi):
    return str(lo) if lo == hi else f"{lo} {'or' if hi == lo + 1 else 'to'} {hi}"


NUMBER = "no one two three four five six seven eight nine ten eleven twelve".split()


def word(n):
    return NUMBER[n] if n < len(NUMBER) else str(n)


def typical(values):
    m = median(values)
    return str(int(m)) if m == int(m) else rng(int(m), int(m) + 1)


def size_text(size):
    return size.replace("x", "&times;")


def join_words(items, last="and"):
    items = list(items)
    if len(items) < 2:
        return "".join(items)
    return ", ".join(items[:-1]) + f" {last} " + items[-1]


# ---------------------------------------------------------------- pack statistics

class Level:
    def __init__(self, mode, level, puzzles, meta):
        self.mode, self.key, self.puzzles, self.meta = mode, level, puzzles, meta
        self.name = level.capitalize()
        self.count = len(puzzles)
        need(self.count > 0, f"{mode}/{level}: no puzzles")
        self.path = f"/{level}-{GAMES[mode]['suffix']}"
        self.link = f'<a href="{self.path}">{self.name}</a>'
        self.tech = Counter(p["k"] for p in puzzles if p.get("k"))
        need(sum(self.tech.values()) in (0, self.count), f"{mode}/{level}: some puzzles have no k")
        self.sizes = []
        self.gmin = self.gmax = self.cmin = self.cmax = 0
        if mode == "nonogram":
            c = Counter(f"{len(p['p'][0])}x{len(p['p'])}" for p in puzzles)
            self.size_counts = sorted(c.items(), key=lambda kv: tuple(map(int, kv[0].split("x"))))
            self.sizes = [s for s, _ in self.size_counts]
            self.smin, self.smax = size_text(self.sizes[0]), size_text(self.sizes[-1])
            stats = [line_passes(p["p"]) for p in puzzles]
            self.passes = [q[0] for q in stats]
            self.cells_left = [q[1] for q in stats]
            self.untouched = sum(q[0] == 0 for q in stats)
            self.tight = sum(q[2] for q in stats) / sum(q[3] for q in stats)
            self.size_range = self.smin if len(self.sizes) == 1 else f"{self.smin} to {self.smax}"
        else:
            g = [givens_of(p) for p in puzzles]
            self.gmin, self.gmax = min(g), max(g)
            self.givens = rng(self.gmin, self.gmax)
        if mode == "killer":
            n = [len(p["c"]) for p in puzzles]
            self.cmin, self.cmax = min(n), max(n)
            self.cages = rng(self.cmin, self.cmax)
            one = sum(any(len(c) == 2 for c in p["c"]) for p in puzzles)
            self.one_cell = "" if not one else (
                ("Every puzzle in the collection has" if one == self.count else f"In {one} of the {self.count} collection puzzles there is")
                + " at least one cage with a single cell: its sum is its digit.")

    def top(self, n=1):
        """Names of the most frequent hardest techniques, singles left out."""
        return [t for t, _ in self.tech.most_common() if t not in SINGLES][:n]

    def intro(self):
        if self.mode == "nonogram":
            return f"All grids are {self.smin}." if len(self.sizes) == 1 else f"Grids from {self.size_range}."
        return f"Each grid has {self.facts()}."

    def facts(self):
        if self.mode == "classic":
            return f"{self.givens} givens"
        if self.mode == "killer":
            return f"{self.cages} cages and " + ("no givens" if self.gmax == 0 else f"{self.givens} givens")
        return self.size_range


def givens_of(p):
    return sum(ch != "0" for ch in p["g"])


def cross_check(levels, meta, where):
    for key, lv in levels.items():
        m = meta.get(key)
        need(m, f"{where}: level {key} is missing in meta.json")
        need(m.get("count") == lv.count, f"{where}/{key}: count {m.get('count')} in meta, {lv.count} in pack")
        if lv.mode == "classic" and m.get("givens"):
            need(list(m["givens"]) == [lv.gmin, lv.gmax], f"{where}/{key}: givens differ from meta")
        if lv.mode == "killer" and m.get("cages"):
            need(list(m["cages"]) == [lv.cmin, lv.cmax], f"{where}/{key}: cages differ from meta")
        if lv.mode == "nonogram" and m.get("sizes"):
            need(set(m["sizes"]) == set(lv.sizes), f"{where}/{key}: sizes differ from meta")
        if m.get("techniques") and lv.tech:
            need(dict(m["techniques"]) == dict(lv.tech), f"{where}/{key}: techniques differ from meta")


# ---------------------------------------------------------------- board drawings
# play.js draws the same markup (sudokuSvg / nonogramSvg): keep both in step.

CELL = 40
CROP_FROM, CROP_CELLS = 20, 12


def cage_path(cages, inset=4):
    owner = {}
    for i, cage in enumerate(cages):
        for idx in cage[1:]:
            owner[idx] = i
    out = []

    def same(i, r, c):
        return 0 <= r < 9 and 0 <= c < 9 and owner.get(r * 9 + c) == i

    for idx in sorted(owner):
        i, r, c = owner[idx], idx // 9, idx % 9
        x0, y0 = 2 + c * CELL, 2 + r * CELL
        x1, y1 = x0 + CELL, y0 + CELL

        def reach(side, diag):
            # inset at a corner, straight on along the cage, or past it at a notch
            return inset if not side else (-inset if diag else 0)

        for dr, y in ((-1, y0 + inset), (1, y1 - inset)):
            if not same(i, r + dr, c):
                a = x0 + reach(same(i, r, c - 1), same(i, r + dr, c - 1))
                b = x1 - reach(same(i, r, c + 1), same(i, r + dr, c + 1))
                out.append(f"M{a} {y}H{b}")
        for dc, x in ((-1, x0 + inset), (1, x1 - inset)):
            if not same(i, r, c + dc):
                a = y0 + reach(same(i, r - 1, c), same(i, r - 1, c + dc))
                b = y1 - reach(same(i, r + 1, c), same(i, r + 1, c + dc))
                out.append(f"M{x} {a}V{b}")
    return "".join(out)


def sudoku_svg(p):
    cages = p.get("c") or []
    g = p["g"] or "0" * 81
    shade = "".join(f"M{2 + i % 9 * CELL} {2 + i // 9 * CELL}h{CELL}v{CELL}h-{CELL}z" for i, ch in enumerate(g) if ch != "0")
    thin = "".join(f"M{2 + i * CELL} 2V362M2 {2 + i * CELL}H362" for i in range(1, 9) if i % 3)
    thick = "".join(f"M{2 + i * CELL} 1V363M1 {2 + i * CELL}H363" for i in range(0, 10, 3))
    dx, dy = (3, 13) if cages else (0, 8)
    digits = "".join(
        f'<text x="{22 + i % 9 * CELL + dx}" y="{22 + i // 9 * CELL + dy}">{ch}</text>' for i, ch in enumerate(g) if ch != "0")
    svg = '<svg class="pl-svg" viewBox="0 0 364 364" aria-hidden="true" focusable="false">'
    if shade:
        svg += f'<path class="pl-s-given" d="{shade}"/>'
    svg += f'<path class="pl-s-thin" d="{thin}"/><path class="pl-s-thick" d="{thick}"/>'
    if cages:
        svg += f'<path class="pl-s-cage" d="{cage_path(cages)}"/><g class="pl-s-sum">'
        for cage in cages:
            head = min(cage[1:])
            svg += f'<text x="{8 + head % 9 * CELL}" y="{17 + head // 9 * CELL}">{cage[0]}</text>'
        svg += "</g>"
    if digits:
        svg += f'<g class="pl-s-digit">{digits}</g>'
    return svg + "</svg>"


def runs(bits):
    return [len(m) for m in re.findall("1+", bits)] or [0]


def nonogram_svg(p):
    rows = p["p"]
    h, w = len(rows), len(rows[0])
    rc = [runs(r) for r in rows]
    cc = [runs("".join(r[c] for r in rows)) for c in range(w)]
    left = max(map(len, rc)) * 15 + 8
    top = max(map(len, cc)) * 15 + 6
    tw, th = left + w * 20, top + h * 20
    grid = {True: "", False: ""}
    for i in range(w + 1):
        grid[i % 5 == 0 or i == w] += f"M{left + i * 20} {top}V{th}"
    for i in range(h + 1):
        grid[i % 5 == 0 or i == h] += f"M{left} {top + i * 20}H{tw}"
    # Big grids: only the top left corner, so that the clues stay readable (play.css fades the edges).
    big = max(w, h) >= CROP_FROM
    show = CROP_CELLS + 1 if big else max(w, h)
    side = max(left, top) + CROP_CELLS * 20
    box = f"-2 -2 {side} {side}" if big else f"-2 -2 {tw + 4} {th + 4}"
    cls = "pl-svg pl-svg-crop" if big else "pl-svg pl-svg-dense" if max(w, h) >= 10 else "pl-svg"
    text = ""
    for r, clue in enumerate(rc[:show]):
        for j, n in enumerate(reversed(clue)):
            text += f'<text x="{left - 11 - j * 15}" y="{top + r * 20 + 15}">{n}</text>'
    for c, clue in enumerate(cc[:show]):
        for j, n in enumerate(reversed(clue)):
            text += f'<text x="{left + c * 20 + 10}" y="{top - 6 - j * 15}">{n}</text>'
    return (f'<svg class="{cls}" viewBox="{box}" aria-hidden="true" focusable="false">'
            f'<path class="pl-s-given" d="M{left} 0H{tw}V{top}H{left}zM0 {top}H{left}V{th}H0z"/>'
            f'<path class="pl-s-cells" d="M{left} {top}H{tw}V{th}H{left}z"/>'
            f'<path class="pl-s-thin" d="{grid[False]}"/><path class="pl-s-thick" d="{grid[True]}"/>'
            f'<g class="pl-s-clue">{text}</g></svg>')


def example_svg(ex, marks, label):
    """Board with the digits placed so far and the notes of the marked cells. marks: cell -> (class, step number)"""
    g = "".join(map(str, ex["board"]))
    svg = sudoku_svg({"g": ex["givens"]}).replace('aria-hidden="true" focusable="false"', f'role="img" aria-label="{label}"')
    head, lines = svg.split('<path class="pl-s-thin"', 1)
    for x, (cls, _) in marks.items():
        head += f'<path class="pl-x-{cls}" d="M{2 + x % 9 * CELL} {2 + x // 9 * CELL}h{CELL}v{CELL}h-{CELL}z"/>'
    more = "".join(f'<text x="{22 + i % 9 * CELL}" y="{30 + i // 9 * CELL}">{ch}</text>'
                   for i, ch in enumerate(g) if ch != "0" and ex["givens"][i] == "0")
    small = "".join(f'<text x="{22 + x % 9 * CELL}" y="{33 + x // 9 * CELL}">{" ".join(map(str, sorted(ex["cand"][x])))}</text>' for x in marks)
    order = "".join(f'<text x="{9 + x % 9 * CELL}" y="{15 + x // 9 * CELL}">{n}</text>' for x, (_, n) in marks.items() if n)
    return (head + '<path class="pl-s-thin"' + lines).replace("</svg>", f'<g class="pl-s-digit pl-x-placed">{more}</g>'
            f'<g class="pl-x-notes">{small}</g><g class="pl-x-order">{order}</g></svg>')


def options(cells):
    return join_words(map(str, sorted(cells)), "or")


def figure_section(heading, intro, svg, caption, steps, end):
    items = "\n".join(f"                    <li>{t}</li>" for t in steps)
    return f"""
                <h2>{heading}</h2>
                <p>{intro}</p>
                <figure class="g-figure pl-example">{svg}<figcaption>{caption}</figcaption></figure>
                <ol class="g-steps">
{items}
                </ol>
                <p>{end}</p>
"""


def extreme_figure(lv):
    ex = extreme_example(lv.puzzles)
    need(ex, "classic/extreme: no short contradiction found")
    cand, steps, start, end = ex["cand"], ex["steps"], cell_name(ex["start"]), ex["end"]
    placed = dict(steps)
    peers = lambda a, b: a // 9 == b // 9 or a % 9 == b % 9 or (a // 27 == b // 27 and a % 9 // 3 == b % 9 // 3)

    def losses(x, before):
        hits = []
        for d in sorted(cand[x]):
            hit = next((y for y, v in before if v == d and peers(x, y)), None)
            if hit is not None:
                hits.append(f"the {d} to {cell_name(hit)}")
        return join_words(hits)

    marks = {x: ("start" if i == 0 else "step", i + 1) for i, (x, _) in enumerate(steps)}
    marks[end] = ("end", None)
    text = [f"Suppose <strong>{start}</strong> is {ex['digit']}."]
    for i, (x, d) in enumerate(steps[1:], 1):
        text.append(f"<strong>{cell_name(x)}</strong> can be {options(cand[x])}. It loses {losses(x, steps[:i])}, so it is {d}.")
    left = cand[ex["start"]] - {ex["digit"]}
    result = f"so it is {next(iter(left))}" if len(left) == 1 else "so that note can go"
    return figure_section(
        "One contradiction, step by step",
        f"This is Extreme #{ex['n']} after all singles, locked candidates and pairs. r8c7 means row 8, column 7.".replace("r8c7 means row 8, column 7", f"{start} means row {start[1]}, column {start[3]}"),
        example_svg(ex, marks, f"Extreme puzzle {ex['n']} with the notes of {len(marks)} cells"),
        "Small digits are the notes left in the cells that matter. Yellow: the tested cell. Blue: what follows, in order. Red: the cell that ends up empty.",
        text,
        f"Now look at <strong>{cell_name(end)}</strong>. It can be {options(cand[end])}, and it loses {losses(end, steps)}. No digit is left, so the first step was wrong: {start} is not {ex['digit']}, {result}.")


def master_figure(lv):
    ex = master_example(lv.puzzles)
    need(ex, "classic/master: no short chain found")
    cand, path, z = ex["cand"], ex["path"], ex["digit"]
    marks = {x: ("start" if i in (0, len(path) - 1) else "step", i + 1) for i, x in enumerate(path)}
    marks.update({x: ("end", None) for x in ex["hits"]})
    d = next(iter(cand[path[0]] - {z}))
    text = [f"Suppose <strong>{cell_name(path[0])}</strong> is not {z}. Then it is {d}."]
    for x in path[1:]:
        lost, d = d, next(iter(cand[x] - {d}))
        text.append(f"<strong>{cell_name(x)}</strong> loses the {lost}, so it is {d}.")
    need(d == z, "classic/master: chain does not close")
    hits = join_words(f"<strong>{cell_name(x)}</strong>" for x in ex["hits"])
    one = len(ex["hits"]) == 1
    left = cand[ex["hits"][0]] - {z}
    end = (f"Either {cell_name(path[0])} is {z}, or {cell_name(path[-1])} is. {hits} {'sees' if one else 'see'} both cells, so the {z} can go"
           + (f", and {cell_name(ex['hits'][0])} is {next(iter(left))}." if one and len(left) == 1 else "."))
    first = cell_name(path[0])
    return figure_section(
        "A short chain, step by step",
        f"This is Master #{ex['n']} after all singles. {first} means row {first[1]}, column {first[3]}.",
        example_svg(ex, marks, f"Master puzzle {ex['n']} with a chain of {len(path)} cells"),
        "Small digits are the notes. Yellow: both ends of the chain. Blue: the cells between them. Red: the cell that loses a note.",
        text, end)


def size_section(lv):
    """Nonogram levels that need line logic only: sizes and length of the solve."""
    if lv.mode != "nonogram" or any(lv.cells_left):
        return ""
    rows = []
    for size, n in lv.size_counts:
        q = [t for t, p in zip(lv.passes, lv.puzzles) if f"{len(p['p'][0])}x{len(p['p'])}" == size]
        span = rng(min(q), max(q))
        rows.append(f"                        <tr><td>{size_text(size)}</td><td>{n}</td><td>{span}</td><td>{typical(q)}</td></tr>")
    return f"""
                <h2>Sizes and length</h2>
                <p>For the {lv.count} puzzles in the collection. A pass means reading every row and column once and writing down all you find.</p>
                <table class="g-table pl-sizes">
                    <thead><tr><th scope="col">Size</th><th scope="col">Puzzles</th><th scope="col">Passes</th><th scope="col">Typical</th></tr></thead>
                    <tbody>
{chr(10).join(rows)}
                    </tbody>
                </table>
"""


def board_svg(mode, p):
    return nonogram_svg(p) if mode == "nonogram" else sudoku_svg(p)


def puzzle_facts(mode, p):
    """One line under the puzzle number; play.js puzzleFacts() writes the same."""
    if mode == "nonogram":
        return f"{len(p['p'][0])}&times;{len(p['p'])} grid"
    n = givens_of(p)
    givens = "no givens" if n == 0 else f"{n} given{'s' if n > 1 else ''}"
    return givens if mode == "classic" else f"{len(p['c'])} cages, {givens}"


# ---------------------------------------------------------------- page text
# x is a dict of Level objects of the same game. Each entry returns:
#   lead, hub (one line on the hub card), desc (meta description),
#   body [(heading, [paragraph, ...])], faq [(question, answer)], guide (href, label)

def text_classic(x):
    e, m, h, ex, ma, xt = (x[k] for k in GAMES["classic"]["levels"])
    need(e.gmin >= 36, "classic/easy: the text says almost half the grid is filled")
    need(m.gmax < e.gmin, "classic/medium: the text says fewer givens than Easy")
    T = "/sudoku-techniques"
    links = word(ma.meta["longest_chain"])
    need(1 < ma.meta["longest_chain"] <= 5 < xt.meta["longest_chain"], "classic: the text says Extreme chains are longer than Master chains")
    return {
        "easy": {
            "hub": "One certain cell after another, with plenty of open moves.",
            "lead": "Many digits are given, and there is nearly always more than one cell you can fill in for certain.",
            "desc": "New easy Sudoku puzzles made on the spot, one solution each. You can solve them without pencil marks.",
            "body": [
                ("What an easy grid asks of you", [
                    f"Two moves cover everything here. Either only one digit still fits in a cell (a naked single), or a digit has only one cell left in its row, column or box (a hidden single). With {e.givens} givens, almost half the grid is filled before you start, so there is little to keep in your head."]),
                ("How to work through one", [
                    "Take one digit at a time. Say 7: look at three boxes side by side, cross out the rows that already hold a 7, and see whether the box without one has a single free cell left. Do this from 1 to 9.",
                    "Then switch to the row, column or box with the fewest gaps and name the digits that are missing. If nothing moves, start the round again instead of guessing. A digit you passed earlier has usually opened up in the meantime."]),
                ("When to move on", [
                    f"Once you finish a grid without notes and without a hint, go to {m.link}. It uses the same two moves with fewer givens. If a scan is still unclear, the guide shows <a href=\"{T}#hidden-single\">hidden singles</a> and <a href=\"{T}#naked-single\">naked singles</a> on a real board."]),
            ],
            "faq": [
                ("Do I need pencil marks at this level?", "No. You can solve every easy grid by looking at the placed digits. Notes do no harm, but you will not need them."),
                ("How do I know that I am not guessing?", "You can name the reason. Either no other digit fits in the cell, or the digit fits nowhere else in its row, column or box. If you cannot say which, leave the cell empty and look on. In these grids such a cell can always be found."),
            ],
            "guide": (f"{T}#scanning-and-notes", "Scanning and notes"),
        },
        "medium": {
            "hub": "Still singles only, but fewer of them are open at a time.",
            "lead": f"The moves are the same as in Easy, with {m.givens} givens instead of {e.givens}. The work is in finding the next single.",
            "desc": "New medium Sudoku puzzles made on the spot, one solution each. Solved with singles alone, but you have to search for them.",
            "body": [
                ("Same logic, thinner grid", [
                    "Nothing on this page goes beyond naked and hidden singles. What changes is the supply. In an easy grid nearly every corner gives you something. Here a whole box can stay silent until a digit lands on the other side of the board."]),
                ("A search order that works", [
                    "Begin with the digits that appear most often, because they have the fewest places left. After each placement, check the row, column and box you just changed before you look anywhere else. That is where the next single tends to appear.",
                    "When scanning by digit dries up, change your view: pick a line with three or four gaps, list what is missing, and test each gap. Small corner notes help too. Write a digit down only when it has exactly two places in a box, and you will not repeat the same scan five times."]),
                ("Too slow, or too easy?", [
                    f"If the long searches annoy you, a few more rounds of {e.link} train the eye. If you finish without notes, try {h.link}: there the singles run out, and you have to remove candidates before the next digit shows. Read about <a href=\"{T}#pointing-pair\">pointing pairs</a> first."]),
            ],
            "faq": [
                ("Why is medium harder if the techniques are the same?", "Because fewer moves are open at each step. You spend more time finding the next single than placing it."),
                ("I cannot find a single anywhere. Is the puzzle broken?", "No. Every medium grid can be finished with singles, so at least one is open at every point. Check for a wrong digit first, then ask for a hint: the first step only shows the area to look at."),
                ("Should I write down all candidates?", "It works, but it hides the hidden singles behind a lot of small digits. Notes for digits with two places in a box are enough here."),
            ],
            "guide": (f"{T}#order-of-attack", "Order of attack"),
        },
        "hard": {
            "hub": "Singles run out. Locked candidates or pairs reopen the grid.",
            "lead": "Singles stop partway through. To get going again you have to rule digits out with locked candidates or a pair.",
            "desc": "New hard Sudoku puzzles made on the spot, one solution each. Every grid needs locked candidates or pairs, so pencil marks matter from here on.",
            "body": [
                ("The step up from Medium", [
                    "This is the first level where some moves place no digit at all. You find a pattern, erase a candidate or two, and only then does a new single show. That is why notes stop being optional: a pair is invisible if the candidates are not written down."]),
                ("How to approach a hard grid", [
                    "Take all the singles first and keep going until they stop. Then fill in every candidate in one pass, carefully, since one missing note can send you the wrong way.",
                    "Now look box by box. If all places for a digit in a box lie on one line, that digit leaves the rest of the line. Next look for two cells in a unit with the same two candidates, and for two digits that fit only the same two cells. After each elimination go back to singles before you hunt for another pattern."]),
                ("Where to go from here", [
                    f"If keeping notes feels like a chore, {m.link} can be solved without them. When pairs jump out at you and you still get stuck, you are ready for {ex.link}, which adds triples, fish and wings. The guide has worked boards for the <a href=\"{T}#naked-pair\">naked pair</a> and the <a href=\"{T}#hidden-pair\">hidden pair</a>."]),
            ],
            "faq": [
                ("Can I solve hard Sudoku without notes?", "Only if you can hold candidates in your head. Each grid on this page needs at least one elimination, and eliminations are far easier to see on paper or with the notes button."),
                ("Do hard puzzles have fewer givens than medium ones?", f"Hard grids here have {h.givens}, medium grids {m.givens}. The real difference is the logic: a hard grid cannot be finished with singles, whatever its number of givens."),
                ("What should I check first when I am stuck?", "Your notes. A candidate that should have been erased after the last placement is the most common reason a pair stays hidden."),
            ],
            "guide": (f"{T}#pointing-pair", "Pointing pairs"),
        },
        "expert": {
            "hub": "Pairs are not enough. Look for triples, fish and wings.",
            "lead": "Pairs and locked candidates get you only so far. Each grid hides at least one triple, fish or wing that you have to find.",
            "desc": "New expert Sudoku puzzles made on the spot, one solution each. Practise triples, X-Wings and other patterns that need full pencil marks.",
            "body": [
                ("Patterns that span the board", [
                    "Up to Hard, everything you need sits inside one row, column or box. Here the clue may be spread over cells in several boxes. You will not stumble over it; you have to look for it on purpose, one digit or one group of cells at a time."]),
                ("How to look for them", [
                    "Clear out the easier moves first, because a leftover pair can hide the pattern. Then go through the digits from 1 to 9 and mark the rows where a digit has only two places. Two such rows with matching columns make an X-Wing; two that match at one end make a Skyscraper.",
                    "If no digit gives way, turn to the cells that hold exactly two candidates. Three of them that share digits in a ring are worth a closer look, since that is how a wing starts. For a triple, look for three cells of one unit that share three candidates."]),
                ("Before and after this level", [
                    f"If you lose track of which candidates are still valid, go back to {h.link} for a while: clean notes are the real skill. When you can name the pattern before the hint does, move up to {ma.link}, which adds larger wings and short chains. The <a href=\"{T}#x-wing\">X-Wing example</a> is the best place to begin."]),
            ],
            "faq": [
                ("Do I need to know every technique on the list?", f"No. As the hardest step of a puzzle, the {ex.top(2)[0]} comes up most often in the collection, followed by the {ex.top(2)[1]}. Those two are a good start."),
                ("Is it normal to go many minutes without placing a digit?", "Yes. In these grids several eliminations can come before the next digit. As long as your notes get shorter, you are making progress."),
            ],
            "guide": (f"{T}#x-wing", "X-Wing"),
        },
        "master": {
            "hub": "Larger wings and short chains: if this is false, that must be true.",
            "lead": "Larger wings and short chains. You reason &ldquo;if not this, then that&rdquo; until a candidate has nowhere left to stand.",
            "desc": "New master Sudoku puzzles made on the spot, one solution each. They need an XYZ-Wing, a W-Wing or a short chain, and never a guess.",
            "body": [
                ("Wings first, then chains", [
                    f"An XYZ-Wing and a W-Wing have a fixed shape you can learn to spot. Try those before any chain: they are the hardest step in {ma.tech['XYZ-Wing'] + ma.tech['W-Wing']} of the {ma.count} puzzles in the collection. The rest need a chain, and a chain has no fixed shape.",
                    f"A strong link joins two candidates of which at least one must be true: the two places for a digit in a row, or the two digits in a cell. A weak link joins two that cannot both be true. String them together in turn, and any candidate that both ends rule out can go. The chains here use at most {links} strong links, so you can still trace them with a finger."]),
                ("How to find a chain", [
                    "Start from cells with two candidates; they are the hinges of most chains. Pick one, suppose it is not the first digit, and write down what follows. Stop when the trail meets a cell that sees your starting point. If nothing comes of it, try the other digit before you change cells."]),
                ("Is this the right level?", [
                    f"If you still miss X-Wings, stay with {ex.link}, because chains only pay off after the simpler patterns are gone. If {links} links feel short, {xt.link} goes further. Our guide stops before chains, but its advice on <a href=\"{T}#when-stuck\">what to do when you are stuck</a> applies here too."]),
            ],
            "faq": [
                ("Is following a chain the same as guessing?", "No. A guess picks a digit and hopes. A chain proves that a candidate is impossible whichever way its starting point turns out, so you never have to undo anything."),
                ("Do I need colours or drawings?", "They help. You can mark the two states of a chain with two colours, or draw it on a sheet of paper beside the screen."),
                ("Can I skip Expert and start here?", "You can, but the pairs and locked candidates of the lower levels turn up here too, and you need to spot those quickly to reach the chain."),
            ],
            "guide": (f"{T}#when-stuck", "When you are stuck"),
            "example": master_figure(ma),
        },
        "extreme": {
            "hub": "Long chains, or testing one candidate until the board breaks.",
            "lead": "The hardest grids on this site. Expect long chains, or testing one candidate until it leads to an impossible board.",
            "desc": "New extreme Sudoku puzzles made on the spot, one solution each. They need long chains or a contradiction chain. For patient, experienced solvers.",
            "body": [
                ("What you are getting into", [
                    "Every technique from the lower levels gets stuck on these grids. What remains is either a chain longer than those in Master, or a contradiction chain: assume one candidate is true, follow only the singles that result, and arrive at a cell with no digit or a unit with no place for one. The assumption was wrong, so that candidate can be erased."]),
                ("How to stay in control", [
                    "Test one candidate at a time and never put a second assumption on top of the first. Good candidates come from cells with two options, and from digits with two places in a unit, because both outcomes then tell you something.",
                    "Keep the test apart from your real notes. Use paper, or note the starting cell and take the steps back with undo. When a test proves something, erase that one candidate and check all the simpler techniques again before you try the next one."]),
                ("If it is too much", [
                    f"There is no shame in that: {ma.link} trains the same thinking with chains you can hold in your head. There is no level above this one here. For a different kind of strain, try <a href=\"/expert-killer-sudoku\">Expert Killer Sudoku</a>. The guide on <a href=\"{T}#order-of-attack\">the order of attack</a> helps you clear a grid before the long search starts."]),
            ],
            "faq": [
                ("Do extreme puzzles require guessing?", "They require testing, which is close to it but not the same. You assume one candidate and look for a contradiction. If you find one, you have proof. You never need a guess inside a guess."),
                ("How do I know a grid really has one solution?", "Each puzzle is checked with a solver when it is made, and has exactly one."),
                ("Do fewer givens make a puzzle extreme?", f"No. These grids have {xt.givens} givens, and hard ones have {h.givens}. What counts is the hardest step you cannot avoid."),
            ],
            "guide": (f"{T}#order-of-attack", "Order of attack"),
            "example": extreme_figure(xt),
        },
    }


def text_killer(x):
    e, m, h, ex = (x[k] for k in GAMES["killer"]["levels"])
    need(e.gmin > 0, "killer/easy: the text says some digits are given")
    for lv in (m, h, ex):
        need(lv.gmax == 0, f"killer/{lv.key}: the text says no givens")
    known = ("Virtual Cage", "Triple", "Wing", "Skyscraper", "Mandatory Digit")
    need(all(any(k in t for k in known) for t in ex.tech), "killer/expert: the text names virtual cages, triples and wings only")
    need(any(re.match(r"Rule of 45 \(\d (row|col)", t) for t in h.tech) and any("Pair" in t or "Locked" in t for t in h.tech), "killer/hard: text")
    R, C = "/killer-sudoku-rule-of-45", "/killer-sudoku-combinations"
    return {
        "easy": {
            "hub": "A few digits are given. Cage sums do the rest.",
            "lead": f"You start with {e.givens} given digits, so you can learn how cages work without facing an empty grid.",
            "desc": "New easy Killer Sudoku puzzles made on the spot, one solution each. Given digits and dashed cages make it a good place to learn cage sums.",
            "body": [
                ("What is new compared with Sudoku", [
                    "The rows, columns and boxes work as usual. On top of that, the digits in a dashed cage add up to the small number in its corner, and no digit repeats inside a cage. The sums replace most of the givens you would get in a normal grid."]),
                ("Where to begin", [
                    "Look for cages with only one possible set of digits. Two cells that sum to 3 must be 1 and 2; two that sum to 17 must be 8 and 9. You do not know the order yet, but the row or box around them has already lost those digits.",
                    "Then use the givens. A given digit inside a cage lowers what the other cells have to add up to, and a two-cell cage with one digit known is finished at once. Ordinary Sudoku singles fill in the rest. You do not need the Rule of 45 yet."]),
                ("When to move on", [
                    f"When you reach for the givens last instead of first, you no longer need them, and {m.link} is the natural next step. Keep the <a href=\"{C}\">table of cage combinations</a> open while you learn. If plain Sudoku singles still take effort, <a href=\"/easy-sudoku\">Easy Sudoku</a> is the better warm-up."]),
            ],
            "faq": [
                ("Can a digit repeat inside a cage?", "No. A cage never holds the same digit twice, even when it bends across two boxes."),
                ("Do I have to memorise the combinations?", "No. The ones that matter most are the smallest and largest sums for each cage size, and you will know those after a few puzzles. The table covers the rest."),
            ],
            "guide": (f"{R}#cage-combinations", "Cage combinations"),
        },
        "medium": {
            "hub": "No givens. Cage sums and the Rule of 45 on one row, column or box.",
            "lead": "No digits are printed. Cage sums and the Rule of 45 on a single row, column or box are all you need.",
            "desc": "New medium Killer Sudoku puzzles made on the spot, one solution each. No givens: use cage combinations and the Rule of 45 on one row, column or box.",
            "body": [
                ("Where the first digits come from", [
                    f"Without printed digits, your first move comes from the cages. {m.one_cell} Each grid has {m.cages} cages, and some of the others are narrow enough to settle early. The rest opens up through the Rule of 45, used on one house (a row, a column or a box) at a time."]),
                ("An opening routine", [
                    "First, note the cages with one or two possible digit sets. Second, go through the nine boxes. Add the cages that lie fully inside a box. The cells left over hold 45 minus that total. If it is one cell, you have a digit; if there are two or three, treat them like a small cage. When the cages stick out instead, the cells outside hold the total minus 45. Do the same for rows and columns.",
                    "Third, let the results feed each other. A new digit shrinks its cage, the smaller cage has fewer digit sets, and those rule out candidates nearby. When you stall, add up the houses around the cages that changed last."]),
                ("Up or down?", [
                    f"If you miss having something to hold on to, {e.link} gives you starting digits. If you now add up boxes without thinking about it, go on to {h.link}, where one house at a time often runs dry. The guide explains both cases, <a href=\"{R}#innies\">innies</a> and <a href=\"{R}#outies\">outies</a>, with drawings."]),
            ],
            "faq": [
                ("How can a grid without givens have one solution?", "The cage sums carry the information. Each puzzle is checked and has exactly one solution."),
                ("What is an innie and what is an outie?", "An innie is a cell in a house that is left over when you add up the cages lying fully inside. An outie is a cell just outside the house that belongs to a cage reaching into it."),
                ("Do I need notes?", "Yes, at least for the cages you have narrowed down. Write the possible digits into all cells of the cage, then remove what the rows and boxes forbid."),
            ],
            "guide": (f"{R}#innies", "Innies"),
        },
        "hard": {
            "hub": "The Rule of 45 across several lines, a digit a cage must contain, or a pair.",
            "lead": "The Rule of 45 on one house often runs dry. Then you add up two or three rows or columns together, or clear candidates first.",
            "desc": "New hard Killer Sudoku puzzles made on the spot, one solution each. No givens: Rule of 45 across several lines, forced cage digits or pairs.",
            "body": [
                ("When single houses run dry", [
                    f"No digits are printed. {h.one_cell} One row, column or box at a time still gets you started, but at some point too many cells stick out of each of them. Put two or three rows side by side, and many of those crossings end up inside the area, leaving a cell you can work out.",
                    "Other grids move on without a wide band. If every digit set left for a cage contains a 9, the cage holds the 9, and any cell that sees all its possible places cannot. A locked candidate or a pair, as in <a href=\"/hard-sudoku\">Hard Sudoku</a>, can have the same effect."]),
                ("How to find the right band", [
                    "Two lines must add up to 90 and three to 135. Slide a window over the rows, then over the columns, and count how many cells stick out or are left over. You want a band where that number is one, or two at most. Long cages that run along the band help; tall cages that cut through it spoil it. Write the running totals beside the grid, because one slip in the sum spoils everything after it."]),
                ("Next step", [
                    f"If you are unsure with one house, {m.link} is the place to get fast at it. When bands and pairs come without a reminder, {ex.link} is where both of them run out. The section on <a href=\"{R}#multiple-units\">several units at once</a> has a worked example."]),
            ],
            "faq": [
                ("Does every hard puzzle need the Rule of 45 across several lines?", "No. Many do, but others open up with a digit that a cage must contain, a locked candidate or a pair. When the bands give nothing, look for those."),
                ("Which bands should I check first?", "The top three and bottom three rows, and the outer three columns on each side. They line up with box borders, so cages that stay inside a box never stick out of them."),
                ("Do I need more than three lines at once?", "Not on this page. Bands of up to three lines are enough, together with cage sums, forced cage digits, locked candidates and pairs."),
            ],
            "guide": (f"{R}#multiple-units", "Several units at once"),
        },
        "expert": {
            "hub": "Everything from Hard runs out. You need virtual cages, triples or wings.",
            "lead": "Bands, forced cage digits and pairs all run out here. You build cages of your own from leftover cells, or find a triple or a wing.",
            "desc": "New expert Killer Sudoku puzzles made on the spot, one solution each. No givens: combine virtual cages with triples, wings and Sudoku logic.",
            "body": [
                ("Two kinds of logic, one grid", [
                    f"No digits are printed. {ex.one_cell} From there the steps of the lower levels carry you some way, but every grid here has a point where none of them moves anything. The way on is a sum you have to work out yourself, or a larger Sudoku pattern such as a triple or a wing."]),
                ("What to try when the sums stop", [
                    "Start with virtual cages. When a house or a band leaves two or more cells over, those cells have a known sum, although no cage is drawn around them. List their digit sets as you would for a real cage. Often only a few remain once you cross out what the rows and boxes forbid.",
                    "Then use the forced digit from Hard on them: if every set contains an 8, one of these cells holds the 8, and any cell that sees them all cannot. If the sums give nothing, forget them for a moment and read the notes like a normal Sudoku. Three digits that fit only three cells of a unit are worth looking for first."]),
                ("Is it time for this level?", [
                    f"If you still have to search for a useful band, more {h.link} puzzles will pay off first. This is the top level for Killer Sudoku here. If the pattern side is your weak spot, <a href=\"/expert-sudoku\">Expert Sudoku</a> trains triples and wings without the sums. See also how to <a href=\"{R}#combine-results\">combine results</a> from different houses."]),
            ],
            "faq": [
                ("Do I ever have to guess?", "No. The hint engine of the player can finish every one of these grids step by step, without trying digits out."),
                ("What is a virtual cage?", "Two or more cells that are not drawn as a cage but have a known sum, for example the cells left over when you add up a box. If they lie in one house, no digit repeats among them."),
                ("Is the combinations table still useful?", "Yes. It works for virtual cages as well: look up the number of cells and the sum, and see which digits the sets share."),
            ],
            "guide": (f"{R}#combine-results", "Combine results"),
        },
    }


def text_nonogram(x):
    e, m, h, ex, ins = (x[k] for k in GAMES["nonogram"]["levels"])
    side = lambda s: max(map(int, s.split("x")))
    need(side(e.sizes[-1]) <= 10, "nonogram/easy: the text says small grids")
    need(len(ins.sizes) == 1, "nonogram/insane: the text names one size")
    for lv in (e, m, h):
        need(not any(lv.cells_left), f"nonogram/{lv.key}: the text says line logic is enough")
        need(min(lv.passes) == lv.meta["rounds"][0] and max(lv.passes) == lv.meta["rounds"][2], f"nonogram/{lv.key}: passes differ from meta")
    for lv in (ex, ins):
        need(all(lv.cells_left), f"nonogram/{lv.key}: the text says line logic gets stuck")
    need(e.tight > 1.5 * m.tight > 2 * h.tight and h.tight < 0.08, "nonogram: the text says fewer lines are fixed by their clue on each level")
    need(1.5 <= median(h.passes) / median(m.passes) <= 2.2, "nonogram/hard: the text says about twice as many passes as Medium")
    pct = lambda lv: f"{100 * lv.tight:.0f}%"
    start = "" if not ins.untouched else f" In {word(ins.untouched)} of the {ins.count} collection grids you need the first lookahead before you can mark a single cell."
    look_ex, look_ins = ex.meta["lookaheads"], ins.meta["lookaheads"]
    N = "/how-to-solve-nonograms"
    return {
        "easy": {
            "hub": "Small grids. Some lines can be finished straight from the clue.",
            "lead": f"Small grids where about one line in {word(round(1 / e.tight))} can be finished straight from its clue. A good first contact with Nonograms.",
            "desc": f"New easy Nonograms made on the spot, one solution each. Small {e.size_range.replace('&times;', 'x')} grids solved by line logic only.",
            "body": [
                ("How the clues work", [
                    "The numbers beside a row tell you how long its blocks of filled cells are, in order, with at least one empty cell between blocks. The numbers above a column do the same from top to bottom. Every cell belongs to one row and one column, so each line you finish helps another."]),
                ("Your first moves", [
                    "Add up a clue and put one gap between its blocks. If the total equals the line length, the line is done. On a line of ten, <code>6 3</code> needs 6 + 1 + 3 = 10 cells, so there is only one way to place it.",
                    "Next, take a long block that does not fill its line. A block of 7 in ten cells covers the middle four wherever you put it. Fill those, then look at the columns they touch. Mark cells you know are empty with a cross. On small grids that may feel unnecessary, but it is a habit you will need on the next level."]),
                ("When to move on", [
                    f"If you see the overlap without counting on your fingers, {m.link} is next, with larger grids and more room for each block. The guide shows <a href=\"{N}#full-lines\">full lines</a> and <a href=\"{N}#overlap\">overlap</a> step by step."]),
            ],
            "faq": [
                ("What does a clue of 0 mean?", "The line has no filled cells. Cross out the whole line right away; it is the best start you can get."),
                ("Why can I not see what the picture is?", "The picture appears only after you solve the grid, and collection puzzles also show their name. The clues are all you need, and you never have to guess from the shape."),
            ],
            "guide": (f"{N}#rules", "The rules"),
        },
        "medium": {
            "hub": "Larger grids with fewer sure lines. Edges and gaps matter.",
            "lead": "Larger grids where fewer lines can be finished at first sight. You work in from the edges and use every cross.",
            "desc": f"New medium Nonograms made on the spot, one solution each. {m.size_range.replace('&times;', 'x')} grids, solved one line at a time with overlap, edges and crosses.",
            "body": [
                ("What changes from Easy", [
                    f"In Easy, {pct(e)} of the lines are fixed by their clue alone; here it is {pct(m)}. The others have slack: the line length minus the blocks and the gaps between them. On a line of 15, the clue <code>3 1 6</code> takes 12 cells, so its slack is 3. Only a block longer than the slack gives you certain cells. The 6 gives three, the 3 and the 1 give nothing."]),
                ("A steady way through", [
                    "Begin with the lines that have the least slack. Then go to the borders. A filled cell in the first row or column starts a block there, so the whole block and the cross behind it are known.",
                    "After that, look at gaps. If crosses leave a hole of two cells and the smallest block is three, the hole stays empty. Return to a line only when one of its cells has changed; reading an untouched line again gives you nothing new."]),
                ("Which way next?", [
                    f"If you lose count of which block a cell belongs to, do a few more {e.link} grids and practise crossing off finished numbers. When you leave no crosses out, try {h.link}, where the same logic has to last about twice as long. See the guide on <a href=\"{N}#edges\">working from the edges</a>."]),
            ],
            "faq": [
                ("Do I ever need to look at two lines at once?", "No. At any point there is at least one row or column whose own clue and marks settle a cell. The hard part is finding that line."),
                ("What is an easy mistake to make here?", "Joining two groups of cells into one block too early. Check that the clue has a block long enough before you close the gap."),
                ("Are the crosses really needed?", "Yes. Many deductions depend on knowing that a block cannot reach past an empty cell."),
            ],
            "guide": (f"{N}#edges", "Edges"),
        },
        "hard": {
            "hub": "Still one line at a time, but a much longer solve with hardly a sure line.",
            "lead": "The same logic as Medium for about twice as long, and almost no line can be finished from its clue alone.",
            "desc": f"New hard Nonograms made on the spot, one solution each. {h.size_range.replace('&times;', 'x')} grids, pure line logic, about twice as many passes as Medium.",
            "body": [
                ("Hard without tricks", [
                    f"There is no new technique on this page. What changes is the length of the solve. Call it a pass when you read every row and column once and write down all you find. A typical grid here takes {typical(h.passes)} passes, against {typical(m.passes)} in Medium, and the longest in the collection takes {max(h.passes)}. The start is slower too: only {pct(h)} of the lines are fixed by their clue alone, against {pct(m)} in Medium."]),
                ("Keeping a long solve moving", [
                    "Keep a list in your head, or on paper, of the lines that changed since you last read them. Every new cell puts one row or column on that list. When it is empty and the grid is not finished, you have overlooked something in a line you called done.",
                    "For a crowded line, push all blocks as far left as the marks allow, then as far right. Where the same block covers a cell in both positions, fill it. Where no block can reach, put a cross. If one cell still looks doubtful, ask whether the clue fits at all with that cell filled, then with it empty."]),
                ("Staying or changing", [
                    f"If you give up on lines too early, {m.link} lets you practise full readings in shorter solves. If you can finish these without a hint, {ex.link} adds the one thing line logic cannot do. For planning a big board, read the section on <a href=\"{N}#larger-grids\">larger grids</a>."]),
            ],
            "faq": [
                ("I read every line and found nothing. What now?", "Go through the unfinished lines again and do the left and right push for each block. On this level there is always a line that gives you something."),
                ("Does a bigger grid mean a harder puzzle?", f"Not by itself. {'Medium has ' + size_text(h.sizes[-1]) + ' grids as well. ' if h.sizes[-1] in m.sizes else ''}These are hard because the solve takes many passes and the clues give little away at the start."),
            ],
            "guide": (f"{N}#larger-grids", "Larger grids"),
        },
        "expert": {
            "hub": "Line logic gets stuck. A few lookaheads break it open.",
            "lead": "At some point no single line helps any more. Then you assume one cell and look for a contradiction.",
            "desc": f"New expert Nonograms made on the spot, one solution each. {ex.size_range.replace('&times;', 'x')} grids: line logic stalls, so assume a cell and look for a contradiction.",
            "body": [
                ("The step line logic cannot take", [
                    "On this level there are moments when every row and every column, read on its own, has nothing left to say. The way on is a lookahead. Assume that one cell is filled, follow the lines from there, and watch for a line that can no longer be completed. If that happens, the cell is empty, and that is a fact, not a guess.",
                    f"Our solver used {look_ex[0]} to {look_ex[2]} lookaheads per grid in the collection, typically {look_ex[1]:g}. Your count may differ, because it depends on which cell you test."]),
                ("Choosing the cell to test", [
                    "Make sure first that line logic is really exhausted, since a lookahead costs far more time. Then pick a cell where the assumption bites at once: next to a border, beside a finished block, or in a line with little slack. A filled cell in the outer row forces a whole block, which makes the consequences quick to check.",
                    "Follow the effects for a few lines only. If nothing breaks, take the marks back and try another cell, or the opposite value. After each proof go back to plain line logic; one cell is often enough to open a large area."]),
                ("Before you start, and after", [
                    f"You should be able to finish {h.link} grids first, or you will test cells that a careful reading would have settled. When a few lookaheads per grid no longer slow you down, {ins.link} asks for many. The guide covers <a href=\"{N}#mistakes\">common mistakes</a> that look like dead ends."]),
            ],
            "faq": [
                ("Is a lookahead a guess?", "No, as long as you wait for the contradiction. If the assumption leads to an impossible line, you have proved the opposite. If it leads nowhere, you have learned nothing and should take it back."),
                ("Do I have to assume something inside an assumption?", "Never. Each step in these grids needs one assumed cell, followed by line logic."),
                ("How do I keep a test apart from the real grid?", "Remember the cell where you started and use undo to return to it, or try the lines out on paper."),
            ],
            "guide": (f"{N}#mistakes", "Common mistakes"),
        },
        "insane": {
            "hub": f"{ins.size_range} grids that need one lookahead after another.",
            "lead": f"Big {ins.size_range} grids that stall again and again. Plan for many lookaheads, one assumed cell at a time.",
            "desc": f"New insane Nonograms made on the spot, one solution each. {ins.size_range.replace('&times;', 'x')} grids needing many lookaheads, one assumed cell at a time, never nested.",
            "body": [
                ("What makes these insane", [
                    f"It is not only the size. A {ins.size_range} grid gives you {2 * side(ins.sizes[0])} lines to keep in view, and line logic runs dry again and again. Our solver used {look_ins[0]} to {look_ins[2]} lookaheads per grid in the collection, typically {look_ins[1]:g}; your count depends on which cells you test.{start}"]),
                ("How to survive one", [
                    "Work in areas. Pick the corner or edge with the most marks and stay there, because an assumption shows its effect soonest where the lines are already half solved. Early on, a cell in the open middle rarely tells you anything.",
                    "Test both values when you can. If filled leads to a contradiction, the cell is empty; if both values force the same cell somewhere else, that cell is settled too. And take breaks between areas. A wrong mark that you find an hour later is hard to trace, so check a line against its clue each time you complete it."]),
                ("Is it worth it yet?", [
                    f"If you have not finished a few {ex.link} grids, start there: same method, far fewer stalls. If you like large pictures but not the testing, {h.link} is the better choice. To warm up, see the <a href=\"{N}#worked-example\">worked example</a>, then come back with time to spare."]),
            ],
            "faq": [
                ("Can these be solved without guessing?", "Yes, if you count a tested assumption as logic. Every step is either line logic or one assumed cell that leads to a contradiction. No grid needs two assumptions at once."),
                ("Can I stop and continue later?", "Yes. The player keeps your last board in this browser for 24 hours. Opening another Nonogram replaces it."),
            ],
            "guide": (f"{N}#larger-grids", "Larger grids"),
        },
    }


TEXT = {"classic": text_classic, "killer": text_killer, "nonogram": text_nonogram}


def hub_text(mode, x):
    lv = list(x.values())
    total = sum(l.count for l in lv)
    first, last = lv[0], lv[-1]
    names = join_words([l.name for l in lv])
    if mode == "classic":
        h, xt = x["hard"], x["extreme"]
        need(max(h.gmin, xt.gmin) <= min(h.gmax, xt.gmax), "classic hub: text says givens of Hard and Extreme overlap")
        return {
            "h1": "Play Sudoku online",
            "title": f"Play Sudoku Online: {len(lv)} Levels, {first.name} to {last.name}",
            "desc": f"New Sudoku puzzles in {len(lv)} levels, made on the spot, plus a {total}-puzzle fixed collection. One solution each, with notes, undo, hints and saved times.",
            "lead": "Pick a level and get a new puzzle, made on the spot. Every grid has exactly one solution.",
            "rating": [
                "We solve each puzzle the way a person would, always with the simplest step that works. The hardest technique it cannot do without decides the level: singles for Easy and Medium, locked candidates and pairs for Hard, triples, fish and small wings for Expert, larger wings and short chains for Master, long chains or a contradiction for Extreme.",
                "Inside that frame, two things count: how many steps the solve takes, and how few moves are open at a time. That is what separates Easy from Medium, which use the same technique.",
                "The number of givens does not decide it. " + (
                    f"Hard and Extreme grids both start with {h.givens} givens" if h.givens == xt.givens else
                    f"Hard grids start with {h.givens} givens and Extreme grids with {xt.givens}") + ", yet the logic is far apart."],
            "related": [("/sudoku-techniques", "Sudoku techniques guide"), ("/printable-puzzles", "Printable puzzles"),
                        ("/daily", "Daily puzzles"), ("/sudoku-solver", "Sudoku solver")],
        }
    if mode == "killer":
        return {
            "h1": "Play Killer Sudoku online",
            "title": f"Play Killer Sudoku Online: {len(lv)} Levels | PuzzleSolver",
            "desc": f"New Killer Sudoku puzzles in {len(lv)} levels, made on the spot, plus a {total}-puzzle fixed collection. One solution each, with notes, undo, hints and saved times.",
            "lead": "Pick a level and get a new Killer Sudoku puzzle, made on the spot. Every grid has exactly one solution.",
            "rating": [
                "Each puzzle is solved step by step, always with the simplest move that works. The hardest move it cannot do without decides the level: cage sums for Easy; the Rule of 45 on one house for Medium; the Rule of 45 on several lines, a digit a cage must contain, or a pair for Hard; virtual cages, triples or wings for Expert.",
                "Within a level, puzzles still differ in the number of steps and in how few moves are open at a time.",
                "Printed digits are not the measure. Only Easy has any. In Medium, Hard and Expert the cages are all you get, apart from the odd one-cell cage whose sum is its digit."],
            "related": [("/killer-sudoku-rule-of-45", "Rule of 45 guide"), ("/killer-sudoku-combinations", "Cage combinations"),
                        ("/printable-killer-sudoku", "Printable Killer Sudoku"), ("/daily", "Daily puzzles")],
        }
    return {
        "h1": "Play Nonograms online",
        "title": f"Play Nonograms Online: {len(lv)} Levels | PuzzleSolver",
        "desc": f"New Nonograms in {len(lv)} levels, made on the spot, plus a {total}-puzzle fixed collection from {first.sizes[0]} to {last.sizes[-1]}. One solution each, with hints and saved times.",
        "lead": f"Pick a level and get a new picture puzzle, made on the spot, from {first.smin} to {last.smax}. Every grid has exactly one solution.",
        "rating": [
            "The first question is what kind of logic a grid needs. Easy, Medium and Hard can be solved by reading one row or column at a time. In Expert and Insane that gets stuck, and you have to assume one cell and look for a contradiction: a few times in Expert, many times in Insane.",
            f"For the first three levels, the length of the solve decides. Call it a pass when you read every line once: a typical grid takes {typical(x['easy'].passes)} passes in Easy, {typical(x['medium'].passes)} in Medium and {typical(x['hard'].passes)} in Hard. For the other two we count lookaheads: typically {x['expert'].meta['lookaheads'][1]:g} in Expert and {x['insane'].meta['lookaheads'][1]:g} in Insane.",
            "Size plays a part, but it does not decide the level alone, and neither does the time a computer needs. That is why the same size can appear on more than one level."],
        "related": [("/how-to-solve-nonograms", "How to solve Nonograms"), ("/nonogram-maker", "Nonogram maker"),
                    ("/printable-puzzles", "Printable puzzles"), ("/nonogram-solver", "Nonogram solver")],
    }


# ---------------------------------------------------------------- html

def jsonld(name, desc, path, date, crumbs):
    graph = [{
        "@type": "CollectionPage", "name": name, "description": desc, "url": SITE + path,
        "datePublished": "2026-12-28", "dateModified": date, "inLanguage": "en",
        "publisher": {"@type": "Organization", "name": "PuzzleSolver", "url": SITE + "/"},
        "isPartOf": {"@type": "WebSite", "name": "PuzzleSolver", "url": SITE + "/"},
    }, {
        "@type": "BreadcrumbList",
        "itemListElement": [{"@type": "ListItem", "position": i + 1, "name": n, "item": SITE + p}
                            for i, (n, p) in enumerate(crumbs)],
    }]
    text = json.dumps({"@context": "https://schema.org", "@graph": graph}, indent=2, ensure_ascii=False)
    return "\n".join("    " + line for line in text.replace("</", "<\\/").splitlines())


def page(title, desc, path, date, version, crumbs, article_attrs, inner):
    need(len(title) <= 60, f"{path}: title has {len(title)} characters")
    need(len(desc) <= 155, f"{path}: description has {len(desc)} characters")
    t, d, url = escape(title), escape(desc), SITE + path
    links = [f'<li><a href="{p}">{n}</a></li>' for n, p in crumbs[:-1]]
    links.append(f'<li><span aria-current="page">{crumbs[-1][0]}</span></li>')
    crumb_html = "\n                    ".join(links)
    hov = 'class="hover:text-indigo-600 transition-colors"'
    sm = 'class="g-hide-sm hover:text-indigo-600 transition-colors"'
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <!-- Generated by training/puzzle_gen/build_level_pages.py. Edit the script, not this file. -->
    <meta name="description" content="{d}">
    <meta name="theme-color" content="#4f46e5">
    <link rel="canonical" href="{url}">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="PuzzleSolver">
    <meta property="og:title" content="{t}">
    <meta property="og:description" content="{d}">
    <meta property="og:url" content="{url}">
    <meta property="og:image" content="{SITE}/og-image.png">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="{t}">
    <meta name="twitter:description" content="{d}">
    <meta name="twitter:image" content="{SITE}/og-image.png">
    <title>{t}</title>
    <script id="page-jsonld" type="application/ld+json">
{jsonld(re.sub(r"[:|].*", "", title).strip(), desc, path, date, crumbs)}
    </script>
    <link rel="icon" href="/favicon.ico" sizes="any">
    <link rel="icon" type="image/svg+xml" href="/favicon.svg">
    <link rel="icon" type="image/png" sizes="96x96" href="/icon-96.png">
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
    <link rel="manifest" href="/manifest.webmanifest">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link rel="stylesheet" href="/styles.css?v=20261202">
    <link rel="stylesheet" href="/guide.css?v=20261229">
    <link rel="stylesheet" href="/play.css?v={version}">
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" rel="stylesheet">
</head>
<body class="text-slate-800 antialiased min-h-screen flex flex-col">
    <header class="bg-white/95 backdrop-blur border-b border-slate-200 sticky top-0 z-50">
        <div class="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between gap-4">
            <a href="/" class="flex items-center gap-2 shrink-0 hover:opacity-90 transition-opacity">
                <svg class="w-7 h-7 text-indigo-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z"></path>
                </svg>
                <span class="text-lg font-bold text-slate-800 tracking-tight">Puzzle<span class="text-indigo-600">Solver</span></span>
            </a>
            <nav aria-label="Site navigation" class="flex items-center gap-4 text-sm font-medium text-slate-600">
                <a href="/" {sm}>Solver</a>
                <a href="/daily" {hov}>Daily</a>
                <a href="/play-sudoku" class="text-indigo-600 font-semibold"{' aria-current="page"' if path == "/play-sudoku" else ''}>Play</a>
                <a href="/guides" {hov}>Guides</a>
                <a href="/nonogram-maker" class="g-hide-sm hover:text-indigo-600 transition-colors">Maker</a>
            </nav>
        </div>
    </header>

    <main class="g-main flex-1">
        <article class="g-article" {article_attrs}>
            <nav class="g-crumbs" aria-label="Breadcrumb">
                <ol>
                    {crumb_html}
                </ol>
            </nav>
{inner}
        </article>
    </main>

    <footer class="bg-white border-t border-slate-200 mt-auto">
        <div class="max-w-5xl mx-auto px-4 py-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs sm:text-sm text-slate-500">
            <div>&copy; {date[:4]} <span class="font-semibold text-slate-700">PuzzleSolver</span></div>
            <nav aria-label="Footer navigation" class="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs">
                <a href="/" {hov}>Home</a>
                <a href="/killer-sudoku-solver" {hov}>Killer Sudoku Solver</a>
                <a href="/sudoku-solver" {hov}>Sudoku Solver</a>
                <a href="/nonogram-solver" {hov}>Nonogram Solver</a>
                <a href="/daily" {hov}>Daily Puzzles</a>
                <a href="/play-sudoku" class="text-indigo-600 font-semibold">Play by Level</a>
                <a href="/nonogram-maker" {hov}>Nonogram Maker</a>
                <a href="/printable-puzzles" {hov}>Printable Puzzles</a>
                <a href="/guides" {hov}>Guides</a>
                <a href="/killer-sudoku-combinations" {hov}>Killer Combinations</a>
                <a href="/about" {hov}>About</a>
                <a href="/privacy" {hov}>Privacy</a>
                <a href="/terms" {hov}>Terms</a>
                <a href="/contact" {hov}>Contact</a>
            </nav>
        </div>
    </footer>

    <script src="/play.js?v={version}" defer></script>
</body>
</html>
"""


def feature(mode, lv, compact):
    solver = GAMES[mode]["solver"]
    p = lv.puzzles[0]
    href = f"{solver}#new={lv.key}"
    if compact:
        eyebrow = "Start here"
        title = f"New {lv.name} puzzle"
        facts = "Pick any level below, or start with this one."
        play_label = "Play"
        second_label = "New puzzle"
        hidden_attr = " hidden"
    else:
        eyebrow = "New every time"
        title = f"Play a new {lv.name} puzzle"
        facts = "Made for you in a moment. Always exactly one solution."
        play_label = "Play"
        second_label = f"New {lv.name} puzzle"
        hidden_attr = ""
    return f"""
            <section class="pl-feature{' pl-feature-sm' if compact else ''}"{hidden_attr} data-mode="{mode}" aria-labelledby="next-heading">
                <div class="pl-feature-copy">
                    <p class="pl-eyebrow">{eyebrow}</p>
                    <h2 class="pl-feature-title" id="next-heading">{title}</h2>
                    <p class="pl-feature-facts">{facts}</p>
                </div>
                <div class="pl-actions">
                    <a class="g-btn pl-play" href="{href}">{play_label}</a>
                    <a class="g-btn-secondary pl-second" hidden href="{href}">{second_label}</a>
                </div>
                <p class="pl-feature-meta" aria-live="off">&nbsp;</p>
                <a class="pl-board is-example" href="{href}" tabindex="-1" aria-hidden="true">{board_svg(mode, p)}<span class="pl-example-tag">Example</span></a>
            </section>
"""


def tech_label(name):
    """Rows and columns, and the number of leftover cells, make one entry per band width."""
    m = re.match(r"Rule of 45 \((\d) (?:rows|columns)", name)
    return f"Rule of 45 ({m[1]} lines)" if m else name


def tech_section(lv):
    merged = Counter()
    for name, n in lv.tech.items():
        merged[tech_label(name)] += n
    items = merged.most_common()
    if lv.mode == "nonogram":
        return ""
    if len(items) < 2 or all(t in SINGLES for t, _ in items):
        return ""
    shown, rest = (items, []) if len(items) <= 9 else (items[:8], items[8:])
    top = max(n for _, n in items)
    rows = []
    for name, n in shown:
        note = next((txt for pat, txt in TECH_NOTES if re.search(pat, name)), "")
        note = f'<span class="pl-tech-note">{note}</span>' if note else ""
        rows.append(f'                    <li><span class="pl-tech-name">{escape(name)}</span><span class="pl-tech-n">{n}</span>'
                    f'<span class="pl-tech-bar" aria-hidden="true"><span style="width:{100 * n / top:.0f}%"></span></span>{note}</li>')
    if rest:
        n = sum(c for _, c in rest)
        rows.append(f'                    <li><span class="pl-tech-name">Other</span><span class="pl-tech-n">{n}</span>'
                    f'<span class="pl-tech-bar" aria-hidden="true"><span style="width:{min(100, 100 * n / top):.0f}%"></span></span></li>')
    return f"""
                <h2>Hardest step in each puzzle</h2>
                <p>For the {lv.count} puzzles in the collection: solve each one with the simplest step that works at every point, and this is the hardest one you meet:</p>
                <ul class="pl-tech">
{chr(10).join(rows)}
                </ul>
"""


def words(html):
    return len(re.sub(r"&\w+;", " ", re.sub(r"<[^>]+>", " ", html)).split())


def tail(mode, scope, related):
    rel = "\n".join(f'                    <li><a href="{h}">{t}</a></li>' for h, t in related)
    return f"""
            <div class="ad-slot" data-ad-slot hidden></div>

            <section class="g-related" aria-labelledby="related-heading">
                <h2 id="related-heading">Related pages</h2>
                <ul>
{rel}
                </ul>
            </section>

            <div class="pl-clear-wrap">
                <button type="button" class="pl-clear" hidden>{scope}</button>
            </div>"""


def level_page(mode, lv, x, txt, args):
    game = GAMES[mode]
    adj = f"{lv.name} {game['name']}"
    title = f"{adj}: A New Puzzle Every Time | PuzzleSolver"
    levels = "\n".join(
        f'                <a href="{o.path}"{" aria-current=" + chr(34) + "page" + chr(34) if o is lv else ""}>'
        f'<span class="pl-lv-name">{o.name}</span></a>'
        for o in x.values())
    multi = mode == "nonogram" and len(lv.sizes) > 1
    tiles = []
    for n, p in enumerate(lv.puzzles, 1):
        z = f' <span class="pl-z">{len(p["p"][0])}&times;{len(p["p"])}</span>' if multi else ""
        tiles.append(f'                    <a class="pl-tile" href="{game["solver"]}#play={lv.key}-{n}" data-n="{n}"><span class="pl-n">{n}</span>{z}</a>')
    body, body_words = [], 0
    for head, paras in txt["body"]:
        body.append(f"                <h2>{head}</h2>\n" + "\n".join(f"                <p>{q}</p>" for q in paras))
        body_words += sum(map(words, paras))
    need(150 <= body_words <= 300, f"{lv.path}: text has {body_words} words")
    need(2 <= len(txt["faq"]) <= 3, f"{lv.path}: 2 or 3 FAQ items")
    faq = "\n".join(f"""                    <details>
                        <summary>{q}</summary>
                        <p>{a}</p>
                    </details>""" for q, a in txt["faq"])
    guide_page = txt["guide"][0].split("#")[0]
    guide_name = {"/sudoku-techniques": "Sudoku techniques", "/killer-sudoku-rule-of-45": "Rule of 45",
                  "/how-to-solve-nonograms": "How to solve Nonograms"}[guide_page]
    keys = list(x)
    i = keys.index(lv.key)
    near = [x[keys[j]] for j in (i + 1, i - 1) if 0 <= j < len(keys)]
    related = [(txt["guide"][0], f"{guide_name}: {txt['guide'][1]}")]
    related += [(o.path, f"{o.name} {game['name']}") for o in near] + [(game["hub"], f"All {game['noun']} levels")]
    if len(related) < 4:
        related.append(("/daily", "Daily puzzles"))
    what = "Nonograms" if mode == "nonogram" else "puzzles"
    inner = f"""
            <h1>{adj}</h1>
            <p class="g-lead pl-lead">{txt['lead']}</p>

            <nav class="pl-levels" data-levels="{len(x)}" aria-label="{game['noun']} levels">
{levels}
            </nav>
{feature(mode, lv, False)}
            <section class="pl-level" aria-labelledby="all-heading">
                <h2 id="all-heading">Puzzle collection</h2>
                <p>{lv.count} fixed {lv.key} {what}, the same for everyone. {lv.intro()} Solved puzzles get a check mark and your best time{', and show their picture' if mode == 'nonogram' else ''}.</p>
                <div class="pl-collection-bar">
                    <progress class="pl-bar" max="{lv.count}" value="0" aria-label="{lv.name} collection puzzles solved"></progress>
                    <p class="pl-count">0 of {lv.count} solved</p>
                    <a class="g-btn-secondary pl-random" href="{game['solver']}#play={lv.key}-{lv.count // 2 + 1}">Random unsolved</a>
                </div>
                <div class="pl-grid" data-mode="{mode}" data-level="{lv.key}" data-total="{lv.count}">
{chr(10).join(tiles)}
                </div>
            </section>

            <section class="pl-info">
{chr(10).join(body[:2])}
{txt.get("example", "")}{chr(10).join(body[2:])}
{size_section(lv)}{tech_section(lv)}
                <h2>Questions about this level</h2>
                <div class="g-faq">
{faq}
                </div>
            </section>
{tail(mode, f"Clear my {lv.name} progress", related)}"""
    crumbs = [("Home", "/"), (game["hub_name"], game["hub"]), (lv.name, lv.path)]
    attrs = article_attrs(mode, x, f' data-level="{lv.key}"')
    return page(title, txt["desc"], lv.path, args.date, args.version, crumbs, attrs, inner), body_words


def article_attrs(mode, x, extra=""):
    totals = ",".join(f"{l.key}:{l.count}" for l in x.values())
    return f'data-play="{mode}" data-levels="{totals}"{extra}'


def old_anchor_map(x, alias):
    """Old size anchors (/play-nonograms#10x10) -> level that got most of that size."""
    out = {}
    for size in OLD_SIZES:
        if alias.get(size):
            c = Counter(a.rsplit("-", 1)[0] for a in alias[size])
        else:
            c = Counter({k: dict(lv.size_counts).get(size, 0) for k, lv in x.items()})
        best = max(x, key=lambda k: c.get(k, 0))
        need(best in x, f"alias points to an unknown level: {best}")
        out.setdefault(best, []).append(size)
    return out


def hub_page(mode, x, txt, alias, args):
    game, t = GAMES[mode], hub_text(mode, x)
    lv = list(x.values())
    total = sum(l.count for l in lv)
    switch = "\n".join(
        f'                <a href="{GAMES[g]["hub"]}"{" aria-current=" + chr(34) + "page" + chr(34) if g == mode else ""}>{n}</a>'
        for g, n in (("classic", "Sudoku"), ("killer", "Killer Sudoku"), ("nonogram", "Nonogram")))
    anchors = old_anchor_map(x, alias) if mode == "nonogram" else {}
    cards = []
    for i, l in enumerate(lv, 1):
        old = "".join(f'<span class="pl-anchor" id="{s}"></span>' for s in anchors.get(l.key, []))
        meter = "".join(f'<i{" class=" + chr(34) + "on" + chr(34) if j <= i else ""}></i>' for j in range(1, len(lv) + 1))
        cards.append(f"""                <li class="pl-rung" id="{l.key}" data-level="{l.key}" data-total="{l.count}">{old}
                    <span class="pl-meter" aria-hidden="true">{meter}</span>
                    <div class="pl-rung-copy">
                        <h3><a href="{l.path}">{l.name}</a></h3>
                        <p>{txt[l.key]['hub']}</p>
                        <p class="pl-rung-facts">{l.facts()}</p>
                    </div>
                    <div class="pl-rung-progress" hidden>
                        <progress class="pl-bar" max="{l.count}" value="0" aria-label="{l.name} collection puzzles solved"></progress>
                        <span class="pl-count">Numbered puzzles solved: 0 of {l.count}</span>
                    </div>
                    <a class="g-btn pl-rung-play" href="{game['solver']}#new={l.key}">Play {l.name}</a>
                </li>""")
    rating = "\n".join(f"                <p>{q}</p>" for q in t["rating"])
    nonogram_origin = (
        '\n                <p>New Nonograms show shapes drawn by the program and have no name. The named pictures are in the collection.</p>'
        if mode == "nonogram" else ""
    )
    maker_cta = "" if mode != "nonogram" else """
            <aside class="g-cta">
                <p>Have a picture in mind? Turn it into a puzzle and send it to a friend.</p>
                <a class="g-btn-secondary" href="/nonogram-maker">Make your own Nonogram</a>
            </aside>
"""
    inner = f"""
            <h1>{t['h1']}</h1>
            <p class="g-lead pl-lead">{t['lead']}</p>

            <nav class="pl-switch" aria-label="Choose puzzle type">
{switch}
            </nav>
{feature(mode, lv[0], True)}
            <section class="pl-ladder-wrap" aria-labelledby="levels-heading">
                <h2 id="levels-heading">Choose a level</h2>
                <ol class="pl-ladder">
{chr(10).join(cards)}
                </ol>
            </section>
{maker_cta}
            <section class="pl-info" aria-labelledby="rating-heading">
                <h2 id="rating-heading">How levels are decided</h2>
{rating}
                <h2>Where the puzzles come from</h2>
                <p>When you pick a level, your browser builds a grid and solves it step by step, the way a person would. The grid is kept only if it has exactly one solution and needs the kind of step its level promises. This usually takes less than a second.</p>
                <p>If your device takes too long, you get a puzzle from the collection that has been turned, mirrored or renumbered, so it still fits the level.</p>
                <p>The collection on each level page holds fixed puzzles that everyone gets, handy for comparing times with a friend.</p>{nonogram_origin}
                <h2>Your progress</h2>
                <p>Solved puzzles and best times are stored in this browser only. They do not move to other devices, and clearing the browser data removes them. The timer can be hidden while you play.</p>
            </section>
{tail(mode, f"Clear my {game['noun']} progress on all levels", t['related'])}"""
    crumbs = [("Home", "/"), (game["hub_name"], game["hub"])]
    return page(t["title"], t["desc"], game["hub"], args.date, args.version, crumbs, article_attrs(mode, x), inner)


# ---------------------------------------------------------------- main

def load(args, mode):
    base = Path(args.data_dir) / DATA_SUBDIR[mode] if args.data_dir else ROOT / "web" / "play-packs"
    pack = Path(getattr(args, mode) or base / f"{PACK_FILE[mode]}.json")
    meta = getattr(args, "meta_" + mode)
    if not meta:
        meta = base / "meta.json" if args.data_dir else HERE / f"meta_{mode}.json"
    data = json.loads(pack.read_text(encoding="utf-8"))
    missing = [k for k in GAMES[mode]["levels"] if not data["levels"].get(k)]
    need(not missing, f"{pack}: no puzzles for {', '.join(missing)}")
    raw = Path(meta).read_text(encoding="utf-8")
    levels = json.loads(raw)
    need(not [k for k in GAMES[mode]["levels"] if k not in levels], f"{meta}: level missing")
    x = {k: Level(mode, k, data["levels"][k], levels[k]) for k in GAMES[mode]["levels"]}
    cross_check(x, levels, str(meta))
    kept = HERE / f"meta_{mode}.json"
    if not args.check and Path(meta).resolve() != kept:
        kept.write_text(raw, encoding="utf-8", newline="\n")
    print(f"{mode}: {pack} (checked against {meta})")
    return x, data.get("alias") or {}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir")
    for mode in GAMES:
        ap.add_argument("--" + mode)
        ap.add_argument("--meta-" + mode)
    ap.add_argument("--out", default=str(ROOT / "web"))
    ap.add_argument("--date", default="2026-12-28", help="dateModified in the structured data")
    ap.add_argument("--version", default="20261231c", help="cache buster for play.css and play.js")
    ap.add_argument("--check", action="store_true", help="build everything, write nothing")
    args = ap.parse_args()

    pages = {}
    for mode in GAMES:
        x, alias = load(args, mode)
        txt = TEXT[mode](x)
        pages[GAMES[mode]["hub"]] = hub_page(mode, x, txt, alias, args)
        for key, lv in x.items():
            pages[lv.path], n = level_page(mode, lv, x, txt[key], args)
            unknown = [t for t in lv.tech if t not in SINGLES and not any(re.search(p, t) for p, _ in TECH_NOTES)]
            print(f"  {lv.path}: {lv.count} puzzles, {n} words" + (f", no note for {unknown}" if unknown else ""))
    for field in ("<title>", '<meta name="description"'):
        seen = Counter(line for html in pages.values() for line in html.splitlines() if field in line)
        need(max(seen.values()) == 1, f"{field} is not unique across the pages")
    if not args.check:
        out = Path(args.out)
        for path, html in pages.items():
            (out / f"{path[1:]}.html").write_text(html, encoding="utf-8", newline="\n")
    print(f"{len(pages)} pages " + ("checked" if args.check else f"written to {args.out}"))


if __name__ == "__main__":
    try:
        main()
    except (BuildError, OSError, KeyError, ValueError) as err:
        sys.exit(f"build stopped: {type(err).__name__}: {err}")
