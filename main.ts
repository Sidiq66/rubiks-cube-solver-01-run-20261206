// Rubik's cube solver for make.fun rubiks-cube-solver-01-run-20261206.
// A Kociemba two-phase solver written from first principles: cubie model,
// orientation / permutation coordinates, BFS pruning tables, IDA* search.
// No wall clock anywhere: every search budget is a node count, so two runs
// on the same set write identical bytes. Node 22, no installs, no network.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAMES: string[] = [];
for (const f of FACES) MOVE_NAMES.push(f, f + '2', f + "'");
// move number = face * 3 + power (0 quarter turn, 1 half turn, 2 counter-quarter).
// The ten moves of the phase-2 subgroup H: U, U2, U', D, D2, D', R2, L2, F2, B2.
const H_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Cubie model. Corner slots URF UFL ULB UBR DFR DLF DBL DRB (0..7), edge slots
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A basic face turn is a
// permutation of the slots plus an orientation delta, applied as:
//   newCp[to] = oldCp[cp[to]], newCo[to] = (oldCo[cp[to]] + co[to]) % 3
// (same for edges, mod 2). Faces in order U R F D L B.
// ---------------------------------------------------------------------------
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

function applyBasic(c: Cubie, face: number): void {
  const cp = BASIC_CP[face];
  const co = BASIC_CO[face];
  const ep = BASIC_EP[face];
  const eo = BASIC_EO[face];
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    ncp[i] = c.cp[cp[i]];
    nco[i] = (c.co[cp[i]] + co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    nep[i] = c.ep[ep[i]];
    neo[i] = (c.eo[ep[i]] + eo[i]) % 2;
  }
  c.cp = ncp;
  c.co = nco;
  c.ep = nep;
  c.eo = neo;
}

function applyMove(c: Cubie, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(c, face);
}

function applyMoves(c: Cubie, moves: number[]): void {
  for (const m of moves) applyMove(c, m);
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Facelet string: 54 letters, Kociemba order, faces U R F D L B, nine
// facelets each, row by row. Solved cube is U*9 R*9 F*9 D*9 L*9 B*9.
// ---------------------------------------------------------------------------
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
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
  return c;
}

// ---------------------------------------------------------------------------
// Small combinatorics helpers.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
// C[n][k] = binomial.
const C: number[][] = [];
for (let n = 0; n <= 12; n++) {
  C[n] = [];
  for (let k = 0; k <= 12; k++) {
    C[n][k] = k < 0 || k > n ? 0 : FACT[n] / (FACT[k] * FACT[n - k]);
  }
}
// popcount for 12-bit masks.
const POPCNT = new Uint8Array(4096);
for (let i = 1; i < 4096; i++) POPCNT[i] = POPCNT[i >> 1] + (i & 1);

// ---------------------------------------------------------------------------
// Coordinates.
// twist: corner orientation, 0..2186 (first 7 corners base 3).
// flip:  edge orientation, 0..2047 (first 11 edges base 2).
// slice: positions of the 4 UD-slice edges (FR FL BL BR) among the 12 edge
//        slots, combinadic index 0..494.
// cpIdx: full corner permutation, Lehmer code 0..40319.
// nsep:  permutation of the 8 non-slice edges among the 8 non-slice slots,
//        Lehmer code 0..40319 (a complete edge coordinate inside phase 2).
// spIdx: order of the 4 slice edges inside the slice slots, Lehmer 0..23.
// ---------------------------------------------------------------------------
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

function twistToCo(t: number, out: number[]): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    out[i] = t % 3;
    sum += out[i];
    t = (t / 3) | 0;
  }
  out[7] = (3 - (sum % 3)) % 3;
}

function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}

function flipToEo(f: number, out: number[]): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    out[i] = f % 2;
    sum += out[i];
    f = (f / 2) | 0;
  }
  // The 12th edge orientation is forced: total edge flip is even.
  out[11] = sum % 2;
}

function sliceOf(ep: number[]): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  // Combinadic index of the four slice-edge slots; the solved cube has the
  // slice edges in slots 8..11, combinadic 494, so subtract to make solved 0.
  return 494 - (C[p[0]][1] + C[p[1]][2] + C[p[2]][3] + C[p[3]][4]);
}

function sliceToPos(s: number, out: number[]): void {
  let v = 494 - s;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (C[n + 1][k] <= v) n++;
    out[k - 1] = n;
    v -= C[n][k];
  }
}

function cpIndex(cp: number[]): number {
  let idx = 0;
  let used = 0;
  for (let i = 0; i < 8; i++) {
    const below = ((1 << cp[i]) - 1) & ~used;
    idx += POPCNT[below & 0xff] * FACT[7 - i];
    used |= 1 << cp[i];
  }
  return idx;
}

function cpFromIndex(idx: number, out: number[]): void {
  let used = 0;
  for (let i = 0; i < 8; i++) {
    const div = FACT[7 - i];
    const d = (idx / div) | 0;
    idx -= d * div;
    let seen = -1;
    for (let v = 0; v < 8; v++) {
      if (used & (1 << v)) continue;
      seen++;
      if (seen === d) {
        out[i] = v;
        used |= 1 << v;
        break;
      }
    }
  }
}

function slicePermIndex(ep: number[]): number {
  const o = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  let idx = 0;
  let used = 0;
  for (let i = 0; i < 4; i++) {
    const below = ((1 << o[i]) - 1) & ~used;
    idx += POPCNT[below & 0xf] * FACT[3 - i];
    used |= 1 << o[i];
  }
  return idx;
}

function slicePermFromIndex(idx: number, out: number[]): void {
  let used = 0;
  for (let i = 0; i < 4; i++) {
    const div = FACT[3 - i];
    const d = (idx / div) | 0;
    idx -= d * div;
    let seen = -1;
    for (let v = 0; v < 4; v++) {
      if (used & (1 << v)) continue;
      seen++;
      if (seen === d) {
        out[i] = v + 8;
        used |= 1 << v;
        break;
      }
    }
  }
}

// nsep: permutation of the 8 non-slice edges (UR UF UL UB DR DF DL DB) among
// the 8 non-slice slots, Lehmer code 0..40319. In phase 2 those edges never
// leave the non-slice slots, so this is a complete edge coordinate there.
function nsepIndex(ep: number[]): number {
  let idx = 0;
  let used = 0;
  for (let i = 0; i < 8; i++) {
    const v = ep[i];
    const below = ((1 << v) - 1) & ~used;
    idx += POPCNT[below & 0xff] * FACT[7 - i];
    used |= 1 << v;
  }
  return idx;
}

function nsepFromIndex(idx: number, out: number[]): void {
  let used = 0;
  for (let i = 0; i < 8; i++) {
    const div = FACT[7 - i];
    const d = (idx / div) | 0;
    idx -= d * div;
    let seen = -1;
    for (let v = 0; v < 8; v++) {
      if (used & (1 << v)) continue;
      seen++;
      if (seen === d) {
        out[i] = v;
        used |= 1 << v;
        break;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Move tables. twistMove[t*18+m], flipMove, sliceMove cover all 18 moves;
// cpMove, nsepMove, spMove cover the 10 H-moves only. A table entry is the
// coordinate after the move, so the search loop is pure integer lookups.
// ---------------------------------------------------------------------------
let twistMove: Int16Array;
let flipMove: Int16Array;
let sliceMove: Int16Array;
let cpMove: Uint16Array;
let nsepMove: Uint16Array;
let spMove: Uint8Array;

// Position permutations of the ten H-moves: POS_PERM[mi][p] is the slot an
// edge sitting in slot p moves to; INV_POS_PERM the reverse.
const POS_PERM: number[][] = [];
const INV_POS_PERM: number[][] = [];

function buildPosPerms(): void {
  for (let mi = 0; mi < 10; mi++) {
    const m = H_MOVES[mi];
    const face = (m / 3) | 0;
    const times = (m % 3) + 1;
    // One basic turn sends the edge in slot p to the slot `to` with ep[to]==p.
    const q = new Array<number>(12);
    for (let to = 0; to < 12; to++) q[BASIC_EP[face][to]] = to;
    let perm = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    for (let k = 0; k < times; k++) {
      perm = perm.map((p) => q[p]);
    }
    POS_PERM[mi] = perm;
    const inv = new Array<number>(12);
    for (let p = 0; p < 12; p++) inv[perm[p]] = p;
    INV_POS_PERM[mi] = inv;
  }
}

function buildMoveTables(): void {
  twistMove = new Int16Array(2187 * 18);
  flipMove = new Int16Array(2048 * 18);
  sliceMove = new Int16Array(495 * 18);
  cpMove = new Uint16Array(40320 * 10);
  nsepMove = new Uint16Array(40320 * 10);
  spMove = new Uint8Array(24 * 10);

  // Phase-1 tables: build a representative cubie for each coordinate value,
  // apply the move, read the new coordinate back.
  const co = new Array<number>(8);
  const eo = new Array<number>(12);
  const pos = new Array<number>(4);
  const nsepSeq = new Array<number>(8);
  const cperm = new Array<number>(8);
  const sp = new Array<number>(4);
  for (let t = 0; t < 2187; t++) {
    twistToCo(t, co);
    const c = solvedCubie();
    c.co = co.slice();
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      twistMove[t * 18 + m] = twistOf(d.co);
    }
  }
  for (let f = 0; f < 2048; f++) {
    flipToEo(f, eo);
    const c = solvedCubie();
    c.eo = eo.slice();
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      flipMove[f * 18 + m] = flipOf(d.eo);
    }
  }
  for (let s = 0; s < 495; s++) {
    sliceToPos(s, pos);
    const c = solvedCubie();
    // Slice edges 8..11 sit at slots pos[0..3]; the other edges fill the
    // remaining slots in order.
    let next = 0;
    const rest = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let i = 0; i < 12; i++) {
      if (pos.includes(i)) c.ep[i] = 8 + pos.indexOf(i);
      else c.ep[i] = rest[next++];
    }
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      sliceMove[s * 18 + m] = sliceOf(d.ep);
    }
  }
  // Phase-2 tables: same idea, H-moves only.
  for (let cp = 0; cp < 40320; cp++) {
    cpFromIndex(cp, cperm);
    const c = solvedCubie();
    c.cp = cperm.slice();
    for (let mi = 0; mi < 10; mi++) {
      const d = cloneCubie(c);
      applyMove(d, H_MOVES[mi]);
      cpMove[cp * 10 + mi] = cpIndex(d.cp);
    }
  }
  // Non-slice edge permutation: the edge now in slot i came from
  // INV_POS_PERM[mi][i]; re-encode the eight-slot sequence directly.
  for (let e = 0; e < 40320; e++) {
    nsepFromIndex(e, nsepSeq);
    for (let mi = 0; mi < 10; mi++) {
      const np = new Array<number>(8);
      for (let i = 0; i < 8; i++) np[i] = nsepSeq[INV_POS_PERM[mi][i]];
      nsepMove[e * 10 + mi] = nsepIndex(np);
    }
  }
  for (let s = 0; s < 24; s++) {
    slicePermFromIndex(s, sp);
    // Edge now in slice slot 8+j came from INV_POS_PERM[mi][8+j].
    for (let mi = 0; mi < 10; mi++) {
      const np = new Array<number>(4);
      for (let j = 0; j < 4; j++) np[j] = sp[INV_POS_PERM[mi][8 + j] - 8];
      let idx = 0;
      let used = 0;
      for (let i = 0; i < 4; i++) {
        const v = np[i] - 8;
        const below = ((1 << v) - 1) & ~used;
        idx += POPCNT[below & 0xf] * FACT[3 - i];
        used |= 1 << v;
      }
      spMove[s * 10 + mi] = idx;
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: exact distances in one coordinate (or a pair), ignoring
// the rest, built by BFS from solved. Unreached entries (combinations no
// real cube state takes) are filled with 0, which keeps the heuristic
// admissible.
// ---------------------------------------------------------------------------
let sliceTwistPrun: Uint8Array;
let sliceFlipPrun: Uint8Array;
let cornerSlicePrun: Uint8Array;
let edgeSlicePrun: Uint8Array;

function buildPruningTables(): void {
  // (slice, twist): state = slice * 2187 + twist, 18 moves.
  sliceTwistPrun = new Uint8Array(495 * 2187);
  {
    const table = sliceTwistPrun;
    table.fill(255);
    table[0] = 0;
    const q = new Int32Array(495 * 2187);
    let qh = 0;
    let qt = 0;
    q[qt++] = 0;
    while (qh < qt) {
      const st = q[qh++];
      const d = table[st];
      const s = (st / 2187) | 0;
      const t = st % 2187;
      const sb = s * 18;
      const tb = t * 18;
      for (let m = 0; m < 18; m++) {
        const ns = sliceMove[sb + m] * 2187 + twistMove[tb + m];
        if (table[ns] === 255) {
          table[ns] = d + 1;
          q[qt++] = ns;
        }
      }
    }
    for (let i = 0; i < table.length; i++) if (table[i] === 255) table[i] = 0;
  }
  // (slice, flip): state = slice * 2048 + flip, 18 moves.
  sliceFlipPrun = new Uint8Array(495 * 2048);
  {
    const table = sliceFlipPrun;
    table.fill(255);
    table[0] = 0;
    const q = new Int32Array(495 * 2048);
    let qh = 0;
    let qt = 0;
    q[qt++] = 0;
    while (qh < qt) {
      const st = q[qh++];
      const d = table[st];
      const s = (st / 2048) | 0;
      const f = st % 2048;
      const sb = s * 18;
      const fb = f * 18;
      for (let m = 0; m < 18; m++) {
        const ns = sliceMove[sb + m] * 2048 + flipMove[fb + m];
        if (table[ns] === 255) {
          table[ns] = d + 1;
          q[qt++] = ns;
        }
      }
    }
    for (let i = 0; i < table.length; i++) if (table[i] === 255) table[i] = 0;
  }
  // Joint corner+slice distance in H: state = cp * 24 + sp, 967680 states.
  // Exact distance to solve corners and slice edges together, ignoring the
  // non-slice edges; strictly stronger than either coordinate alone.
  cornerSlicePrun = new Uint8Array(40320 * 24);
  {
    const table = cornerSlicePrun;
    table.fill(255);
    table[0] = 0;
    const q = new Int32Array(40320 * 24);
    let qh = 0;
    let qt = 0;
    q[qt++] = 0;
    while (qh < qt) {
      const st = q[qh++];
      const d = table[st];
      const cp = (st / 24) | 0;
      const sp = st % 24;
      const cb = cp * 10;
      const sb = sp * 10;
      for (let mi = 0; mi < 10; mi++) {
        const ns = cpMove[cb + mi] * 24 + spMove[sb + mi];
        if (table[ns] === 255) {
          table[ns] = d + 1;
          q[qt++] = ns;
        }
      }
    }
    for (let i = 0; i < table.length; i++) if (table[i] === 255) table[i] = 0;
  }
  // Joint non-slice-edge+slice distance in H: state = nsep * 24 + sp.
  edgeSlicePrun = new Uint8Array(40320 * 24);
  {
    const table = edgeSlicePrun;
    table.fill(255);
    table[0] = 0;
    const q = new Int32Array(40320 * 24);
    let qh = 0;
    let qt = 0;
    q[qt++] = 0;
    while (qh < qt) {
      const st = q[qh++];
      const d = table[st];
      const ne = (st / 24) | 0;
      const sp = st % 24;
      const nb = ne * 10;
      const sb = sp * 10;
      for (let mi = 0; mi < 10; mi++) {
        const ns = nsepMove[nb + mi] * 24 + spMove[sb + mi];
        if (table[ns] === 255) {
          table[ns] = d + 1;
          q[qt++] = ns;
        }
      }
    }
    for (let i = 0; i < table.length; i++) if (table[i] === 255) table[i] = 0;
  }
}

function buildTables(): void {
  buildPosPerms();
  buildMoveTables();
  buildPruningTables();
}

// ---------------------------------------------------------------------------
// Search. Budgets are node counts, never the clock, so the output is
// deterministic. Opposite faces commute, so after a move only the
// larger-index face of an opposite pair may follow (U then D, never D then U);
// same-face repeats are redundant (U, U is U2, already a move of its own).
// ---------------------------------------------------------------------------
let nodesUsed = 0;
let nodeLimit = 0;
let stopSearch = false;

const PER_CUBE_NODES = 25000000;
const MAX_PHASE1_PER_DEPTH = 10000;

// True for the ten H-moves.
const IS_H = new Uint8Array(18);
for (const m of H_MOVES) IS_H[m] = 1;

function opposite(face: number): number {
  return (face + 3) % 6;
}

function p1Heuristic(t: number, f: number, s: number): number {
  const a = sliceTwistPrun[s * 2187 + t];
  const b = sliceFlipPrun[s * 2048 + f];
  return a > b ? a : b;
}

// Enumerates phase-1 solutions of exactly `depthLeft` moves, calling
// onSolution with each one (a fresh array) until `maxSolutions` are tried
// or the node budget runs out.
function p1dfs(
  t: number,
  f: number,
  s: number,
  depthLeft: number,
  prevFace: number,
  path: number[],
  onSolution: (p1: number[]) => void,
  tried: { count: number },
): void {
  if (stopSearch || tried.count >= MAX_PHASE1_PER_DEPTH) return;
  nodesUsed++;
  if (nodesUsed > nodeLimit) {
    stopSearch = true;
    return;
  }
  const h = p1Heuristic(t, f, s);
  if (h > depthLeft) return;
  if (depthLeft === 0) {
    if (h === 0) {
      tried.count++;
      onSolution(path.slice());
    }
    return;
  }
  const tb = t * 18;
  const fb = f * 18;
  const sb = s * 18;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === opposite(prevFace) && face < prevFace) continue;
    path.push(m);
    p1dfs(twistMove[tb + m], flipMove[fb + m], sliceMove[sb + m], depthLeft - 1, face, path, onSolution, tried);
    path.pop();
    if (stopSearch || tried.count >= MAX_PHASE1_PER_DEPTH) return;
  }
}

// Joint phase-2 heuristic: the exact distance to solve corners+slice edges
// together, and non-slice edges+slice edges together; the max of the two.
function p2Heuristic(cp: number, nsep: number, sp: number): number {
  const a = cornerSlicePrun[cp * 24 + sp];
  const b = edgeSlicePrun[nsep * 24 + sp];
  return a > b ? a : b;
}

// Fixed-depth phase-2 DFS: true when a solution of exactly `depthLeft`
// moves exists from this state, with the moves left in `path`.
function p2dfs(
  cp: number,
  nsep: number,
  sp: number,
  depthLeft: number,
  prevFace: number,
  path: number[],
): boolean {
  if (stopSearch) return false;
  nodesUsed++;
  if (nodesUsed > nodeLimit) {
    stopSearch = true;
    return false;
  }
  const h = p2Heuristic(cp, nsep, sp);
  if (h > depthLeft) return false;
  if (depthLeft === 0) return h === 0;
  const cb = cp * 10;
  const nb = nsep * 10;
  const sb = sp * 10;
  for (let mi = 0; mi < 10; mi++) {
    const m = H_MOVES[mi];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === opposite(prevFace) && face < prevFace) continue;
    path.push(m);
    if (p2dfs(cpMove[cb + mi], nsepMove[nb + mi], spMove[sb + mi], depthLeft - 1, face, path)) {
      return true;
    }
    path.pop();
    if (stopSearch) return false;
  }
  return false;
}

function solveCube(cube: Cubie): number[] {
  const t0 = twistOf(cube.co);
  const f0 = flipOf(cube.eo);
  const s0 = sliceOf(cube.ep);
  const h1 = p1Heuristic(t0, f0, s0);
  nodesUsed = 0;
  nodeLimit = PER_CUBE_NODES;
  stopSearch = false;
  let best: number[] | null = null;
  let bestLen = 23; // only totals below this count as an improvement

  const tryPhase1 = (p1: number[]): void => {
    if (stopSearch) return;
    // A phase-1 solution ending in an H-move is redundant: dropping that
    // move leaves a shorter phase-1 solution to the same subgroup state
    // (H is a subgroup), already tried at the previous depth.
    if (p1.length > 0 && IS_H[p1[p1.length - 1]]) return;
    const c2 = cloneCubie(cube);
    applyMoves(c2, p1);
    const cp = cpIndex(c2.cp);
    const nsep = nsepIndex(c2.ep);
    const sp = slicePermIndex(c2.ep);
    const d2min = p2Heuristic(cp, nsep, sp);
    const lastFace = p1.length === 0 ? -1 : (p1[p1.length - 1] / 3) | 0;
    for (let d2 = d2min; p1.length + d2 < bestLen; d2++) {
      const path: number[] = [];
      if (p2dfs(cp, nsep, sp, d2, lastFace, path)) {
        best = p1.concat(path);
        bestLen = best.length;
        return;
      }
      if (stopSearch) return;
    }
  };

  for (let d1 = h1; d1 <= 12 && d1 < bestLen && !stopSearch; d1++) {
    p1dfs(t0, f0, s0, d1, -1, [], tryPhase1, { count: 0 });
    if (bestLen <= 18) break;
  }
  if (!best && !stopSearch) {
    // Emergency fallback: accept any total up to 30 rather than nothing.
    bestLen = 31;
    nodesUsed = 0;
    nodeLimit = 500000;
    stopSearch = false;
    p1dfs(t0, f0, s0, 12, -1, [], tryPhase1, { count: 0 });
  }
  return best ?? [];
}

// ---------------------------------------------------------------------------
// Entry point: solve every cube in the input directory, write one
// solution.txt per instance. A cube that fails to verify gets an empty
// (valid, worthless) answer rather than taking the whole run down.
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();
for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(text);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = solveCube(cube);
  const check = cloneCubie(cube);
  applyMoves(check, moves);
  mkdirSync(join(O, id), { recursive: true });
  if (!isSolved(check)) {
    console.error(`${id}: solution did not verify, writing empty answer`);
    writeFileSync(join(O, id, 'solution.txt'), '\n');
  } else {
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}
