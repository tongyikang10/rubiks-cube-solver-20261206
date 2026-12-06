// Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver" bounty (2026-12-06 run).
//
// Method: Kociemba's two-phase algorithm, searched near-optimally. Phase 1 brings the cube into
// the subgroup <U,D,R2,L2,F2,B2> (orientations zero, slice edges in the slice); phase 2 solves
// inside that subgroup. Phase-1 endpoints are enumerated by increasing length and phase 2 is
// solved optimally (IDA* over combined corner/slice and edge/slice coordinates, with a shared
// lower-bound memo) for each promising endpoint, keeping the shortest total found within a fixed
// node budget. The budget is split between solving the cube and solving its inverse (a different
// search tree); the shorter of the two solutions wins. All move and pruning tables are generated
// at startup from the cube geometry, so the repository ships no lookup data. The budget is counted
// in search nodes, never wall-clock time, so two runs on the same input produce byte-identical output.
//
// Cube conventions (facelet order U,R,F,D,L,B; corner/edge numbering; move notation) follow the
// competition kit's cube.mjs, itself ported from cubejs 1.3.2 (MIT). The face turns here are
// derived from 3D rotations of the facelets.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const SOLVED = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

// ---------- facelet geometry (3D) ----------
// Axes: +x = R, +y = U, +z = F. Facelet index = face*9 + i, i row-major as the face is seen from
// outside (U up for the side faces, F at the bottom of U's picture and at the top of D's).
function faceletGeom(face, i) {
  const r = (i / 3) | 0, c = i % 3;
  switch (face) {
    case 0: return [[c - 1, 1, r - 1], [0, 1, 0]];        // U
    case 1: return [[1, 1 - r, 1 - c], [1, 0, 0]];        // R
    case 2: return [[c - 1, 1 - r, 1], [0, 0, 1]];        // F
    case 3: return [[c - 1, -1, 1 - r], [0, -1, 0]];      // D
    case 4: return [[-1, 1 - r, c - 1], [-1, 0, 0]];      // L
    default: return [[1 - c, 1 - r, -1], [0, 0, -1]];     // B
  }
}
// Clockwise quarter turn of each face, seen looking at that face.
const ROT = [
  (v) => [-v[2], v[1], v[0]],   // U
  (v) => [v[0], v[2], -v[1]],   // R
  (v) => [v[1], -v[0], v[2]],   // F
  (v) => [v[2], v[1], -v[0]],   // D
  (v) => [v[0], -v[2], v[1]],   // L
  (v) => [-v[1], v[0], v[2]],   // B
];
const LAYER = [[1, 1], [0, 1], [2, 1], [1, -1], [0, -1], [2, -1]]; // axis index, layer value

// perm[j] = index the sticker at j moves to under a clockwise quarter turn of the face.
function buildFaceletPerms() {
  const geoms = [];
  const indexOf = new Map();
  for (let f = 0; f < 6; f++) for (let i = 0; i < 9; i++) {
    const g = faceletGeom(f, i);
    geoms.push(g);
    indexOf.set(g[0].join(',') + '|' + g[1].join(','), f * 9 + i);
  }
  const perms = [];
  for (let f = 0; f < 6; f++) {
    const axis = LAYER[f][0], val = LAYER[f][1];
    const perm = new Array(54);
    for (let j = 0; j < 54; j++) {
      const g = geoms[j];
      if (g[0][axis] === val) {
        const p2 = ROT[f](g[0]), n2 = ROT[f](g[1]);
        perm[j] = indexOf.get(p2.join(',') + '|' + n2.join(','));
      } else perm[j] = j;
    }
    perms.push(perm);
  }
  return perms;
}

// ---------- cubie model ----------
// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const fIdx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fIdx('U', 9), fIdx('R', 1), fIdx('F', 3)], [fIdx('U', 7), fIdx('F', 1), fIdx('L', 3)],
  [fIdx('U', 1), fIdx('L', 1), fIdx('B', 3)], [fIdx('U', 3), fIdx('B', 1), fIdx('R', 3)],
  [fIdx('D', 3), fIdx('F', 9), fIdx('R', 7)], [fIdx('D', 1), fIdx('L', 9), fIdx('F', 7)],
  [fIdx('D', 7), fIdx('B', 9), fIdx('L', 7)], [fIdx('D', 9), fIdx('R', 9), fIdx('B', 7)],
];
const EDGE_FACELET = [
  [fIdx('U', 6), fIdx('R', 2)], [fIdx('U', 8), fIdx('F', 2)], [fIdx('U', 4), fIdx('L', 2)], [fIdx('U', 2), fIdx('B', 2)],
  [fIdx('D', 6), fIdx('R', 8)], [fIdx('D', 2), fIdx('F', 8)], [fIdx('D', 4), fIdx('L', 8)], [fIdx('D', 8), fIdx('B', 8)],
  [fIdx('F', 6), fIdx('R', 4)], [fIdx('F', 4), fIdx('L', 6)], [fIdx('B', 6), fIdx('L', 4)], [fIdx('B', 4), fIdx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function identityCubie() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCubie(c) { return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() }; }
// result = state with `move` applied (move is a cubie).
function multiply(state, move) {
  const r = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
  for (let i = 0; i < 8; i++) { const s = move.cp[i]; r.cp[i] = state.cp[s]; r.co[i] = (state.co[s] + move.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const s = move.ep[i]; r.ep[i] = state.ep[s]; r.eo[i] = (state.eo[s] + move.eo[i]) % 2; }
  return r;
}
function cubieFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityCubie();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]], b = s[CORNER_FACELET[i][(ori + 1) % 3]], d = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === d);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b), o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// The 18 moves as cubies: index = face*3 + power (power 0 = quarter, 1 = half, 2 = counter-quarter).
function buildMoves() {
  const perms = buildFaceletPerms();
  const basic = [];
  for (let f = 0; f < 6; f++) {
    const out = new Array(54);
    for (let j = 0; j < 54; j++) out[perms[f][j]] = SOLVED[j];
    basic.push(cubieFromFacelets(out.join('')));
  }
  const moves = [];
  for (let f = 0; f < 6; f++) {
    let cur = identityCubie();
    for (let p = 0; p < 3; p++) { cur = multiply(cur, basic[f]); moves.push(cur); }
  }
  return moves;
}
const MOVES = buildMoves();
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------- coordinates ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const Cnk = (n, k) => (k < 0 || k > n ? 0 : FACT[n] / (FACT[k] * FACT[n - k]));

function twistCoord(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipCoord(eo) { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + eo[i]; return t; }
function sliceCoord(ep) {
  const q = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) q.push(11 - i);
  q.sort((a, b) => a - b);
  return Cnk(q[0], 1) + Cnk(q[1], 2) + Cnk(q[2], 3) + Cnk(q[3], 4);
}
function permToIndex(p) {
  let idx = 0;
  for (let i = 0; i < p.length; i++) { let c = 0; for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++; idx = idx * (p.length - i) + c; }
  return idx;
}
function indexToPerm(idx, n) {
  const avail = []; for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) { const k = (idx / FACT[n - 1 - i]) | 0; idx -= k * FACT[n - 1 - i]; p[i] = avail.splice(k, 1)[0]; }
  return p;
}
// Representative cubies for building coordinate move tables.
function twistRep(t) {
  const c = identityCubie(); let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; sum += c.co[i]; t = (t / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function flipRep(t) {
  const c = identityCubie(); let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = t % 2; sum += c.eo[i]; t = (t / 2) | 0; }
  c.eo[11] = sum % 2;
  return c;
}
function sliceRep(idx) {
  const q = [0, 0, 0, 0];
  let rem = idx;
  for (let k = 4; k >= 1; k--) {
    let v = k - 1;
    while (Cnk(v + 1, k) <= rem) v++;
    q[k - 1] = v; rem -= Cnk(v, k);
  }
  const pos = new Set(q.map((v) => 11 - v));
  const c = identityCubie();
  let ri = 0, si = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = pos.has(i) ? 8 + si++ : ri++;
  return c;
}

// ---------- tables ----------
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2 as 18-move indices
const P2_FACE = P2_MOVES.map((m) => (m / 3) | 0);

function bfsPair(sizeA, sizeB, moveA, moveB, nMoves) {
  const dist = new Uint8Array(sizeA * sizeB).fill(255);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0, b = cur % sizeB;
    const d = dist[cur] + 1;
    const aBase = a * nMoves, bBase = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveA[aBase + m] * sizeB + moveB[bBase + m];
      if (dist[nxt] === 255) { dist[nxt] = d; queue[tail++] = nxt; }
    }
  }
  return dist;
}
function bfsSingle(size, move, nMoves) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur] + 1, base = cur * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nxt = move[base + m];
      if (dist[nxt] === 255) { dist[nxt] = d; queue[tail++] = nxt; }
    }
  }
  return dist;
}

function buildTables() {
  const twistMove = new Uint16Array(2187 * 18);
  const flipMove = new Uint16Array(2048 * 18);
  const sliceMove = new Uint16Array(495 * 18);
  for (let t = 0; t < 2187; t++) { const rep = twistRep(t); for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistCoord(multiply(rep, MOVES[m]).co); }
  for (let t = 0; t < 2048; t++) { const rep = flipRep(t); for (let m = 0; m < 18; m++) flipMove[t * 18 + m] = flipCoord(multiply(rep, MOVES[m]).eo); }
  for (let t = 0; t < 495; t++) { const rep = sliceRep(t); for (let m = 0; m < 18; m++) sliceMove[t * 18 + m] = sliceCoord(multiply(rep, MOVES[m]).ep); }

  const cornerPermMove = new Uint16Array(40320 * 10);
  const udEdgePermMove = new Uint16Array(40320 * 10);
  const slicePermMove = new Uint16Array(24 * 10);
  for (let idx = 0; idx < 40320; idx++) {
    const perm = indexToPerm(idx, 8);
    const repC = identityCubie(); repC.cp = perm.slice();
    const repE = identityCubie(); repE.ep = perm.concat([8, 9, 10, 11]);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2_MOVES[k]];
      cornerPermMove[idx * 10 + k] = permToIndex(multiply(repC, mv).cp);
      udEdgePermMove[idx * 10 + k] = permToIndex(multiply(repE, mv).ep.slice(0, 8));
    }
  }
  for (let idx = 0; idx < 24; idx++) {
    const perm = indexToPerm(idx, 4);
    const rep = identityCubie(); rep.ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(perm.map((v) => v + 8));
    for (let k = 0; k < 10; k++) slicePermMove[idx * 10 + k] = permToIndex(multiply(rep, MOVES[P2_MOVES[k]]).ep.slice(8).map((v) => v - 8));
  }

  // Combined phase-2 coordinates: cs = cornerPerm*24 + slicePerm, us = udEdgePerm*24 + slicePerm.
  const cornerSliceMove = new Uint32Array(40320 * 24 * 10);
  const udSliceMove = new Uint32Array(40320 * 24 * 10);
  for (let cp = 0; cp < 40320; cp++) {
    for (let sp = 0; sp < 24; sp++) {
      const base = (cp * 24 + sp) * 10;
      for (let k = 0; k < 10; k++) {
        cornerSliceMove[base + k] = cornerPermMove[cp * 10 + k] * 24 + slicePermMove[sp * 10 + k];
        udSliceMove[base + k] = udEdgePermMove[cp * 10 + k] * 24 + slicePermMove[sp * 10 + k];
      }
    }
  }

  const prunTwistSlice = bfsPair(2187, 495, twistMove, sliceMove, 18);
  const prunFlipSlice = bfsPair(2048, 495, flipMove, sliceMove, 18);
  const prunTwistFlip = bfsPair(2187, 2048, twistMove, flipMove, 18);
  const prunCornerSlice = bfsSingle(40320 * 24, cornerSliceMove, 10);
  const prunUdSlice = bfsSingle(40320 * 24, udSliceMove, 10);
  return { twistMove, flipMove, sliceMove, cornerSliceMove, udSliceMove, prunTwistSlice, prunFlipSlice, prunTwistFlip, prunCornerSlice, prunUdSlice };
}
const T = buildTables();
const twistMove = T.twistMove, flipMove = T.flipMove, sliceMove = T.sliceMove;
const cornerSliceMove = T.cornerSliceMove, udSliceMove = T.udSliceMove;
const prunTwistSlice = T.prunTwistSlice, prunFlipSlice = T.prunFlipSlice, prunTwistFlip = T.prunTwistFlip;
const prunCornerSlice = T.prunCornerSlice, prunUdSlice = T.prunUdSlice;

// ---------- search ----------
// Budgets are counted in search nodes (never wall-clock), so output is deterministic.
const BASE_BUDGET = 20000000;     // nodes per cube, split between forward and inverse search
const P2_EP_CAP = 300000;         // max phase-2 nodes for a single endpoint
const EP_BATCH = 256;             // endpoints buffered before sorting by phase-2 bound
const MEMO_CAP = 1500000;

const path1 = new Int32Array(32);
const path2 = new Int32Array(32);
let nodes = 0;          // nodes spent on the current cube
let nodeBudget = 0;     // node budget for the current cube
let budgetHit = false;  // set when the cube's node budget is exhausted
let p2Limit = 0;        // node ceiling for the current phase-2 solve
let p2CapHit = false;   // set when a phase-2 solve hit its per-endpoint cap
const solCache = new Map();    // endpoint (cs,us) -> optimal phase-2 solution (18-move indices)
const capHitLimit = new Map(); // endpoint (cs,us) -> largest limit at which the cap was hit
// All three caches describe G1 states only, so they stay valid across cubes and directions.

// phase2Memo is consulted at every phase-2 node, so it lives in a fixed-size open-addressing
// hash table over typed arrays instead of a Map. Key: (cs, us*7 + lastFace+1); value: lower bound.
const MEMO_SIZE = 1 << 22;
const memoK1 = new Int32Array(MEMO_SIZE).fill(-1);
const memoK2 = new Int32Array(MEMO_SIZE);
const memoVal = new Uint8Array(MEMO_SIZE);
let memoCount = 0;
function memoGet(cs, k2) {
  let slot = ((cs * 2654435761) ^ (k2 * 40503)) & (MEMO_SIZE - 1);
  while (true) {
    const v = memoVal[slot];
    if (v === 0) return 0;
    if (memoK1[slot] === cs && memoK2[slot] === k2) return v;
    slot = (slot + 1) & (MEMO_SIZE - 1);
  }
}
function memoSet(cs, k2, val) {
  if (memoCount >= MEMO_CAP) return;
  let slot = ((cs * 2654435761) ^ (k2 * 40503)) & (MEMO_SIZE - 1);
  while (true) {
    const v = memoVal[slot];
    if (v === 0) { memoK1[slot] = cs; memoK2[slot] = k2; memoVal[slot] = val; memoCount++; return; }
    if (memoK1[slot] === cs && memoK2[slot] === k2) { if (val > v) memoVal[slot] = val; return; }
    slot = (slot + 1) & (MEMO_SIZE - 1);
  }
}

// Phase 2: IDA* over combined coordinates (cs, us), optimal within `limit`.
// Returns an array of 18-move indices, or null (no solution within limit, or cap hit).
function solvePhase2(cs, us, limit) {
  if (cs === 0 && us === 0) return [];
  let lb = Math.max(prunCornerSlice[cs], prunUdSlice[us], memoGet(cs, us * 7));
  p2CapHit = false;
  for (let maxDepth = lb; maxDepth <= limit; maxDepth++) {
    if (dfs2(cs, us, 0, maxDepth, -1)) {
      const out = new Array(maxDepth);
      for (let i = 0; i < maxDepth; i++) out[i] = P2_MOVES[path2[i]];
      return out;
    }
    if (p2CapHit || budgetHit) return null;
  }
  return null;
}
function dfs2(cs, us, depth, maxDepth, lastFace) {
  if (++nodes > p2Limit) { p2CapHit = true; return false; }
  if (nodes > nodeBudget) { budgetHit = true; return false; }
  if (depth === maxDepth) return cs === 0 && us === 0;
  const rem = maxDepth - depth;
  let h = prunCornerSlice[cs];
  const h2 = prunUdSlice[us];
  if (h2 > h) h = h2;
  const k2 = us * 7 + lastFace + 1;
  const mlb = memoGet(cs, k2);
  if (mlb > h) h = mlb;
  if (h > rem) return false;
  const csBase = cs * 10, usBase = us * 10;
  for (let k = 0; k < 10; k++) {
    const face = P2_FACE[k];
    if (face === lastFace) continue;
    if (lastFace >= 0 && face % 3 === lastFace % 3 && face < lastFace) continue;
    path2[depth] = k;
    if (dfs2(cornerSliceMove[csBase + k], udSliceMove[usBase + k], depth + 1, maxDepth, face)) return true;
    if (p2CapHit || budgetHit) return false;
  }
  memoSet(cs, k2, rem + 1);
  return false;
}

// Merge adjacent same-face moves (and drop cancellations).
function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0, turns = (m % 3) + 1;
    if (out.length && ((out[out.length - 1] / 3) | 0) === face) {
      const prev = out.pop();
      const total = ((prev % 3) + 1 + turns) % 4;
      if (total !== 0) out.push(face * 3 + total - 1);
    } else out.push(m);
  }
  return out;
}

// ---------- phase 1 ----------
function phase1H(twist, flip, slice) {
  let h = prunTwistSlice[twist * 495 + slice];
  const b = prunFlipSlice[flip * 495 + slice];
  if (b > h) h = b;
  const c = prunTwistFlip[twist * 2048 + flip];
  if (c > h) h = c;
  return h;
}

// DFS over exactly maxDepth phase-1 moves; onEndpoint() runs at each goal endpoint
// (twist = flip = slice = 0) and returns true to stop the search early.
function dfs1(twist, flip, slice, depth, maxDepth, lastFace, onEndpoint) {
  if (++nodes > nodeBudget) { budgetHit = true; return true; }
  if (depth === maxDepth) {
    if (twist === 0 && flip === 0 && slice === 0) return onEndpoint();
    return false;
  }
  const rem = maxDepth - depth;
  let h = prunTwistSlice[twist * 495 + slice];
  const hb = prunFlipSlice[flip * 495 + slice];
  if (hb > h) h = hb;
  const hc = prunTwistFlip[twist * 2048 + flip];
  if (hc > h) h = hc;
  if (h > rem) return false;
  const tBase = twist * 18, fBase = flip * 18, sBase = slice * 18;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face % 3 === lastFace % 3 && face < lastFace) continue;
    path1[depth] = m;
    if (dfs1(twistMove[tBase + m], flipMove[fBase + m], sliceMove[sBase + m], depth + 1, maxDepth, face, onEndpoint)) return true;
    if (budgetHit) return true;
  }
  return false;
}

// Apply the current phase-1 path to the initial cubie and read off phase-2 coordinates.
// Ping-pong scratch buffers: no allocation per move.
const bufA = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
const bufB = { cp: new Array(8), co: new Array(8), ep: new Array(12), eo: new Array(12) };
function rank8(arr, offset, sub) {
  let rank = 0;
  for (let i = 0; i < 8; i++) {
    let cnt = 0;
    const v = arr[offset + i] - sub;
    for (let j = i + 1; j < 8; j++) if (arr[offset + j] - sub < v) cnt++;
    rank += cnt * FACT[7 - i];
  }
  return rank;
}
function endpointOf(cubie, d1) {
  let src = bufA, dst = bufB;
  for (let j = 0; j < 8; j++) { src.cp[j] = cubie.cp[j]; src.co[j] = cubie.co[j]; }
  for (let j = 0; j < 12; j++) { src.ep[j] = cubie.ep[j]; src.eo[j] = cubie.eo[j]; }
  for (let i = 0; i < d1; i++) {
    const mv = MOVES[path1[i]];
    for (let j = 0; j < 8; j++) { const s = mv.cp[j]; dst.cp[j] = src.cp[s]; dst.co[j] = (src.co[s] + mv.co[j]) % 3; }
    for (let j = 0; j < 12; j++) { const s = mv.ep[j]; dst.ep[j] = src.ep[s]; dst.eo[j] = (src.eo[s] + mv.eo[j]) % 2; }
    const tmp = src; src = dst; dst = tmp;
  }
  let sp = 0;
  for (let i = 0; i < 4; i++) {
    let cnt = 0;
    const v = src.ep[8 + i] - 8;
    for (let j = i + 1; j < 4; j++) if (src.ep[8 + j] - 8 < v) cnt++;
    sp += cnt * FACT[3 - i];
  }
  const cs = rank8(src.cp, 0, 0) * 24 + sp;
  const us = rank8(src.ep, 0, 0) * 24 + sp;
  const lb2 = Math.max(prunCornerSlice[cs], prunUdSlice[us]);
  return { cs, us, lb2, path: Array.from(path1.subarray(0, d1)) };
}

function solveCube(cubie, budget) {
  if (isSolved(cubie)) return { sol: [], used: 0 };
  const twist0 = twistCoord(cubie.co), flip0 = flipCoord(cubie.eo), slice0 = sliceCoord(cubie.ep);
  const lb1 = phase1H(twist0, flip0, slice0);
  nodes = 0; nodeBudget = budget; budgetHit = false;
  let best = Infinity, bestSol = null;

  // Solve phase 2 for one endpoint, trying to beat `best`; returns the simplified total or null.
  function tryEndpoint(ep, d1) {
    const key = ep.cs * 967680 + ep.us;
    let sol2 = solCache.get(key);
    if (sol2 === undefined) {
      const limit = best === Infinity ? 18 : best - d1 + 1;
      if (limit < ep.lb2) return null;
      const chLimit = capHitLimit.get(key);
      if (chLimit !== undefined && limit <= chLimit) return null;
      p2Limit = Math.min(nodeBudget, nodes + P2_EP_CAP);
      sol2 = solvePhase2(ep.cs, ep.us, limit);
      if (sol2) solCache.set(key, sol2);
      else { if (p2CapHit) capHitLimit.set(key, limit); return null; }
    }
    return simplify(ep.path.concat(sol2));
  }

  // Endpoints are streamed in small batches, sorted by phase-2 lower bound within each batch,
  // so improvements land early (tightening later phase-2 limits) and no enumeration work is
  // wasted when the budget runs out mid-depth.
  let buffer = [];
  function flushBuffer(d1) {
    buffer.sort((a, b) => a.lb2 - b.lb2);
    for (const ep of buffer) {
      if (budgetHit) break;
      if (d1 + ep.lb2 - 2 >= best) break;
      const sol = tryEndpoint(ep, d1);
      if (sol && sol.length < best) { best = sol.length; bestSol = sol; }
    }
    buffer = [];
  }

  for (let d1 = lb1; d1 <= 13 && !budgetHit; d1++) {
    if (bestSol && d1 - 2 >= best) break; // even a 0-move phase 2 could not improve
    dfs1(twist0, flip0, slice0, 0, d1, -1, () => {
      const ep = endpointOf(cubie, d1);
      if (d1 + ep.lb2 - 2 < best) {
        buffer.push(ep);
        if (buffer.length >= EP_BATCH) flushBuffer(d1);
      }
      return false;
    });
    flushBuffer(d1);
  }

  if (!bestSol) bestSol = fallbackSolve(cubie, twist0, flip0, slice0, lb1);
  return { sol: bestSol, used: nodes };
}

// Last resort (should not normally run): shortest phase 1, then optimal phase 2 for a few
// endpoints, with its own generous caps. Guarantees a solution exists to return.
function fallbackSolve(cubie, twist0, flip0, slice0, lb1) {
  const savedBudget = nodeBudget, savedNodes = nodes;
  nodes = 0; nodeBudget = 25000000; budgetHit = false;
  let result = null, tried = 0;
  for (let d1 = lb1; d1 <= 12 && !result; d1++) {
    dfs1(twist0, flip0, slice0, 0, d1, -1, () => {
      tried++;
      const ep = endpointOf(cubie, d1);
      p2Limit = nodes + 5000000;
      const sol2 = solvePhase2(ep.cs, ep.us, 18);
      if (sol2) { result = simplify(ep.path.concat(sol2)); return true; }
      return tried >= 8;
    });
  }
  nodeBudget = savedBudget;
  nodes = savedNodes;
  return result;
}

// ---------- inverse cube ----------
// Solving the inverse explores a different search tree; the better of the two solutions wins.
function invertCubie(c) {
  const inv = identityCubie();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = (2 - c.eo[i]) % 2; }
  return inv;
}
function invertSolution(sol) {
  const out = [];
  for (let i = sol.length - 1; i >= 0; i--) {
    const m = sol[i], face = (m / 3) | 0, k = m % 3;
    out.push(face * 3 + (k === 0 ? 2 : k === 1 ? 1 : 0));
  }
  return out;
}

// ---------- main ----------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
let carry = 0;
for (const id of readdirSync(I).sort()) {
  let answer = '\n';
  try {
    const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cubie = cubieFromFacelets(text);
    if (cubie) {
      const budget = BASE_BUDGET + carry;
      const fwd = solveCube(cubie, Math.floor(budget / 2));
      const invRes = solveCube(invertCubie(cubie), budget - fwd.used);
      let sol = fwd.sol;
      if (invRes.sol) {
        const invSol = invertSolution(invRes.sol);
        if (!sol || invSol.length < sol.length) sol = invSol;
      }
      carry = Math.min(BASE_BUDGET, Math.max(0, budget - fwd.used - invRes.used));
      if (sol) {
        // self-check: replay the solution on our own cubie model
        let c = cloneCubie(cubie);
        for (const m of sol) c = multiply(c, MOVES[m]);
        if (isSolved(c)) answer = sol.map(moveName).join(' ') + '\n';
      }
    }
  } catch { /* leave the empty answer */ }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), answer);
}
