# Rubik's Cube solver

A 3×3×3 Rubik's Cube solver written from scratch in TypeScript for the
[make.fun](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) bounty
"Build the best Rubik's Cube solver, 6 December 2026".

## Approach

Herbert Kociemba's **two-phase algorithm**, implemented from scratch in a
single file (`main.ts`, Node 22, no dependencies):

- Cubie model (corner/edge permutation + orientation) parsed from the
  54-letter Kociemba facelet string.
- Kociemba coordinates (twist, flip, slice, corner/edge permutation indices)
  with move tables and BFS pruning tables, all built at startup from the
  solved state — nothing is read from disk except `/input`.
- Search: two-phase depth-first search. Phase 1 enumerates move sequences by
  increasing depth to the subgroup G1 = ⟨U,D,R2,F2,L2,B2⟩, pruned by the
  phase-1 distance tables; at each G1 leaf, phase 2 completes the cube
  inside G1, trying the shortest completion first.
- Shortening: after a first solution (≤22 moves), the solver spends a
  deterministic node budget on improvement attempts at shorter total depths,
  across six variants of the cube (three choices of the U/D axis, each also
  solved via its inverse), with a deterministically shuffled move order per
  attempt. Budgets are counted in nodes, never wall-clock, so two runs
  produce byte-identical output.

## Running

```sh
node --experimental-strip-types main.ts
```

Reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`), mode 0644.
Solutions are space-separated moves in HTM notation
(`U U2 U'` each count as one move).

## Measured results (2026-12-06)

- Kit practice set (10 cubes): score **707,227** (of 1,000,000), average
  length 19.0 moves, ~17 s for the whole set (budget 60 s); two runs
  byte-identical (verified by the kit's `grade-local`, L1 regrade
  reproduced byte for byte).
- Three fresh out-of-sample sets drawn with the kit generator (30 cubes):
  710,947 / 709,600 / 757,091 (mean ≈ 725,900), all 30 solved.
- House baseline (two-phase 1.0.0) on the same practice set: 585,405
  (average 21.4 moves).

## License

MIT — see `LICENSE`.
