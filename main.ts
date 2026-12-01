// A Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 29 November 2026"
// (https://make.fun/bounty/rubiks-cube-solver-01-run-20261129).
//
// Herbert Kociemba's two-phase algorithm, implemented from first principles: my own
// cubie model, my own coordinates, move tables, pruning tables and search. No code is
// copied from any existing solver.
//
//   Phase 1: reach the subgroup G1 (all corners and edges oriented, UD-slice edges
//   in the slice) by IDA* over (twist, flip, slice), pruned by the combined
//   (twist,slice) and (flip,slice) tables.
//   Phase 2: solve inside G1 with the moves U, U2, U', D, D2, D', R2, F2, L2, B2,
//   by IDA* over (corner permutation, UD-edge permutation, slice permutation),
//   pruned by the combined (corner,slice) and (edge,slice) tables.
//
// The search keeps going for shorter solutions until the node budget is spent:
// for each phase-1 depth it collects phase-1 solutions spread over all first moves,
// tries the most promising ones first (smallest phase-2 lower bound), and keeps the
// shortest total. All budgets are node counts, never the wall clock, so two runs
// produce byte-identical outputs. The whole set shares one node pool, which bounds
// the worst-case wall time no matter how hard the drawn cubes are.
//
// Usage: node main.ts, reading /input/<id>/cube.txt (or MAKEFUN_INPUT_DIR) and
// writing /output/<id>/solution.txt (or MAKEFUN_OUTPUT_DIR).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Corner positions: 0 URF, 1 UFL, 2 ULB, 3 UBR, 4 DFR, 5 DLF, 6 DBL, 7 DRB.
// Edge positions: 0 UR, 1 UF, 2 UL, 3 UB, 4 DR, 5 DF, 6 DL, 7 DB, 8 FR, 9 FL, 10 BL, 11 BR.
// A face turn is: newCp[i] = oldCp[CSRC[f][i]], newCo[i] = (oldCo[CSRC[f][i]] + CORI[f][i]) % 3,
// and likewise for edges (mod 2). The cycles come from the geometry of a clockwise
// quarter turn as seen looking at the face.
const FACES = 'URFDLB';
const CSRC = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const CORI = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const ESRC = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const EORI = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet indices (0-based) of each corner/edge position, in Kociemba facelet order
// (faces U,R,F,D,L,B, nine facelets each, row by row). From the net diagram.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

class Cube {
  constructor() {
    this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  /** One clockwise quarter turn of face f (0..5). */
  turnFace(f) {
    const cs = CSRC[f], cr = CORI[f], es = ESRC[f], er = EORI[f];
    const cp = this.cp, co = this.co, ep = this.ep, eo = this.eo;
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let i = 0; i < 8; i++) { ncp[i] = cp[cs[i]]; nco[i] = (co[cs[i]] + cr[i]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = ep[es[i]]; neo[i] = (eo[es[i]] + er[i]) % 2; }
    this.cp = ncp; this.co = nco; this.ep = nep; this.eo = neo;
    return this;
  }
  /** Move m = face*3 + power (0 quarter, 1 half, 2 counter-quarter). */
  turn(m) {
    const f = (m / 3) | 0;
    const times = (m % 3) + 1;
    for (let k = 0; k < times; k++) this.turnFace(f);
    return this;
  }
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function Cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) s = (s * (n - i)) / (i + 1);
  return s;
}

// ---------------------------------------------------------------- coordinates
// twist: base-3 number of co[0..6] (0..2186); flip: base-2 of eo[0..10] (0..2047).
// slice: combinadic rank of the positions of the 4 slice-edge pieces (0..494),
// ranked so the solved positions (8,9,10,11) are 0.
// cp: Lehmer code of the corner permutation (0..40319).
// epUD: Lehmer code of the 8 UD-edge pieces in the 8 UD slots (0..40319).
// slicePerm: Lehmer code of the 4 slice-edge pieces in the 4 slice slots (0..23).
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_CP = 40320, N_EP = 40320, N_SP = 24;

function twistOf(co) { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + co[i]; return v; }
function twistTo(co, t) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
function flipOf(eo) { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + eo[i]; return v; }
function flipTo(eo, f) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; s += eo[i]; f = (f / 2) | 0; }
  eo[11] = (2 - (s % 2)) % 2;
}
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  let v = 0;
  for (let j = 0; j < 4; j++) v += Cnk(11 - pos[3 - j], j + 1);
  return v;
}
function sliceTo(ep, s) {
  const q = [];
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (Cnk(p + 1, k) <= rem) p++;
    q.push(p); rem -= Cnk(p, k);
  }
  q.reverse();
  const pos = [11 - q[3], 11 - q[2], 11 - q[1], 11 - q[0]];
  let u = 0;
  for (let i = 0; i < 12; i++) {
    if (pos.includes(i)) ep[i] = 8 + pos.indexOf(i);
    else ep[i] = u++;
  }
}
function permIndex(a, n) {
  let v = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    v = v * (n - i) + c;
  }
  return v;
}
const _avail = new Array(12);
function permTo(a, v, n) {
  for (let i = 0; i < n; i++) _avail[i] = i;
  let len = n;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (v / f) | 0;
    a[i] = _avail[d];
    for (let j = d; j < len - 1; j++) _avail[j] = _avail[j + 1];
    len--;
    v %= f;
  }
}

// ---------------------------------------------------------------- move tables
// Phase 2's moves (10): U U2 U' R2 F2 D D2 D' L2 B2, as 18-move indices.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Allowed next moves after a move of face `last` (6 = start): no face twice in a
// row, and opposite faces only in the order U D, R L, F B.
function nextMoves(moves, faceOf) {
  const out = [];
  for (let last = 0; last <= 6; last++) {
    const list = [];
    for (const m of moves) {
      const f = faceOf(m);
      if (last === 6) { list.push(m); continue; }
      if (f === last) continue;
      if (last >= 3 && f === last - 3) continue;
      list.push(m);
    }
    out.push(Int8Array.from(list));
  }
  return out;
}
const ALL18 = Array.from({ length: 18 }, (_, i) => i);
const NEXT1 = nextMoves(ALL18, (m) => (m / 3) | 0);
const NEXT2 = nextMoves(Array.from({ length: 10 }, (_, i) => i), (s) => (MOVES2[s] / 3) | 0);

// Lean face-turn application on plain arrays (used only while building tables).
function applyFace(cp, co, ep, eo, f, ncp, nco, nep, neo) {
  const cs = CSRC[f], cr = CORI[f], es = ESRC[f], er = EORI[f];
  for (let i = 0; i < 8; i++) { ncp[i] = cp[cs[i]]; nco[i] = (co[cs[i]] + cr[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[es[i]]; neo[i] = (eo[es[i]] + er[i]) % 2; }
}
const _cp = new Array(8), _co = new Array(8), _ep = new Array(12), _eo = new Array(12);
const _cp2 = new Array(8), _co2 = new Array(8), _ep2 = new Array(12), _eo2 = new Array(12);
const _p = new Array(8), _q = new Array(8), _r = new Array(12), _s = new Array(12);
function applyMoveArr(cp, co, ep, eo, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    applyFace(cp, co, ep, eo, f, _p, _q, _r, _s);
    for (let i = 0; i < 8; i++) { cp[i] = _p[i]; co[i] = _q[i]; }
    for (let i = 0; i < 12; i++) { ep[i] = _r[i]; eo[i] = _s[i]; }
  }
}

const T = {};
function initTables() {
  if (T.ready) return;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const idc = [0, 1, 2, 3, 4, 5, 6, 7];
  const ide = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const zero8 = [0, 0, 0, 0, 0, 0, 0, 0];
  const zero12 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

  // Quarter-turn tables per face for each phase-1 coordinate, then compose halves/primes.
  const twistQ = new Int32Array(N_TWIST * 6);
  for (let t = 0; t < N_TWIST; t++) {
    twistTo(co, t);
    for (let i = 0; i < 8; i++) cp[i] = idc[i];
    for (let f = 0; f < 6; f++) {
      for (let i = 0; i < 8; i++) { _cp[i] = cp[i]; _co[i] = co[i]; }
      applyFace(_cp, _co, ide, zero12, f, _cp2, _co2, _ep2, _eo2);
      twistQ[t * 6 + f] = twistOf(_co2);
    }
  }
  const flipQ = new Int32Array(N_FLIP * 6);
  for (let f2 = 0; f2 < N_FLIP; f2++) {
    flipTo(eo, f2);
    for (let i = 0; i < 12; i++) ep[i] = ide[i];
    for (let f = 0; f < 6; f++) {
      for (let i = 0; i < 12; i++) { _ep[i] = ep[i]; _eo[i] = eo[i]; }
      applyFace(idc, zero8, _ep, _eo, f, _cp2, _co2, _ep2, _eo2);
      flipQ[f2 * 6 + f] = flipOf(_eo2);
    }
  }
  const sliceQ = new Int32Array(N_SLICE * 6);
  for (let s = 0; s < N_SLICE; s++) {
    sliceTo(ep, s);
    for (let i = 0; i < 12; i++) eo[i] = 0;
    for (let f = 0; f < 6; f++) {
      for (let i = 0; i < 12; i++) { _ep[i] = ep[i]; _eo[i] = eo[i]; }
      applyFace(idc, zero8, _ep, _eo, f, _cp2, _co2, _ep2, _eo2);
      sliceQ[s * 6 + f] = sliceOf(_ep2);
    }
  }
  const compose18 = (q, size) => {
    const full = new Int32Array(size * 18);
    for (let i = 0; i < size; i++) {
      for (let f = 0; f < 6; f++) {
        const a = q[i * 6 + f];
        const b = q[a * 6 + f];
        const c = q[b * 6 + f];
        full[i * 18 + f * 3 + 0] = a;
        full[i * 18 + f * 3 + 1] = b;
        full[i * 18 + f * 3 + 2] = c;
      }
    }
    return full;
  };
  T.twistMove = compose18(twistQ, N_TWIST);
  T.flipMove = compose18(flipQ, N_FLIP);
  T.sliceMove = compose18(sliceQ, N_SLICE);

  // Corner permutation: quarter-turn tables, then the 10 phase-2 moves by composition
  // (a quarter turn always permutes corners among corner positions, so this is exact).
  const cpQ = new Int32Array(N_CP * 6);
  for (let i = 0; i < N_CP; i++) {
    permTo(cp, i, 8);
    for (let j = 0; j < 8; j++) co[j] = 0;
    for (let f = 0; f < 6; f++) {
      for (let j = 0; j < 8; j++) { _cp[j] = cp[j]; _co[j] = co[j]; }
      applyFace(_cp, _co, ide, zero12, f, _cp2, _co2, _ep2, _eo2);
      cpQ[i * 6 + f] = permIndex(_cp2, 8);
    }
  }
  // UD-edge permutation and slice permutation: built directly for the 10 phase-2
  // moves. (Quarter turns of R/F/L/B are not well-defined on these coordinates --
  // a UD piece can enter the slice -- so they cannot be composed from quarter
  // tables. Phase-2 moves keep UD pieces in UD slots and slice pieces in slice slots.)
  const epMove = new Int32Array(N_EP * 10);
  for (let i = 0; i < N_EP; i++) {
    permTo(ep, i, 8);
    for (let j = 8; j < 12; j++) ep[j] = j;
    for (let j = 0; j < 12; j++) eo[j] = 0;
    for (let s2 = 0; s2 < 10; s2++) {
      for (let j = 0; j < 12; j++) { _ep[j] = ep[j]; _eo[j] = eo[j]; }
      for (let j = 0; j < 8; j++) { _cp[j] = idc[j]; _co[j] = 0; }
      applyMoveArr(_cp, _co, _ep, _eo, MOVES2[s2]);
      epMove[i * 10 + s2] = permIndex(_ep, 8);
    }
  }
  const spMove = new Int32Array(N_SP * 10);
  for (let i = 0; i < N_SP; i++) {
    permTo(_ep, i, 4);
    for (let j = 0; j < 8; j++) ep[j] = j;
    for (let j = 0; j < 4; j++) ep[8 + j] = 8 + _ep[j];
    for (let j = 0; j < 12; j++) eo[j] = 0;
    for (let s2 = 0; s2 < 10; s2++) {
      for (let j = 0; j < 12; j++) { _ep[j] = ep[j]; _eo[j] = eo[j]; }
      for (let j = 0; j < 8; j++) { _cp[j] = idc[j]; _co[j] = 0; }
      applyMoveArr(_cp, _co, _ep, _eo, MOVES2[s2]);
      spMove[i * 10 + s2] = permIndex([_ep[8] - 8, _ep[9] - 8, _ep[10] - 8, _ep[11] - 8], 4);
    }
  }
  const compose2 = (q, size) => {
    const full = new Int32Array(size * 10);
    for (let i = 0; i < size; i++) {
      for (let s2 = 0; s2 < 10; s2++) {
        const m = MOVES2[s2];
        const f = (m / 3) | 0;
        const p = m % 3;
        const a = q[i * 6 + f];
        const b = q[a * 6 + f];
        full[i * 10 + s2] = p === 0 ? a : p === 1 ? b : q[b * 6 + f];
      }
    }
    return full;
  };
  T.cpMove = compose2(cpQ, N_CP);
  T.epMove = epMove;
  T.spMove = spMove;

  // Pruning tables by queue BFS (255 = unreached; every entry a real cube can
  // look up is reached). sliceTwist/sliceFlip: phase 1; cpSlice/epSlice: phase 2.
  const bfs = (size, nMoves, next) => {
    const table = new Uint8Array(size).fill(255);
    const queue = new Int32Array(size);
    let head = 0, tail = 0;
    table[0] = 0; queue[tail++] = 0;
    while (head < tail) {
      const i = queue[head++];
      const d = table[i] + 1;
      for (let m = 0; m < nMoves; m++) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = d; queue[tail++] = j; }
      }
    }
    return table;
  };
  T.sliceTwist = bfs(N_TWIST * N_SLICE, 18, (i, m) => {
    const slice = i % N_SLICE, twist = (i / N_SLICE) | 0;
    return T.twistMove[twist * 18 + m] * N_SLICE + T.sliceMove[slice * 18 + m];
  });
  T.sliceFlip = bfs(N_FLIP * N_SLICE, 18, (i, m) => {
    const slice = i % N_SLICE, flip = (i / N_SLICE) | 0;
    return T.flipMove[flip * 18 + m] * N_SLICE + T.sliceMove[slice * 18 + m];
  });
  T.cpSlice = bfs(N_CP * N_SP, 10, (i, s) => {
    const sp = i % N_SP, cpv = (i / N_SP) | 0;
    return T.cpMove[cpv * 10 + s] * N_SP + T.spMove[sp * 10 + s];
  });
  T.epSlice = bfs(N_EP * N_SP, 10, (i, s) => {
    const sp = i % N_SP, epv = (i / N_SP) | 0;
    return T.epMove[epv * 10 + s] * N_SP + T.spMove[sp * 10 + s];
  });
  T.ready = true;
}

// ---------------------------------------------------------------- the search
// Tuned on the kit's practice set: maxD1 12, 100 phase-1 solutions per first move
// per depth, stop a cube once it reaches 19 moves (further search there rarely pays).
const MAX_D1 = 12;
const PER_FIRST_CAP = 100;
const STOP_LEN = 19;
// One node pool for the whole set: it bounds the worst-case wall time. Each cube
// is guaranteed a reserve (enough for a first solution and more); a cube may take
// up to MAX_PER_CUBE when the pool allows.
const TOTAL_NODE_POOL = 160000000;
const RESERVE_PER_CUBE = 5000000;
const MAX_PER_CUBE = 30000000;

function solveCube(cube, nodeBudget) {
  initTables();
  const flip0 = flipOf(cube.eo);
  const twist0 = twistOf(cube.co);
  const slice0 = sliceOf(cube.ep);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = 23;
  let nodes = 0;
  let stop = false;
  const seen = new Set();

  const dist1 = (flip, twist, slice) => {
    const a = T.sliceFlip[flip * N_SLICE + slice];
    const b = T.sliceTwist[twist * N_SLICE + slice];
    return a > b ? a : b;
  };
  const dist2 = (cpv, epv, sp) => {
    const a = T.cpSlice[cpv * N_SP + sp];
    const b = T.epSlice[epv * N_SP + sp];
    return a > b ? a : b;
  };

  // Phase-2 coordinates of the state reached by the phase-1 prefix in path[0..d1).
  function phase2Coords(d1) {
    const c = new Cube();
    c.cp = cube.cp.slice(); c.co = cube.co.slice(); c.ep = cube.ep.slice(); c.eo = cube.eo.slice();
    for (let i = 0; i < d1; i++) c.turn(path[i]);
    const sp = permIndex([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8], 4);
    return { cp: permIndex(c.cp, 8), ep: permIndex(c.ep, 8), sp };
  }

  function phase2(depth, togo, cpv, epv, sp, last) {
    if (++nodes > nodeBudget) { stop = true; return false; }
    if (togo === 0) return cpv === 0 && epv === 0 && sp === 0;
    if (dist2(cpv, epv, sp) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const s = next[k];
      path[depth] = MOVES2[s];
      if (phase2(depth + 1, togo - 1, T.cpMove[cpv * 10 + s], T.epMove[epv * 10 + s], T.spMove[sp * 10 + s], (MOVES2[s] / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  // Collect phase-1 solutions of length d1, up to PER_FIRST_CAP per first move,
  // so the collected set is spread over the whole first-move fan instead of
  // clustering under one prefix. Each entry carries its phase-2 lower bound.
  function collect(d1) {
    const sols = [];
    let gotThisFirst = 0;
    let abortFirst = false;
    function dfs(depth, togo, flip, twist, slice, last, firstMove) {
      if (++nodes > nodeBudget) { stop = true; return; }
      if (togo === 0) {
        if (flip === 0 && twist === 0 && slice === 0) {
          if (depth > 0 && IN_MOVES2[path[depth - 1]]) return; // belongs in phase 2
          if (depth >= bestLen) return;
          const { cp, ep, sp } = phase2Coords(depth);
          const key = (cp * N_EP + ep) * N_SP + sp;
          if (seen.has(key)) return;
          seen.add(key);
          const d2min = dist2(cp, ep, sp);
          if (depth + d2min >= bestLen) return; // cannot improve
          sols.push({ p1: Array.from(path.subarray(0, depth)), d2min, cp, ep, sp });
          if (++gotThisFirst >= PER_FIRST_CAP) abortFirst = true;
        }
        return;
      }
      if (dist1(flip, twist, slice) > togo) return;
      const next = NEXT1[last];
      for (let k = 0; k < next.length; k++) {
        const m = next[k];
        if (depth === 0 && m !== firstMove) continue;
        path[depth] = m;
        dfs(depth + 1, togo - 1, T.flipMove[flip * 18 + m], T.twistMove[twist * 18 + m], T.sliceMove[slice * 18 + m], (m / 3) | 0, firstMove);
        if (stop || abortFirst) return;
      }
    }
    for (let f = 0; f < 18 && !stop; f++) {
      gotThisFirst = 0;
      abortFirst = false;
      dfs(0, d1, flip0, twist0, slice0, 6, f);
    }
    return sols;
  }

  const h1 = dist1(flip0, twist0, slice0);
  for (let d1 = h1; d1 <= MAX_D1 && d1 < bestLen && !stop; d1++) {
    if (STOP_LEN > 0 && best !== null && bestLen <= STOP_LEN) break;
    const sols = collect(d1);
    // Most promising first: smallest phase-2 lower bound.
    sols.sort((a, b) => a.d2min - b.d2min);
    for (const s of sols) {
      if (stop) break;
      if (d1 + s.d2min >= bestLen) break; // sorted: no later one can improve
      path.set(s.p1, 0);
      const last = d1 === 0 ? 6 : (s.p1[d1 - 1] / 3) | 0;
      for (let d2 = s.d2min; d1 + d2 < bestLen; d2++) {
        if (phase2(d1, d2, s.cp, s.ep, s.sp, last)) {
          best = Array.from(path.subarray(0, d1 + d2));
          bestLen = d1 + d2;
          break;
        }
        if (stop) break;
      }
    }
  }
  return { moves: best, nodes };
}

// ---------------------------------------------------------------- driver
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

initTables();
const ids = readdirSync(I).sort();
let pool = TOTAL_NODE_POOL;
for (let idx = 0; idx < ids.length; idx++) {
  const id = ids[idx];
  const cube = Cube.fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  // This cube's budget: up to MAX_PER_CUBE, but always leave the reserve for
  // every cube still to come, so no cube is left with nothing.
  const remaining = ids.length - idx - 1;
  const budget = Math.max(RESERVE_PER_CUBE, Math.min(MAX_PER_CUBE, pool - RESERVE_PER_CUBE * remaining));
  const { moves, nodes } = solveCube(cube, budget);
  pool -= nodes;
  // An empty move string is valid format (0 points); it only ever happens if a
  // search found nothing, which the reserve makes practically impossible.
  const text = (moves ?? []).map(moveName).join(' ') + '\n';
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text);
}
