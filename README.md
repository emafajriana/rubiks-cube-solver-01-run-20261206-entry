# Rubik's Cube Solver — make.fun

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/emafajriana/rubiks-cube-solver-01-run-20261206-entry/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/emafajriana/rubiks-cube-solver-01-run-20261206-entry/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A fast two-phase Rubik's Cube solver for the [make.fun bounty](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): one program answers 10 scrambled cubes per set, each with a move string as short as possible in the half-turn metric.

## Practice score

**667,388** on the kit's practice set (house baseline two-phase 1.0.0: **585,405**), all 10 cubes answered. Mean solution length ~19.7 moves; a 20-cube fuzz at the real 60M-node budget solved 20/20 with mean 18.85 moves, 0 invalid. One run takes ~22 s of the 60 s wall on a single CPU, deterministic (two executions write the same bytes).

## How it works

Own Kociemba two-phase implementation in a single `main.ts` (plain JavaScript, stdlib only, nothing installed):

- **Cubie model** with the kit's facelet order and move tables, verified byte-identical to the kit's `cube.mjs`.
- **Phase 1** (IDA\* to the G1 subgroup): twist (2,187), flip (2,048), slice position (495). Pruned by exact pair tables twist×slicePos and flip×slicePos (~1M states each) — the max of the singles is too weak, and the pair tables are what make the phase-1 tree tractable.
- **Phase 2** (IDA\* inside G1): corner (20,160), edge (20,160), slice order (24), plus a corner-permutation parity bit — the parity is load-bearing, because corner6/edge6 are blind to a swap of the two untracked corners/edges. Pruned by exact pair tables corner×slice and edge×slice.
- **Node budget** 60M per cube, cap 22 moves, with a per-attempt phase-2 cap (500k nodes): one bad G1 state used to burn the whole budget in phase 2 and leave a cube unsolved. A first-solution fallback (cap 26, 20M nodes) answers any cube the primary misses. After the primary pass, a bounded second pass at phase-1 depth 13 only (10M nodes, cap = best length − 1) keeps an answer only when strictly shorter — the primary search is exhaustive for d1 ≤ 12, so a shorter answer can only hide at d1 = 13+.
- **Self-check**: every solution is verified to solve its cube before it is written; an empty answer never aborts the run.

Tables are built at start-up by BFS (no lookup tables shipped, so the repo stays small). The driver reads `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` (falling back to `/input` / `/output`), writes one `solution.txt` per instance, and never reads the wall clock.

## Files

- `main.ts` — the whole solver
- `LICENSE` — MIT
- `.makefun/owner.json` — payout wallet
