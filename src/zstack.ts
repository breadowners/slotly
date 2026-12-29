/**
 * 2.5D Z-stack watertight mesher for trays with open seams (floor dovetails + vertical wall-end locks)
 * and/or integrated corner rod sockets (top blind sockets, bottom 45°-conical-roof blind sockets, or through-holes).
 *
 * Topology guarantee:
 *  - Slab 0 (z = 0..base): P_0 = floor polygon (including floor dovetails, bridges, closed-seam joints, wall-end locks, bosses).
 *  - Slab 1 (z = base..H): P_1 = wall polygon (closed outer walls, dividers, closed-seam joints, wall-end locks, bosses), with P_1 ⊆ P_0.
 *  - At z = base: exposedFloor = P_0 \ P_1. Every edge across P_0, P_1, and exposedFloor is subdivided at all shared vertices,
 *    so ∂P_0 = ∂P_1 + ∂exposedFloor identically with zero T-junctions and every 3D edge having degree 2 and zero net winding.
 *  - Rod sockets sit strictly inside solid corner bosses (surrounded by ≥ max(wall, 1.6) mm): bottom sockets cut a circular hole
 *    from the z = 0 cap and close upward with a 45° conical roof (0 overhangs > 45°); top sockets cut from z = H and cap flat at H − d.
 */
import * as THREE from 'three';
import polygonClipping, { type MultiPolygon, type Polygon, type Ring as ClipRing } from 'polygon-clipping';
import { dividerPositions, hasWall, type Settings, type Side, type Tile } from './geometry';
import { defaultConnection, femaleJointPolygon, maleJointPolygon, type Connection } from './connections';
import { cap, edgeProfile, FINISH_EPS, finishParams, fitRingRadii, fitsRing, largestFit, loftRing, prepareRing, sortLoftLevels, Soup, uniqRing, type LoftLevel, type Rim } from './finish';
import { defaultOpenJoint, resolveSeamTeeth, wallLockMetrics, type OpenSeamJoint, type RodSocket } from './levels';

type Pt = [number, number];
type CleanPoly = { outer: Pt[]; holes: Pt[][] };
type Box = [number, number, number, number];

const Q = 1e5;
const snap = (n: number) => Math.round(n * Q) / Q;
/**
 * polygon-clipping can throw on edges that differ only by floating-point noise. The exact inputs are tried first (so
 * every result that worked before is unchanged), then the same shapes on progressively coarser grids, 0.01 µm to 1 µm.
 */
function sturdy(op: (first: Polygon | MultiPolygon, ...rest: (Polygon | MultiPolygon)[]) => MultiPolygon) {
 const onGrid = (g: Polygon | MultiPolygon, q: number): Polygon | MultiPolygon => JSON.parse(JSON.stringify(g), (_, v) => typeof v === 'number' ? Math.round(v * q) / q : v);
 return (first: Polygon | MultiPolygon, ...rest: (Polygon | MultiPolygon)[]): MultiPolygon => {
  let failure: unknown;
  for (const q of [0, 1e5, 1e4, 1e3]) try { return q ? op(onGrid(first, q), ...rest.map(g => onGrid(g, q))) : op(first, ...rest); } catch (e) { failure ??= e; }
  throw failure;
 };
}
const clipUnion = sturdy((a, ...b) => polygonClipping.union(a, ...b)), clipDifference = sturdy((a, ...b) => polygonClipping.difference(a, ...b));
const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]];
const near = (a: number, b: number, tol = 0.02) => Math.abs(a - b) < tol;
const addBox = (list: Box[], x0: number, y0: number, x1: number, y1: number, m = 0.05) => {
 list.push([Math.min(x0, x1) - m, Math.min(y0, y1) - m, Math.max(x0, x1) + m, Math.max(y0, y1) + m]);
};
const inBox = (p: Pt, b: Box) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
const ptProtected = (p: Pt, boxes: Box[]) => boxes.some(b => inBox(p, b));
const segProtected = (a: Pt, b: Pt, boxes: Box[]) => {
 const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
 return ptProtected(mid, boxes) || (ptProtected(a, boxes) && ptProtected(b, boxes));
};

function emitStrips(pos: Soup, rings: Pt[][], levels: LoftLevel[], hole: boolean) {
 const same = (a: Pt, b: Pt) => a === b || (a[0] === b[0] && a[1] === b[1]);
 for (let l = 0; l < rings.length - 1; l++) {
  const A = rings[l], B = rings[l + 1], z0 = levels[l].z, z1 = levels[l + 1].z, m = A.length;
  for (let k = 0; k < m; k++) {
   const k1 = (k + 1) % m, a = A[k], b = A[k1], a2 = B[k], b2 = B[k1];
   if (!same(a, b)) {
    if (hole) pos.tri(a[0], a[1], z0, b2[0], b2[1], z1, b[0], b[1], z0);
    else pos.tri(a[0], a[1], z0, b[0], b[1], z0, b2[0], b2[1], z1);
   }
   if (!same(a2, b2)) {
    if (hole) pos.tri(a[0], a[1], z0, a2[0], a2[1], z1, b2[0], b2[1], z1);
    else pos.tri(a[0], a[1], z0, b2[0], b2[1], z1, a2[0], a2[1], z1);
   }
  }
 }
}

type LoftResult = { rings: Pt[][]; levels: LoftLevel[]; rim: number; foot: number };
const zeroShift = () => 0;

function loftSafe(
 ringCCW: Pt[],
 r: number[],
 prio: boolean[],
 w0: number[],
 w1: number[],
 z0: number,
 z1: number,
 footReq: number,
 rimReq: number,
 rimKind: Rim,
 isHole: boolean,
): LoftResult {
 const makeLevels = (foot: number, rim: number): LoftLevel[] => sortLoftLevels([
  ...(foot >= FINISH_EPS ? [{ z: z0, d: isHole ? foot : -foot, k: 0 as const }, { z: z0 + foot, d: 0, k: 0 as const }] : [{ z: z0, d: 0, k: 0 as const }]),
  ...(rim >= FINISH_EPS ? edgeProfile(rimKind, rim, z1 - rim, z1, isHole ? 1 : -1, 1) : [{ z: z1, d: 0, k: 1 as const }]),
 ]);
 const R = prepareRing(ringCCW, r, ringCCW.map(() => 0), [w0, w1]);
 const tryFit = (foot: number, rim: number): LoftResult | undefined => {
  const levels = makeLevels(foot, rim);
  let k = fitRingRadii(R, levels, zeroShift, prio);
  let lofted = loftRing(R, levels, zeroShift, k);
  if (!lofted && fitsRing(R, levels, zeroShift, k.map(() => 0))) {
   const x = largestFit(v => fitsRing(R, levels, zeroShift, k.map(c => c * v)), 1);
   k = k.map(c => c * x);
   lofted = loftRing(R, levels, zeroShift, k);
  }
  return lofted ? { ...lofted, rim, foot } : undefined;
 };
 const direct = tryFit(footReq, rimReq);
 if (direct) return direct;
 if (footReq > 0 || rimReq > 0) {
  const zeros = r.map(() => 0);
  const scale = largestFit(v => fitsRing(R, makeLevels(footReq * v >= FINISH_EPS ? footReq * v : 0, rimReq * v >= FINISH_EPS ? rimReq * v : 0), zeroShift, zeros), 1);
  const f = footReq * scale >= FINISH_EPS ? footReq * scale : 0;
  const rm = rimReq * scale >= FINISH_EPS ? rimReq * scale : 0;
  const scaled = tryFit(f, rm);
  if (scaled) return scaled;
 }
 const flat = tryFit(0, 0);
 if (flat) return flat;
 return { rings: [ringCCW, ringCCW], levels: [{ z: z0, d: 0, k: 0 }, { z: z1, d: 0, k: 1 }], rim: 0, foot: 0 };
}

function cornerRadii(
 ringCCW: Pt[],
 isHole: boolean,
 boxes: Box[],
 W: number,
 L: number,
 wall: number,
 F: { corner: number; pocket: number; ends?: Pt[] },
 outerOnly = false,
 minConvex = 0,
): { r: number[]; prio: boolean[] } {
 const m = ringCCW.length;
 const r = new Array<number>(m).fill(0);
 const prio = new Array<boolean>(m).fill(false);
 const concentric = Math.max(F.pocket, Math.max(0, F.corner - wall));
 /** A wall that ends at the drawer is rounded evenly, not as a tray corner. A little under half, so that both roundings always fit. */
 const isEnd = (p: Pt) => !!F.ends?.some(e => near(e[0], p[0]) && near(e[1], p[1])), endR = Math.min(F.corner, wall / 2 - 0.02);
 const isModuleCorner = (p: Pt) => (near(p[0], 0) || near(p[0], W)) && (near(p[1], 0) || near(p[1], L));
 const isInnerModuleCorner = (p: Pt) => (near(p[0], wall) || near(p[0], W - wall)) && (near(p[1], wall) || near(p[1], L - wall));
 for (let i = 0; i < m; i++) {
  const prev = ringCCW[(i + m - 1) % m], curr = ringCCW[i], next = ringCCW[(i + 1) % m];
  if (ptProtected(curr, boxes) || segProtected(prev, curr, boxes) || segProtected(curr, next, boxes)) continue;
  const ux = curr[0] - prev[0], uy = curr[1] - prev[1], vx = next[0] - curr[0], vy = next[1] - curr[1];
  const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
  if (lu < 1e-4 || lv < 1e-4) continue;
  const turn = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (Math.abs(turn) < 0.25) continue;
  if (outerOnly) {
   if (!isHole && turn > 0 && isModuleCorner(curr)) { const end = isEnd(curr), target = end ? endR : F.corner; if (target >= minConvex) { r[i] = target; prio[i] = !end; } }
   continue;
  }
  if (!isHole) {
   if (turn > 0) {
    const end = isEnd(curr), tray = !end && isModuleCorner(curr), target = tray ? F.corner : end ? endR : Math.min(F.corner, wall / 2);
    if (target >= minConvex) { r[i] = target; prio[i] = tray; }
   } else {
    r[i] = isInnerModuleCorner(curr) ? concentric : F.pocket;
    prio[i] = isInnerModuleCorner(curr);
   }
  } else {
   if (turn > 0) {
    r[i] = isInnerModuleCorner(curr) ? concentric : F.pocket;
    prio[i] = isInnerModuleCorner(curr);
   } else {
    r[i] = Math.min(F.pocket, wall / 2);
   }
  }
 }
 return { r, prio };
}

function round2DRing(
 ringCCW: Pt[],
 isHole: boolean,
 boxes: Box[],
 W: number,
 L: number,
 wall: number,
 F: { corner: number; pocket: number; ends?: Pt[] },
 outerOnly = false,
 minConvex = 0,
): Pt[] {
 const { r, prio } = cornerRadii(ringCCW, isHole, boxes, W, L, wall, F, outerOnly, minConvex);
 if (!r.some(v => v >= FINISH_EPS)) return ringCCW;
 const zeros = ringCCW.map(() => 0);
 const res = loftSafe(ringCCW, r, prio, zeros, zeros, 0, 1, 0, 0, 'none', isHole);
 const out = uniqRing(res.rings[0]).map(([x, y]): Pt => [snap(x), snap(y)]);
 return out.length >= 3 ? out : ringCCW;
}

function signedArea(r: Pt[]): number {
 let a = 0;
 for (let i = 0; i < r.length; i++) {
  const p = r[i], q = r[(i + 1) % r.length];
  a += p[0] * q[1] - q[0] * p[1];
 }
 return a / 2;
}

function cleanRing(ring: ClipRing, wantCCW: boolean): Pt[] {
 const raw: Pt[] = [];
 // polygon-clipping rings are closed (first === last)
 const limit = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.length - 1 : ring.length;
 for (let i = 0; i < limit; i++) {
  const p: Pt = [snap(ring[i][0]), snap(ring[i][1])];
  if (!raw.length || raw[raw.length - 1][0] !== p[0] || raw[raw.length - 1][1] !== p[1]) raw.push(p);
 }
 while (raw.length > 1 && raw[0][0] === raw[raw.length - 1][0] && raw[0][1] === raw[raw.length - 1][1]) raw.pop();
 if (raw.length < 3) return [];
 // Remove collinear intermediate vertices
 let changed = true;
 while (changed && raw.length > 3) {
  changed = false;
  for (let i = 0; i < raw.length; i++) {
   const a = raw[(i + raw.length - 1) % raw.length], b = raw[i], c = raw[(i + 1) % raw.length];
   const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
   const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
   if (lu < 1e-6 || lv < 1e-6 || (Math.abs(ux * vy - uy * vx) <= 1e-8 * lu * lv && ux * vx + uy * vy > 0)) {
    raw.splice(i, 1); changed = true; break;
   }
  }
 }
 if (raw.length < 3) return [];
 const area = signedArea(raw);
 if (Math.abs(area) < 1e-6) return [];
 if ((area > 0) !== wantCCW) raw.reverse();
 return raw;
}

function extractPolys(mp: MultiPolygon): CleanPoly[] {
 const out: CleanPoly[] = [];
 for (const poly of mp) {
  const outer = cleanRing(poly[0], true);
  if (outer.length < 3) continue;
  const holes: Pt[][] = [];
  for (let i = 1; i < poly.length; i++) {
   const h = cleanRing(poly[i], false);
   if (h.length >= 3) holes.push(h);
  }
  out.push({ outer, holes });
 }
 return out;
}

/** Point-in-ring test (ray casting). */
function pointInRing(p: Pt, ring: Pt[]): boolean {
 let inside = false;
 for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
  const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
  if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
 }
 return inside;
}

function pointInPoly(p: Pt, poly: CleanPoly): boolean {
 return pointInRing(p, poly.outer) && !poly.holes.some(h => pointInRing(p, h));
}

/** Subdivide every segment in `ring` at any point from `pts` that lies strictly on the segment (eliminates all T-junctions). */
function splitRing(ring: Pt[], pts: Pt[]): Pt[] {
 const out: Pt[] = [];
 const m = ring.length;
 for (let i = 0; i < m; i++) {
  const a = ring[i], b = ring[(i + 1) % m];
  out.push(a);
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) continue;
  const len = Math.sqrt(l2);
  const xMin = Math.min(a[0], b[0]) - 2e-5, xMax = Math.max(a[0], b[0]) + 2e-5;
  const yMin = Math.min(a[1], b[1]) - 2e-5, yMax = Math.max(a[1], b[1]) + 2e-5;
  const mids: { p: Pt; t: number }[] = [];
  for (const p of pts) {
   if (p[0] < xMin || p[0] > xMax || p[1] < yMin || p[1] > yMax) continue;
   if ((p[0] === a[0] && p[1] === a[1]) || (p[0] === b[0] && p[1] === b[1])) continue;
   const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2;
   if (t <= 1e-6 || t >= 1 - 1e-6) continue;
   const dist = Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len;
   if (dist < 2e-5) mids.push({ p, t });
  }
  if (mids.length) {
   mids.sort((u, v) => u.t - v.t);
   for (const { p } of mids) {
    const prev = out[out.length - 1];
    if (prev[0] !== p[0] || prev[1] !== p[1]) out.push(p);
   }
  }
 }
 return out;
}

/** Collect deduplicated vertex pool across multiple polygon sets, then split every ring at shared vertices. */
function harmonize(...sets: CleanPoly[][]) {
 const seen = new Map<string, Pt>();
 for (const set of sets) for (const poly of set) for (const r of [poly.outer, ...poly.holes]) for (const p of r) {
  const k = `${p[0]},${p[1]}`;
  if (!seen.has(k)) seen.set(k, p);
 }
 const pts = [...seen.values()];
 for (const set of sets) for (const poly of set) {
  poly.outer = splitRing(poly.outer, pts);
  poly.holes = poly.holes.map(h => splitRing(h, pts));
 }
}

/** Polygon approximation of a circle (CCW if ccw=true, CW if ccw=false). */
function circleRing(cx: number, cy: number, r: number, segs: number, ccw: boolean): Pt[] {
 const pts: Pt[] = [];
 for (let i = 0; i < segs; i++) {
  const a = ((ccw ? 1 : -1) * 2 * Math.PI * i) / segs;
  pts.push([snap(cx + r * Math.cos(a)), snap(cy + r * Math.sin(a))]);
 }
 return pts;
}

/** Convex hull, counter-clockwise, without collinear points (Andrew's monotone chain). */
function convexHull(points: Pt[]): Pt[] {
 const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
 const half = (list: Pt[]) => {
  const out: Pt[] = [];
  for (const q of list) {
   while (out.length > 1) { const a = out[out.length - 2], b = out[out.length - 1]; if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) > 1e-9) break; out.pop(); }
   out.push(q);
  }
  return out.slice(0, -1);
 };
 return [...half(p), ...half(p.reverse())];
}
/** Narrowest slot left open beside a rod boss; anything tighter is filled solid. */
const BOSS_SLOT = 2.5;
/**
 * Rod boss polygon: flush with the corner's two outer walls and rounded on the interior, or, away from a corner,
 * a post joined to any wall or divider it nearly touches. `tie` always joins it to the nearest one (a post in an
 * open-bottom tray has no floor to stand on).
 */
function bossPolygon(sk: RodSocket, W: number, L: number, walls: { axis: 'x' | 'y'; lo: number; hi: number }[], wall: number, tie: boolean): Polygon {
 const r = sk.bossR, segs = 24;
 const disk: Polygon = [circleRing(sk.x, sk.y, r, segs, true)];
 if (!sk.corner) {
  const near_ = walls.map(w => {
   const at = w.axis === 'x' ? sk.x : sk.y, mid = (w.lo + w.hi) / 2;
   return { ...w, mid, at, slot: Math.max(w.lo - (at + r), at - r - w.hi) };
  }).sort((a, b) => a.slot - b.slot);
  // Points of the joined outline. Its convex hull is the boss drawn out to the wall in one clean shape: no tangent
  // edges for the polygon union to trip over.
  const pts: Pt[] = [...disk[0] as Pt[]];
  /** To the wall's far face when the boss is flush with it, else into the middle of the wall. */
  const reach = (w: typeof near_[number]) => w.at > w.mid ? (w.at - r <= w.lo + 1e-6 ? w.lo : w.mid) : (w.at + r >= w.hi - 1e-6 ? w.hi : w.mid);
  const joined = near_.filter(w => w.slot < BOSS_SLOT && Math.abs(w.at - w.mid) > 1e-6);
  for (const w of joined) for (const side of [-r, r]) pts.push(w.axis === 'x' ? [snap(reach(w)), snap(sk.y + side)] : [snap(sk.x + side), snap(reach(w))]);
  // Beside two walls that meet: fill the corner too.
  for (const a of joined) for (const b of joined) if (a.axis === 'x' && b.axis === 'y') pts.push([snap(reach(a)), snap(reach(b))]);
  const body: Polygon = joined.length ? [convexHull(pts)] : disk;
  const tieTo = near_[0];
  if (tie && tieTo && tieTo.slot >= BOSS_SLOT) {
   const half = Math.max(wall, 1.2) / 2, u0 = snap(Math.min(tieTo.at, tieTo.mid)), u1 = snap(Math.max(tieTo.at, tieTo.mid));
   return clipUnion(body, tieTo.axis === 'x' ? rect(u0, snap(sk.y - half), u1, snap(sk.y + half)) : rect(snap(sk.x - half), u0, snap(sk.x + half), u1))[0];
  }
  return body;
 }
 // Flush corner fill so no narrow crevice forms between the round boss and the outer corner
 const x0 = sk.corner[0] === 'l' ? 0 : W - r, x1 = sk.corner[0] === 'l' ? r : W;
 const y0 = sk.corner[1] === 'f' ? 0 : L - r, y1 = sk.corner[1] === 'f' ? r : L;
 const mp = clipUnion(disk, rect(x0, y0, x1, y1));
 return mp[0];
}

/** Vertical side wall strip for one ring (CCW outer or CW hole) from z0 to z1. */
function extrudeRing(pos: Soup, ring: Pt[], z0: number, z1: number) {
 const m = ring.length;
 for (let i = 0; i < m; i++) {
  const a = ring[i], b = ring[(i + 1) % m];
  if (a[0] === b[0] && a[1] === b[1]) continue;
  pos.tri(a[0], a[1], z0, b[0], b[1], z0, b[0], b[1], z1);
  pos.tri(a[0], a[1], z0, b[0], b[1], z1, a[0], a[1], z1);
 }
}

function extrudePolys(pos: Soup, polys: CleanPoly[], z0: number, z1: number) {
 for (const p of polys) {
  extrudeRing(pos, p.outer, z0, z1);
  for (const h of p.holes) extrudeRing(pos, h, z0, z1);
 }
}

/** Physical dimensions of tactile index pips printed on the free right edge of tolerance test coupons, mm. */
export const TEST_MARK_WIDTH = 1.8;
export const TEST_MARK_DEPTH = 1.4;
export const TEST_MARK_PITCH = 3.6;

/**
 * Build one closed, watertight, consistently wound solid for any tile that uses open seams
 * (floor dovetails + vertical wall-end locks) and/or corner rod sockets.
 */
export function zStackTrayGeometry(
 tile: Tile,
 s: Settings,
 c: Connection = defaultConnection,
 oj: OpenSeamJoint = defaultOpenJoint,
): THREE.BufferGeometry {
 // A rod post can stand anywhere, so it may leave a web of wall too thin for a rounded edge on both sides. Ease the
 // edge breaks on that tray until the two no longer meet.
 if (tile.sockets?.some(k => !k.corner)) for (const ease of [1, 0.5, 0.25]) { const g = buildZStack(tile, s, c, oj, ease, true); if (g) return g; }
 return buildZStack(tile, s, c, oj, tile.sockets?.some(k => !k.corner) ? 0 : 1, false)!;
}
/** True when two rings of one cap touch or cross (each ring on its own is already checked by the loft). */
function ringsMeet(polys: CleanPoly[], extra: Pt[][][]): boolean {
 const side = (a: Pt, b: Pt, p: Pt) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
 const box = (r: Pt[]): Box => [Math.min(...r.map(p => p[0])), Math.min(...r.map(p => p[1])), Math.max(...r.map(p => p[0])), Math.max(...r.map(p => p[1]))];
 const apart = (a: Box, b: Box) => a[0] > b[2] + 1e-6 || b[0] > a[2] + 1e-6 || a[1] > b[3] + 1e-6 || b[1] > a[3] + 1e-6;
 return polys.some((poly, i) => {
  const rings = [poly.outer, ...poly.holes, ...extra[i]], boxes = rings.map(box);
  for (let m = 0; m < rings.length; m++) for (let n = m + 1; n < rings.length; n++) {
   if (apart(boxes[m], boxes[n])) continue;
   for (let j = 0; j < rings[m].length; j++) {
    const a = rings[m][j], b = rings[m][(j + 1) % rings[m].length], ab = box([a, b]);
    if (apart(ab, boxes[n])) continue;
    for (let k = 0; k < rings[n].length; k++) {
     const p = rings[n][k], q = rings[n][(k + 1) % rings[n].length];
     if (!apart(ab, box([p, q])) && side(a, b, p) * side(a, b, q) <= 1e-9 && side(p, q, a) * side(p, q, b) <= 1e-9) return true;
    }
   }
   // One hole inside another, or a hole that left the outline.
   const inside = pointInRing(rings[n][0], rings[m]);
   if (m === 0 ? !inside : inside || pointInRing(rings[m][0], rings[n])) return true;
  }
  return false;
 });
}
/** `ease` scales the foot and rim edge breaks. With `check`, returns undefined when they make two rings of a cap meet. */
function buildZStack(tile: Tile, s: Settings, c: Connection, oj: OpenSeamJoint, ease: number, check: boolean): THREE.BufferGeometry | undefined {
 const W = tile.width, L = tile.length, H = tile.height ?? s.height, bottomless = !!s.bottomless, base = bottomless ? 0 : s.base;
 const open = tile.openEdges ?? { left: false, right: false, front: false, back: false };
 const tol = oj.tolerance;
 const bridge = Math.max(0, s.gap - tol);
 const trim = Math.max(0, tol - s.gap);
 const eps = 0.01;

 // ── 1. Collect floor additions/subtractions and wall additions/subtractions ──
 const floorAdd: Polygon[] = [rect(0, 0, W, L)];
 const floorSub: Polygon[] = [];
 const wallAdd: Polygon[] = [];
 const bothAdd: Polygon[] = [];
 const bothSub: Polygon[] = [];
 const wallProtect: Box[] = [];
 const floorProtect: Box[] = [];
 const F = tile.testCoupon || (tile.testMarks ?? 0) > 0
  ? { corner: 0, pocket: 0, floor: 0, rim: 0, rimKind: 'none' as Rim, foot: 0 }
  : finishParams({ ...s, height: H, bottomless });
 if (ease < 1) { F.rim = F.rim * ease >= FINISH_EPS ? F.rim * ease : 0; F.foot = F.foot * ease >= FINISH_EPS ? F.foot * ease : 0; if (!F.rim) F.rimKind = 'none'; }
 /** Tray corners where one of the two walls is left to the drawer, so the other one ends there. */
 const ends = ([['left', 'front'], ['left', 'back'], ['right', 'front'], ['right', 'back']] as const).filter(([a, b]) => !open[a] && !open[b] && hasWall(tile, a) !== hasWall(tile, b)).map(([a, b]): Pt => [a === 'left' ? 0 : W, b === 'front' ? 0 : L]);
 const R = { corner: F.corner, pocket: F.pocket, ends };
 const hasFinish = F.corner > 0 || F.pocket > 0 || F.rim > 0 || F.foot > 0;

 // Closed outer walls (extending across `bridge` on perpendicular positive open sides so outer walls meet with exact `tol` clearance)
 const wallMissing = (side: Side) => !hasWall(tile, side);
 const xWallLo = open.left ? trim : 0, xWallHi = open.right ? W + bridge : W;
 const yWallLo = open.front ? trim : 0, yWallHi = open.back ? L + bridge : L;
 if (!wallMissing('left')) wallAdd.push(rect(0, yWallLo, s.wall, yWallHi));
 if (!wallMissing('right')) wallAdd.push(rect(W - s.wall, yWallLo, W, yWallHi));
 if (!wallMissing('front')) wallAdd.push(rect(xWallLo, 0, xWallHi, s.wall));
 if (!wallMissing('back')) wallAdd.push(rect(xWallLo, L - s.wall, xWallHi, L));

 // Internal compartment dividers
 for (const cx of dividerPositions(tile, 'x')) wallAdd.push(rect(cx - s.wall / 2, yWallLo, cx + s.wall / 2, yWallHi));
 for (const cy of dividerPositions(tile, 'y')) wallAdd.push(rect(xWallLo, cy - s.wall / 2, xWallHi, cy + s.wall / 2));

 // Closed-seam wall joints (on non-open shared edges)
 if (c.type !== 'none') {
  const neck = c.type === 'dovetail' ? c.width * 0.7 : c.width;
  const slope = (c.width - neck) / (2 * c.depth);
  const sideClr = c.tolerance * Math.sqrt(1 + slope * slope);
  const tipHalf = neck / 2 + slope * (c.depth + c.tolerance) + sideClr;
  for (const side of ['left', 'right', 'front', 'back'] as const) {
   if (!tile.edges?.[side] || open[side]) continue;
   const vertical = side === 'left' || side === 'right';
   const positive = side === 'right' || side === 'back';
   const span = vertical ? L : W;
   const map = (u: number, v: number): Pt => vertical ? [positive ? W + u : u, v] : [v, positive ? L + u : u];
   for (let i = 1; i <= c.count; i++) {
    const center = (span * i) / (c.count + 1);
    if (positive) {
     bothAdd.push([maleJointPolygon(center, neck, c.width, c.depth, s.gap, eps).map(([u, v]) => map(u, v))]);
     const p0 = map(0, center - tipHalf), p1 = map(s.gap + c.depth, center + tipHalf);
     addBox(wallProtect, p0[0], p0[1], p1[0], p1[1]);
     addBox(floorProtect, p0[0], p0[1], p1[0], p1[1]);
    } else {
     bothSub.push([femaleJointPolygon(center, neck, c.width, c.depth, c.tolerance, eps).map(([u, v]) => map(u, v))]);
     const p0 = map(0, center - tipHalf), p1 = map(c.depth + c.tolerance, center + tipHalf);
     addBox(wallProtect, p0[0], p0[1], p1[0], p1[1]);
     addBox(floorProtect, p0[0], p0[1], p1[0], p1[1]);
     // Solid wall keepout around receiver socket
     wallAdd.push(vertical
      ? rect(0, center - tipHalf - s.wall, c.depth + c.tolerance + s.wall, center + tipHalf + s.wall)
      : rect(center - tipHalf - s.wall, 0, center + tipHalf + s.wall, c.depth + c.tolerance + s.wall));
    }
   }
  }
 }

 // Open-seam floor bridges, floor dovetails, and vertical wall-end locks
 const fDepth = oj.floorDepth;
 const wl = wallLockMetrics(s, oj);

 for (const side of ['left', 'right', 'front', 'back'] as const) {
  if (!open[side]) continue;
  const vertical = side === 'left' || side === 'right';
  const positive = side === 'right' || side === 'back';
  const span = vertical ? L : W;
  const map = (u: number, v: number): Pt => vertical ? [positive ? W + u : u, v] : [v, positive ? L + u : u];

  // Protect open-seam wall terminations and floor dovetail regions from edge rounding/offsets
  const seamU = positive ? bridge : trim;
  const wp0 = map(seamU, 0), wp1 = map(seamU, span);
  addBox(wallProtect, wp0[0], wp0[1], wp1[0], wp1[1]);
  const fp0 = map(0, 0), fp1 = map(positive ? Math.max(bridge, s.gap + fDepth) : trim + fDepth + tol, span);
  addBox(floorProtect, fp0[0], fp0[1], fp1[0], fp1[1]);

  // Floor bridge on positive side (or trim on negative side when s.gap < tol)
  if (positive && bridge > 1e-6) {
   const vLo = vertical ? (open.front ? trim : 0) : (open.left ? trim : 0);
   const vHi = vertical ? (open.back ? L + bridge : L) : (open.right ? W + bridge : W);
   floorAdd.push([[map(-eps, vLo), map(bridge, vLo), map(bridge, vHi), map(-eps, vHi)]]);
  } else if (!positive && trim > 1e-6) {
   floorSub.push([[map(-eps, -eps), map(trim, -eps), map(trim, span + eps), map(-eps, span + eps)]]);
   bothSub.push([[map(-eps, -eps), map(trim, -eps), map(trim, span + eps), map(-eps, span + eps)]]);
  }

  // Interlocking floor dovetails (z = 0..base ONLY — flush interior floor!)
  const teeth = resolveSeamTeeth(span, s, oj);
  if (teeth) {
   const fHead = teeth.head, fNeck = fHead * 0.7;
   for (const center of teeth.centers) {
    if (positive) {
     floorAdd.push([maleJointPolygon(center, fNeck, fHead, fDepth, s.gap, eps).map(([u, v]) => map(u, v))]);
    } else {
     floorSub.push([femaleJointPolygon(center, fNeck, fHead, fDepth, tol, eps).map(([u, v]) => map(u, v))]);
    }
   }
  }

  // Simple flush stepped half-lap wall joint (z = 0..H) where both tiles have a perpendicular wall at the seam end.
  // Easy to print and assemble (no tight vertical dovetail pocket) while keeping the split walls aligned flush.
  if (oj.wallLock) {
   const locks = tile.wallLocks?.[side];
   const ends: [number, boolean][] = [[0, locks ? locks[0] : !(vertical ? open.front : open.left)], [1, locks ? locks[1] : !(vertical ? open.back : open.right)]];
   for (const [endIdx, hasWall] of ends) {
    if (!hasWall) continue;
    const vRange = (d0: number, d1: number): [number, number] => endIdx === 0 ? [d0, d1] : [span - d1, span - d0];
    if (positive) {
     // Flush outer half-lap leaf extending cleanly across the seam
     const [v0, v1] = vRange(0, wl.leaf);
     bothAdd.push([[map(-eps, v0), map(s.gap + wl.depth, v0), map(s.gap + wl.depth, v1), map(-eps, v1)]]);
     const lp0 = map(0, v0), lp1 = map(s.gap + wl.depth, v1);
     addBox(wallProtect, lp0[0], lp0[1], lp1[0], lp1[1]);
     addBox(floorProtect, lp0[0], lp0[1], lp1[0], lp1[1]);
    } else {
     // Matching stepped inner half-lap leaf + full-wall transition bridge + flush outer recess
     const [i0, i1] = vRange(wl.leaf + tol, wl.bossThick);
     const [b0, b1] = vRange(0, wl.bossThick);
     const [r0, r1] = vRange(-eps, wl.leaf + tol);
     bothAdd.push([[map(trim, i0), map(wl.bossLen, i0), map(wl.bossLen, i1), map(trim, i1)]]);
     bothAdd.push([[map(wl.depth + tol, b0), map(wl.bossLen, b0), map(wl.bossLen, b1), map(wl.depth + tol, b1)]]);
     bothSub.push([[map(-eps, r0), map(wl.depth + tol, r0), map(wl.depth + tol, r1), map(-eps, r1)]]);
     const lp0 = map(trim, b0), lp1 = map(wl.bossLen, b1);
     addBox(wallProtect, lp0[0], lp0[1], lp1[0], lp1[1]);
     addBox(floorProtect, lp0[0], lp0[1], lp1[0], lp1[1]);
    }
   }
  }
 }

 // Rod bosses (full height z = 0..H)
 const sockets = tile.sockets ?? [];
 const wallLines = [
  ...(['left', 'right'] as const).filter(side => !wallMissing(side)).map(side => ({ axis: 'x' as const, lo: side === 'left' ? 0 : W - s.wall, hi: side === 'left' ? s.wall : W })),
  ...(['front', 'back'] as const).filter(side => !wallMissing(side)).map(side => ({ axis: 'y' as const, lo: side === 'front' ? 0 : L - s.wall, hi: side === 'front' ? s.wall : L })),
  ...dividerPositions(tile, 'x').map(p => ({ axis: 'x' as const, lo: p - s.wall / 2, hi: p + s.wall / 2 })),
  ...dividerPositions(tile, 'y').map(p => ({ axis: 'y' as const, lo: p - s.wall / 2, hi: p + s.wall / 2 })),
 ];
 for (const sk of sockets) {
  bothAdd.push(bossPolygon(sk, W, L, wallLines, s.wall, bottomless));
  // Away from a corner the box stays off the tray's outer faces, so a boss halfway along a wall does not cost that whole wall its edge finish.
  const pad = 0.1, inset = (v: number, max: number) => sk.corner ? v : Math.min(max - 0.05, Math.max(0.05, v));
  const b: Box = [inset(sk.x - sk.bossR - pad, W), inset(sk.y - sk.bossR - pad, L), inset(sk.x + sk.bossR + pad, W), inset(sk.y + sk.bossR + pad, L)];
  addBox(wallProtect, ...b, 0);
  addBox(floorProtect, ...b, 0);
 }

 // Tactile index pips on the free right outer wall (for joint tolerance test coupons)
 const marks = tile.testMarks ?? 0;
 if (marks > 0 && !open.right && !tile.edges?.right) {
  const startY = L / 2 - ((marks - 1) * TEST_MARK_PITCH) / 2;
  for (let m = 0; m < marks; m++) {
   const cy = startY + m * TEST_MARK_PITCH;
   bothAdd.push(rect(W - eps, cy - TEST_MARK_WIDTH / 2, W + TEST_MARK_DEPTH, cy + TEST_MARK_WIDTH / 2));
  }
 }

 // ── 2. Boolean assembly of P_0 (floor) and P_1 (walls) with strict P_1 ⊆ P_0 ──
 const wallParts = [...wallAdd, ...bothAdd];
 let wallMP: MultiPolygon = wallParts.length ? clipUnion(wallParts[0], ...wallParts.slice(1)) : [];
 if (wallMP.length && bothSub.length) wallMP = clipDifference(wallMP, ...bothSub);

 const P1 = extractPolys(wallMP);
 const tanLines: number[] = [], tanTiers: number[] = [];
 const emitTan = (q: Pt[], z: number, tier: number) => {
  const u = uniqRing(q);
  u.forEach((a, i) => { const b = u[(i + 1) % u.length]; tanLines.push(a[0], a[1], z, b[0], b[1], z); tanTiers.push(tier); });
 };
 const recordRimTan = (res: LoftResult) => {
  if (F.rimKind !== 'fillet' || res.rim < FINISH_EPS) return;
  const top = res.levels.findIndex(v => Math.abs(v.z - H) < 1e-9);
  const low = res.levels.findIndex(v => Math.abs(v.z - (H - res.rim)) < 1e-9);
  if (top >= 0) emitTan(res.rings[top], res.levels[top].z, 1);
  if (low >= 0) emitTan(res.rings[low], res.levels[low].z, 0);
 };

 if (bottomless) {
  const pos = new Soup();
  const sockSegs = 24;
  const loftedP1 = hasFinish
   ? P1.map(p => {
     const wOuter = p.outer.map((a, i) => segProtected(a, p.outer[(i + 1) % p.outer.length], wallProtect) ? 0 : 1);
     const oc = cornerRadii(p.outer, false, wallProtect, W, L, s.wall, R);
     const outerLoft = loftSafe(p.outer, oc.r, oc.prio, wOuter, wOuter, 0, H, F.foot, F.rim, F.rimKind, false);
     const holeLofts = p.holes.map(h => {
      const hCCW = [...h].reverse();
      const wHole = hCCW.map((a, i) => segProtected(a, hCCW[(i + 1) % hCCW.length], wallProtect) ? 0 : 1);
      const hc = cornerRadii(hCCW, true, wallProtect, W, L, s.wall, R);
      return loftSafe(hCCW, hc.r, hc.prio, hCCW.map(() => 0), wHole, 0, H, 0, F.rim, F.rimKind, true);
     });
     return { outer: outerLoft, holes: holeLofts };
    })
   : undefined;
  const botPolys: CleanPoly[] = loftedP1
   ? loftedP1.map(lp => ({ outer: uniqRing(lp.outer.rings[0]), holes: lp.holes.map(h => uniqRing(h.rings[0]).reverse()) }))
   : P1;
  const topPolys: CleanPoly[] = loftedP1
   ? loftedP1.map(lp => ({ outer: uniqRing(lp.outer.rings[lp.outer.rings.length - 1]), holes: lp.holes.map(h => uniqRing(h.rings[h.rings.length - 1]).reverse()) }))
   : P1;
  const botExtra = P1.map(() => [] as Pt[][]);
  const topExtra = P1.map(() => [] as Pt[][]);
  for (const sk of sockets) {
   const holeCW = circleRing(sk.x, sk.y, sk.holeR, sockSegs, false);
   const needBot = sk.bottomDepth > 0 || sk.through;
   const needTop = sk.topDepth > 0 || sk.through;
   if (needBot) {
    const idx = botPolys.findIndex(p => pointInPoly([sk.x, sk.y], p));
    if (idx >= 0) botExtra[idx].push(holeCW);
   }
   if (needTop) {
    const idx = topPolys.findIndex(p => pointInPoly([sk.x, sk.y], p));
    if (idx >= 0) topExtra[idx].push(holeCW);
   }
   if (sk.through) {
    extrudeRing(pos, holeCW, 0, H);
   } else {
    if (sk.bottomDepth > 0) {
     const d = sk.bottomDepth;
     extrudeRing(pos, holeCW, 0, d);
     const apexZ = d + sk.holeR;
     for (let i = 0; i < holeCW.length; i++) {
      const a = holeCW[i], b = holeCW[(i + 1) % holeCW.length];
      pos.tri(a[0], a[1], d, b[0], b[1], d, sk.x, sk.y, apexZ);
     }
    }
    if (sk.topDepth > 0) {
     const zFloor = H - sk.topDepth;
     extrudeRing(pos, holeCW, zFloor, H);
     for (let i = 0; i < holeCW.length; i++) {
      const a = holeCW[i], b = holeCW[(i + 1) % holeCW.length];
      pos.tri(sk.x, sk.y, zFloor, b[0], b[1], zFloor, a[0], a[1], zFloor);
     }
    }
   }
  }
  if (check && (ringsMeet(botPolys, botExtra) || ringsMeet(topPolys, topExtra))) return undefined;
  botPolys.forEach((p, i) => cap(pos, p.outer, [...p.holes, ...botExtra[i]], 0, false));
  if (loftedP1) {
   for (const lp of loftedP1) {
    emitStrips(pos, lp.outer.rings, lp.outer.levels, false);
    recordRimTan(lp.outer);
    for (const h of lp.holes) {
     emitStrips(pos, h.rings, h.levels, true);
     recordRimTan(h);
    }
   }
  } else {
   extrudePolys(pos, P1, 0, H);
  }
  topPolys.forEach((p, i) => cap(pos, p.outer, [...p.holes, ...topExtra[i]], H, true));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos.done(), 3));
  geometry.userData.tangentEdges = new Float32Array(tanLines);
  geometry.userData.tangentTiers = new Uint8Array(tanTiers);
  return geometry;
 }

 const floorParts = [...floorAdd, ...bothAdd];
 let floorMP: MultiPolygon = clipUnion(floorParts[0], ...floorParts.slice(1));
 const allFloorSub = [...floorSub, ...bothSub];
 if (allFloorSub.length) floorMP = clipDifference(floorMP, ...allFloorSub);
 if (hasFinish && (F.corner > 0 || F.pocket > 0)) {
  const minConvexWall = F.rim > 0 ? F.rim + 0.08 : 0;
  const minConvexFloor = F.foot > 0 ? Math.min(F.foot, base) + 0.08 : 0;
  const wallRounded = P1.map(p => [
   round2DRing(p.outer, false, wallProtect, W, L, s.wall, R, false, minConvexWall),
   ...p.holes.map(h => round2DRing([...h].reverse(), true, wallProtect, W, L, s.wall, R, false, 0).reverse()),
  ] as Polygon);
  if (wallRounded.length) wallMP = clipUnion(wallRounded[0], ...wallRounded.slice(1));
  const floorRounded = extractPolys(floorMP).map(p => [
   round2DRing(p.outer, false, floorProtect, W, L, s.wall, R, true, minConvexFloor),
   ...p.holes,
  ] as Polygon);
  if (floorRounded.length) floorMP = clipUnion(floorRounded[0], ...floorRounded.slice(1));
 }
 // Guarantee P_1 ⊆ P_0 (re-union wallMP into floorMP so no wall ever overhangs floor)
 if (wallMP.length) floorMP = clipUnion(floorMP, wallMP);

 const exposedMP: MultiPolygon = wallMP.length ? clipDifference(floorMP, wallMP) : floorMP;

 const P0 = extractPolys(floorMP);
 const P1F = extractPolys(wallMP);
 const exposed = extractPolys(exposedMP);

 // Harmonize vertices across P0, P1F, and exposed at z = base so zero T-junctions exist anywhere
 harmonize(P0, P1F, exposed);

 // ── 3. Build watertight triangle soup ──
 const pos = new Soup();
 const sockSegs = 24;

 const footEff = hasFinish && F.foot >= FINISH_EPS && base > F.foot + 0.05 ? F.foot : 0;
 const rimEff = hasFinish && F.rim >= FINISH_EPS && H - base > F.rim + 0.05 ? F.rim : 0;
 const isPerimEdge = (a: Pt, b: Pt) =>
  (near(a[0], 0) && near(b[0], 0)) || (near(a[0], W) && near(b[0], W)) ||
  (near(a[1], 0) && near(b[1], 0)) || (near(a[1], L) && near(b[1], L));

 const loftedP0 = footEff > 0
  ? P0.map(p => {
    const w0 = p.outer.map((a, i) => {
     const b = p.outer[(i + 1) % p.outer.length];
     return isPerimEdge(a, b) && !segProtected(a, b, floorProtect) ? 1 : 0;
    });
    const zeros = p.outer.map(() => 0);
    return loftSafe(p.outer, zeros, p.outer.map(() => false), w0, zeros, 0, base, footEff, 0, 'none', false);
   })
  : undefined;

 const loftedP1F = rimEff > 0
  ? P1F.map(p => {
    const wOuter = p.outer.map((a, i) => segProtected(a, p.outer[(i + 1) % p.outer.length], wallProtect) ? 0 : 1);
    const zOuter = p.outer.map(() => 0);
    const outerLoft = loftSafe(p.outer, zOuter, p.outer.map(() => false), zOuter, wOuter, base, H, 0, rimEff, F.rimKind, false);
    const holeLofts = p.holes.map(h => {
     const hCCW = [...h].reverse();
     const wHole = hCCW.map((a, i) => segProtected(a, hCCW[(i + 1) % hCCW.length], wallProtect) ? 0 : 1);
     const zHole = hCCW.map(() => 0);
     return loftSafe(hCCW, zHole, hCCW.map(() => false), zHole, wHole, base, H, 0, rimEff, F.rimKind, true);
    });
    return { outer: outerLoft, holes: holeLofts };
   })
  : undefined;

 const botPolysF: CleanPoly[] = loftedP0
  ? P0.map((p, i) => ({ outer: uniqRing(loftedP0[i].rings[0]), holes: p.holes }))
  : P0;
 const topPolysF: CleanPoly[] = loftedP1F
  ? loftedP1F.map(lp => ({ outer: uniqRing(lp.outer.rings[lp.outer.rings.length - 1]), holes: lp.holes.map(h => uniqRing(h.rings[h.rings.length - 1]).reverse()) }))
  : P1F;

 // Prepare bottom cap holes (bottom rod sockets) and top cap holes (top rod sockets)
 const botExtra = P0.map(() => [] as Pt[][]);
 const topExtra = P1F.map(() => [] as Pt[][]);

 for (const sk of sockets) {
  const holeCW = circleRing(sk.x, sk.y, sk.holeR, sockSegs, false);
  const needBot = sk.bottomDepth > 0 || sk.through;
  const needTop = sk.topDepth > 0 || sk.through;
  if (needBot) {
   const idx = botPolysF.findIndex(p => pointInPoly([sk.x, sk.y], p));
   if (idx >= 0) botExtra[idx].push(holeCW);
  }
  if (needTop) {
   const idx = topPolysF.findIndex(p => pointInPoly([sk.x, sk.y], p));
   if (idx >= 0) topExtra[idx].push(holeCW);
  }
  if (sk.through) {
   // Single clean through-hole cylinder from z = 0 to z = H
   extrudeRing(pos, holeCW, 0, H);
  } else {
   if (sk.bottomDepth > 0) {
    // Bottom blind socket: vertical cylinder 0..dBot + 45° conical roof up to dBot + holeR (0 overhangs > 45°)
    const d = sk.bottomDepth;
    extrudeRing(pos, holeCW, 0, d);
    const apexZ = d + sk.holeR;
    for (let i = 0; i < holeCW.length; i++) {
     const a = holeCW[i], b = holeCW[(i + 1) % holeCW.length];
     pos.tri(a[0], a[1], d, b[0], b[1], d, sk.x, sk.y, apexZ);
    }
   }
   if (sk.topDepth > 0) {
    // Top blind socket: vertical cylinder (H - dTop)..H + flat upward circular floor at H - dTop
    const zFloor = H - sk.topDepth;
    extrudeRing(pos, holeCW, zFloor, H);
    for (let i = 0; i < holeCW.length; i++) {
     const a = holeCW[i], b = holeCW[(i + 1) % holeCW.length];
     pos.tri(sk.x, sk.y, zFloor, b[0], b[1], zFloor, a[0], a[1], zFloor);
    }
   }
  }
 }

 if (check && (ringsMeet(botPolysF, botExtra) || ringsMeet(topPolysF, topExtra))) return undefined;
 // Bottom cap (z = 0, normal -Z)
 botPolysF.forEach((p, i) => cap(pos, p.outer, [...p.holes, ...botExtra[i]], 0, false));
 // Slab 0 side walls (z = 0..base)
 if (loftedP0) {
  P0.forEach((p, i) => {
   emitStrips(pos, loftedP0[i].rings, loftedP0[i].levels, false);
   for (const h of p.holes) extrudeRing(pos, h, 0, base);
  });
 } else {
  extrudePolys(pos, P0, 0, base);
 }
 // Exposed floor cap at z = base (normal +Z)
 for (const p of exposed) cap(pos, p.outer, p.holes, base, true);
 // Slab 1 side walls (z = base..H)
 if (loftedP1F) {
  for (const lp of loftedP1F) {
   emitStrips(pos, lp.outer.rings, lp.outer.levels, false);
   recordRimTan(lp.outer);
   for (const h of lp.holes) {
    emitStrips(pos, h.rings, h.levels, true);
    recordRimTan(h);
   }
  }
 } else {
  extrudePolys(pos, P1F, base, H);
 }
 // Top wall cap (z = H, normal +Z)
 topPolysF.forEach((p, i) => cap(pos, p.outer, [...p.holes, ...topExtra[i]], H, true));

 const geometry = new THREE.BufferGeometry();
 geometry.setAttribute('position', new THREE.BufferAttribute(pos.done(), 3));
 geometry.userData.tangentEdges = new Float32Array(tanLines);
 geometry.userData.tangentTiers = new Uint8Array(tanTiers);
 return geometry;
}
