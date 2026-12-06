# Rubik's Cube Solver — make.fun `rubiks-cube-solver-01-run-20261206`

![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)
![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Sidiq66/rubiks-cube-solver-01-run-20261206/rank.svg)
![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/Sidiq66/rubiks-cube-solver-01-run-20261206/reward.svg)

A Kociemba two-phase solver for the 3×3×3 cube, written from first
principles in TypeScript (`main.ts`, Node 22, no installs, no network).
It reads each `/input/<id>/cube.txt` (54-letter facelet string, Kociemba
order) and writes `/output/<id>/solution.txt` — one run solves all ten
cubes of a set inside the 60-second wall budget.

## How it works

- **Cubie model** — corners/edges with orientation, all 18 face turns in
  the half-turn metric.
- **Phase 1** — IDA\* over the (twist, flip, slice) coordinates with
  BFS pruning tables (`slice×twist`, `slice×flip`) down to the subgroup
  H = ⟨U, D, R2, L2, F2, B2⟩. Every phase-1 solution found is tried,
  shortest total wins.
- **Phase 2** — IDA\* inside H over (corner permutation, non-slice edge
  permutation, slice-edge order) with **joint** BFS pruning tables
  (corner×slice and edge×slice), which is what makes the search fast
  enough to try thousands of phase-1 solutions per cube.
- **Deterministic** — every budget is a node count, never the wall clock,
  so two executions write identical bytes.

## Practice result (kit's `grade-local`, `--driver process`)

| | this entry | house baseline (two-phase 1.0.0) |
| --- | --- | --- |
| score | **654,122** | 585,405 |
| mean solution length | 20.0 moves | 21.7 moves |
| slowest execution | 7.5 s of 60 s | 1.9 s of 60 s |
| answered / passed | 10 / 10 | 10 / 10 |

Per-instance practice lengths: 21, 20, 20, 21, 19, 20, 21, 18, 20, 20.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see `LICENSE`.
