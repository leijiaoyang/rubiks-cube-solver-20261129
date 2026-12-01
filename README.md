# CubeSolver — a two-phase Rubik's Cube solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/leijiaoyang/rubiks-cube-solver-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/leijiaoyang/rubiks-cube-solver-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

Entry for the make.fun bounty
[Build the best Rubik's Cube solver, 29 November 2026](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
($175, 50 places paid, entries close 2 December 2026 20:00 CST).

**CubeSolver** is an original implementation of Herbert Kociemba's two-phase
algorithm, written from first principles: its own cubie model, coordinates,
move tables, pruning tables and search. No code is copied from any existing
solver. One run answers all 10 cubes of a set in about 17 seconds on one CPU.

## How it works

Each cube is a 54-letter facelet string (Kociemba order U, R, F, D, L, B).
The solver answers with a move string in the half-turn metric (U, U2 and U'
each count one move), as short as it can find.

- **Phase 1** reaches the subgroup G1 (all corners and edges oriented,
  UD-slice edges in the slice) by IDA\* over the coordinates
  (twist, flip, slice), pruned by the combined (twist, slice) and
  (flip, slice) tables.
- **Phase 2** solves inside G1 using only U, U2, U', D, D2, D', R2, F2, L2,
  B2, by IDA\* over (corner permutation, UD-edge permutation, slice
  permutation), pruned by the combined (corner, slice) and (edge, slice)
  tables.
- Unlike a first-solution solver, it keeps searching for shorter solutions:
  for each phase-1 depth it collects phase-1 solutions spread over all first
  moves, tries the most promising ones first (smallest phase-2 lower bound),
  and keeps the shortest total found.
- All budgets are **node counts, never the wall clock**, so two runs produce
  byte-identical outputs. The whole set shares one node pool, which bounds
  the worst-case wall time (60 s budget) no matter how hard the drawn cubes
  are. No network, no clock reads.

## Results on the kit's practice set

| cube | par | moves | points |
|------|-----|-------|--------|
| i001 | 14  | 16    | 812.5  |
| i002 | 15  | 20    | 650.0  |
| i003 | 14  | 20    | 592.0  |
| i004 | 14  | 21    | 555.6  |
| i005 | 16  | 19    | 767.3  |
| i006 | 14  | 20    | 592.0  |
| i007 | 14  | 20    | 592.0  |
| i008 | 15  | 19    | 698.6  |
| i009 | 16  | 20    | 712.0  |
| i010 | 15  | 20    | 650.0  |

Score **662,198** (mean 662.2 points per cube, average 19.5 moves). The house
baseline (make.fun's own two-phase 1.0.0, first solution ≤ 22 moves) scores
**564,967** on the same set (21–22 moves).

## Run it

```sh
node main.ts            # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

Node 22. The file is plain JavaScript in a `.ts` file, so there is nothing to
install and no type-stripping edge cases. `MAKEFUN_INPUT_DIR` /
`MAKEFUN_OUTPUT_DIR` override the input/output directories for local testing.

## Files

- `main.ts` — the whole solver: cube model, coordinates, tables, search, driver.
- `LICENSE` — MIT.
