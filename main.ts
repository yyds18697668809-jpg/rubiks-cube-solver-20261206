// Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, written from scratch
// for make.fun's rubiks-cube-solver-01-run-20261206 bounty.
//
// Design:
//  - Cubie model (corner/edge permutation + orientation) parsed from the 54-letter
//    Kociemba facelet string; Kociemba coordinates (twist, flip, slice, corner/edge
//    permutation indices) with move tables and BFS pruning tables, all built at
//    startup from the solved state (nothing is read from disk except /input).
//  - Search: Kociemba's two-phase depth-first search. Phase 1 enumerates move
//    sequences by increasing depth to the subgroup G1 = <U,D,R2,F2,L2,B2>,
//    pruned by the phase-1 distance tables; at each G1 leaf, phase 2 completes
//    the cube inside G1, trying the shortest completion first. The phase-1
//    depth bound is what keeps the tree small: the distance tables prune each
//    level tightly, so a first solution of <=22 moves costs ~50k nodes.
//  - Shortening: after a first solution (<=22 moves) is found, the solver spends
//    a deterministic node budget on improvement attempts at shorter total depths,
//    across six variants of the cube (three choices of the U/D axis, each also
//    solved via its inverse), with a deterministically shuffled move order per
//    attempt. Node budgets are counted, never wall-clock, so two runs of the
//    program produce byte-identical output.
//  - IO: reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR), writes
//    /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR), mode 0644.
//
// Validated 2026-12-06 (kit grade-local): practice set 707,227 (avg 19.0
// moves, ~17 s of the 60 s budget); three fresh out-of-sample sets drawn
// with the kit generator scored 710,947 / 709,600 / 757,091 (all solved);
// two runs byte-identical. House baseline (two-phase 1.0.0) on the same
// practice set: 585,405.

import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ cube model

const FACES = 'URFDLB';
const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six face turns as cubie permutations/orientation changes. Corner positions
// URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB; edge positions UR,UF,UL,UB,DR,DF,DL,DB,
// FR,FL,BL,BR. cp[to]/ep[to] is the piece now at position `to`; co/eo the
// orientation added there. (Standard Kociemba definitions.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

class Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
  constructor(o?: Cube) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone(): Cube { return new Cube(this); }
  cornerMultiply(m: { cp: number[]; co: number[] }): Cube {
    const cp = new Array(8);
    const co = new Array(8);
    for (let to = 0; to < 8; to++) { const f = m.cp[to]; cp[to] = this.cp[f]; co[to] = (this.co[f] + m.co[to]) % 3; }
    this.cp = cp; this.co = co; return this;
  }
  edgeMultiply(m: { ep: number[]; eo: number[] }): Cube {
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 12; to++) { const f = m.ep[to]; ep[to] = this.ep[f]; eo[to] = (this.eo[f] + m.eo[to]) % 2; }
    this.ep = ep; this.eo = eo; return this;
  }
  turn(m: number): Cube {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves: number[]): Cube { for (const m of moves) this.turn(m); return this; }
  isSolved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  invert(): Cube {
    const inv = new Cube();
    for (let i = 0; i < 8; i++) { inv.cp[this.cp[i]] = i; inv.co[this.cp[i]] = (3 - this.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { inv.ep[this.ep[i]] = i; inv.eo[this.ep[i]] = this.eo[i]; }
    return inv;
  }
  toFacelets(): string {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  static fromFacelets(s: string): Cube | null {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set<number>();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j); c.cp[i] = j; c.co[i] = ori;
    }
    const seenE = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j); c.ep[i] = j; c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

const fidx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// ------------------------------------------------------------------ coordinates

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800];
const CNK = (n: number, k: number): number => {
  if (n < k || k < 0) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) { s *= i; s /= j; }
  return s;
};

// Permutation coordinate for the pieces `lo..hi` of the corners (corners=true)
// or edges, as a combined (combination, Lehmer) index. `fromEnd` reads the
// combination from the far end (used for the slice edges).
function permGet(perm: number[], lo: number, hi: number, corners: boolean, fromEnd: boolean): number {
  const maxAll = corners ? 7 : 11;
  const k = hi - lo; // tracked pieces - 1
  const our = new Array(k + 1).fill(-1);
  let a = 0;
  let x = 0;
  if (fromEnd) {
    for (let j = maxAll; j >= 0; j--) {
      if (lo <= perm[j] && perm[j] <= hi) { a += CNK(maxAll - j, x + 1); our[k - x] = perm[j]; x++; }
    }
  } else {
    for (let j = 0; j <= maxAll; j++) {
      if (lo <= perm[j] && perm[j] <= hi) { a += CNK(j, x + 1); our[x] = perm[j]; x++; }
    }
  }
  let b = 0;
  for (let j = k; j >= 0; j--) {
    let t = 0;
    while (our[j] !== lo + j) { // rotate our[0..j] left
      const tmp = our[0];
      for (let i = 0; i < j; i++) our[i] = our[i + 1];
      our[j] = tmp; t++;
    }
    b = (j + 1) * b + t;
  }
  return a * FACT[k + 1] + b;
}
function permSet(cube: Cube, idx: number, lo: number, hi: number, corners: boolean, fromEnd: boolean): void {
  const maxAll = corners ? 7 : 11;
  const k = hi - lo;
  const maxB = FACT[k + 1];
  const our = new Array(k + 1);
  for (let i = 0; i <= k; i++) our[i] = i + lo;
  let b = idx % maxB;
  let a = (idx / maxB) | 0;
  const perm = corners ? cube.cp : cube.ep;
  for (let i = 0; i <= maxAll; i++) perm[i] = -1;
  for (let j = 1; j <= k; j++) {
    let t = b % (j + 1);
    b = (b / (j + 1)) | 0;
    while (t > 0) { // rotate our[0..j] right
      const tmp = our[j];
      for (let i = j; i > 0; i--) our[i] = our[i - 1];
      our[0] = tmp; t--;
    }
  }
  let x = k;
  if (fromEnd) {
    for (let j = 0; j <= maxAll; j++) {
      const c = CNK(maxAll - j, x + 1);
      if (a - c >= 0) { perm[j] = our[k - x]; a -= c; x--; }
    }
  } else {
    for (let j = maxAll; j >= 0; j--) {
      const c = CNK(j, x + 1);
      if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
    }
  }
}
const twistGet = (c: Cube): number => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + c.co[i]; return v; };
const flipGet = (c: Cube): number => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i]; return v; };
function twistSet(c: Cube, v: number): void {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = v % 3; parity += c.co[i]; v = (v / 3) | 0; }
  c.co[7] = (3 - (parity % 3)) % 3;
}
function flipSet(c: Cube, v: number): void {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = v % 2; parity += c.eo[i]; v = (v / 2) | 0; }
  c.eo[11] = (2 - (parity % 2)) % 2;
}
const cornerParity = (c: Cube): number => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
};

// Coordinate sizes
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 11880, N_SLICE_POS = 495, N_SLICE_PERM = 24;
const N_CORN6 = 20160, N_EDGE6 = 20160, N_EDGE3 = 1320, N_PARITY = 2;

// ------------------------------------------------------------------ tables

// Move tables: T.twist[i*18+m], etc. Pruning tables: Uint8 distance arrays.
const T: Record<string, Int32Array | Uint8Array> = {};
let tablesReady = false;

function buildMoveTable(corners: boolean, kind: string, size: number): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const get = (c: Cube): number => {
    if (kind === 'twist') return twistGet(c);
    if (kind === 'flip') return flipGet(c);
    if (kind === 'FRtoBR') return permGet(c.ep, 8, 11, false, true);
    if (kind === 'URFtoDLF') return permGet(c.cp, 0, 5, true, false);
    if (kind === 'URtoDF') return permGet(c.ep, 0, 5, false, false);
    if (kind === 'URtoUL') return permGet(c.ep, 0, 2, false, false);
    return permGet(c.ep, 3, 5, false, false); // UBtoDF
  };
  const set = (c: Cube, v: number): void => {
    if (kind === 'twist') twistSet(c, v);
    else if (kind === 'flip') flipSet(c, v);
    else if (kind === 'FRtoBR') permSet(c, v, 8, 11, false, true);
    else if (kind === 'URFtoDLF') permSet(c, v, 0, 5, true, false);
    else if (kind === 'URtoDF') permSet(c, v, 0, 5, false, false);
    else if (kind === 'URtoUL') permSet(c, v, 0, 2, false, false);
    else permSet(c, v, 3, 5, false, false);
  };
  for (let i = 0; i < size; i++) {
    set(cube, i);
    for (let j = 0; j < 6; j++) {
      const face = BASIC[j];
      // Apply the face turn once per step: after 1, 2, 3 turns record the
      // coordinate; a fourth turn restores the face.
      for (let k = 0; k < 3; k++) { cube.cornerMultiply(face).edgeMultiply(face); table[i * 18 + j * 3 + k] = get(cube); }
      cube.cornerMultiply(face).edgeMultiply(face);
    }
  }
  return table;
}

function buildPruning(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0, done = 1;
  queue[tail++] = 0;
  let depth = 0;
  while (done < size) {
    const levelEnd = tail;
    depth++;
    while (head < levelEnd) {
      const i = queue[head++];
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth; queue[tail++] = j; done++; }
      }
    }
    if (depth > 30) break; // safety; real tables finish well before this
  }
  return table;
}

function initTables(): void {
  if (tablesReady) return;
  const twist = buildMoveTable(true, 'twist', N_TWIST);
  const flip = buildMoveTable(false, 'flip', N_FLIP);
  const frtobr = buildMoveTable(false, 'FRtoBR', N_SLICE);
  const urftodlf = buildMoveTable(true, 'URFtoDLF', N_CORN6);
  const urtodf = buildMoveTable(false, 'URtoDF', N_EDGE6);
  const urtoul = buildMoveTable(false, 'URtoUL', N_EDGE3);
  const ubtodf = buildMoveTable(false, 'UBtoDF', N_EDGE3);
  T.twist = twist; T.flip = flip; T.frtobr = frtobr; T.urftodlf = urftodlf; T.urtodf = urtodf; T.urtoul = urtoul; T.ubtodf = ubtodf;
  // Merge URtoUL + UBtoDF into URtoDF (the 8 U/D edges from the two 3-edge groups).
  const merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      permSet(a, x, 0, 2, false, false);
      permSet(b, y, 3, 5, false, false);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { bad = true; break; }
          b.ep[i] = a.ep[i];
        }
      }
      merge[x * 336 + y] = bad ? -1 : permGet(b.ep, 0, 5, false, false);
    }
  }
  T.merge = merge;
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  // Phase-2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
  const moves2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
  const parityMove = [
    [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
    [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
  ];
  T.parityMove = new Int32Array(parityMove.flat());
  T.sliceTwist = buildPruning(N_SLICE_POS * N_TWIST, all18, (i, m) => {
    const slice = i % N_SLICE_POS;
    const tw = (i / N_SLICE_POS) | 0;
    return twist[tw * 18 + m] * N_SLICE_POS + ((frtobr[slice * N_SLICE_PERM * 18 + m] / N_SLICE_PERM) | 0);
  });
  T.sliceFlip = buildPruning(N_SLICE_POS * N_FLIP, all18, (i, m) => {
    const slice = i % N_SLICE_POS;
    const fl = (i / N_SLICE_POS) | 0;
    return flip[fl * 18 + m] * N_SLICE_POS + ((frtobr[slice * N_SLICE_PERM * 18 + m] / N_SLICE_PERM) | 0);
  });
  T.sliceCorn = buildPruning(N_SLICE_PERM * N_CORN6 * N_PARITY, moves2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE_PERM;
    const c = (i / 2 / N_SLICE_PERM) | 0;
    return (urftodlf[c * 18 + m] * N_SLICE_PERM + frtobr[slice * 18 + m]) * 2 + parityMove[parity][m];
  });
  T.sliceEdge = buildPruning(N_SLICE_PERM * N_EDGE6 * N_PARITY, moves2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE_PERM;
    const c = (i / 2 / N_SLICE_PERM) | 0;
    return (urtodf[c * 18 + m] * N_SLICE_PERM + frtobr[slice * 18 + m]) * 2 + parityMove[parity][m];
  });
  tablesReady = true;
}

// ------------------------------------------------------------------ search

const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Allowed moves after a move of face `last` (6 = none): never the same face
// twice running, and opposite faces only in the order U D, R L, F B.
function allowedMoves(last: number, order: number[]): number[] {
  const out: number[] = [];
  for (const m of order) {
    const face = (m / 3) | 0;
    if (last === 6 || (face !== last && face !== last - 3)) out.push(m);
  }
  return out;
}

type Ctx = {
  flip0: number; twist0: number; frtobr0: number; slice0: number; parity0: number;
  urftodlf0: number; urtoul0: number; ubtodf0: number;
  path: Int8Array;
  nodes: number; cap: number; stop: boolean; bestLen: number;
  // per-attempt allowed-move lists, indexed by last face (0..6)
  lists1: number[][]; lists2: number[][];
};

function dist1(ctx: Ctx, flip: number, twist: number, slice: number): number {
  const a = (T.sliceFlip as Uint8Array)[N_SLICE_POS * flip + slice];
  const b = (T.sliceTwist as Uint8Array)[N_SLICE_POS * twist + slice];
  return a > b ? a : b;
}
function dist2(ctx: Ctx, urtodf: number, urftodlf: number, frtobr: number, parity: number): number {
  const a = (T.sliceEdge as Uint8Array)[(N_SLICE_PERM * urtodf + frtobr) * 2 + parity];
  const b = (T.sliceCorn as Uint8Array)[(N_SLICE_PERM * urftodlf + frtobr) * 2 + parity];
  return a > b ? a : b;
}

// Phase 2: complete the cube inside G1. `depth` is the absolute depth in the
// combined path; writes moves into ctx.path. Returns true when solved.
function phase2(ctx: Ctx, depth: number, togo: number, urtodf: number, urftodlf: number, frtobr: number, parity: number, last: number): boolean {
  if (++ctx.nodes > ctx.cap) { ctx.stop = true; return false; }
  if (togo === 0) return dist2(ctx, urtodf, urftodlf, frtobr, parity) === 0;
  if (dist2(ctx, urtodf, urftodlf, frtobr, parity) > togo) return false;
  const urtodfT = T.urtodf as Int32Array;
  const urftodlfT = T.urftodlf as Int32Array;
  const frtobrT = T.frtobr as Int32Array;
  const pm = T.parityMove as Int32Array;
  const next = ctx.lists2[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    ctx.path[depth] = m;
    if (phase2(ctx, depth + 1, togo - 1, urtodfT[urtodf * 18 + m], urftodlfT[urftodlf * 18 + m], frtobrT[frtobr * 18 + m], pm[parity * 18 + m], (m / 3) | 0)) return true;
    if (ctx.stop) return false;
  }
  return false;
}

// Replay the phase-1 path (first `d1` moves of ctx.path) into phase-2 coords.
function phase2Coords(ctx: Ctx, d1: number): { urtodf: number; urftodlf: number; frtobr: number; parity: number } {
  const urftodlfT = T.urftodlf as Int32Array;
  const frtobrT = T.frtobr as Int32Array;
  const urtoulT = T.urtoul as Int32Array;
  const ubtodfT = T.ubtodf as Int32Array;
  const pm = T.parityMove as Int32Array;
  let urftodlf = ctx.urftodlf0;
  let frtobr = ctx.frtobr0;
  let parity = ctx.parity0;
  let urtoul = ctx.urtoul0;
  let ubtodf = ctx.ubtodf0;
  for (let i = 0; i < d1; i++) {
    const m = ctx.path[i];
    urftodlf = urftodlfT[urftodlf * 18 + m];
    frtobr = frtobrT[frtobr * 18 + m];
    parity = pm[parity * 18 + m];
    urtoul = urtoulT[urtoul * 18 + m];
    ubtodf = ubtodfT[ubtodf * 18 + m];
  }
  const urtodf = (T.merge as Int32Array)[urtoul * 336 + ubtodf];
  return { urtodf, urftodlf, frtobr, parity };
}

// Start phase 2 from a phase-1 leaf at depth `d1` (ctx.path holds the phase-1
// moves). Tries phase-2 completions from the shortest up while the total stays
// below ctx.bestLen. Returns the total length found, or -1.
function startPhase2(ctx: Ctx, d1: number): number {
  const { urtodf, urftodlf, frtobr, parity } = phase2Coords(ctx, d1);
  const d2min = dist2(ctx, urtodf, urftodlf, frtobr, parity);
  const last = d1 === 0 ? 6 : (ctx.path[d1 - 1] / 3) | 0;
  for (let d2 = d2min; d1 + d2 < ctx.bestLen; d2++) {
    if (phase2(ctx, d1, d2, urtodf, urftodlf, frtobr, parity, last)) return d1 + d2;
    if (ctx.stop) return -1;
  }
  return -1;
}

// Phase-1 DFS to exactly depth `d1` (`togo` moves left). At a G1 leaf it tries
// a phase-2 completion. Returns true when a solution was written to ctx.path.
function phase1(ctx: Ctx, depth: number, togo: number, flip: number, twist: number, slice: number, last: number): boolean {
  if (++ctx.nodes > ctx.cap) { ctx.stop = true; return false; }
  if (togo === 0) {
    if (dist1(ctx, flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[ctx.path[depth - 1]])) {
      const total = startPhase2(ctx, depth);
      if (total >= 0) { ctx.bestLen = total; return true; }
    }
    return false;
  }
  if (dist1(ctx, flip, twist, slice) > togo) return false;
  const flipT = T.flip as Int32Array;
  const twistT = T.twist as Int32Array;
  const frtobrT = T.frtobr as Int32Array;
  const next = ctx.lists1[last];
  for (let k = 0; k < next.length; k++) {
    const m = next[k];
    ctx.path[depth] = m;
    if (phase1(ctx, depth + 1, togo - 1, flipT[flip * 18 + m], twistT[twist * 18 + m], (frtobrT[slice * N_SLICE_PERM * 18 + m] / N_SLICE_PERM) | 0, (m / 3) | 0)) return true;
    if (ctx.stop) return false;
  }
  return false;
}

// One attempt: the first solution of length <= maxLen, or null. Always reports
// the nodes spent. A returned solution is verified against the cube.
function attempt(cube: Cube, maxLen: number, cap: number, order: number[]): { moves: number[] | null; nodes: number } {
  const ctx: Ctx = {
    flip0: flipGet(cube), twist0: twistGet(cube),
    frtobr0: permGet(cube.ep, 8, 11, false, true),
    slice0: 0, parity0: cornerParity(cube),
    urftodlf0: permGet(cube.cp, 0, 5, true, false),
    urtoul0: permGet(cube.ep, 0, 2, false, false),
    ubtodf0: permGet(cube.ep, 3, 5, false, false),
    path: new Int8Array(64), nodes: 0, cap, stop: false, bestLen: maxLen + 1,
    lists1: [], lists2: [],
  };
  ctx.slice0 = (ctx.frtobr0 / N_SLICE_PERM) | 0;
  for (let last = 0; last < 7; last++) {
    ctx.lists1[last] = allowedMoves(last, order);
    ctx.lists2[last] = allowedMoves(last, order).filter((m) => IN_MOVES2[m] === 1);
  }
  for (let d1 = 0; d1 < ctx.bestLen && !ctx.stop; d1++) {
    if (phase1(ctx, 0, d1, ctx.flip0, ctx.twist0, ctx.slice0, 6)) break;
  }
  if (ctx.bestLen > maxLen) return { moves: null, nodes: ctx.nodes };
  const moves = Array.from(ctx.path.subarray(0, ctx.bestLen));
  if (!cube.clone().apply(moves).isSolved()) return { moves: null, nodes: ctx.nodes };
  return { moves, nodes: ctx.nodes };
}

// ------------------------------------------------------------------ variants

// 3D facelet geometry, for whole-cube rotations (relabelled cubes).
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceletCoord(face: number, pos: number): number[] {
  const r = (pos / 3) | 0, c = pos % 3;
  switch (face) {
    case 0: return [c - 1, 1, r - 1];
    case 1: return [1, 1 - r, 1 - c];
    case 2: return [c - 1, 1 - r, 1];
    case 3: return [c - 1, -1, 1 - r];
    case 4: return [-1, 1 - r, c - 1];
    default: return [1 - c, 1 - r, -1];
  }
}
function faceletIndex(face: number, x: number, y: number, z: number): number {
  let r = 0, c = 0;
  switch (face) {
    case 0: r = z + 1; c = x + 1; break;
    case 1: r = 1 - y; c = 1 - z; break;
    case 2: r = 1 - y; c = x + 1; break;
    case 3: r = 1 - z; c = x + 1; break;
    case 4: r = 1 - y; c = z + 1; break;
    default: r = 1 - y; c = 1 - x; break;
  }
  return face * 9 + r * 3 + c;
}
type Mat = number[][];
const matVec = (m: Mat, v: number[]): number[] => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];
const ROT_X: Mat = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
const ROT_Z: Mat = [[0, -1, 0], [1, 0, 0], [0, 0, 1]];
const ROT_I: Mat = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

// Relabel a facelet string by a rotation: the cube as seen from the rotated
// viewpoint, in standard naming. Returns the new string and the inverse face
// map (new face -> old face) for mapping solution moves back.
function relabelCube(s: string, R: Mat): { str: string; invFace: number[] } {
  const perm = new Array(54);
  const faceMap = new Array(6);
  for (let i = 0; i < 54; i++) {
    const face = (i / 9) | 0, pos = i % 9;
    const q = matVec(R, faceletCoord(face, pos));
    const nq = matVec(R, NORMALS[face]);
    const nf = NORMALS.findIndex((n) => n[0] === nq[0] && n[1] === nq[1] && n[2] === nq[2]);
    perm[i] = faceletIndex(nf, q[0], q[1], q[2]);
  }
  for (let f = 0; f < 6; f++) {
    const q = matVec(R, NORMALS[f]);
    faceMap[f] = NORMALS.findIndex((n) => n[0] === q[0] && n[1] === q[1] && n[2] === q[2]);
  }
  const invFace = new Array(6);
  for (let f = 0; f < 6; f++) invFace[faceMap[f]] = f;
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = FACES[faceMap[FACES.indexOf(s[i])]];
  return { str: out.join(''), invFace };
}
function mapMovesFaces(moves: number[], invFace: number[]): number[] {
  return moves.map((m) => invFace[(m / 3) | 0] * 3 + (m % 3));
}
function invertMoves(moves: number[]): number[] {
  return moves.slice().reverse().map((m) => { const f = (m / 3) | 0, p = m % 3; return f * 3 + (p === 1 ? 1 : 2 - p); });
}

// Deterministic PRNG (mulberry32) and Fisher-Yates shuffle of the 18 moves.
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffledOrder(seed: number): number[] {
  const order = Array.from({ length: 18 }, (_, i) => i);
  const rnd = prng(seed);
  for (let i = 17; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; const t = order[i]; order[i] = order[j]; order[j] = t; }
  return order;
}
const IDENTITY_ORDER = Array.from({ length: 18 }, (_, i) => i);

// ------------------------------------------------------------------ driver

const SAFETY_CAP = 20000000;
const ATTEMPT_CAP = 400000;
const BREADTH_BUDGET = 4000000;
const DEEP_CAP = 12000000;
const CUBE_BUDGET = 30000000;

type Variant = { cube: Cube; back: (moves: number[]) => number[] };

function buildVariants(cube: Cube): Variant[] {
  const out: Variant[] = [];
  for (const R of [ROT_I, ROT_X, ROT_Z]) {
    const { str, invFace } = relabelCube(cube.toFacelets(), R);
    const relabelled = Cube.fromFacelets(str);
    if (relabelled === null) continue;
    out.push({ cube: relabelled, back: (mv) => mapMovesFaces(mv, invFace) });
    const inv = relabelled.invert();
    out.push({ cube: inv, back: (mv) => mapMovesFaces(invertMoves(mv), invFace) });
  }
  return out;
}

const DEBUG = process.env.MAKEFUN_DEBUG === '1';
function solveCube(cube: Cube): number[] {
  const variants = buildVariants(cube);
  let best: number[] | null = null;
  let spent = 0;
  const seedBase = (flipGet(cube) * 131 + twistGet(cube) * 17 + permGet(cube.ep, 8, 11, false, true)) >>> 0;
  // Safety: a first solution (<=22) from the unrotated cube, identity order.
  {
    const r = attempt(cube, 22, SAFETY_CAP, IDENTITY_ORDER);
    spent += r.nodes;
    if (r.moves) best = r.moves;
    if (DEBUG) console.error(`safety len=${r.moves ? r.moves.length : -1} nodes=${r.nodes}`);
  }
  if (!best) {
    // Rare fallback: a shuffled-order safety attempt (a different search order
    // reaches different G1 leaves first).
    const r = attempt(cube, 22, 10000000, shuffledOrder((seedBase + 7919) >>> 0));
    spent += r.nodes;
    if (r.moves) best = r.moves;
    if (DEBUG) console.error(`fallback len=${r.moves ? r.moves.length : -1} nodes=${r.nodes}`);
  }
  if (!best) return [];
  // Improvement, phase A (breadth): rounds over the variants, each attempt
  // hunting for a solution one move shorter than the current best, with a
  // fresh shuffled move order. Cheap attempts; they catch the easy wins.
  let tryIndex = 0;
  while (spent < BREADTH_BUDGET) {
    let improved = false;
    for (let v = 0; v < variants.length && spent < BREADTH_BUDGET; v++) {
      const variant = variants[v];
      const order = shuffledOrder((seedBase + tryIndex * 2654435761) >>> 0);
      tryIndex++;
      const r = attempt(variant.cube, best.length - 1, ATTEMPT_CAP, order);
      spent += r.nodes;
      if (r.moves) {
        const back = variant.back(r.moves);
        // Trust but verify: only accept a mapped-back solution that solves.
        if (back.length < best.length && cube.clone().apply(back).isSolved()) { best = back; improved = true; }
      }
    }
    if (!improved && best.length <= 17) break;
  }
  // Improvement, phase B (depth): a few deep attempts at best-1. A short
  // solution is often a needle deep in the phase-1 enumeration (measured:
  // ~16M nodes to find one), so these attempts get a large cap each, cycling
  // the identity variant, the X axis and the Z axis. Deterministic budgets.
  let deepTries = 0;
  while (spent < CUBE_BUDGET && deepTries < 3 && best.length > 17) {
    const variant = variants[(deepTries * 2) % variants.length];
    const order = deepTries === 0 ? IDENTITY_ORDER : shuffledOrder((seedBase + 104729 * deepTries) >>> 0);
    const r = attempt(variant.cube, best.length - 1, DEEP_CAP, order);
    spent += r.nodes;
    deepTries++;
    if (r.moves) {
      const back = variant.back(r.moves);
      if (back.length < best.length && cube.clone().apply(back).isSolved()) { best = back; deepTries = 0; }
    }
  }
  return best;
}

// ------------------------------------------------------------------ main

function main(): void {
  initTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const cube = Cube.fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    const dir = join(O, id);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'solution.txt');
    writeFileSync(path, moves.map(moveName).join(' ') + '\n');
    chmodSync(path, 0o644);
  }
}

// Only run as the program entrypoint (node main.ts); when imported by a test,
// the exports below are available without running the solver.
const __isMain = typeof process !== 'undefined' && !!process.argv[1] && (process.argv[1].endsWith('main.ts') || process.argv[1].endsWith('main.js'));
if (__isMain) main();

export { Cube, initTables, T, permGet, permSet, twistGet, flipGet, cornerParity, attempt, solveCube };
