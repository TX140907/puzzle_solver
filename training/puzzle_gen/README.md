# Puzzle levels: how difficulty works and how the packs were made

Offline tools only (not in the Docker image, not used by the site at run time). Output: `web/play-packs/*.json`
and the 18 static pages `/play-*`, `/easy-sudoku` ... `/insane-nonograms`.

## Rating rule
1. **Hardest technique a puzzle requires** decides the level. A grader always uses the simplest technique that
   makes progress; a harder tier is tried only when everything below it is stuck. Eliminations never undo each
   other, so the required tier does not depend on the order of steps.
2. **Effort score `d`** sorts puzzles inside a level: the sum of step weights, higher when few moves are open.
3. The number of givens is not used as a measure of difficulty, except to separate Easy and Medium Sudoku
   (both need only singles).

| Game | Level | Requires |
|---|---|---|
| Sudoku | easy | singles, 37-38 givens, about 11 open moves per round |
| | medium | singles, 29-31 givens, about 7 open moves per round |
| | hard | locked candidates, pairs |
| | expert | triples, X-Wing, Skyscraper, XY-Wing, Swordfish |
| | master | XYZ-Wing, W-Wing, X-Chain, XY-Chain, AIC with at most 5 strong links |
| | extreme | longer AIC, or a contradiction chain (one assumed candidate, then singles only) |
| Killer | easy | givens, cage combinations |
| | medium | no givens, Rule of 45 on one house |
| | hard | Rule of 45 over 2-3 lines, a digit every option of a cage contains, locked candidates or pairs |
| | expert | at least 3 steps with virtual cages, triples, Skyscraper or XY-Wing |
| Nonogram | easy, medium, hard | one line at a time; sorted by `d` (size, sweeps, open lines) |
| | expert | a few lookaheads: assume one cell, follow line logic to a contradiction |
| | insane | 25x25 with many lookaheads (14+ in the grader's order), never nested, at most 14 lines each |

Why not search nodes: in arXiv 2608.23300 SAT solver effort did not correlate with the difficulty people
reported for Nonograms; ambiguity and guessing did. The idea "hardest step plus number and narrowness of steps"
follows Sudoku Explainer, HoDoKu, SudokuWiki and Pelanek (arXiv 1403.7373). Weights are our own choice; no
player data was used.

Lessons from the review of the first Killer grading: the Rule of 45 must use the cells that are still open (a partly
filled cage counts as a smaller cage), otherwise puzzles look harder than they are for a person; and "this cage must
contain X" is as easy as locked candidates, so it belongs to hard.

## New puzzles in the browser
`web/gen-classic.js`, `web/gen-killer.js`, `web/gen-nonogram.js` are ports of the three C++ tools below. They run in Web
Workers; `app.js` starts them for `#new=LEVEL` (several workers, different seeds, first valid puzzle wins) and checks the
result again. After 8 s (12 s on small phones) a collection puzzle is turned, mirrored or renumbered instead.
Interface: worker message `{id, cmd:"gen", level, seed, maxMs}` or `{id, cmd:"grade", puzzle}`; without a worker
`PuzzleGenClassic/Killer/Nonogram.gen(level, seed, maxMs)` and `.grade(puzzle)`. The same seed gives the same puzzle.
Keep weights, order of techniques and limits in step with the C++ files: `grade` must return the stored `k` and `d` of
every puzzle in `web/play-packs` (checked for all 640; Master names excepted, see the end). When a gen file changes, raise
`GEN_SCRIPT_VERSION` in app.js.

## Files
- `classic_gen.cpp` generator + grader (`gen LEVEL SEED SECONDS WANT`, `grade`), `build_classic.py` selects the pack.
- `killer_gen.cpp` generator + grader (`gen LEVEL SEED SECONDS`, `grade`, `trace`).
- `nono_grade.cpp` grader + picture tuner (`grade`, `tune`): changes a few edge pixels until a picture reaches a tier.
- `verify_classic.py PACK`, `verify_killer.py [PACK]`, `verify_nono.py [PACK]`: independent checks (rules, one
  solution, counts); they share no solver code with the generators. The Killer check takes 1-3 minutes.
- `build_level_pages.py`: writes the 18 pages from the packs. **Rerun it after any change to a pack.**

Build: `g++ -O3 -std=c++17 -static classic_gen.cpp -o classic_gen` (same for the others; keep binaries out of git).

## Rules when changing packs
- Every puzzle: one solution, solvable by the in-app hint engine without its fallback hint.
- Position = public number (`#play=hard-12`) and key of saved progress: append, do not reorder.
- Old Nonogram size links (`#play=10x10-3`) go through `alias` in `nonogram.json`.
- `k` of the Master Sudoku puzzles is the name the in-app hint engine shows (7 differed in name, not in tier, from the grader).
- `build_level_pages.py` needs `worked_examples.py`, `nonogram_stats.py` and `meta_*.json` beside it; it stops with a
  message when a pack no longer supports a sentence in the page text.
