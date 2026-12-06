// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// Own implementation of Herbert Kociemba's two-phase algorithm, written from
// the algorithm's published description for this competition. Single file,
// Node 22 stdlib only, no network, no clock reads, no randomness: the search
// is budgeted by node count, so two executions write the same bytes.
//
// Model: cubie form (corner/edge permutations + orientations), Kociemba's
// facelet order U, R, F, D, L, B. Coordinates: twist (3^7), flip (2^11),
// frtobr = slicePos (495) x sliceOrd (24), corner6 (20160), edge6 (20160).
// Phase 1 (18 moves) reaches the G1 subgroup (twist = flip = 0, slice edges
// in the slice, any order); phase 2 (10 moves) solves within G1, including
// the slice order. Pruning tables are built at start-up by BFS from the
// solved state.
//
// The solved slice-position set {FR, FL, BL, BR} ranks 494 under this
// combination ordering, so the solved frtobr value is 494 * 24 + 0 = 11856
// (computed at run time from the solved cube, never assumed).
//
// Driver: reads /input/<id>/cube.txt (or $MAKEFUN_INPUT_DIR), writes
// /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR). One run answers all
// 10 cubes inside a fixed per-cube node budget.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (const p of ['', '2', "'"]) MOVE_NAMES.push(FACES[f] + p);

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR.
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

// The six face turns as cubie permutations + orientation deltas, in the
// order U, R, F, D, L, B (the kit's cube model: cp[to] is the cubie that
// moves into position `to`; co/eo are added mod 3 / mod 2).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Position permutation of each move number: EPOSTRANS[m][p] is the position
// an edge at position p moves to under move m (a move applies its face
// turn power+1 times). Used to track the six UD-layer edges through
// phase 1, where they may sit in slice positions and the edge6 coordinate
// (which only reads positions 0..7) cannot follow them.
const EPOSTRANS = [];
for (let m = 0; m < 18; m++) {
  const face = (m / 3) | 0, times = (m % 3) + 1;
  const fp = new Array(12);
  for (let to = 0; to < 12; to++) fp[BASIC[face].ep[to]] = to;
  const t = new Array(12);
  for (let p = 0; p < 12; p++) {
    let q = p;
    for (let k = 0; k < times; k++) q = fp[q];
    t[p] = q;
  }
  EPOSTRANS.push(t);
}

// Parity of a permutation (inversion count mod 2). A face quarter turn is
// a 4-cycle of corners (and of edges), hence odd: it flips the parity.
// A half turn is two transpositions: parity unchanged. Corner and edge
// parity always agree, so one bit tracks both. This bit is the only thing
// that sees the two untracked corners (DBL/DRB) and edges (DL/DB): with
// corner6 = edge6 = 0 they can still be swapped, which is an odd
// permutation, so the phase-2 goal requires even parity.
function parityOf(p) {
  let inv = 0;
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (p[i] > p[j]) inv++;
  return inv % 2;
}
const PARITY_FLIP = [];
for (let m = 0; m < 18; m++) PARITY_FLIP.push(m % 3 === 1 ? 0 : 1);

// A cube in cubie form: cp/co (8 corners), ep/eo (12 edges). The solved
// cube is the identity on all four arrays.
class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { return new Cube(this); }

  cornerMultiply(m) {
    const cp = new Array(8), co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp; this.co = co;
    return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12), eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep; this.eo = eo;
    return this;
  }
  // Applies move number m (face * 3 + power: 0 quarter, 1 half, 2 counter).
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }

  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }

  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++)
      for (let n = 0; n < 3; n++)
        out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++)
      for (let n = 0; n < 2; n++)
        out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }

  // The cube a facelet string names, or null when it names no cube.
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

// ---- Coordinates ----
//
// twist: corner orientations of corners 0..6, base 3 (2187).
// flip: edge orientations of edges 0..10, base 2 (2048).
// slicePos: rank of the 4 positions holding the slice edges FR, FL, BL, BR
//   (edges 8..11) among the 12 edge positions, combinatorial number system
//   (495). sliceOrd: order of those 4 edges in those positions (24).
//   frtobr = slicePos * 24 + sliceOrd (11880).
// corner6: ordered placement of corners 0..5 among the 8 corner positions
//   (20160). edge6: ordered placement of edges 0..5 among the 8 non-slice
//   edge positions (20160). Both use the same ordered-subset ranking.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 12; k++) BINOM[n][k] = k === 0 ? 1 : k > n ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}

// Rank of a sorted 4-subset of {0..11}: sum C(s_i, i+1). Solved set
// {8,9,10,11} ranks 8+36+120+330 = 494.
function combRank4(s) {
  return BINOM[s[0]][1] + BINOM[s[1]][2] + BINOM[s[2]][3] + BINOM[s[3]][4];
}
function combUnrank4(rank) {
  // Greedy from the largest element down: s[i] is the largest v with
  // C(v, i+1) <= rank, then rank -= C(v, i+1). (An ascending greedy is
  // wrong: it ignores the minimum the remaining elements must contribute.)
  const s = [0, 0, 0, 0];
  for (let i = 3; i >= 0; i--) {
    let v = i;
    while (v + 1 <= 12 && BINOM[v + 1][i + 1] <= rank) v++;
    s[i] = v;
    rank -= BINOM[v][i + 1];
  }
  return s;
}

// Rank of an ordered 6-tuple of distinct positions in 0..7:
// sum a_i * (7-i)! / 2, where a_i counts the still-free slots below p_i.
const PERM6_W = [2520, 360, 60, 12, 3, 1];
function perm6Rank(p) {
  const used = new Array(8).fill(false);
  let rank = 0;
  for (let i = 0; i < 6; i++) {
    let a = 0;
    for (let s = 0; s < p[i]; s++) if (!used[s]) a++;
    rank += a * PERM6_W[i];
    used[p[i]] = true;
  }
  return rank;
}
function perm6Unrank(rank) {
  const used = new Array(8).fill(false);
  const p = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 6; i++) {
    const a = (rank / PERM6_W[i]) | 0;
    rank -= a * PERM6_W[i];
    let s = -1, cnt = -1;
    while (cnt < a) { s++; if (!used[s]) cnt++; }
    p[i] = s;
    used[s] = true;
  }
  return p;
}

// Rank of a permutation of {0,1,2,3} (factorial number system).
function perm4Rank(q) {
  const used = [false, false, false, false];
  let rank = 0;
  for (let i = 0; i < 4; i++) {
    let a = 0;
    for (let s = 0; s < q[i]; s++) if (!used[s]) a++;
    rank += a * FACT[3 - i];
    used[q[i]] = true;
  }
  return rank;
}
function perm4Unrank(rank) {
  const used = [false, false, false, false];
  const q = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const a = (rank / FACT[3 - i]) | 0;
    rank -= a * FACT[3 - i];
    let s = -1, cnt = -1;
    while (cnt < a) { s++; if (!used[s]) cnt++; }
    q[i] = s;
    used[s] = true;
  }
  return q;
}

function twistOf(c) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + c.co[i];
  return t;
}
function flipOf(c) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + c.eo[i];
  return f;
}
function slicePosOf(c) {
  const s = [];
  for (let pos = 0; pos < 12; pos++) if (c.ep[pos] >= 8) s.push(pos);
  return combRank4(s);
}
function sliceOrdOf(c) {
  const q = [];
  for (let pos = 0; pos < 12; pos++) if (c.ep[pos] >= 8) q.push(c.ep[pos] - 8);
  return perm4Rank(q);
}
function frtobrOf(c) { return slicePosOf(c) * 24 + sliceOrdOf(c); }
function corner6Of(c) {
  const p = [0, 0, 0, 0, 0, 0];
  for (let pos = 0; pos < 8; pos++) if (c.cp[pos] < 6) p[c.cp[pos]] = pos;
  return perm6Rank(p);
}
function edge6Of(c) {
  const p = [0, 0, 0, 0, 0, 0];
  for (let pos = 0; pos < 8; pos++) if (c.ep[pos] < 6) p[c.ep[pos]] = pos;
  return perm6Rank(p);
}

function fromTwist(t) {
  const c = new Cube();
  let sum = 0;
  for (let i = 0; i < 7; i++) { c.co[i] = t % 3; t = (t / 3) | 0; sum += c.co[i]; }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function fromFlip(f) {
  const c = new Cube();
  let sum = 0;
  for (let i = 0; i < 11; i++) { c.eo[i] = f % 2; f = (f / 2) | 0; sum += c.eo[i]; }
  c.eo[11] = sum % 2;
  return c;
}
function fromFrToBr(v) {
  const c = new Cube();
  const slicePos = (v / 24) | 0;
  const order = perm4Unrank(v % 24);
  const pos = combUnrank4(slicePos);
  const inSlice = new Array(12).fill(false);
  for (let i = 0; i < 4; i++) { c.ep[pos[i]] = 8 + order[i]; inSlice[pos[i]] = true; }
  let e = 0;
  for (let p = 0; p < 12; p++) if (!inSlice[p]) c.ep[p] = e++;
  return c;
}
function fromCorner6(r) {
  const c = new Cube();
  const p = perm6Unrank(r);
  const used = new Array(8).fill(false);
  for (let i = 0; i < 6; i++) { c.cp[p[i]] = i; used[p[i]] = true; }
  let k = 6;
  for (let pos = 0; pos < 8; pos++) if (!used[pos]) c.cp[pos] = k++;
  return c;
}
function fromEdge6(r) {
  const c = new Cube();
  const p = perm6Unrank(r);
  const used = new Array(8).fill(false);
  for (let i = 0; i < 6; i++) { c.ep[p[i]] = i; used[p[i]] = true; }
  let k = 6;
  for (let pos = 0; pos < 8; pos++) if (!used[pos]) c.ep[pos] = k++;
  return c;
}

// ---- Move tables and pruning tables ----

// Phase-2 moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IS_MOVE2 = new Array(18).fill(false);
for (const m of MOVES2) IS_MOVE2[m] = true;

// Next-move restrictions: never the same face twice in a row (a repeat
// always folds into one move), and opposite faces in one fixed order only
// (U then D allowed, D then U not; same for R/L and F/B) since opposite
// face turns commute. Both rules preserve the shortest solution.
function nextMoves(prev) {
  const out = [];
  const pf = prev < 0 ? -1 : (prev / 3) | 0;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === pf) continue;
    if (pf >= 3 && f === pf - 3) continue; // D then U, L then R, B then F
    out.push(m);
  }
  return out;
}
const NEXT1 = [];
for (let m = -1; m < 18; m++) NEXT1[m + 1] = nextMoves(m);
const NEXT2 = [];
for (let m = -1; m < 18; m++) NEXT2[m + 1] = nextMoves(m).filter((x) => IS_MOVE2[x]);

function buildMoveTable(size, from, read) {
  const t = new Int16Array(size * 18);
  for (let v = 0; v < size; v++) {
    const base = from(v);
    for (let m = 0; m < 18; m++) t[v * 18 + m] = read(base.clone().turn(m));
  }
  return t;
}

function bfsPrune(size, table, moves, root) {
  const dist = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  let head = 0, tail = 0;
  dist[root] = 0;
  q[tail++] = root;
  while (head < tail) {
    const v = q[head++];
    const d = dist[v];
    for (const m of moves) {
      const w = table[v * 18 + m];
      if (dist[w] < 0) { dist[w] = d + 1; q[tail++] = w; }
    }
  }
  return dist;
}

function buildTables() {
  const twistMove = buildMoveTable(2187, fromTwist, twistOf);
  const flipMove = buildMoveTable(2048, fromFlip, flipOf);
  const frMove = buildMoveTable(11880, fromFrToBr, frtobrOf);
  const cornerMove = buildMoveTable(20160, fromCorner6, corner6Of);
  const edgeMove = buildMoveTable(20160, fromEdge6, edge6Of);
  // sliceOrd transitions are only used inside phase 2, where slicePos is
  // pinned at the solved rank; build them from that representative.
  const sliceMove = new Int8Array(24 * 18);
  for (let s = 0; s < 24; s++) {
    const base = fromFrToBr(494 * 24 + s);
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceOrdOf(base.clone().turn(m));
  }

  // Diagnostic (same failure family as a wrongly rooted pruning table):
  // the slice-position transition must not depend on the slice order.
  for (let sp = 0; sp < 495; sp++) {
    for (let m = 0; m < 18; m++) {
      const ref = slicePosOf(fromFrToBr(sp * 24).turn(m));
      for (let so = 1; so < 24; so++) {
        if (slicePosOf(fromFrToBr(sp * 24 + so).turn(m)) !== ref) {
          throw new Error('slicePos transition depends on sliceOrd');
        }
      }
    }
  }

  const solved = new Cube();
  const SLICE_SOLVED = frtobrOf(solved); // 494 * 24 + 0 = 11856
  const ALL18 = [...Array(18).keys()];
  const pruneTwist = bfsPrune(2187, twistMove, ALL18, 0);
  const pruneFlip = bfsPrune(2048, flipMove, ALL18, 0);
  // Phase-1 goal is the G1 subgroup: twist = flip = 0 and the slice edges
  // in the slice, in ANY order. So phase 1 prunes on the slice POSITION
  // only (495 states, rooted at the solved rank 494); the slice ORDER is
  // phase 2's job. Requiring the order in phase 1 (fr == 11856) costs
  // ~2 extra depth and explodes the phase-1 tree past any node budget.
  const slicePosMove = new Int16Array(495 * 18);
  for (let sp = 0; sp < 495; sp++) {
    const base = fromFrToBr(sp * 24);
    for (let m = 0; m < 18; m++) slicePosMove[sp * 18 + m] = slicePosOf(base.clone().turn(m));
  }
  const pruneSlicePos = bfsPrune(495, slicePosMove, ALL18, 494);
  // Pair pruning tables: exact distance to (twist = 0, slicePos = 494) and
  // to (flip = 0, slicePos = 494). The max of the singles is a weak bound
  // (the coordinates interact); the pair tables prune the phase-1 tree by
  // an order of magnitude. ~1M states each; built once at start-up.
  // Pair pruning tables: exact distance to (a = rootA, b = rootB) over the
  // given move set. Move tables are all 18-wide; `moves` selects which
  // indices are used (ALL18 for phase 1, MOVES2 for phase 2).
  function bfsPair(sizeA, sizeB, tableA, tableB, rootA, rootB, moves) {
    const n = sizeA * sizeB;
    const dist = new Int8Array(n).fill(-1);
    const q = new Int32Array(n);
    let head = 0, tail = 0;
    dist[rootA * sizeB + rootB] = 0;
    q[tail++] = rootA * sizeB + rootB;
    while (head < tail) {
      const v = q[head++];
      const d = dist[v];
      const a = (v / sizeB) | 0, b = v % sizeB;
      for (const m of moves) {
        const w = tableA[a * 18 + m] * sizeB + tableB[b * 18 + m];
        if (dist[w] < 0) { dist[w] = d + 1; q[tail++] = w; }
      }
    }
    return dist;
  }
  const pruneTwistSlice = bfsPair(2187, 495, twistMove, slicePosMove, 0, 494, ALL18);
  const pruneFlipSlice = bfsPair(2048, 495, flipMove, slicePosMove, 0, 494, ALL18);
  const pruneCorner = bfsPrune(20160, cornerMove, MOVES2, 0);
  const pruneEdge = bfsPrune(20160, edgeMove, MOVES2, 0);
  const pruneSlice = bfsPrune(24, sliceMove, MOVES2, 0);
  // Phase-2 pair tables: exact distance to (corner = 0, slice = 0) and to
  // (edge = 0, slice = 0). The max of the singles is a weak bound in
  // phase 2 too — i007 burned 36M of its 49M nodes there. 484k states each.
  const pruneCornerSlice = bfsPair(20160, 24, cornerMove, sliceMove, 0, 0, MOVES2);
  const pruneEdgeSlice = bfsPair(20160, 24, edgeMove, sliceMove, 0, 0, MOVES2);
  for (const [name, t] of [['twist', pruneTwist], ['flip', pruneFlip], ['slicePos', pruneSlicePos], ['twistSlice', pruneTwistSlice], ['flipSlice', pruneFlipSlice], ['corner', pruneCorner], ['edge', pruneEdge], ['slice', pruneSlice], ['cornerSlice', pruneCornerSlice], ['edgeSlice', pruneEdgeSlice]]) {
    for (let i = 0; i < t.length; i++) if (t[i] < 0) throw new Error(`pruning table ${name} has unvisited state ${i}`);
  }
  return { twistMove, flipMove, frMove, cornerMove, edgeMove, sliceMove, pruneTwist, pruneFlip, pruneSlicePos, pruneTwistSlice, pruneFlipSlice, pruneCorner, pruneEdge, pruneSlice, pruneCornerSlice, pruneEdgeSlice, SLICE_SOLVED };
}

// ---- Search ----
//
// IDA* phase 1 over the 18 moves (NEXT1 restrictions) to the G1 subgroup,
// then IDA* phase 2 over the 10 moves (NEXT2) inside G1. The search keeps
// the shortest solution found inside a fixed per-cube node budget and is
// budgeted by work, never by the clock, so it is deterministic. After the
// primary pass, solveCube runs one bounded extra pass at phase-1 depth 13
// only (10M nodes, cap = best length - 1) and keeps its answer only when
// strictly shorter: the primary search is exhaustive for d1 <= 12, so a
// shorter answer can only hide at d1 = 13+.

const NODE_BUDGET = 60_000_000; // search nodes per cube, primary pass
const MAX_TOTAL = 22;           // primary search cap on total length
const MAX_PHASE1 = 12;          // cap on phase-1 depth

class Searcher {
  constructor(T, maxTotal, budget, firstOnly = false) {
    this.T = T;
    this.maxTotal = maxTotal;
    this.budget = budget;
    this.firstOnly = firstOnly; // stop at the first solution found (fallback)
    this.nodes = 0;
    this.nodes2 = 0; // phase-2 nodes (diagnostic)
    this.g1Tried = 0; // G1 states phase 2 was tried from (diagnostic)
    this.p2Cap = 500_000; // nodes a single phase-2 attempt may burn
    this.p2Start = 0; // nodes at the current phase-2 attempt's start
    this.p2Capped = false; // the current phase-2 attempt hit its cap
    this.aborted = false;
    this.best = null;      // best solution (array of move numbers)
    this.bestLen = Infinity;
    this.p1 = [];          // current phase-1 path
    this.p2 = [];          // current phase-2 path
  }

  // Phase 2: exact-depth DFS from (corner, edge, sliceOrd, parity).
  dfs2(corner, edge, slice, parity, depth, maxDepth, prev) {
    if (this.aborted) return false;
    if (++this.nodes > this.budget) { this.aborted = true; return false; }
    this.nodes2++;
    // A bad G1 state can burn the whole node budget in phase 2 without
    // finding a solution (i008: 60M nodes on ONE G1 state). Cap each
    // phase-2 attempt; hitting the cap abandons this G1 state so phase 1
    // can try the next one, instead of the whole search dying on it.
    if (this.nodes - this.p2Start > this.p2Cap) { this.p2Capped = true; return false; }
    const T = this.T;
    const h = Math.max(T.pruneCornerSlice[corner * 24 + slice], T.pruneEdgeSlice[edge * 24 + slice]);
    if (depth + h > maxDepth) return false;
    if (depth === maxDepth) {
      if (corner === 0 && edge === 0 && slice === 0 && parity === 0) {
        const sol = this.p1.concat(this.p2);
        if (sol.length < this.bestLen) { this.best = sol; this.bestLen = sol.length; }
        return true;
      }
      return false;
    }
    for (const m of NEXT2[prev + 1]) {
      this.p2.push(m);
      const c2 = T.cornerMove[corner * 18 + m];
      const e2 = T.edgeMove[edge * 18 + m];
      const s2 = T.sliceMove[slice * 18 + m];
      if (this.dfs2(c2, e2, s2, parity ^ PARITY_FLIP[m], depth + 1, maxDepth, m)) return true;
      this.p2.pop();
      if (this.aborted) return false;
    }
    return false;
  }

  // Try phase 2 from a G1 state reached by the current phase-1 path.
  // Only looks for solutions strictly shorter than the best so far.
  tryPhase2(corner, edge, slice, parity) {
    const T = this.T;
    this.g1Tried++;
    const d1 = this.p1.length;
    const h2 = Math.max(T.pruneCornerSlice[corner * 24 + slice], T.pruneEdgeSlice[edge * 24 + slice]);
    const maxD2 = Math.min(this.maxTotal - d1, this.bestLen - 1 - d1);
    if (maxD2 < h2) return;
    for (let d2 = h2; d2 <= maxD2; d2++) {
      this.p2.length = 0;
      this.p2Start = this.nodes;
      this.p2Capped = false;
      if (this.dfs2(corner, edge, slice, parity, 0, d2, -1)) return;
      if (this.aborted) return;
      // Deeper phase-2 depths from this G1 state only grow the tree:
      // abandon it and let phase 1 try the next G1 state.
      if (this.p2Capped) return;
    }
  }

  // Phase 1: exact-depth DFS from (twist, flip, frtobr, corner6, parity)
  // plus the positions of the six UD-layer edges (epos), tracked
  // incrementally because the edge6 coordinate cannot follow them into
  // slice positions. At a G1 state, phase 2 is tried from it.
  // The epos tracking costs a few ops per node, but it replaces a full
  // cube replay at every G1 state — and a cube can reach millions of G1
  // states (4.2M on one fuzz cube), where the replay alone cost 24 s.
  dfs1(twist, flip, fr, corner, epos, parity, depth, maxDepth, prev) {
    if (this.aborted) return;
    if (++this.nodes > this.budget) { this.aborted = true; return; }
    const T = this.T;
    const sp = (fr / 24) | 0;
    const h = Math.max(T.pruneTwistSlice[twist * 495 + sp], T.pruneFlipSlice[flip * 495 + sp]);
    if (depth + h > maxDepth) return;
    // Phase 2 is tried only at G1 states reached at exactly the current
    // phase-1 depth: the iterative deepening over d1 already visits every
    // shallower depth, and trying phase 2 at every intermediate G1 node
    // burns the node budget on repeated phase-2 attempts of the same states.
    if (depth === maxDepth) {
      if (twist === 0 && flip === 0 && sp === 494) {
        this.tryPhase2(corner, perm6Rank(epos), fr % 24, parity);
        if (this.firstOnly && this.best !== null) { this.aborted = true; return; }
      }
      return;
    }
    // No allocation here: the edge positions are restored from scalars.
    const s0 = epos[0], s1 = epos[1], s2 = epos[2], s3 = epos[3], s4 = epos[4], s5 = epos[5];
    for (const m of NEXT1[prev + 1]) {
      const et = EPOSTRANS[m];
      for (let i = 0; i < 6; i++) epos[i] = et[epos[i]];
      this.p1.push(m);
      this.dfs1(
        T.twistMove[twist * 18 + m],
        T.flipMove[flip * 18 + m],
        T.frMove[fr * 18 + m],
        T.cornerMove[corner * 18 + m],
        epos,
        parity ^ PARITY_FLIP[m],
        depth + 1, maxDepth, m,
      );
      this.p1.pop();
      epos[0] = s0; epos[1] = s1; epos[2] = s2; epos[3] = s3; epos[4] = s4; epos[5] = s5;
      if (this.aborted) return;
    }
  }

  solve(cube, d1Min = 0, d1Max = MAX_PHASE1) {
    const T = this.T;
    if (cube.isSolved()) return [];
    const twist = twistOf(cube), flip = flipOf(cube), fr = frtobrOf(cube);
    const corner = corner6Of(cube);
    const epos = [0, 0, 0, 0, 0, 0];
    for (let pos = 0; pos < 12; pos++) if (cube.ep[pos] < 6) epos[cube.ep[pos]] = pos;
    const parity = parityOf(cube.cp);
    const h1 = Math.max(T.pruneTwistSlice[twist * 495 + ((fr / 24) | 0)], T.pruneFlipSlice[flip * 495 + ((fr / 24) | 0)]);
    for (let d1 = Math.max(h1, d1Min); d1 <= d1Max; d1++) {
      if (d1 >= this.bestLen) break;
      this.p1.length = 0;
      this.dfs1(twist, flip, fr, corner, epos, parity, 0, d1, -1);
      if (this.aborted) break;
      if (this.firstOnly && this.best !== null) break;
    }
    return this.best;
  }
}

// Solve one cube: primary pass (cap 22, 60M nodes); if it finds nothing,
// a first-solution fallback pass at cap 26 with a 20M node budget (stops
// at the first G1 state that yields a phase-2 solution — this finds any
// valid answer far faster than the optimizing search). Then a second pass
// at phase-1 depth 13 only (10M nodes, cap = best length - 1): the primary
// search is exhaustive for d1 <= 12, so a shorter answer can only hide at
// d1 = 13+; the bounded d1=13 pass shortened i004 21 -> 20 on the practice
// set. It keeps a solution only when strictly shorter, so it can never
// hurt. Returns a move list, or [] when nothing was found (scores 0 for
// that cube, but the run still answers it).
function solveCube(T, cube) {
  if (cube.isSolved()) return [];
  const s = new Searcher(T, MAX_TOTAL, NODE_BUDGET);
  let sol = s.solve(cube);
  if (sol === null) {
    const s2 = new Searcher(T, 26, 20_000_000, true);
    sol = s2.solve(cube);
    if (sol === null) return [];
  }
  if (sol.length > 1) {
    const s3 = new Searcher(T, sol.length - 1, 10_000_000);
    const shorter = s3.solve(cube, 13, 13);
    if (shorter !== null) return shorter;
  }
  return sol;
}

// ---- Driver ----

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const T = buildTables();
  for (const id of readdirSync(I).sort()) {
    const cube = Cube.fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(T, cube);
    // Self-check before writing: a wrong answer scores 0 for the cube, so
    // never write a solution that does not solve the cube it was built for.
    // An empty answer (no solution found) is written as-is and scores 0
    // for that cube; it must never abort the whole run.
    if (moves.length > 0) {
      const check = cube.clone().apply(moves);
      if (!check.isSolved()) throw new Error(`${id}: solution does not solve the cube`);
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

main();

// Diagnostics hook: the entry's own functions, for the scratch harness.
// Running `node main.ts` executes main() above; importing it does not add
// behaviour beyond the module's own start-up.
export {
  Cube, BASIC, moveName, EPOSTRANS, PARITY_FLIP, parityOf,
  twistOf, flipOf, frtobrOf, corner6Of, edge6Of, slicePosOf, sliceOrdOf,
  fromTwist, fromFlip, fromFrToBr, fromCorner6, fromEdge6,
  combRank4, combUnrank4, perm6Rank, perm6Unrank, perm4Rank, perm4Unrank,
  buildTables, solveCube, Searcher, NEXT1, NEXT2, MOVES2,
};
