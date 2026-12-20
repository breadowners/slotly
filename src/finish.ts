/**
 * FINISH: the edge treatment of every tray, detailed the way a mechanical designer details a part, and built as real,
 * watertight geometry (STL / 3MF / slicer), never a render effect.
 *
 * - corner: outer vertical corner radius of each module.
 * - pocket: inner vertical corner fillet of every compartment. At the module's outer corners the pocket corner is
 *   concentric with the outer radius (max(pocket, corner − wall there)), so the wall keeps its thickness around the corner.
 * - floor: concave quarter-round where compartment floors meet the walls (parts slide out, easy to clean).
 * - rim / rimSize: edge break on the top edges of every wall and divider, on both sides (chamfer = 45°).
 * - foot: 45° chamfer on the outer bottom edge. Bottom edges get a chamfer, never a fillet: a convex bottom fillet is an
 *   unsupported overhang in FDM, and a 45° foot chamfer also cancels first-layer "elephant's foot".
 *
 * Every treatment is subtractive inside the existing envelope (print footprint and height unchanged; the top footprint
 * too, except that on a flared wall a top break necessarily trims the leaning wall's outermost (top) edge by rim·tanθ).
 * Joint tabs and receiver sockets keep their exact functional faces: no foot or rim break is cut into them.
 *
 * Fillets that a compartment is too small for become the largest that fits there (a full round), like a CAD "fillet up
 * to": the compartment size, not the fillet, is the design decision. Values below FINISH_RESOLUTION print as sharp.
 *
 * Mesher: one contour loft. The solid is a stack of z-levels; at each level the outer ring and every pocket ring are
 * offsets of their base ring with vertex-to-vertex correspondence (foot chamfer near z = 0 and rim profile near the top
 * on the outer ring; floor fillet near z = base and rim profile near the top on pocket rings). Caps: bottom face,
 * pocket floors, top lands. A leaning (flared) wall moves each corner of a ring rigidly with the wall it belongs to.
 */
import * as THREE from 'three';
import { checkWarp, dividerPositions, flareOf, flareWarp, type Settings, type Side, type Tile } from './geometry';
import { connectedContours, defaultConnection, type Connection } from './connections';

export type Rim = 'none' | 'chamfer' | 'fillet';
export type Finish = { corner: number; pocket: number; floor: number; rim: Rim; rimSize: number; foot: number };
export const RIMS: readonly Rim[] = ['none', 'chamfer', 'fillet'];
/** Every edge sharp: the pre-finish geometry, exactly. */
export const SHARP: Finish = { corner: 0, pocket: 0, floor: 0, rim: 'none', rimSize: 0, foot: 0 };
/** Tight radii and a crisp 45° chamfer one nozzle line wide: a milled-part look. R1.6 pockets (a Ø3.2 cutter), concentric with the R3.2 outside on the default 1.6 mm wall. */
export const MACHINED: Finish = { corner: 3.2, pocket: 1.6, floor: 1, rim: 'chamfer', rimSize: 0.4, foot: 0.5 };
/** The default: R4 outside / R2 inside (R2 = 5 nozzle lines, prints clean), R2 floor scoop, 0.5 mm top fillet, 0.5 mm foot. */
export const STANDARD: Finish = { corner: 4, pocket: 2, floor: 2, rim: 'fillet', rimSize: 0.5, foot: 0.5 };
/** Large, soft radii and a fully rounded wall top. rimSize is the full round of the default 1.6 mm wall; finishPreset('soft', s) uses s.wall / 2. */
export const SOFT: Finish = { corner: 6, pocket: 4, floor: 5, rim: 'fillet', rimSize: 0.8, foot: 0.8 };
export const DEFAULT_FINISH = STANDARD;
export const FINISH_PRESETS = { sharp: SHARP, machined: MACHINED, standard: STANDARD, soft: SOFT } as const;
export type FinishPreset = keyof typeof FINISH_PRESETS;
/** Half a 0.4 mm nozzle line: smaller breaks are allowed but print as sharp edges. */
export const FINISH_RESOLUTION = 0.2;
/** Top land a full-round rim leaves on a wall (mm): far below a nozzle line, so it prints as a full round, and keeps the mesh a clean solid. */
export const RIM_LAND = 0.1;
/** Values below this are treated as 0 by the mesher. */
export const FINISH_EPS = 0.01;
/** Arc tessellation: chord tolerance (mm) and the largest facet angle of a fillet (deg), kept below EDGE_ANGLE. */
export const CHORD_TOLERANCE = 0.03, MAX_FACET = 15;
/** Rendering: EdgesGeometry threshold that shows feature edges but no fillet facets, and the crease angle for creasedGeometry. */
export const EDGE_ANGLE = 28, CREASE_ANGLE = 30;

const mm = (n: number) => Number(n.toFixed(2)).toString();
const NUMERIC = ['corner', 'pocket', 'floor', 'rimSize', 'foot'] as const;
/** Largest foot chamfer: within the base plus half the wall (or half the wall when bottomless so the bed contact stays wide), a third of the height, and below the top break. */
export function footMax(s: Settings, rim = 0) {
 const wallBound = s.bottomless ? Math.max(0, s.wall / 2 - RIM_LAND / 2) : s.base + s.wall / 2;
 return Math.max(0, Math.min(wallBound, s.height / 3, s.height - rim));
}
/** Largest top edge break: it is cut on both sides of every wall, so half the wall is a full round. */
export const rimMax = (s: Settings) => s.wall / 2;
/** Largest floor fillet: 0 when bottomless, otherwise fits under the top break. */
export const floorMax = (s: Settings, rim = 0) => s.bottomless ? 0 : Math.max(0, s.height - s.base - rim);
const rimOf = (f: Finish) => f.rim === 'none' ? 0 : f.rimSize;
/** Clamp a finish to what this design can build (clamp-on-commit for the UI, and for presets). */
export function clampFinish(f: Finish, s: Settings): Finish {
 const pos = (v: number) => Number.isFinite(v) && v > 0 ? v : 0, rim = RIMS.includes(f.rim) ? f.rim : 'none', rimSize = Math.min(pos(f.rimSize), rimMax(s)), r = rim === 'none' ? 0 : rimSize;
 return { corner: pos(f.corner), pocket: pos(f.pocket), floor: Math.min(pos(f.floor), floorMax(s, r)), rim, rimSize, foot: Math.min(pos(f.foot), footMax(s, r)) };
}
/** A preset fitted to this design: SOFT's rim is the full round of the actual wall; everything is clamped to the design. */
export function finishPreset(name: FinishPreset, s: Settings): Finish { return clampFinish(name === 'soft' ? { ...SOFT, rimSize: s.wall / 2 } : FINISH_PRESETS[name], s); }
/**
 * The finish in effect. Fields absent from s.finish (older designs, autosaves, files before v4) take the STANDARD
 * defaults clamped to this design, so a design that was valid stays valid.
 */
export function resolveFinish(s: Settings): Finish {
 const given = (s.finish && typeof s.finish === 'object' ? s.finish : {}) as Partial<Finish>, base = clampFinish(DEFAULT_FINISH, s), out = { ...base };
 for (const k of NUMERIC) if (given[k] !== undefined) out[k] = given[k] as number;
 if (given.rim !== undefined) out.rim = given.rim;
 // Defaults that depend on the rim follow an explicitly chosen rim.
 if (given.floor === undefined) out.floor = Math.min(out.floor, floorMax(s, Number.isFinite(rimOf(out)) ? Math.max(0, rimOf(out)) : 0));
 if (given.foot === undefined) out.foot = Math.min(out.foot, footMax(s, Number.isFinite(rimOf(out)) ? Math.max(0, rimOf(out)) : 0));
 return out;
}
export const isSharp = (f: Finish) => f.corner < FINISH_EPS && f.pocket < FINISH_EPS && f.floor < FINISH_EPS && (f.rim === 'none' || f.rimSize < FINISH_EPS) && f.foot < FINISH_EPS;
/** Project files: undefined when absent (older files: defaults apply); known fields only; throws on malformed data. */
export function parseFinish(value: unknown): Finish | undefined {
 if (value === undefined) return undefined;
 if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid finish.');
 const v = value as Record<string, unknown>, out: Partial<Finish> = {};
 for (const k of NUMERIC) if (v[k] !== undefined) { const n = v[k]; if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new Error('Invalid finish.'); out[k] = n; }
 if (v.rim !== undefined) { if (!RIMS.includes(v.rim as Rim)) throw new Error('Invalid finish.'); out.rim = v.rim as Rim; }
 return out as Finish;
}
/** Manufacturing limits of the finish values (validate() includes these). Layout-dependent fits are handled per compartment and by connectionErrors (corners at joints). */
export function finishErrors(s: Settings): string[] {
 if (s.finish !== undefined && (!s.finish || typeof s.finish !== 'object')) return ['Enter a valid size for every edge finish (0 mm or more).'];
 const f = resolveFinish(s);
 if (NUMERIC.some(k => !Number.isFinite(f[k]) || f[k] < 0)) return ['Enter a valid size for every edge finish (0 mm or more).'];
 if (!RIMS.includes(f.rim)) return ['Choose a top edge break: none, chamfer or fillet.'];
 const errors: string[] = [], rim = rimOf(f);
 if (rim > rimMax(s) + 1e-9) errors.push(`The top edge break can be at most ${mm(rimMax(s))} mm, half the ${mm(s.wall)} mm wall: it is cut on both sides of every wall and divider (${mm(rimMax(s))} mm is a full round).`);
 if (!s.bottomless && f.floor + rim > s.height - s.base + 1e-9) errors.push(`The floor fillet${rim ? ' and the top edge break' : ''} must fit the ${mm(s.height - s.base)} mm of wall above the floor. Use a floor fillet of ${mm(floorMax(s, Math.min(rim, s.height - s.base)))} mm or less.`);
 if (f.foot > footMax(s, rim) + 1e-9) errors.push(s.bottomless
  ? `The foot chamfer can be at most ${mm(footMax(s, rim))} mm on a bottomless frame so the walls keep enough bed contact.`
  : `The foot chamfer can be at most ${mm(footMax(s, rim))} mm: it stays within the base plus half the wall and a third of the height, so at least half the wall remains just above the floor.`);
 return errors;
}
/** Informational notes per field (not errors): values below nozzle resolution print as sharp edges. */
export function finishNotes(s: Settings): Partial<Record<keyof Finish, string>> {
 const f = resolveFinish(s), notes: Partial<Record<keyof Finish, string>> = {};
 for (const k of NUMERIC) if (f[k] > 0 && f[k] < FINISH_RESOLUTION && (k !== 'rimSize' || f.rim !== 'none')) notes[k] = `Below nozzle resolution (${FINISH_RESOLUTION} mm): prints as a sharp edge.`;
 return notes;
}
/** Along each joint edge, the free length from the module corner to the first joint feature (receiver keepout or tab root). */
function jointClearance(tile: Tile, s: Settings, c: Connection): number {
 if (c.type === 'none') return Infinity;
 const neck = c.type === 'dovetail' ? c.width * 0.7 : c.width, slope = (c.width - neck) / (2 * c.depth), tipHalf = neck / 2 + slope * (c.depth + c.tolerance) + c.tolerance * Math.sqrt(1 + slope * slope);
 let free = Infinity;
 for (const side of ['left', 'right', 'front', 'back'] as const) if (tile.edges?.[side]) free = Math.min(free, (side === 'left' || side === 'right' ? tile.length : tile.width) / (c.count + 1) - (side === 'right' || side === 'back' ? neck / 2 : tipHalf + s.wall));
 return free;
}
/** Deepest foot chamfer a receiver edge allows: one nozzle line (2 × FINISH_RESOLUTION) of socket depth stays at the bed. */
export const footJointMax = (c: Connection) => c.type === 'none' ? Infinity : Math.max(0, c.depth + c.tolerance - 2 * FINISH_RESOLUTION);
/** connectionErrors: a rounded module corner must stop short of every joint tab root and receiver keepout, and a foot chamfer must not cut through a receiver at the bed. */
export function jointFinishError(tile: Tile, s: Settings, c: Connection): string | undefined {
 const f = resolveFinish(s), free = jointClearance(tile, s, c);
 if (f.corner >= FINISH_EPS && f.corner > free + 1e-9) return `A rounded module corner would run into a joint. Use a corner radius of ${mm(Math.max(0, free))} mm or less, or reduce the joint width or count.`;
 if ((tile.edges?.left || tile.edges?.front) && f.foot >= FINISH_EPS && f.foot > footJointMax(c) + 1e-9) return `The foot chamfer would cut through the joint receivers at the bed. Use a foot chamfer of ${mm(footJointMax(c))} mm or less, or deeper joints.`;
}
/**
 * Field limits for the UI (clamp-on-commit). corner: half the smallest module side and the joint clearance.
 * pocket / floor: the largest value that has an effect anywhere (half the widest compartment opening); smaller
 * compartments use the largest radius that fits. floor also fits under the rim; rimSize ≤ wall/2; foot ≤ footMax.
 */
export function finishLimits(s: Settings, tiles: Tile[], c: Connection = defaultConnection) {
 const f = resolveFinish(s), rim = rimOf(f);
 let corner = Infinity, open = 0;
 for (const t of tiles) {
  corner = Math.min(corner, Math.min(t.width, t.length) / 2, jointClearance(t, s, c));
  const fl = flareOf(t, s);
  for (const [size, lo, hi, axis] of [[t.width, 'left', 'right', 'x'], [t.length, 'front', 'back', 'y']] as const) {
   const b = [0, ...dividerPositions(t, axis), size];
   for (let i = 0; i < b.length - 1; i++) open = Math.max(open, Math.min(size, b[i + 1] - b[i] - (i === 0 ? fl.wall(lo) : s.wall / 2) - (i === b.length - 2 ? fl.wall(hi) : s.wall / 2)));
  }
 }
 // The top break and the floor fillet share the wall above the floor: each limit leaves room for the other.
 const effBase = s.bottomless ? 0 : s.base, effFloor = s.bottomless ? 0 : f.floor;
 return { corner: Number.isFinite(corner) ? Math.max(0, corner) : 0, pocket: open / 2, floor: Math.min(open / 2, floorMax(s, rim)), rimSize: Math.max(0, Math.min(rimMax(s), s.height - effBase - effFloor)), foot: Math.min(footMax(s, rim), tiles.some(t => t.edges?.left || t.edges?.front) ? footJointMax(c) : Infinity) };
}

const floor2 = (n: number) => Number.isFinite(n) ? Math.max(0, Math.floor(n * 100 + 1e-6) / 100) : 0;
/** A preset as applied to this design: finishPreset, with the corner also kept clear of the joints (finishLimits). */
export function fittedPreset(name: FinishPreset, s: Settings, tiles: Tile[], c: Connection = defaultConnection): Finish {
 const p = finishPreset(name, s);
 return tiles.length ? { ...p, corner: Math.min(p.corner, floor2(finishLimits(s, tiles, c).corner)) } : p;
}
/** Wall, base and height are numbers a finish can be fitted to. */
export const finishable = (s: Settings) => [s.wall, s.base, s.height].every(Number.isFinite) && s.wall > 0 && s.height > s.base;
/**
 * The stored finish after a wall, base or height edit from `prev` (a finishable design) to `next`: a preset is re-fitted
 * to the new design and a full-round top stays a full round of the new wall. Custom values stay as typed; validate()
 * explains any that no longer fit.
 */
export function followFinish(prev: Settings, next: Settings, tiles: Tile[], c: Connection = defaultConnection): Finish | undefined {
 if (!next.finish || !finishable(prev) || !finishable(next)) return next.finish;
 const name = finishName(prev, tiles, c);
 if (name !== 'custom') return fittedPreset(name, next, tiles, c);
 const f = resolveFinish(prev);
 return f.rim === 'fillet' && f.rimSize >= rimMax(prev) - 1e-6 ? { ...next.finish, rimSize: rimMax(next) } : next.finish;
}
const sameFinish = (a: Finish, b: Finish) => a.rim === b.rim && NUMERIC.every(k => k === 'rimSize' && a.rim === 'none' || Math.abs(a[k] - b[k]) < 1e-6);
/** The preset this design's finish matches, or 'custom' once a value was edited. */
export function finishName(s: Settings, tiles: Tile[], c: Connection = defaultConnection): FinishPreset | 'custom' {
 const f = resolveFinish(s);
 return (Object.keys(FINISH_PRESETS) as FinishPreset[]).find(name => sameFinish(f, fittedPreset(name, s, tiles, c))) ?? 'custom';
}

// ── Contour loft ──
type Pt = [number, number];
/** A ring prepared for offsetting: CCW base points, vertex radii, per-edge lean (1 on a leaning wall face), per-edge offset weights [lower zone, top zone]. */
export type LoftRing = { p: Pt[]; r: number[]; lean: number[]; w: [number[], number[]]; u: Pt[]; n: Pt[]; turn: number[]; tanHalf: number[]; complex: boolean };
/** One z-level: d = signed offset for weight 1 (+ grows the ring's region), k = which edge weights apply. */
export type LoftLevel = { z: number; d: number; k: 0 | 1 };
type Ring = LoftRing;
type Level = LoftLevel;
const MERGE = 5e-3, GAP = 2e-3, EDGE_MERGE = 0.02;
function cleanRing(ring: Pt[]): Pt[] {
 let p = ring.filter((q, i) => { const o = ring[(i + ring.length - 1) % ring.length]; return Math.hypot(q[0] - o[0], q[1] - o[1]) > 1e-9; });
 for (let changed = true; changed && p.length > 3;) {
  changed = false;
  for (let i = 0; i < p.length; i++) {
   const a = p[(i + p.length - 1) % p.length], b = p[i], c = p[(i + 1) % p.length], ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
   if (Math.abs(ux * vy - uy * vx) <= 1e-12 * Math.hypot(ux, uy) * Math.hypot(vx, vy) && ux * vx + uy * vy > 0) { p.splice(i, 1); changed = true; break; }
  }
 }
 const area = p.reduce((n, q, i) => { const o = p[(i + 1) % p.length]; return n + q[0] * o[1] - o[0] * q[1]; }, 0);
 return area < 0 ? p.reverse() : p;
}
export function prepareRing(p: Pt[], r: number[], lean: number[], w: [number[], number[]]): Ring {
 const m = p.length, u: Pt[] = [], n: Pt[] = [], turn: number[] = [], tanHalf: number[] = [];
 for (let i = 0; i < m; i++) { const a = p[i], b = p[(i + 1) % m], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy); u.push([dx / l, dy / l]); n.push([dy / l, -dx / l]); }
 for (let i = 0; i < m; i++) { const a = u[(i + m - 1) % m], b = u[i], t = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]); turn.push(t); tanHalf.push(Math.tan(Math.abs(t) / 2)); }
 return { p, r, lean, w, u, n, turn, tanHalf, complex: m > 4 };
}
const prepare = prepareRing;
/** Arc segments for a fillet of radius r turning `angle`: chord tolerance, facets ≤ MAX_FACET (45° below nozzle resolution), at most 24 per 90°. */
export function arcSegments(r: number, angle: number): number {
 const a = Math.abs(angle);
 if (!(r > 0) || a < 1e-9) return 0;
 const step = r > CHORD_TOLERANCE / 2 ? 2 * Math.acos(1 - CHORD_TOLERANCE / r) : Math.PI;
 const min = Math.ceil(a / (r < FINISH_RESOLUTION ? Math.PI / 4 : MAX_FACET * Math.PI / 180) - 1e-9), max = Math.ceil(a / (Math.PI / 2) * 24 - 1e-9);
 return Math.min(max, Math.max(min, Math.ceil(a / step - 1e-9)));
}
type Corners = { V: Pt[]; r: number[]; t: number[]; raw: number[] };
/**
 * Sharp (mitered) offset corners, fillet radii and tangent lengths of a ring at one level. The flare is an offset too:
 * every leaning face moves in by a = (height − z)·tanθ. A corner between two equally leaning faces drafts as a true
 * cone (radius shrinks by a, every point moves along its own normal, so no overhang exceeds θ); a corner with one
 * leaning face moves with that face. In the foot zone the leaning face's chamfer weight (1 − tanθ) plus the lean add
 * up to the other face's chamfer, so the foot stays exactly 45° all around such a corner.
 */
function corners(R: Ring, lv: Level, a: number, k: number[]): Corners {
 const m = R.p.length, V: Pt[] = [], r: number[] = [], t: number[] = [], raw: number[] = [];
 for (let i = 0; i < m; i++) { const c = corner(R, lv, a, k, i); V.push(c.V); r.push(c.r); t.push(c.t); raw.push(c.q); }
 return { V, r, t, raw };
}
/** Vertex i of corners(). */
function corner(R: Ring, lv: Level, a: number, k: number[], i: number): { V: Pt; r: number; t: number; q: number } {
 const m = R.p.length, j = (i + m - 1) % m, d0 = lv.d * R.w[lv.k][j], d1 = lv.d * R.w[lv.k][i], o0 = d0 - a * R.lean[j], o1 = d1 - a * R.lean[i], u0 = R.u[j], u1 = R.u[i], n0 = R.n[j], n1 = R.n[i], P = R.p[i];
 const ax = P[0] + o0 * n0[0], ay = P[1] + o0 * n0[1], bx = P[0] + o1 * n1[0], by = P[1] + o1 * n1[1];
 const det = u0[0] * u1[1] - u0[1] * u1[0];
 let V: Pt;
 if (o0 === 0 && o1 === 0) V = [P[0], P[1]];
 else if (Math.abs(det) < 1e-6) V = [P[0] + ((o0 + o1) / 2) * n0[0], P[1] + ((o0 + o1) / 2) * n0[1]];
 else { const s = ((bx - ax) * u1[1] - (by - ay) * u1[0]) / det; V = [ax + s * u0[0], ay + s * u0[1]]; }
 // The radius changes by the offset both faces share (concentric); the leaning face's excess moves the corner with it.
 // True offset: a corner growing on its convex side rounds (radius + offset); one shrinking stays sharp (miter).
 const common = R.lean[j] !== R.lean[i] ? (R.lean[j] ? o1 : o0) : o0 * o1 > 0 ? Math.sign(o0) * Math.min(Math.abs(o0), Math.abs(o1)) : 0;
 const q = R.r[i] * k[i] + Math.sign(R.turn[i]) * common, r = Math.max(0, q);
 return { V, r, t: r * R.tanHalf[i], q };
}
/** Every edge (or just edge `only`) keeps its direction and room for both its end fillets. */
function budgetsOk(R: Ring, C: Corners, only?: number, margin = -1e-7): boolean {
 const m = R.p.length;
 for (let i = only ?? 0; i < (only === undefined ? m : only + 1); i++) {
  const j = (i + 1) % m, dx = C.V[j][0] - C.V[i][0], dy = C.V[j][1] - C.V[i][1], bx = R.p[j][0] - R.p[i][0], by = R.p[j][1] - R.p[i][1];
  if (dx * bx + dy * by <= 0 || Math.hypot(dx, dy) - C.t[i] - C.t[j] < margin) return false;
 }
 return true;
}
function tessellate(R: Ring, C: Corners, N: number[]): Pt[] {
 const m = R.p.length, out: Pt[] = [], first: number[] = [];
 for (let i = 0; i < m; i++) {
  const V = C.V[i];
  first.push(out.length);
  if (!N[i]) { out.push([V[0], V[1]]); continue; }
  const u0 = R.u[(i + m - 1) % m], u1 = R.u[i], t = C.t[i], r = C.r[i], side = Math.sign(R.turn[i]);
  const T1: Pt = [V[0] - u0[0] * t, V[1] - u0[1] * t], T2: Pt = [V[0] + u1[0] * t, V[1] + u1[1] * t], cx = T1[0] - side * r * u0[1], cy = T1[1] + side * r * u0[0], vx = T1[0] - cx, vy = T1[1] - cy;
  out.push(T1);
  for (let k = 1; k < N[i]; k++) { const q = R.turn[i] * k / N[i], c = Math.cos(q), s = Math.sin(q); out.push([cx + vx * c - vy * s, cy + vx * s + vy * c]); }
  out.push(T2);
 }
 // Two fillets that leave a straight run shorter than EDGE_MERGE between them meet at its middle (a full round): such a
 // sliver of edge is far below print resolution and would only make needle triangles.
 for (let i = 0; i < m; i++) {
  const j = (i + 1) % m, a = (j ? first[j] : out.length) - 1, b = first[j];
  if (!N[i] || !N[j] || a === b) continue;
  const p = out[a], q = out[b];
  if (Math.hypot(q[0] - p[0], q[1] - p[1]) < EDGE_MERGE) out[a] = out[b] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
 }
 // Canonicalize: points closer than MERGE become the exact same point (collapsed arcs, full rounds).
 for (let k = 1; k < out.length; k++) { const a = out[k - 1], b = out[k]; if (a !== b && Math.hypot(b[0] - a[0], b[1] - a[1]) < MERGE) out[k] = a; }
 for (let k = out.length - 1; k > 0 && out[k] !== out[0] && Math.hypot(out[k][0] - out[0][0], out[k][1] - out[0][1]) < MERGE; k--) out[k] = out[0];
 return out;
}
export const uniqRing = (q: Pt[]) => q.filter((p, i) => { const o = q[(i + q.length - 1) % q.length]; return p[0] !== o[0] || p[1] !== o[1]; });
const uniq = uniqRing;
const segDist = (a: Pt, b: Pt, c: Pt, d: Pt) => {
 const orient = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
 const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
 if ((o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0) && o1 && o2 && o3 && o4) return 0;
 const pd = (p: Pt, q: Pt, r: Pt) => { const dx = r[0] - q[0], dy = r[1] - q[1], l = dx * dx + dy * dy, u = l ? Math.max(0, Math.min(1, ((p[0] - q[0]) * dx + (p[1] - q[1]) * dy) / l)) : 0; return Math.hypot(p[0] - q[0] - u * dx, p[1] - q[1] - u * dy); };
 return Math.min(pd(a, c, d), pd(b, c, d), pd(c, a, b), pd(d, a, b));
};
/** No two non-adjacent segments touch (closer than GAP). */
export function ringSimple(ring: Pt[]): boolean {
 const q = uniq(ring), m = q.length;
 if (m < 3) return false;
 const box = q.map((p, i) => { const o = q[(i + 1) % m]; return [Math.min(p[0], o[0]) - GAP, Math.max(p[0], o[0]) + GAP, Math.min(p[1], o[1]) - GAP, Math.max(p[1], o[1]) + GAP]; });
 // Sweep along x: each segment is tested only against the segments whose x-extent overlaps its own.
 const order = box.map((_, i) => i).sort((a, b) => box[a][0] - box[b][0]);
 for (let x = 0; x < m; x++) {
  const i = order[x], A = box[i];
  for (let y = x + 1; y < m && box[order[y]][0] <= A[1]; y++) {
   const j = order[y], B = box[j], d = Math.abs(i - j);
   if (d < 2 || d === m - 1 || A[3] < B[2] || B[3] < A[2]) continue;
   if (segDist(q[i], q[(i + 1) % m], q[j], q[(j + 1) % m]) < GAP) return false;
  }
 }
 return true;
}
/**
 * Every z-level, plus a level wherever a corner radius reaches zero between two levels: the ring points are linear in
 * z between levels except where a radius clamps at zero, so the loft is then exact (a fillet drafting or chamfering
 * past its radius becomes a cone down to that height, then a sharp crease between flat faces).
 */
function refine(R: Ring, levels: Level[], shift: (z: number) => number, k: number[]): { levels: Level[]; C: Corners[] } {
 const out: Level[] = [], C: Corners[] = [];
 levels.forEach((lv, l) => {
  const c = corners(R, lv, shift(lv.z), k);
  if (l) {
   const prev = out[out.length - 1], pc = C[C.length - 1], cuts = new Set<number>();
   for (let i = 0; i < c.raw.length; i++) { const a = pc.raw[i], b = c.raw[i]; if (a > 0 !== b > 0 && Math.abs(a - b) > 1e-12) cuts.add(a / (a - b)); }
   for (const f of [...cuts].sort((x, y) => x - y)) {
    const z = prev.z + (lv.z - prev.z) * f, last = out[out.length - 1].z;
    if (z - last < 1e-3 || lv.z - z < 1e-3) continue;
    const mid: Level = { z, d: prev.d + (lv.d - prev.d) * f, k: prev.d ? prev.k : lv.k };
    out.push(mid); C.push(corners(R, mid, shift(z), k));
   }
  }
  out.push(lv); C.push(c);
 });
 return { levels: out, C };
}
/** Rings for every (refined) level, or undefined when this scale/offset set does not fit the ring. */
export function loftRing(R: Ring, base: Level[], shift: (z: number) => number, k: number[]): { rings: Pt[][]; levels: Level[] } | undefined {
 const { levels, C } = refine(R, base, shift, k);
 if (!C.every(c => budgetsOk(R, c))) return;
 const N = R.p.map((_, i) => arcSegments(Math.max(...C.map(c => c.r[i])), R.turn[i]));
 const rings = C.map(c => tessellate(R, c, N));
 // Offsets are monotone between profile ends, so a complex (notched/jointed) ring is checked at the profile ends.
 if (R.complex) for (let l = 0; l < levels.length; l++) if (profileEnd(levels, l) && !ringSimple(rings[l])) return;
 return { rings, levels };
}
const loft = loftRing;
const profileEnd = (levels: Level[], l: number) => l === 0 || l === levels.length - 1 || levels[l].d === 0;
/** loft(...) !== undefined, tessellating only the levels that are checked (the fit searches call this many times). */
export function fitsRing(R: Ring, base: Level[], shift: (z: number) => number, k: number[]): boolean {
 const { levels, C } = refine(R, base, shift, k);
 if (!C.every(c => budgetsOk(R, c))) return false;
 if (!R.complex) return true;
 const N = R.p.map((_, i) => arcSegments(Math.max(...C.map(c => c.r[i])), R.turn[i]));
 return levels.every((_, l) => !profileEnd(levels, l) || ringSimple(tessellate(R, C[l], N)));
}
const fits = fitsRing;
/**
 * Per-vertex radius scales so every edge has room for both end fillets at every level. On an edge that is too short,
 * vertices without priority give way first (priority: pocket corners concentric with the module corner).
 */
export function fitRingRadii(R: Ring, levels: Level[], shift: (z: number) => number, prio: boolean[]): number[] {
 const m = R.p.length, k = R.p.map(() => 1), at = levels.map(lv => shift(lv.z));
 // Edge i → i+1 keeps its direction and room for both end fillets at every level (budgetsOk for one edge, margin 1e-5).
 const edgeOk = (ks: number[], i: number) => levels.every((lv, l) => {
  const j = (i + 1) % m, A = corner(R, lv, at[l], ks, i), B = corner(R, lv, at[l], ks, j), dx = B.V[0] - A.V[0], dy = B.V[1] - A.V[1], bx = R.p[j][0] - R.p[i][0], by = R.p[j][1] - R.p[i][1];
  return dx * bx + dy * by > 0 && Math.hypot(dx, dy) - A.t - B.t >= 1e-5;
 });
 for (let pass = 0; pass < 4; pass++) {
  let changed = false;
  for (let i = 0; i < m; i++) {
   const j = (i + 1) % m;
   if (edgeOk(k, i)) continue;
   for (const group of prio[i] === prio[j] ? [[i, j]] : prio[i] ? [[j], [i]] : [[i], [j]]) {
    const before = k.slice(), x = largest(x => { const t = before.slice(); for (const v of group) t[v] = before[v] * x; return edgeOk(t, i); }, 1);
    for (const v of group) k[v] = before[v] * x;
    changed = true;
    if (edgeOk(k, i)) break;
   }
  }
  if (!changed) break;
 }
 return k;
}
const fitRadii = fitRingRadii;
/** Largest x in [0, hi] with ok(x) (ok(0) assumed), by bisection. */
export function largestFit(ok: (x: number) => boolean, hi: number): number {
 if (ok(hi)) return hi;
 let lo = 0;
 for (let k = 0; k < 14; k++) { const m = (lo + hi) / 2; if (ok(m)) lo = m; else hi = m; }
 return lo;
}
const largest = largestFit;
/** Edge profile levels: offset 0 at z0 to offset sign·size at z1 (quarter-round or 45° chamfer); exact end heights. */
export function edgeProfile(kind: Rim, size: number, z0: number, z1: number, sign: number, k: 0 | 1): Level[] {
 const n = kind === 'chamfer' ? 1 : arcSegments(size, Math.PI / 2), out: Level[] = [];
 for (let i = 0; i <= n; i++) {
  const phi = Math.PI / 2 * i / n, d = kind === 'chamfer' ? i / n : 1 - Math.cos(phi), h = kind === 'chamfer' ? i / n : Math.sin(phi);
  out.push({ z: i === 0 ? z0 : i === n ? z1 : z0 + (z1 - z0) * h, d: sign * (i === n ? size : size * d), k });
 }
 return out;
}
const profile = edgeProfile;
export const sortLoftLevels = (l: Level[]) => l.sort((a, b) => a.z - b.z).filter((v, i, a) => i === 0 || v.z - a[i - 1].z > 1e-9);
const sortLevels = sortLoftLevels;
/**
 * Effective finish values used by the mesher (below FINISH_EPS → 0; a full-round rim leaves RIM_LAND). A foot chamfer
 * below FINISH_RESOLUTION is not modelled: it prints as the sharp edge it is (and sub-layer foot levels would only
 * add facets under the first layer).
 */
export function finishParams(s: Settings) {
 const f = resolveFinish(s), z = (v: number) => Number.isFinite(v) && v >= FINISH_EPS ? v : 0;
 const rim = f.rim === 'none' ? 0 : z(Math.min(f.rimSize, s.wall / 2 - RIM_LAND / 2));
 return { corner: z(f.corner), pocket: z(f.pocket), floor: s.bottomless ? 0 : z(Math.min(f.floor, s.height - s.base - rim)), rim, rimKind: (rim ? f.rim : 'none') as Rim, foot: f.foot < FINISH_RESOLUTION ? 0 : z(Math.min(f.foot, footMax(s, rim))) };
}

/** One closed, consistently wound solid: floor, perimeter, compartments, integral joints and the full edge finish. */
export function trayGeometry(tile: Tile, s: Settings, c: Connection = defaultConnection): THREE.BufferGeometry {
 const F = finishParams(s), H = s.height, bottomless = !!s.bottomless, base = bottomless ? 0 : s.base, W = tile.width, L = tile.length, fl = flareOf(tile, s), tan = fl.inset / H;
 const contours = connectedContours(tile, s, c);
 const warp = flareWarp(tile, s);
 if (warp) { const all = [contours.outer, ...contours.holes].flat(); checkWarp(warp, all.map(p => p[0]), all.map(p => p[1])); }
 const wall = (side: Side) => fl.wall(side);
 const shift = (z: number) => (H - z) * tan;
 const rimLevels = (sign: number): Level[] => F.rim ? profile(F.rimKind, F.rim, H - F.rim, H, sign, 1) : [{ z: H, d: 0, k: 1 }];
 // Outer ring: corners of the module rectangle are rounded; joint features stay sharp. Receiver socket faces take no break.
 const op = cleanRing(contours.outer), near = (a: number, b: number) => Math.abs(a - b) < 1e-7;
 const sideOf = (a: Pt, b: Pt): Side | undefined => near(a[0], 0) && near(b[0], 0) ? 'left' : near(a[0], W) && near(b[0], W) ? 'right' : near(a[1], 0) && near(b[1], 0) ? 'front' : near(a[1], L) && near(b[1], L) ? 'back' : undefined;
 const foot: number[] = [], top: number[] = [], lean: number[] = [];
 op.forEach((a, i) => {
  // Joint tabs and sockets keep their exact functional faces: only the module's own perimeter takes the foot and rim breaks.
  // On a leaning wall the foot chamfer is set against the lean so its face stays exactly 45° from the bed.
  const side = sideOf(a, op[(i + 1) % op.length]);
  // A lean near 45° leaves a sliver of chamfer (foot·(1 − tanθ)) below FINISH_EPS: none at all, so no facet there is steeper than the wall.
  foot.push(!side ? 0 : fl.lean[side] ? (F.foot * (1 - tan) < FINISH_EPS ? 0 : 1 - tan) : 1); top.push(side ? 1 : 0); lean.push(side && fl.lean[side] ? 1 : 0);
 });
 const isCorner = (p: Pt) => (near(p[0], 0) || near(p[0], W)) && (near(p[1], 0) || near(p[1], L));
 const outerLevels = sortLevels([...(F.foot ? [{ z: 0, d: -F.foot, k: 0 as const }, { z: F.foot, d: 0, k: 0 as const }] : [{ z: 0, d: 0, k: 0 as const }]), ...rimLevels(-1)]);
 // Pocket rings: inner corners filleted; at the module corners concentric with the outer corner (constant wall);
 // keepout corners rounded within the wall. Fillets a compartment is too small for become the largest that fit.
 const pocketLevels = (floor: number, rim: number) => sortLevels([...(floor ? profile('fillet', floor, base + floor, base, -1, 0) : [{ z: base, d: 0, k: 0 as const }]), ...(rim ? profile(F.rimKind, rim, H - rim, H, 1, 1) : [{ z: H, d: 0, k: 1 as const }])]);
 type Key = 'lf' | 'rf' | 'lb' | 'rb';
 const holes = contours.holes.map(hole => {
  // A pocket face on a leaning wall's inner face leans with it.
  const hp = cleanRing(hole), faceLean = (a: Pt, b: Pt) => Number(fl.lean.left && near(a[0], wall('left')) && near(b[0], wall('left')) || fl.lean.right && near(a[0], W - wall('right')) && near(b[0], W - wall('right')) || fl.lean.front && near(a[1], wall('front')) && near(b[1], wall('front')) || fl.lean.back && near(a[1], L - wall('back')) && near(b[1], L - wall('back')));
  const R = prepare(hp, hp.map(() => 0), hp.map((a, i) => faceLean(a, hp[(i + 1) % hp.length])), [hp.map(() => 1), hp.map(() => 1)]);
  // A pocket corner that sits in a module corner: which corner, and the wall thickness behind it.
  const at = hp.map((p, i): { key: Key; wall: number } | undefined => {
   if (R.turn[i] < 0) return;
   const x = near(p[0], wall('left')) ? 'l' : near(p[0], W - wall('right')) ? 'r' : '', y = near(p[1], wall('front')) ? 'f' : near(p[1], L - wall('back')) ? 'b' : '';
   return x && y ? { key: (x + y) as Key, wall: Math.max(wall(x === 'l' ? 'left' : 'right'), wall(y === 'f' ? 'front' : 'back')) } : undefined;
  });
  // Congruent pockets (a uniform grid) loft identically: one fit per shape, translated (see fitted).
  const o = hp[0], key = `${hp.map(p => `${Math.round((p[0] - o[0]) * 1e9)},${Math.round((p[1] - o[1]) * 1e9)}`).join(';')}|${R.lean.join('')}|${at.map(a => a ? a.key + a.wall : '').join(',')}`;
  return { hp, R, at, key, keys: [...new Set(at.filter(a => a).map(a => a!.key))] };
 });
 const memo = new Map<string, { hp: Pt[]; fit: ReturnType<typeof fitPocket> }>();
 const fitted = (h: typeof holes[number], corner: Record<Key, number>) => {
  const key = `${h.key}|${h.keys.map(k => corner[k]).join(',')}`, hit = memo.get(key);
  if (!hit) { const fit = fitPocket(h, corner); memo.set(key, { hp: h.hp, fit }); return fit; }
  const dx = h.hp[0][0] - hit.hp[0][0], dy = h.hp[0][1] - hit.hp[0][1];
  if (!dx && !dy) return hit.fit;
  const moved = new Map<Pt, Pt>(), move = (q: Pt) => { let r = moved.get(q); if (!r) { r = [q[0] + dx, q[1] + dy]; moved.set(q, r); } return r; };
  return { ...hit.fit, rings: hit.fit.rings.map(r => r.map(move)) };
 };
 const fitPocket = (h: typeof holes[number], corner: Record<Key, number>) => {
  const R = { ...h.R, r: h.hp.map((_, i) => { const a = h.at[i]; return h.R.turn[i] < 0 ? Math.min(F.pocket, s.wall) : a ? Math.max(F.pocket, corner[a.key] - a.wall) : F.pocket; }) };
  let k = fitRadii(R, pocketLevels(0, 0), shift, h.at.map(Boolean));
  let floor = F.floor, rim = F.rim, lofted = loft(R, pocketLevels(floor, rim), shift, k);
  if (!lofted) {
   if (!fits(R, pocketLevels(0, 0), shift, k)) {
    if (!fits(R, pocketLevels(0, 0), shift, k.map(() => 0))) throw new Error('The wall flare would fold into a divider or joint.');
    const x = largest(x => fits(R, pocketLevels(0, 0), shift, k.map(v => v * x)), 1); k = k.map(v => v * x);
   }
   const snap = (v: number) => v >= FINISH_EPS ? v : 0;
   floor = snap(largest(x => fits(R, pocketLevels(x, 0), shift, k), floor));
   rim = snap(largest(x => fits(R, pocketLevels(floor, x), shift, k), rim));
   lofted = loft(R, pocketLevels(floor, rim), shift, k)!;
  }
  // Largest outer corner radius that still keeps a full wall behind each reduced concentric pocket corner.
  const limit: Partial<Record<Key, number>> = {};
  h.at.forEach((a, i) => { if (a && R.r[i] * k[i] < R.r[i] - 1e-9) limit[a.key] = Math.min(limit[a.key] ?? Infinity, R.r[i] * k[i] + a.wall); });
  return { ...lofted, floor, rim, limit };
 };
 // Outer corners: each limited by the corner pockets' fit (a full wall kept behind every pocket corner), then by the
 // ring itself (flare, joints); repeated until both agree (radii only shrink).
 const keyOf = (p: Pt): Key => `${near(p[0], 0) ? 'l' : 'r'}${near(p[1], 0) ? 'f' : 'b'}` as Key;
 const start = Math.min(F.corner, Math.min(W, L) / 2), corner: Record<Key, number> = { lf: start, rf: start, lb: start, rb: start };
 const limitBy = (fits: { limit: Partial<Record<Key, number>> }[]) => { let changed = false; for (const f of fits) for (const [key, v] of Object.entries(f.limit)) if (v < corner[key as Key] - 1e-7) { corner[key as Key] = v; changed = true; } return changed; };
 const fitOuter = () => {
  const R = prepare(op, op.map(p => isCorner(p) ? corner[keyOf(p)] : 0), lean, [foot, top]);
  let k = fitRadii(R, outerLevels, shift, op.map(() => false)), lofted = loft(R, outerLevels, shift, k);
  if (!lofted) {
   if (!fits(R, outerLevels, shift, k.map(() => 0))) throw new Error('The edge finish does not fit this module. Reduce the foot chamfer or the top edge break.');
   const x = largest(x => fits(R, outerLevels, shift, k.map(v => v * x)), 1); k = k.map(v => v * x); lofted = loft(R, outerLevels, shift, k)!;
  }
  op.forEach((p, i) => { if (isCorner(p)) corner[keyOf(p)] = R.r[i] * k[i]; });
  return lofted;
 };
 if (start) limitBy(holes.map(h => fitted(h, corner)));
 let outer = fitOuter(), pockets = holes.map(h => fitted(h, corner));
 for (let pass = 0; pass < 4 && start && limitBy(pockets); pass++) { outer = fitOuter(); pockets = holes.map(h => fitted(h, corner)); }
 // ── Mesh ──
 const pos = new Soup();
 const same = (a: Pt, b: Pt) => a === b || a[0] === b[0] && a[1] === b[1];
 const push = (a: Pt, za: number, b: Pt, zb: number, d: Pt, zd: number) => pos.tri(a[0], a[1], za, b[0], b[1], zb, d[0], d[1], zd);
 const strips = (rings: Pt[][], levels: Level[], hole: boolean) => {
  for (let l = 0; l < rings.length - 1; l++) {
   const A = rings[l], B = rings[l + 1], z0 = levels[l].z, z1 = levels[l + 1].z, m = A.length;
   for (let k = 0; k < m; k++) {
    const k1 = (k + 1) % m, a = A[k], b = A[k1], a2 = B[k], b2 = B[k1];
    if (!same(a, b)) { if (hole) push(a, z0, b2, z1, b, z0); else push(a, z0, b, z0, b2, z1); }
    if (!same(a2, b2)) { if (hole) push(a, z0, a2, z1, b2, z1); else push(a, z0, b2, z1, a2, z1); }
   }
  }
 };
 // Top (and bottomless bottom) land: one cap per compartment cell (cut along the divider center lines), so dense grids
 // stay fast and avoid collinear multi-hole earcut slivers; cut crossings are inserted into the adjacent outer strip.
 const tops = pockets.map(p => uniq(p.rings[p.rings.length - 1])), last = outer.rings.length - 1;
 const bottoms = bottomless ? pockets.map(p => uniq(p.rings[0])) : [];
 const xs = dividerPositions(tile, 'x'), ys = dividerPositions(tile, 'y');
 const plan = planTop(outer.rings[last], tops, xs, ys);
 const planBot = bottomless ? planTop(outer.rings[0], bottoms, xs, ys) : undefined;
 if (!plan && (contours.holes.length > 1)) capStats.global++;
 const emitOuterStrip = (l: number, insBot?: Map<number, Pt[]>, insTop?: Map<number, Pt[]>) => {
  const A = outer.rings[l], B = outer.rings[l + 1], z0 = outer.levels[l].z, z1 = outer.levels[l + 1].z, m = A.length;
  for (let k = 0; k < m; k++) {
   const k1 = (k + 1) % m, a = A[k], b = A[k1], a2 = B[k], b2 = B[k1];
   const ib = insBot?.get(k), it = insTop?.get(k);
   if (!ib && !it) {
    if (!same(a, b)) push(a, z0, b, z0, b2, z1);
    if (!same(a2, b2)) push(a, z0, b2, z1, a2, z1);
    continue;
   }
   if (!ib && it) {
    const chain = [a2, ...it, b2], L2 = (b2[0] - a2[0]) ** 2 + (b2[1] - a2[1]) ** 2, t = (q: Pt) => ((q[0] - a2[0]) * (b2[0] - a2[0]) + (q[1] - a2[1]) * (b2[1] - a2[1])) / L2;
    let sp = 1; for (let i = 2; i < chain.length - 1; i++) if (Math.abs(t(chain[i]) - 0.5) < Math.abs(t(chain[sp]) - 0.5)) sp = i;
    if (same(a, b)) sp = chain.length - 1; else push(a, z0, b, z0, chain[sp], z1);
    for (let i = 0; i < chain.length - 1; i++) push(i < sp ? a : b, z0, chain[i + 1], z1, chain[i], z1);
    continue;
   }
   if (ib && !it) {
    const chain = [a, ...ib, b], L2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2, t = (q: Pt) => ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / L2;
    let sp = 1; for (let i = 2; i < chain.length - 1; i++) if (Math.abs(t(chain[i]) - 0.5) < Math.abs(t(chain[sp]) - 0.5)) sp = i;
    if (same(a2, b2)) sp = chain.length - 1; else push(chain[sp], z0, b2, z1, a2, z1);
    for (let i = 0; i < chain.length - 1; i++) push(chain[i], z0, chain[i + 1], z0, i < sp ? a2 : b2, z1);
    continue;
   }
   // Both bottom and top chains subdivided on the same planar quad (only when outer has a single strip, e.g. SHARP bottomless).
   const bc = same(a, b) ? [a] : [a, ...ib!, b], tc = same(a2, b2) ? [a2] : [a2, ...it!, b2];
   const bL2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2 || 1, tL2 = (b2[0] - a2[0]) ** 2 + (b2[1] - a2[1]) ** 2 || 1;
   const tb = bc.map(q => ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / bL2);
   const tt = tc.map(q => ((q[0] - a2[0]) * (b2[0] - a2[0]) + (q[1] - a2[1]) * (b2[1] - a2[1])) / tL2);
   let i = 0, j = 0;
   while (i < bc.length - 1 || j < tc.length - 1) {
    if (j === tc.length - 1 || (i < bc.length - 1 && tb[i + 1] <= tt[j + 1])) {
     if (!same(bc[i], bc[i + 1])) push(bc[i], z0, bc[i + 1], z0, tc[j], z1);
     i++;
    } else {
     if (!same(tc[j], tc[j + 1])) push(bc[i], z0, tc[j + 1], z1, tc[j], z1);
     j++;
    }
   }
  }
 };
 for (let l = 0; l < last; l++) emitOuterStrip(l, l === 0 ? planBot?.insert : undefined, l === last - 1 ? plan?.insert : undefined);
 if (bottomless) {
  if (planBot) for (const c of planBot.cells) cap(pos, c.ring, c.holes, 0, false);
  else cap(pos, uniq(outer.rings[0]), bottoms, 0, false);
  for (const p of pockets) strips(p.rings, p.levels, true);
 } else {
  cap(pos, uniq(outer.rings[0]), [], 0, false);
  for (const p of pockets) { strips(p.rings, p.levels, true); cap(pos, uniq(p.rings[0]), [], p.levels[0].z, true); }
 }
 if (plan) for (const c of plan.cells) cap(pos, c.ring, c.holes, H, true);
 else cap(pos, uniq(outer.rings[last]), tops, H, true);
 const geometry = new THREE.BufferGeometry();
 // Positions only: exports need no normals, and the preview sets its own (creasedGeometry).
 geometry.setAttribute('position', new THREE.BufferAttribute(pos.done(), 3));
 // Tangent edges (where a fillet meets a flat or a wall): no crease for EdgesGeometry, drawn by CAD as thin lines.
 // Tier per segment (TangentTier): 0 where the top fillets meet the walls and the floor fillets meet the floor (the
 // outline a sharp tray would have), 1 the edges of the top land, 2 where the floor fillets meet the walls.
 const lines: number[] = [], tiers: number[] = [], ring = (q: Pt[], z: number, tier: number) => { const u = uniq(q); u.forEach((a, i) => { const b = u[(i + 1) % u.length]; lines.push(a[0], a[1], z, b[0], b[1], z); tiers.push(tier); }); };
 const at = (r: { rings: Pt[][]; levels: Level[] }, z: number, tier: number) => { const l = r.levels.findIndex(v => Math.abs(v.z - z) < 1e-9); if (l >= 0) ring(r.rings[l], r.levels[l].z, tier); };
 if (F.rimKind === 'fillet') { at(outer, H, 1); at(outer, H - F.rim, 0); }
 for (const p of pockets) { if (F.rimKind === 'fillet' && p.rim) { at(p, H, 1); at(p, H - p.rim, 0); } if (p.floor) { at(p, base, 0); at(p, base + p.floor, 2); } }
 geometry.userData.tangentEdges = new Float32Array(lines); geometry.userData.tangentTiers = new Uint8Array(tiers);
 return geometry;
}
/** Triangle soup written straight into a growing Float32Array (a dense module has over a million triangles). */
export class Soup {
 private a = new Float32Array(9 * 4096); private n = 0;
 tri(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number) {
  if (this.n + 9 > this.a.length) { const b = new Float32Array(this.a.length * 2); b.set(this.a); this.a = b; }
  const a = this.a, n = this.n; a[n] = ax; a[n + 1] = ay; a[n + 2] = az; a[n + 3] = bx; a[n + 4] = by; a[n + 5] = bz; a[n + 6] = cx; a[n + 7] = cy; a[n + 8] = cz; this.n = n + 9;
 }
 done() { return this.a.slice(0, this.n); }
}
/** Diagnostics: earcut retries in a rotated frame, caps fixed by splitting at skipped collinear vertices, caps whose
 * vertices had to be restored around a centroid, and top lands capped whole because the cell cut did not apply. */
export const capStats = { retries: 0, split: 0, restored: 0, global: 0 };
/**
 * Top land cut into one cell per compartment along the divider center lines (which run through the land, clear of every
 * pocket). Each cut's crossings with the outer top ring are inserted into it (`insert`: raw ring index → points along
 * that edge); each cell is the ring clipped to its rectangle (Weiler–Atherton: the ring's runs inside the rectangle,
 * joined along the rectangle's sides), with its pockets as holes. Undefined when there is nothing to cut, or a cut
 * touches a ring vertex or a pocket (then the land is capped whole).
 */
function planTop(B: Pt[], holes: Pt[][], xs: number[], ys: number[]): { insert: Map<number, Pt[]>; cells: { ring: Pt[]; holes: Pt[][] }[] } | undefined {
 if (!xs.length && !ys.length) return;
 const m = B.length, tol = 1e-7, insert = new Map<number, { p: Pt; t: number }[]>();
 const same = (a: Pt, b: Pt) => a[0] === b[0] && a[1] === b[1];
 for (const [cuts, ax] of [[xs, 0], [ys, 1]] as const) for (const c of cuts) {
  let n = 0;
  for (let k = 0; k < m; k++) {
   const a = B[k], b = B[(k + 1) % m];
   if (same(a, b)) continue;
   const da = a[ax] - c, db = b[ax] - c;
   if (Math.abs(da) < tol) return;
   if (da * db >= 0) continue;
   const t = da / (da - db), p: Pt = ax ? [a[0] + t * (b[0] - a[0]), c] : [c, a[1] + t * (b[1] - a[1])], other = ax ? xs : ys;
   if (other.some(v => Math.abs(p[1 - ax] - v) < tol)) return;
   (insert.get(k) ?? insert.set(k, []).get(k)!).push({ p, t }); n++;
  }
  if (n < 2) return;
 }
 // T: the ring with the crossings, as one point list; cross[i]: point i lies on a cut.
 const T: Pt[] = [], cross: boolean[] = [];
 for (let k = 0; k < m; k++) {
  if (!T.length || !same(T[T.length - 1], B[k])) { T.push(B[k]); cross.push(false); }
  for (const q of (insert.get(k) ?? []).sort((u, v) => u.t - v.t)) { T.push(q.p); cross.push(true); }
 }
 while (T.length > 1 && same(T[0], T[T.length - 1])) { T.pop(); cross.pop(); }
 // Outer cells reach past the ring's bounding box; a corner there is outside the ring and never part of a cell.
 const n = T.length, bx = T.map(q => q[0]), by = T.map(q => q[1]), X = [Math.min(...bx) - 1, ...xs, Math.max(...bx) + 1], Y = [Math.min(...by) - 1, ...ys, Math.max(...by) + 1];
 // Pockets by cell; each must lie strictly inside one.
 const cellHoles = new Map<number, Pt[][]>(), nx = X.length - 1;
 for (const h of holes) {
  const x0 = Math.min(...h.map(p => p[0])), x1 = Math.max(...h.map(p => p[0])), y0 = Math.min(...h.map(p => p[1])), y1 = Math.max(...h.map(p => p[1]));
  const i = X.findIndex((v, k) => k < nx && v < x0 && x1 < X[k + 1]), j = Y.findIndex((v, k) => k < Y.length - 1 && v < y0 && y1 < Y[k + 1]);
  if (i < 0 || j < 0) return;
  (cellHoles.get(j * nx + i) ?? cellHoles.set(j * nx + i, []).get(j * nx + i)!).push(h);
 }
 const inRing = (q: Pt, r: Pt[]) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > q[1]) !== (r[j][1] > q[1]) && q[0] < (r[j][0] - r[i][0]) * (q[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
 // Cut intersections are shared by four cells: test each against the ring once.
 const seen = new Map<string, boolean>(), inT = (q: Pt) => { const k = `${q[0]},${q[1]}`; let v = seen.get(k); if (v === undefined) { v = inRing(q, T); seen.set(k, v); } return v; };
 // The ring points in each (closed) cell: a point on a cut belongs to the cells on both sides.
 const members = new Map<number, Set<number>>(), span = (cuts: number[], v: number) => { let i = 0; while (i < cuts.length - 2 && v > cuts[i + 1]) i++; return v === cuts[i + 1] && i + 1 < cuts.length - 1 ? [i, i + 1] : [i]; };
 T.forEach((q, k) => { for (const j of span(Y, q[1])) for (const i of span(X, q[0])) (members.get(j * nx + i) ?? members.set(j * nx + i, new Set()).get(j * nx + i)!).add(k); });
 const cells: { ring: Pt[]; holes: Pt[][] }[] = [];
 for (let j = 0; j < Y.length - 1; j++) for (let i = 0; i < nx; i++) {
  const x0 = X[i], x1 = X[i + 1], y0 = Y[j], y1 = Y[j + 1], w = x1 - x0, h = y1 - y0, own = cellHoles.get(j * nx + i) ?? [];
  const near = members.get(j * nx + i), inside = (k: number) => !!near?.has(k);
  // Position along the rectangle's boundary, counterclockwise from (x0, y0); only finite sides carry crossings.
  const along = (q: Pt) => q[1] === y0 ? q[0] - x0 : q[0] === x1 ? w + q[1] - y0 : q[1] === y1 ? w + h + x1 - q[0] : 2 * w + h + y1 - q[1];
  const corners: [number, Pt][] = [[0, [x0, y0]], [w, [x1, y0]], [w + h, [x1, y1]], [2 * w + h, [x0, y1]]];
  const rings: Pt[][] = [];
  if (!near) {
   const rect: Pt[] = corners.map(c => c[1]);
   if (rect.every(q => inT(q))) rings.push(rect); else if (own.length) return;
  } else {
   if (near.size === n) return;
   // Runs of the ring inside the rectangle: each enters and leaves through a crossing.
   const runs: number[][] = [], list = [...near].sort((a, b) => a - b), s0 = list.findIndex(k => !inside((k + n - 1) % n));
   if (s0 < 0) return;
   for (let q = 0; q < list.length; q++) { const k = list[(s0 + q) % list.length]; if (q && inside((k + n - 1) % n)) runs[runs.length - 1].push(k); else runs.push([k]); }
   if (runs.some(r => r.length < 2 || !cross[r[0]] || !cross[r[r.length - 1]])) return;
   const P = 2 * (w + h), entry = runs.map(r => along(T[r[0]])), used = runs.map(() => false);
   for (let r = 0; r < runs.length; r++) {
    if (used[r]) continue;
    const ring: Pt[] = [];
    for (let cur = r; ;) {
     used[cur] = true; for (const k of runs[cur]) ring.push(T[k]);
     const t = along(T[runs[cur][runs[cur].length - 1]]), gap = (k: number) => ((entry[k] - t) % P + P) % P;
     let next = -1; for (let k = 0; k < runs.length; k++) if ((!used[k] || k === r) && (next < 0 || gap(k) < gap(next))) next = k;
     for (const [ct, q] of corners.map(([ct, q]) => [((ct - t) % P + P) % P, q] as [number, Pt]).sort((a, b) => a[0] - b[0])) if (ct > 0 && ct < gap(next)) { if (!inT(q)) return; ring.push(q); }
     if (next === r) break;
     if (used[next]) return;
     cur = next;
    }
    rings.push(ring);
   }
  }
  for (const ring of rings) cells.push({ ring, holes: [] });
  for (const hole of own) { const c = cells.slice(cells.length - rings.length).find(c => inRing(hole[0], c.ring)); if (!c) return; c.holes.push(hole); }
 }
 return { insert: new Map([...insert].map(([k, v]) => [k, v.sort((a, b) => a.t - b.t).map(q => q.p)])), cells };
}
/**
 * Planar cap by earcut, wound up or down, and verified: every ring edge must be a triangle edge and the triangle areas
 * must sum to the region's area. Earcut is retried in rotated frames (it can mis-bridge on exactly aligned thin lands);
 * exactly collinear vertices it skips (sharp, aligned compartments) are restored so cap and wall edges match.
 */
export function cap(pos: Soup, contour: Pt[], holes: Pt[][], z: number, up: boolean) {
 // A floor the fillets closed to a line (or a point) has no area: the fillet faces meet there, nothing to cap.
 if (contour.length < 3 && !holes.length) return;
 const rings = [contour, ...holes], vertices = rings.flat(), starts: number[] = [];
 rings.reduce((n, r) => { starts.push(n); return n + r.length; }, 0);
 const twice = (a: Pt, b: Pt, d: Pt) => (b[0] - a[0]) * (d[1] - a[1]) - (b[1] - a[1]) * (d[0] - a[0]);
 const ringArea = (r: Pt[]) => Math.abs(r.reduce((n, p, i) => { const q = r[(i + 1) % r.length]; return n + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
 const expected = ringArea(contour) - holes.reduce((n, h) => n + ringArea(h), 0);
 const triangulate = (angle: number) => { const c = Math.cos(angle), s = Math.sin(angle), v = (p: Pt) => new THREE.Vector2(p[0] * c - p[1] * s, p[0] * s + p[1] * c); return THREE.ShapeUtils.triangulateShape(contour.map(v), holes.map(h => h.map(v))).filter(f => Math.abs(twice(vertices[f[0]], vertices[f[1]], vertices[f[2]])) > 1e-12); };
 // Verified: areas add up, every ring edge has exactly one triangle and every other edge exactly two (no T-junctions).
 const verified = (faces: number[][]) => {
  const edges = new Map<number, number>(), n = vertices.length;
  let area = 0;
  for (const f of faces) { area += Math.abs(twice(vertices[f[0]], vertices[f[1]], vertices[f[2]])) / 2; for (let i = 0; i < 3; i++) { const a = f[i], b = f[(i + 1) % 3], k = Math.min(a, b) * n + Math.max(a, b); edges.set(k, (edges.get(k) ?? 0) + 1); } }
  if (Math.abs(area - expected) > 1e-7 * Math.max(1, expected)) return false;
  let ring = 0;
  for (let k = 0; k < rings.length; k++) for (let i = 0; i < rings[k].length; i++) { const a = starts[k] + i, b = starts[k] + (i + 1) % rings[k].length; if (edges.get(Math.min(a, b) * n + Math.max(a, b)) !== 1) return false; ring++; }
  let interior = 0;
  for (const c of edges.values()) if (c === 2) interior++; else if (c !== 1) return false;
  return edges.size === ring + interior;
 };
 const triangle = (a: Pt, b: Pt, d: Pt) => {
  if ((twice(a, b, d) > 0) !== up) [b, d] = [d, b];
  pos.tri(a[0], a[1], z, b[0], b[1], z, d[0], d[1], z);
 };
 // Exactly collinear ring vertices that earcut skipped are put back by splitting the triangle edge they lie on
 // (a fan from the opposite corner), so cap and wall edges match with no T-junctions.
 // Vertices sorted by x and by y: an edge scans only the vertices within its extent along its shorter axis.
 let sorted: [number[], number[]] | undefined;
 const onEdge = (a: number, b: number) => {
  const A = vertices[a], B = vertices[b], dx = B[0] - A[0], dy = B[1] - A[1], l2 = dx * dx + dy * dy, out: { i: number; t: number }[] = [];
  sorted ??= [0, 1].map(ax => vertices.map((_, i) => i).sort((u, v) => vertices[u][ax] - vertices[v][ax])) as [number[], number[]];
  const ax = Math.abs(dx) <= Math.abs(dy) ? 0 : 1, list = sorted[ax], lo = Math.min(A[ax], B[ax]) - 1e-6, hi = Math.max(A[ax], B[ax]) + 1e-6;
  let i0 = 0, i1 = list.length; while (i0 < i1) { const mid = (i0 + i1) >> 1; if (vertices[list[mid]][ax] < lo) i0 = mid + 1; else i1 = mid; }
  for (let k = i0; k < list.length && vertices[list[k]][ax] <= hi; k++) {
   const i = list[k], p = vertices[i];
   if (i === a || i === b) continue;
   const t = ((p[0] - A[0]) * dx + (p[1] - A[1]) * dy) / l2; if (t > 1e-8 && t < 1 - 1e-8 && Math.abs((p[0] - A[0]) * dy - (p[1] - A[1]) * dx) < 1e-7 * Math.sqrt(l2)) out.push({ i, t });
  }
  return out.sort((x, y) => x.t - y.t).map(x => x.i);
 };
 const split = (faces: number[][]) => {
  const out: number[][] = [];
  for (const f of faces) {
   const on = [0, 1, 2].map(e => onEdge(f[e], f[(e + 1) % 3])), split = on.filter(x => x.length).length;
   if (!split) { out.push(f); continue; }
   if (split > 1) return; // rare; the centroid restore below handles it
   const e = on.findIndex(x => x.length), a = f[e], b = f[(e + 1) % 3], c = f[(e + 2) % 3], chain = [a, ...on[e], b];
   for (let k = 0; k < chain.length - 1; k++) out.push([c, chain[k], chain[k + 1]]);
  }
  return out;
 };
 let faces = triangulate(0);
 for (let k = 1; k <= 6 && !verified(faces); k++) { const next = triangulate(k * 0.37); if (verified(next)) { faces = next; capStats.retries++; } }
 if (!verified(faces)) { const fixed = split(faces); if (fixed && verified(fixed)) { faces = fixed; capStats.split++; } }
 if (verified(faces)) { for (const f of delaunay(faces, vertices)) triangle(vertices[f[0]], vertices[f[1]], vertices[f[2]]); return; }
 capStats.restored++;
 for (const face of faces) {
  const corners = face.map(i => vertices[i]), boundary: Pt[] = [];
  for (let i = 0; i < 3; i++) {
   const a = corners[i], b = corners[(i + 1) % 3], dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
   boundary.push(a);
   const points = vertices.map(p => ({ p, t: ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2 })).filter(({ p, t }) => t > 1e-8 && t < 1 - 1e-8 && Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) < 1e-7).sort((x, y) => x.t - y.t);
   for (const { p } of points) if (Math.hypot(p[0] - boundary[boundary.length - 1][0], p[1] - boundary[boundary.length - 1][1]) > 1e-7) boundary.push(p);
  }
  if (boundary.length === 3) triangle(corners[0], corners[1], corners[2]);
  else { const center: Pt = [corners.reduce((n, p) => n + p[0], 0) / 3, corners.reduce((n, p) => n + p[1], 0) / 3]; for (let i = 0; i < boundary.length; i++) triangle(center, boundary[i], boundary[(i + 1) % boundary.length]); }
 }
}
/**
 * Delaunay edge flips (Lawson): an interior edge is flipped while the opposite vertex lies inside the circumcircle of a
 * face, which maximizes the smallest angle, so no needle triangles (nearly collinear vertices, e.g. a tiny arc segment
 * joined to a far corner) remain where a better triangulation exists. Ring edges have one cap face, so they never flip.
 */
function delaunay(faces: number[][], v: Pt[]): number[][] {
 const tw = (a: number, b: number, c: number) => (v[b][0] - v[a][0]) * (v[c][1] - v[a][1]) - (v[b][1] - v[a][1]) * (v[c][0] - v[a][0]);
 const f = faces.map(t => tw(t[0], t[1], t[2]) > 0 ? [...t] : [t[0], t[2], t[1]]);
 const n = v.length, key = (a: number, b: number) => Math.min(a, b) * n + Math.max(a, b), owner = new Map<number, number[]>();
 const index = (i: number) => { for (let e = 0; e < 3; e++) { const k = key(f[i][e], f[i][(e + 1) % 3]), o = owner.get(k); if (o) o.push(i); else owner.set(k, [i]); } };
 const drop = (i: number) => { for (let e = 0; e < 3; e++) { const k = key(f[i][e], f[i][(e + 1) % 3]), o = owner.get(k)!; o.splice(o.indexOf(i), 1); } };
 f.forEach((_, i) => index(i));
 // d strictly inside the circumcircle of the counterclockwise face (a, b, c), with a relative tolerance.
 const inCircle = (a: number, b: number, c: number, d: number) => {
  const ax = v[a][0] - v[d][0], ay = v[a][1] - v[d][1], bx = v[b][0] - v[d][0], by = v[b][1] - v[d][1], cx = v[c][0] - v[d][0], cy = v[c][1] - v[d][1];
  const A = ax * ax + ay * ay, B = bx * bx + by * by, C = cx * cx + cy * cy, t1 = A * (bx * cy - cx * by), t2 = B * (ax * cy - cx * ay), t3 = C * (ax * by - bx * ay);
  return t1 - t2 + t3 > 1e-9 * (Math.abs(t1) + Math.abs(t2) + Math.abs(t3));
 };
 const stack = [...owner.keys()];
 for (let budget = 20 * f.length + 100; stack.length && budget > 0; budget--) {
  const o = owner.get(stack.pop()!);
  if (!o || o.length !== 2) continue;
  const [i, j] = o, e = [0, 1, 2].find(e => !f[j].includes(f[i][(e + 2) % 3]))!;
  const a = f[i][e], b = f[i][(e + 1) % 3], c = f[i][(e + 2) % 3], d = f[j].find(x => x !== a && x !== b)!;
  if (!inCircle(a, b, c, d) || tw(c, a, d) <= 0 || tw(c, d, b) <= 0) continue;
  drop(i); drop(j); f[i] = [c, a, d]; f[j] = [c, d, b]; index(i); index(j);
  stack.push(key(a, c), key(c, b), key(b, d), key(d, a));
 }
 return f;
}
/**
 * Rendering: smooth normals across fillets, crisp at real edges. Each face corner takes the area-weighted mean normal
 * of the faces at that point that turn less than `angle` from its own face. Area weighting keeps a fillet's tangent line
 * at the large flat face's normal (the true surface normal there), so flat walls shade flat, with no gradient running
 * across them, while the narrow arc facets shade round. Pair it with outlineGeometry (or THREE.EdgesGeometry at
 * EDGE_ANGLE): fillet facets turn ≤ MAX_FACET, so only feature edges draw. Fillet tangent edges have no crease;
 * trayGeometry puts them in geometry.userData.tangentEdges (Float32Array of line-segment endpoints, xyz pairs).
 * Returns a non-indexed geometry (the input itself when it already is one) with the normal attribute set.
 */
export function creasedGeometry(g: THREE.BufferGeometry, angle = CREASE_ANGLE): THREE.BufferGeometry {
 const out = g.index ? g.toNonIndexed() : g, p = out.getAttribute('position').array as ArrayLike<number>, n = p.length / 3, cos = Math.cos(angle * Math.PI / 180);
 const { w, u } = faceNormals(out), { order, starts } = points(out), normals = new Float32Array(n * 3);
 for (let r = 0; r < starts.length - 1; r++) {
  const i = starts[r], j = starts[r + 1];
  for (let a = i; a < j; a++) {
   const v = order[a], f3 = ((v / 3) | 0) * 3, fx = u[f3], fy = u[f3 + 1], fz = u[f3 + 2];
   let x = 0, y = 0, z = 0;
   for (let b = i; b < j; b++) { const h3 = ((order[b] / 3) | 0) * 3; if (h3 === f3 || u[h3] * fx + u[h3 + 1] * fy + u[h3 + 2] * fz >= cos) { x += w[h3]; y += w[h3 + 1]; z += w[h3 + 2]; } }
   const l = Math.sqrt(x * x + y * y + z * z) || 1;
   normals[v * 3] = x / l; normals[v * 3 + 1] = y / l; normals[v * 3 + 2] = z / l;
  }
 }
 out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
 return out;
}
/** Area-weighted (w, |w| = 2·area) and unit (u) normal of every face of a triangle soup; cached like points(). */
function faceNormals(g: THREE.BufferGeometry): { w: Float64Array; u: Float64Array } {
 if (g.userData.faceNormals) return g.userData.faceNormals;
 const p = g.getAttribute('position').array as ArrayLike<number>, faces = p.length / 9, w = new Float64Array(faces * 3), u = new Float64Array(faces * 3);
 for (let f = 0; f < faces; f++) {
  const o = f * 9, ax = p[o + 3] - p[o], ay = p[o + 4] - p[o + 1], az = p[o + 5] - p[o + 2], bx = p[o + 6] - p[o], by = p[o + 7] - p[o + 1], bz = p[o + 8] - p[o + 2];
  const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx, l = Math.hypot(x, y, z) || 1;
  w[f * 3] = x; w[f * 3 + 1] = y; w[f * 3 + 2] = z; u[f * 3] = x / l; u[f * 3 + 1] = y / l; u[f * 3 + 2] = z / l;
 }
 return g.userData.faceNormals = { w, u };
}
/**
 * Coincident vertices of a triangle soup (0.1 µm grid): vertex ids grouped by point, runs [starts[r], starts[r+1]) share
 * one point, id[v] = its run. Cached on the geometry (positions are never edited in place).
 */
function points(g: THREE.BufferGeometry): { order: Uint32Array; starts: number[]; id: Uint32Array } {
 if (g.userData.points) return g.userData.points;
 const p = g.getAttribute('position').array as ArrayLike<number>, n = p.length / 3, kx = new Int32Array(n), ky = new Int32Array(n), kz = new Int32Array(n), id = new Uint32Array(n);
 // Hash table on the grid point (open addressing); runs are numbered in first-seen order, then counting-sorted.
 const size = 1 << Math.ceil(Math.log2(2 * n + 2)), mask = size - 1, slot = new Int32Array(size).fill(-1), count: number[] = [];
 for (let v = 0; v < n; v++) {
  const x = kx[v] = Math.round(p[v * 3] * 1e4), y = ky[v] = Math.round(p[v * 3 + 1] * 1e4), z = kz[v] = Math.round(p[v * 3 + 2] * 1e4);
  let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & mask;
  for (;; h = (h + 1) & mask) {
   const o = slot[h];
   if (o < 0) { slot[h] = v; id[v] = count.length; count.push(1); break; }
   if (kx[o] === x && ky[o] === y && kz[o] === z) { id[v] = id[o]; count[id[v]]++; break; }
  }
 }
 const starts = [0]; for (const c of count) starts.push(starts[starts.length - 1] + c);
 const order = new Uint32Array(n), fill = starts.slice(0, -1);
 for (let v = 0; v < n; v++) order[fill[id[v]]++] = v;
 return g.userData.points = { order, starts, id };
}
/**
 * Outline for the preview: feature edges (faces turning more than EDGE_ANGLE, as THREE.EdgesGeometry) plus the fillet
 * tangent edges, split by trayGeometry's tiers: `lines` (feature edges and tier 0: the outline a sharp tray would have,
 * drawn at every zoom), `land` (tier 1: the top land's edges, once the land spans a pixel or two) and `detail` (tier 2:
 * the floor fillets' upper tangents, close-ups only). With `primary`, tangent edges at heights where it holds go to
 * `lines` and the rest to `detail` instead.
 */
export function outlineGeometry(g: THREE.BufferGeometry, primary?: (z: number) => boolean): { lines: THREE.BufferGeometry; land: THREE.BufferGeometry; detail: THREE.BufferGeometry } {
 const src = g.index ? g.toNonIndexed() : g, p = src.getAttribute('position').array as ArrayLike<number>, { u } = faceNormals(src), { id } = points(src), cos = Math.cos(EDGE_ANGLE * Math.PI / 180), n = p.length / 3;
 const main: number[] = [], top: number[] = [], rest: number[] = [];
 const seg = (v: number, k: number) => main.push(p[v * 3], p[v * 3 + 1], p[v * 3 + 2], p[k * 3], p[k * 3 + 1], p[k * 3 + 2]);
 // Edge twins by an open-addressing table on the point-id pair: slot holds the face corner that opened the edge.
 const size = 1 << Math.ceil(Math.log2(2 * n + 2)), mask = size - 1, ea = new Int32Array(size), eb = new Int32Array(size), at = new Int32Array(size).fill(-1);
 for (let f = 0; f < n / 3; f++) for (let c = 0; c < 3; c++) {
  const v = f * 3 + c, k = f * 3 + (c + 1) % 3, a0 = id[v], b0 = id[k];
  if (a0 === b0) continue;
  const a = Math.min(a0, b0), b = Math.max(a0, b0);
  let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) & mask;
  // -1: empty (end of the probe chain); -2: a closed edge, probed past.
  while (at[h] !== -1 && (at[h] === -2 || ea[h] !== a || eb[h] !== b)) h = (h + 1) & mask;
  if (at[h] === -1) { ea[h] = a; eb[h] = b; at[h] = v; continue; }
  const e = (at[h] / 3) | 0; at[h] = -2; ea[h] = -1; eb[h] = -1;
  if (u[e * 3] * u[f * 3] + u[e * 3 + 1] * u[f * 3 + 1] + u[e * 3 + 2] * u[f * 3 + 2] <= cos) seg(v, k);
 }
 for (let h = 0; h < size; h++) if (at[h] >= 0) { const v = at[h]; seg(v, (v - v % 3) + (v % 3 + 1) % 3); }
 const tangent = (g.userData.tangentEdges as Float32Array | undefined) ?? new Float32Array(0);
 const tiers = g.userData.tangentTiers as Uint8Array | undefined;
 for (let i = 0; i < tangent.length; i += 6) { const to = primary ? (primary(tangent[i + 2]) ? main : rest) : [main, top, rest][tiers?.[i / 6] ?? 0]; for (let k = i; k < i + 6; k++) to.push(tangent[k]); }
 const geometry = (v: number[]) => { const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); return out; };
 return { lines: geometry(main), land: geometry(top), detail: geometry(rest) };
}
