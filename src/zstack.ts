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
import { dividerPositions, type Settings, type Side, type Tile } from './geometry';
import { defaultConnection, femaleJointPolygon, maleJointPolygon, type Connection } from './connections';
import { cap, Soup } from './finish';
import { defaultOpenJoint, resolveSeamTeeth, wallLockMetrics, type OpenSeamJoint, type RodSocket } from './levels';

type Pt = [number, number];
type CleanPoly = { outer: Pt[]; holes: Pt[][] };

const Q = 1e5;
const snap = (n: number) => Math.round(n * Q) / Q;
const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]];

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

/** Corner boss polygon flush with the corner's two outer walls and smoothly rounded on the interior. */
function bossPolygon(sk: RodSocket, W: number, L: number): Polygon {
 const r = sk.bossR, segs = 24;
 const disk: Polygon = [circleRing(sk.x, sk.y, r, segs, true)];
 // Flush corner fill so no narrow crevice forms between the round boss and the outer corner
 const x0 = sk.corner[0] === 'l' ? 0 : W - r, x1 = sk.corner[0] === 'l' ? r : W;
 const y0 = sk.corner[1] === 'f' ? 0 : L - r, y1 = sk.corner[1] === 'f' ? r : L;
 const mp = polygonClipping.union(disk, rect(x0, y0, x1, y1));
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

 // Closed outer walls (extending across `bridge` on perpendicular positive open sides so outer walls meet with exact `tol` clearance)
 const removedWalls = new Set(tile.layout.openWalls || []);
 const wallMissing = (side: Side) => open[side] || (!tile.edges?.[side] && removedWalls.has(side));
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
    } else {
     bothSub.push([femaleJointPolygon(center, neck, c.width, c.depth, c.tolerance, eps).map(([u, v]) => map(u, v))]);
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
    } else {
     // Matching stepped inner half-lap leaf + full-wall transition bridge + flush outer recess
     const [i0, i1] = vRange(wl.leaf + tol, wl.bossThick);
     const [b0, b1] = vRange(0, wl.bossThick);
     const [r0, r1] = vRange(-eps, wl.leaf + tol);
     bothAdd.push([[map(trim, i0), map(wl.bossLen, i0), map(wl.bossLen, i1), map(trim, i1)]]);
     bothAdd.push([[map(wl.depth + tol, b0), map(wl.bossLen, b0), map(wl.bossLen, b1), map(wl.depth + tol, b1)]]);
     bothSub.push([[map(-eps, r0), map(wl.depth + tol, r0), map(wl.depth + tol, r1), map(-eps, r1)]]);
    }
   }
  }
 }

 // Corner rod bosses (full height z = 0..H)
 const sockets = tile.sockets ?? [];
 for (const sk of sockets) bothAdd.push(bossPolygon(sk, W, L));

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
 let wallMP: MultiPolygon = wallParts.length ? polygonClipping.union(wallParts[0], ...wallParts.slice(1)) : [];
 if (wallMP.length && bothSub.length) wallMP = polygonClipping.difference(wallMP, ...bothSub);

 const P1 = extractPolys(wallMP);
 if (bottomless) {
  const pos = new Soup();
  const sockSegs = 24;
  const botExtra = P1.map(() => [] as Pt[][]);
  const topExtra = P1.map(() => [] as Pt[][]);
  for (const sk of sockets) {
   const holeCW = circleRing(sk.x, sk.y, sk.holeR, sockSegs, false);
   const needBot = sk.bottomDepth > 0 || sk.through;
   const needTop = sk.topDepth > 0 || sk.through;
   if (needBot) {
    const idx = P1.findIndex(p => pointInPoly([sk.x, sk.y], p));
    if (idx >= 0) botExtra[idx].push(holeCW);
   }
   if (needTop) {
    const idx = P1.findIndex(p => pointInPoly([sk.x, sk.y], p));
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
  P1.forEach((p, i) => cap(pos, p.outer, [...p.holes, ...botExtra[i]], 0, false));
  extrudePolys(pos, P1, 0, H);
  P1.forEach((p, i) => cap(pos, p.outer, [...p.holes, ...topExtra[i]], H, true));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos.done(), 3));
  geometry.userData.tangentEdges = new Float32Array(0);
  geometry.userData.tangentTiers = new Uint8Array(0);
  return geometry;
 }

 const floorParts = [...floorAdd, ...bothAdd];
 let floorMP: MultiPolygon = polygonClipping.union(floorParts[0], ...floorParts.slice(1));
 const allFloorSub = [...floorSub, ...bothSub];
 if (allFloorSub.length) floorMP = polygonClipping.difference(floorMP, ...allFloorSub);
 // Guarantee P_1 ⊆ P_0 (re-union wallMP into floorMP so no wall ever overhangs floor)
 if (wallMP.length) floorMP = polygonClipping.union(floorMP, wallMP);

 const exposedMP: MultiPolygon = wallMP.length ? polygonClipping.difference(floorMP, wallMP) : floorMP;

 const P0 = extractPolys(floorMP);
 const exposed = extractPolys(exposedMP);

 // Harmonize vertices across P0, P1, and exposed at z = base so zero T-junctions exist anywhere
 harmonize(P0, P1, exposed);

 // ── 3. Build watertight triangle soup ──
 const pos = new Soup();
 const sockSegs = 24;

 // Prepare bottom cap holes (bottom rod sockets) and top cap holes (top rod sockets)
 const botExtra = P0.map(() => [] as Pt[][]);
 const topExtra = P1.map(() => [] as Pt[][]);

 for (const sk of sockets) {
  const holeCW = circleRing(sk.x, sk.y, sk.holeR, sockSegs, false);
  const needBot = sk.bottomDepth > 0 || sk.through;
  const needTop = sk.topDepth > 0 || sk.through;
  if (needBot) {
   const idx = P0.findIndex(p => pointInPoly([sk.x, sk.y], p));
   if (idx >= 0) botExtra[idx].push(holeCW);
  }
  if (needTop) {
   const idx = P1.findIndex(p => pointInPoly([sk.x, sk.y], p));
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

 // Bottom cap (z = 0, normal -Z)
 P0.forEach((p, i) => cap(pos, p.outer, [...p.holes, ...botExtra[i]], 0, false));
 // Slab 0 side walls (z = 0..base)
 extrudePolys(pos, P0, 0, base);
 // Exposed floor cap at z = base (normal +Z)
 for (const p of exposed) cap(pos, p.outer, p.holes, base, true);
 // Slab 1 side walls (z = base..H)
 extrudePolys(pos, P1, base, H);
 // Top wall cap (z = H, normal +Z)
 P1.forEach((p, i) => cap(pos, p.outer, [...p.holes, ...topExtra[i]], H, true));

 const geometry = new THREE.BufferGeometry();
 geometry.setAttribute('position', new THREE.BufferAttribute(pos.done(), 3));
 geometry.userData.tangentEdges = new Float32Array(0);
 geometry.userData.tangentTiers = new Uint8Array(0);
 return geometry;
}
