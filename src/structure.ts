/**
 * Basic structural check of stacked layers: does every tray stay up, and roughly how much can the layers carry?
 *
 * What holds a tray up: only its own rods. Every joint between trays (dovetail, tongue, open-seam floor dovetail and
 * wall lock) has the same outline over its whole height, with no ledge, so trays can slide past each other vertically.
 * Joints stop trays drifting apart; they carry no weight. (With no rod gap, a tray stands on the rims below instead.)
 *
 * Each tray is a rigid body standing on its rods, which push but never pull. Loads are followed from the top layer down.
 * Estimates, deliberately on the careful side; they do not cover knocks, glue, bad prints or heat (PLA softens near 55 °C).
 */
import { dividerPositions, tileSettings, type Settings, type Tile } from './geometry';
import type { LevelData, RodConfig, RodPart, RodPlacement } from './levels';
import { buildStack, type Stack } from './stack';

/** Printed PLA along its layers, and hardwood dowel: stiffness and working compression, MPa. */
export const MATERIAL = { pla: { E: 2500, crush: 40 }, dowel: { E: 9000, crush: 40 } };
/** PLA, g/mm³ (trays counted as solid). */ const DENSITY = 1.24e-3;
/** Covers slow creep, uneven loads and print quality. */ export const SAFETY = 3;
/** A layer is free to sway: a rod is held at one end and only guided at the other. */ const SWAY = 2;
/** Floor sag that counts as the limit, mm. */ export const MAX_SAG = 2;
/** The center of weight must be at least this share of the tray's short side inside its rods. */ const MARGIN = 0.05;
const G = 9.81;

type Pt = { x: number; y: number };
export type TrayState = 'ok' | 'tips' | 'falls';
export type TrayCheck = { level: number; id: string; /** Rods standing under this tray. */ rods: number; state: TrayState };
export type StructureReport = {
 /** Every tray above Layer 1. */ trays: TrayCheck[]; /** Those that would not stay up. */ weak: TrayCheck[];
 /** Weight of contents each layer can carry, spread evenly with all layers loaded alike, kg (index = level; Layer 1 stands on the drawer: 0). Absent while a tray is weak. */
 holds?: { kg: number[]; by: 'rods' | 'floor' };
};
export const trayKey = (t: { level?: number; id: string }) => `${t.level ?? 0}:${t.id}`;

/** Convex hull, counter-clockwise. */
function hull(points: Pt[]): Pt[] {
 const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y), half = (list: Pt[]) => {
  const out: Pt[] = [];
  for (const q of list) { while (out.length > 1 && (out[out.length - 1].x - out[out.length - 2].x) * (q.y - out[out.length - 2].y) - (out[out.length - 1].y - out[out.length - 2].y) * (q.x - out[out.length - 2].x) <= 1e-9) out.pop(); out.push(q); }
  return out.slice(0, -1);
 };
 return p.length < 3 ? p : [...half(p), ...half(p.reverse())];
}
/** How far (x, y) is inside the hull of the points, mm; negative outside, -Infinity when they do not enclose an area. */
export function insideBy(points: Pt[], { x, y }: Pt): number {
 const h = hull(points);
 if (h.length < 3) return -Infinity;
 return Math.min(...h.map((a, i) => { const b = h[(i + 1) % h.length], dx = b.x - a.x, dy = b.y - a.y; return (dx * (y - a.y) - dy * (x - a.x)) / Math.hypot(dx, dy); }));
}
/** Share of a load `W` at (x, y) on each support of a rigid tray: supports only push, so any that would pull is left out. */
export function reactions(points: Pt[], W: number, at: Pt): number[] {
 const out = points.map(() => 0); let on = points.map((_, i) => i);
 while (on.length) {
  const n = on.length, mx = on.reduce((a, i) => a + points[i].x, 0) / n, my = on.reduce((a, i) => a + points[i].y, 0) / n;
  let xx = 1e-6, yy = 1e-6, xy = 0;
  for (const i of on) { const dx = points[i].x - mx, dy = points[i].y - my; xx += dx * dx; yy += dy * dy; xy += dx * dy; }
  const ex = at.x - mx, ey = at.y - my, det = xx * yy - xy * xy, b = (ex * yy - ey * xy) / det, c = (ey * xx - ex * xy) / det;
  const r = on.map(i => W * (1 / n + b * (points[i].x - mx) + c * (points[i].y - my))), low = r.indexOf(Math.min(...r));
  if (r[low] >= -1e-9 * W || n === 1) { on.forEach((i, k) => { out[i] = Math.max(0, r[k]); }); return out; }
  on = on.filter((_, k) => k !== low);
 }
 return out;
}

/** Area and weakest second moment of a rod's cross-section, mm² and mm⁴. Printed rods are a circle with a flat cut at 45°. */
export function rodSection(diameter: number, printed: boolean): { area: number; I: number } {
 const R = diameter / 2, lo = printed ? -R * Math.SQRT1_2 : -R, N = 400, h = (R - lo) / N;
 let area = 0, first = 0, second = 0, side = 0;
 for (let i = 0; i < N; i++) { const z = lo + (i + 0.5) * h, w = 2 * Math.sqrt(Math.max(0, R * R - z * z)); area += w * h; first += w * z * h; second += w * z * z * h; side += w ** 3 / 12 * h; }
 return { area, I: Math.min(second - first * first / area, side) };
}
/** Safe load on one rod with this much of it standing free between two layers, N. */
export function rodCapacity(rod: Pick<RodConfig, 'diameter' | 'printRods'>, free: number): number {
 const m = rod.printRods ? MATERIAL.pla : MATERIAL.dowel, { area, I } = rodSection(rod.diameter, rod.printRods);
 return Math.min(Math.PI ** 2 * m.E * I / (SWAY * Math.max(free, 1)) ** 2, m.crush * area) / SAFETY;
}
/** Evenly spread load at which a tray's largest compartment floor sags MAX_SAG, N/mm² (Infinity without a floor). */
export function floorCapacity(t: Tile, s: Settings): number {
 const ts = tileSettings(t, s); if (ts.bottomless) return Infinity;
 const span = (axis: 'x' | 'y') => { const size = axis === 'x' ? t.width : t.length, at = [0, ...dividerPositions(t, axis), size]; return Math.max(...at.slice(1).map((v, i) => v - at[i])) - ts.wall; };
 const w = span('x'), l = span('y'), a = Math.min(w, l), b = Math.max(w, l);
 // Plate formulas for edges held flat and edges free to turn; tray walls are in between.
 const held = 0.0284 / (1 + 1.056 * (a / b) ** 5), free = 0.1421 / (1 + 2.21 * (a / b) ** 3);
 return MAX_SAG * MATERIAL.pla.E * ts.base ** 3 / ((held + free) / 2 * a ** 4);
}
/** A tray's own weight, N. */
function ownWeight(t: Tile, s: Settings): number {
 const ts = tileSettings(t, s), H = t.height ?? s.height, walls = 2 * (t.width + t.length) + (t.layout.columns - 1) * t.length + (t.layout.rows - 1) * t.width;
 return ((ts.bottomless ? 0 : t.width * t.length * ts.base) + walls * ts.wall * H) * DENSITY / 1000 * G;
}

type Support = Pt & { rod: number; below?: Tile };
export function analyzeStructure(levelTiles: Tile[][], levels: Pick<LevelData, 'lift'>[], rods: RodPart[], s: Settings, rodConfig: RodConfig): StructureReport {
 const at = (tiles: Tile[], r: Pt, end: 'topDepth' | 'bottomDepth') => tiles.find(t => t.sockets?.some(k => k[end] > 0 && Math.hypot(t.x + k.x - r.x, t.y + k.y - r.y) < 1e-3));
 const supports = new Map<Tile, Support[]>();
 for (let lv = 1; lv < levelTiles.length; lv++) {
  for (const t of levelTiles[lv]) supports.set(t, []);
  if (levels[lv].lift < 0.5) {
   for (const t of levelTiles[lv]) for (const u of levelTiles[lv - 1]) {
    const x0 = Math.max(t.x, u.x), x1 = Math.min(t.x + t.width, u.x + u.width), y0 = Math.max(t.y, u.y), y1 = Math.min(t.y + t.length, u.y + u.length);
    if (x1 - x0 > 1 && y1 - y0 > 1) for (const x of [x0, x1]) for (const y of [y0, y1]) supports.get(t)!.push({ x, y, rod: -1, below: u });
   }
  } else rods.forEach((r, i) => { if (r.levelAbove === lv) { const t = at(levelTiles[lv], r, 'bottomDepth'); if (t) supports.get(t)!.push({ x: r.x, y: r.y, rod: i, below: at(levelTiles[lv - 1], r, 'topDepth') }); } });
 }
 const own = new Map([...supports.keys()].map(t => [t, ownWeight(t, s)]));
 /** Follow the weights down with `q` N/mm² of contents in every tray above Layer 1. */
 const follow = (q: number) => {
  const onRod = rods.map(() => 0), state = new Map<Tile, TrayState>(), above = new Map<Tile, { W: number; x: number; y: number }>();
  for (let lv = levelTiles.length - 1; lv > 0; lv--) for (const t of levelTiles[lv]) {
   const sup = supports.get(t)!, W = own.get(t)! + q * t.width * t.length, mid = { x: t.x + t.width / 2, y: t.y + t.length / 2 }, up = above.get(t);
   // Its own contents and whatever stands on it must each be over the rods: then so is any mix of the two.
   const steady = insideBy(sup, mid) >= MARGIN * Math.min(t.width, t.length) && (!up || insideBy(sup, { x: up.x / up.W, y: up.y / up.W }) >= -0.5);
   state.set(t, !sup.length ? 'falls' : steady ? 'ok' : 'tips');
   if (!sup.length) continue;
   const total = W + (up?.W ?? 0), r = reactions(sup, total, { x: (W * mid.x + (up?.x ?? 0)) / total, y: (W * mid.y + (up?.y ?? 0)) / total });
   sup.forEach((p, i) => {
    if (p.rod >= 0) onRod[p.rod] += r[i];
    if (p.below && lv > 1 && r[i] > 0) { const b = above.get(p.below) ?? { W: 0, x: 0, y: 0 }; b.W += r[i]; b.x += r[i] * p.x; b.y += r[i] * p.y; above.set(p.below, b); }
   });
  }
  return { onRod, state };
 };
 const { state } = follow(0);
 const trays = [...supports].map(([t, sup]): TrayCheck => ({ level: t.level ?? 0, id: t.id, rods: sup.filter(p => p.rod >= 0).length, state: state.get(t)! })), weak = trays.filter(t => t.state !== 'ok');
 if (!trays.length || weak.length) return { trays, weak };
 const safe = rods.map(r => rodCapacity(rodConfig, levels[r.levelAbove].lift)), fits = (q: number) => follow(q).onRod.every((n, i) => n <= safe[i]);
 const floor = Math.min(...[...supports.keys()].map(t => floorCapacity(t, s)));
 // Without a floor anywhere there is nothing to rest contents on; 0.01 N/mm² is far past anything printable.
 let lo = 0, hi = Math.min(floor, 0.01); const byRods = !fits(hi);
 if (byRods) { if (!fits(0)) hi = 0; for (let k = 0; k < 30 && hi > 0; k++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m; } } else lo = hi;
 return { trays, weak, holds: { kg: levelTiles.map((ts, lv) => lv ? lo * ts.reduce((a, t) => a + t.width * t.length, 0) / G : 0), by: byRods ? 'rods' : 'floor' } };
}
export const analyzeStack = (d: Stack): StructureReport & { rods: number; valid: boolean } => { const b = buildStack(d); return { ...analyzeStructure(b.levelTiles, b.levels, b.rods, d.settings, d.rodConfig), rods: b.rods.length, valid: !b.errors.length }; };

export type RodFix = { placement: RodPlacement; rods: number; /** Trays still weak afterwards. */ left: number };
/** The rod placement that leaves the fewest weak trays (then uses the fewest rods), if any beats the current one. */
export function rodFix(d: Stack, weakNow: number): RodFix | undefined {
 const tried = (['corners', 'perimeter', 'all'] as const).filter(p => p !== d.rodConfig.placement).map(placement => ({ placement, ...analyzeStack({ ...d, rodConfig: { ...d.rodConfig, placement } }) })).filter(r => r.valid && r.weak.length < weakNow);
 const best = tried.sort((a, b) => a.weak.length - b.weak.length || a.rods - b.rods)[0];
 return best && { placement: best.placement, rods: best.rods, left: best.weak.length };
}
/** Rods for the first stacked layer: the current placement if it holds every tray, else the one that leaves the fewest weak. */
export function startingRods(d: Stack): RodPlacement {
 const now = analyzeStack(d);
 return (now.weak.length ? rodFix(d, now.weak.length)?.placement : undefined) ?? d.rodConfig.placement;
}
