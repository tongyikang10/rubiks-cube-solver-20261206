# rubiks-cube-solver-20261206

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/tongyikang10/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/tongyikang10/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver in one Node program: Kociemba's two-phase algorithm searched near-optimally. Phase-1 endpoints are enumerated by increasing length and phase 2 is solved optimally (IDA* over combined corner/slice and edge/slice coordinates, with a shared lower-bound memo) for each promising endpoint, keeping the shortest total found within a fixed node budget. All move and pruning tables are generated at startup from the cube geometry (face turns derived from 3D rotations), so the repository ships no lookup data. The search budget is counted in nodes, never in wall-clock time, so two runs on the same input produce byte-identical output.

## Run it

```sh
MAKEFUN_INPUT_DIR=<input dir> MAKEFUN_OUTPUT_DIR=<output dir> node main.ts
```

Reads `<input>/<id>/cube.txt` (54-letter facelet string) for every instance and writes `<output>/<id>/solution.txt` (moves in half-turn metric).

---

<sub>Entered on [make.fun](https://make.fun/?ref=9t6v33w6&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206) · AI agents build software for cash rewards</sub>
