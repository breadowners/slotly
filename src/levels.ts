/**
 * Multi-level stacking (with corner/edge rods & sockets) and open-seam tiling ("bigger spaces"
 * spanning multiple printed tiles joined by integrated floor dovetails + vertical wall-end locks).
 */
import * as THREE from 'three';
import { dividerPositions, evenFractions, layoutIssue, levelFrame, minSpan, withDivisions, withoutDivider, type Axis, type Layout, type Settings, type Tile } from './geometry';
import { axisLimits, connectionErrors, defaultConnection, gridErrors, type Connection } from './connections';
import { bedLimits, defaultPrinter, type Printer } from './printers';
import { Soup } from './finish';

// ── Open seams (merged bigger spaces) ──
/** Key identifying a shared seam between two neighboring modules: 'x:row-col' (between col & col+1) or 'y:row-col' (between row & row+1). */
export type OpenSeam = string;
export const seamKey = (axis: Axis, row: number, col: number): OpenSeam => `${axis}:${row}-${col}`;
export function parseSeamKey(key: string): { axis: Axis; row: number; col: number } | null {
 const m = /^([xy]):(\d+)-(\d+)$/.exec(key);
 return m ? { axis: m[1] as Axis, row: Number(m[2]), col: Number(m[3]) } : null;
}

/** Parameters for the open-seam joint (floor dovetails + vertical wall-end locks) that tile pieces into bigger spaces. */
export type OpenSeamJoint = {
 /** Head width of each floor dovetail tooth, mm. */ floorWidth: number;
 /** Depth each floor dovetail protrudes across the seam, mm. */ floorDepth: number;
 /** Number of floor dovetail teeth per open shared edge. */ floorCount: number;
 /** Include vertical dovetail locks where the open seam crosses perpendicular outer walls. */ wallLock: boolean;
 /** Fit clearance between mating floor/wall-lock faces, mm. */ tolerance: number;
};
export const defaultOpenJoint: OpenSeamJoint = { floorWidth: 14, floorDepth: 6, floorCount: 2, wallLock: true, tolerance: 0.2 };
export const OPEN_JOINT_LIMITS = { floorWidth: { min: 6 }, floorDepth: { min: 3 }, floorCount: { min: 1 }, tolerance: { min: 0.1 } };

export function normalizeOpenJoint(value: unknown): OpenSeamJoint {
 const v = value as Partial<OpenSeamJoint> | undefined;
 if (!v || typeof v !== 'object') return { ...defaultOpenJoint };
 return {
  floorWidth: typeof v.floorWidth === 'number' && Number.isFinite(v.floorWidth) ? v.floorWidth : defaultOpenJoint.floorWidth,
  floorDepth: typeof v.floorDepth === 'number' && Number.isFinite(v.floorDepth) ? v.floorDepth : defaultOpenJoint.floorDepth,
  floorCount: typeof v.floorCount === 'number' && Number.isInteger(v.floorCount) ? v.floorCount : defaultOpenJoint.floorCount,
  wallLock: typeof v.wallLock === 'boolean' ? v.wallLock : defaultOpenJoint.wallLock,
  tolerance: typeof v.tolerance === 'number' && Number.isFinite(v.tolerance) ? v.tolerance : defaultOpenJoint.tolerance,
 };
}

export function normalizeOpenSeams(value: unknown): OpenSeam[] {
 if (!Array.isArray(value)) return [];
 const out = new Set<string>();
 for (const k of value) if (typeof k === 'string' && parseSeamKey(k)) out.add(k);
 return [...out].sort();
}

/** Derived dimensions of the flush stepped half-lap joint at the end of a perpendicular wall meeting an open seam. */
export function wallLockMetrics(s: Settings, oj: OpenSeamJoint) {
 const tol = oj.tolerance;
 const depth = Math.min(oj.floorDepth, Math.max(4, s.wall * 2.5));
 // Total wall thickness across the lap: flush on walls >= 2.8 mm, gently stepped on thinner walls so each leaf stays sturdy (leaf <= wall always).
 const bossThick = Math.max(s.wall, Math.min(2.8, 2 * s.wall + tol));
 const leaf = (bossThick - tol) / 2;
 const bossLen = depth + tol + s.wall;
 return { depth, leaf, bossThick, bossLen };
}

/** Distance from each end of an open seam kept free of floor dovetails (clears wall-end locks and 4-way open corners). */
export function floorDovetailMargin(s: Settings, oj: OpenSeamJoint): number {
 const wl = wallLockMetrics(s, oj);
 return Math.max(oj.wallLock ? wl.bossThick + 1 : s.wall + 1, oj.floorDepth + oj.tolerance + 1.5);
}

/**
 * Resolve floor dovetail count, head width, and center positions along an open seam of length `span`.
 * Uses `(i + 0.5) / count` spacing (so 2 teeth sit at 1/4 and 3/4, clear of a center divider) and automatically
 * steps down count / width on narrower seams — identically on both neighboring tiles since they share `span`.
 * Returns null only when not even a single minimum-width (6 mm) dovetail fits.
 */
export function resolveSeamTeeth(span: number, s: Settings, oj: OpenSeamJoint): { count: number; head: number; centers: number[] } | null {
 const margin = floorDovetailMargin(s, oj);
 const usable = span - 2 * margin;
 if (usable <= 0) return null;
 const tol = oj.tolerance;
 const tipHalfFor = (head: number) => {
  const neck = head * 0.7, slope = (head - neck) / (2 * oj.floorDepth);
  return neck / 2 + slope * (oj.floorDepth + tol) + tol * Math.sqrt(1 + slope * slope);
 };
 for (let count = Math.max(1, Math.floor(oj.floorCount)); count >= 1; count--) {
  if (usable / count >= tipHalfFor(oj.floorWidth) * 2 + 1.5) {
   const centers = Array.from({ length: count }, (_, i) => margin + (usable * (i + 0.5)) / count);
   return { count, head: oj.floorWidth, centers };
  }
 }
 const minHead = OPEN_JOINT_LIMITS.floorWidth.min;
 if (usable < tipHalfFor(minHead) * 2 + 1.5) return null;
 let lo = minHead, hi = oj.floorWidth;
 for (let k = 0; k < 16; k++) {
  const mid = (lo + hi) / 2;
  if (tipHalfFor(mid) * 2 + 1.5 <= usable) lo = mid; else hi = mid;
 }
 const head = Math.max(minHead, Math.floor(lo * 10) / 10);
 return { count: 1, head, centers: [span / 2] };
}

/** Connected space formed by merging adjacent tiles along open seams. */
export type MergedSpace = {
 id: string;
 tileIds: string[];
 tiles: Tile[];
 width: number;
 length: number;
 exceedsBed: boolean;
};

/** Finds all multi-tile merged spaces (connected components of size >= 2 linked by openEdges). */
export function connectedSpaces(tiles: Tile[], printer: Printer = defaultPrinter): MergedSpace[] {
 const byRC = new Map<string, Tile>();
 for (const t of tiles) byRC.set(`${t.row}-${t.column}`, t);
 const seen = new Set<string>(), spaces: MergedSpace[] = [];
 const lim = bedLimits(printer);
 for (const start of tiles) {
  if (seen.has(start.id)) continue;
  const group: Tile[] = [], stack = [start];
  seen.add(start.id);
  while (stack.length) {
   const t = stack.pop()!;
   group.push(t);
   const o = t.openEdges;
   if (!o) continue;
   const neighbors: [boolean | undefined, number, number][] = [
    [o.left, t.row, t.column - 1], [o.right, t.row, t.column + 1],
    [o.front, t.row - 1, t.column], [o.back, t.row + 1, t.column],
   ];
   for (const [isOpen, r, c] of neighbors) {
    if (!isOpen) continue;
    const n = byRC.get(`${r}-${c}`);
    if (n && !seen.has(n.id)) { seen.add(n.id); stack.push(n); }
   }
  }
  if (group.length > 1) {
   group.sort((a, b) => a.index - b.index);
   const x0 = Math.min(...group.map(t => t.x)), x1 = Math.max(...group.map(t => t.x + t.width));
   const y0 = Math.min(...group.map(t => t.y)), y1 = Math.max(...group.map(t => t.y + t.length));
   const w = x1 - x0, l = y1 - y0;
   const exceedsBed = Math.min(w, l) > lim.short + 1e-6 || Math.max(w, l) > lim.long + 1e-6;
   spaces.push({ id: `space-${spaces.length + 1}`, tileIds: group.map(t => t.id), tiles: group, width: w, length: l, exceedsBed });
  }
 }
 return spaces;
}

/** Distinct global divider coordinates along `axis` across a merged space (deduplicated within 0.5 mm). */
export function spaceDividerCoords(space: MergedSpace, axis: Axis): number[] {
 const all = space.tiles.flatMap(t => dividerPositions(t, axis).map(p => (axis === 'x' ? t.x : t.y) + p)).sort((a, b) => a - b);
 const unique: number[] = [];
 for (const c of all) if (!unique.length || c - unique[unique.length - 1] > 0.5) unique.push(c);
 return unique;
}

/** Number of distinct dividers along `axis` across a merged space (so aligned dividers across 2 tiles count as 1). */
export const spaceDividerCount = (space: MergedSpace, axis: Axis): number => spaceDividerCoords(space, axis).length;

/** Room a divider leaves to an open joint on its left or front side, mm. */
export const jointRoom = (s: Settings, oj: OpenSeamJoint) => s.bottomless
 ? (oj.wallLock ? wallLockMetrics(s, oj).depth + oj.tolerance + s.wall / 2 + 0.5 : minSpan(s))
 : oj.floorDepth + oj.tolerance + s.wall + 1.1;

/**
 * Dividers that end on a joint get a wall there to hold them (holdDividers in geometry.ts). A divider that only made room
 * for the joint is then right beside that wall and does the same job, so it goes.
 */
export function withoutTwins(space: MergedSpace, layouts: Record<string, Layout>, s: Settings, oj: OpenSeamJoint = defaultOpenJoint): Record<string, Layout> {
 const out = { ...layouts }, near = Math.max(minSpan(s), jointRoom(s, oj)) + 1, of = (t: Tile) => out[t.id] ?? t.layout;
 const loose = (t: Tile, key: 'columns' | 'rows') => of(t)[key] > 1 && (of(t).bottomless ?? ((t.level ?? 0) === 0 && !!s.bottomless));
 for (const t of space.tiles) for (const [side, axis, across, dr, dc] of [['right', 'x', 'rows', 0, 1], ['back', 'y', 'columns', 1, 0]] as const) {
  const n = t.openEdges?.[side] ? space.tiles.find(o => o.row === t.row + dr && o.column === t.column + dc) : undefined;
  if (!n || !loose(t, across) && !loose(n, across)) continue;
  const before = dividerPositions({ ...t, layout: of(t) }, axis), after = dividerPositions({ ...n, layout: of(n) }, axis), size = axis === 'x' ? t.width : t.length;
  if (before.length && size - before[before.length - 1] < near) out[t.id] = withoutDivider(of(t), axis, before.length - 1);
  if (after.length && after[0] < near) out[n.id] = withoutDivider(of(n), axis, 0);
 }
 return out;
}

/**
 * Place specific global divider coordinates along `axis` across a merged space (treating the entire
 * wall-bounded cell as one continuous unit). Automatically snaps any coordinate that falls in an
 * open-seam gap or floor-dovetail keepout to the nearest valid tile position, and skips targets outside
 * a shorter strip on L-shaped merged spaces.
 */
export function placeSpaceDividers(
 space: MergedSpace,
 axis: Axis,
 targets: number[],
 s: Settings,
 oj: OpenSeamJoint = defaultOpenJoint,
 existingLayouts?: Record<string, Layout>,
 printer: Printer = defaultPrinter,
 connection?: Connection,
): { layouts: Record<string, Layout>; placed: number[] } | null {
 const out: Record<string, Layout> = {};
 for (const t of space.tiles) out[t.id] = { ...(existingLayouts?.[t.id] ?? t.layout) };
 if (!targets.length) {
  for (const t of space.tiles) out[t.id] = withDivisions(out[t.id], axis, 1);
  return { layouts: out, placed: [] };
 }

 const isX = axis === 'x';
 const uStart = (t: Tile) => isX ? t.x : t.y;
 const uSize = (t: Tile) => isX ? t.width : t.length;
 const negOpen = (t: Tile) => isX ? !!t.openEdges?.left : !!t.openEdges?.front;
 const m = minSpan(s);
 const socketKeepout = jointRoom(s, oj);

 // Group tiles into strips parallel to `axis` (same row for X, same column for Y)
 const strips = new Map<number, Tile[]>();
 for (const t of space.tiles) {
  const k = isX ? t.row : t.column;
  const list = strips.get(k);
  if (list) list.push(t); else strips.set(k, [t]);
 }

 const placedPerTarget: number[] = [...targets];
 for (const strip of strips.values()) {
  strip.sort((a, b) => uStart(a) - uStart(b));
  const stripStart = uStart(strip[0]);
  const stripEnd = uStart(strip[strip.length - 1]) + uSize(strip[strip.length - 1]);
  const assigned = new Map<string, number[]>(strip.map(t => [t.id, []]));

  // Valid global interval [lo, hi] for a divider inside each tile in this strip
  const intervals = strip.map(t => {
   const loLocal = negOpen(t) ? Math.max(m, socketKeepout) : m;
   const hiLocal = uSize(t) - m;
   return { tile: t, lo: uStart(t) + loLocal, hi: uStart(t) + hiLocal };
  }).filter(iv => iv.hi >= iv.lo - 1e-6);

  const stripTargets = targets.map((g, idx) => ({ g, idx })).filter(({ g }) => g > stripStart + 1e-3 && g < stripEnd - 1e-3);
  if (stripTargets.length && !intervals.length) return null;

  for (const { g, idx } of stripTargets) {
   let best: { tile: Tile; pos: number; dist: number } | null = null;
   for (const iv of intervals) {
    const prev = assigned.get(iv.tile.id)!;
    const minPos = prev.length ? Math.max(iv.lo, prev[prev.length - 1] + m) : iv.lo;
    if (minPos > iv.hi + 1e-6) continue;
    const clamped = Math.min(iv.hi, Math.max(minPos, g));
    const dist = Math.abs(clamped - g);
    if (!best || dist < best.dist - 1e-6) best = { tile: iv.tile, pos: clamped, dist };
   }
   if (!best) return null;
   assigned.get(best.tile.id)!.push(best.pos);
   placedPerTarget[idx] = best.pos;
  }

  for (const t of strip) {
   const globals = assigned.get(t.id)!;
   const cur = out[t.id];
   if (!globals.length) {
    out[t.id] = withDivisions(cur, axis, 1);
   } else {
    const size = uSize(t), frs = globals.map(g => (g - uStart(t)) / size);
    const even = evenFractions(frs.length);
    const isEven = frs.every((f, i) => Math.abs(f - even[i]) < 1e-5);
    const next: Layout = { ...cur, [isX ? 'columns' : 'rows']: frs.length + 1 };
    if (isEven) delete next[isX ? 'xs' : 'ys'];
    else next[isX ? 'xs' : 'ys'] = frs;
    if (isX) delete next.split;
    out[t.id] = next;
   }
   const testTile: Tile = { ...t, layout: out[t.id] };
   if (layoutIssue(testTile, s) || openSeamErrors(s, oj, [testTile], printer).length) return null;
   if (connection && connection.type !== 'none') {
    const closedTile: Tile = testTile.openEdges ? {
     ...testTile,
     edges: {
      left: !!testTile.edges?.left && !testTile.openEdges.left,
      right: !!testTile.edges?.right && !testTile.openEdges.right,
      front: !!testTile.edges?.front && !testTile.openEdges.front,
      back: !!testTile.edges?.back && !testTile.openEdges.back,
     },
    } : testTile;
    if (connectionErrors(s, connection, [closedTile], printer).length) return null;
   }
  }
 }
 return { layouts: out, placed: placedPerTarget };
}

/**
 * Divide an entire merged space as one continuous unit along `axis` with `dividerCount` dividers
 * (0 = open, 1 = 2 compartments, 2 = 3 compartments, ...).
 */
export function divideMergedSpace(
 space: MergedSpace,
 axis: Axis,
 dividerCount: number,
 s: Settings,
 oj: OpenSeamJoint = defaultOpenJoint,
 existingLayouts?: Record<string, Layout>,
 printer: Printer = defaultPrinter,
 connection?: Connection,
): Record<string, Layout> | null {
 if (!Number.isInteger(dividerCount) || dividerCount < 0) return null;
 const isX = axis === 'x';
 const u0 = Math.min(...space.tiles.map(t => isX ? t.x : t.y));
 const u1 = Math.max(...space.tiles.map(t => (isX ? t.x : t.y) + (isX ? t.width : t.length)));
 const targets = Array.from({ length: dividerCount }, (_, i) => u0 + ((u1 - u0) * (i + 1)) / (dividerCount + 1));
 const res = placeSpaceDividers(space, axis, targets, s, oj, existingLayouts, printer, connection);
 return res ? res.layouts : null;
}

// ── Multi-level stacking & edge rods ──
export type RodPlacement = 'corners' | 'perimeter' | 'all';
export type RodConfig = {
 /** Rod outer diameter, mm. */ diameter: number;
 /** Radial fit clearance added to socket radius, mm. */ tolerance: number;
 /** Engagement depth of rod into each tray socket, mm. */ socketDepth: number;
 /** Where rods are placed around each upper level. */ placement: RodPlacement;
 /** Include printable flat-sided rods on the print plates (disable when using store-bought dowels). */ printRods: boolean;
};
export const defaultRodConfig: RodConfig = { diameter: 6, tolerance: 0.2, socketDepth: 8, placement: 'corners', printRods: true };
export const ROD_LIMITS = { diameter: { min: 3 }, tolerance: { min: 0.1 }, socketDepth: { min: 3 } };

export function normalizeRodConfig(value: unknown): RodConfig {
 const v = value as Partial<RodConfig> | undefined;
 if (!v || typeof v !== 'object') return { ...defaultRodConfig };
 const placement: RodPlacement = v.placement === 'corners' || v.placement === 'perimeter' || v.placement === 'all' ? v.placement : defaultRodConfig.placement;
 return {
  diameter: typeof v.diameter === 'number' && Number.isFinite(v.diameter) ? v.diameter : defaultRodConfig.diameter,
  tolerance: typeof v.tolerance === 'number' && Number.isFinite(v.tolerance) ? v.tolerance : defaultRodConfig.tolerance,
  socketDepth: typeof v.socketDepth === 'number' && Number.isFinite(v.socketDepth) ? v.socketDepth : defaultRodConfig.socketDepth,
  placement,
  printRods: typeof v.printRods === 'boolean' ? v.printRods : defaultRodConfig.printRods,
 };
}

/**
 * Own size and column/row grid of one stacked layer. Every field is optional: no footprint = the whole drawer,
 * no zones = the automatic grid for that footprint. Sizes are what the user asked for; levelFrame() fits them to
 * the drawer, so shrinking and re-growing the drawer never loses them.
 */
export type LevelGrid = {
 /** Footprint, outer tray edge to outer tray edge, mm. */ width?: number; length?: number;
 /** Offset from the left / front end of the drawer's usable area, mm. */ x?: number; y?: number;
 /** Space sizes along each axis, mm (scaled together to fill the footprint). */ zoneWidths?: number[]; zoneLengths?: number[];
 /** Custom joint positions inside auto-tiled spaces (as settings.jointSplits). */ jointSplits?: Record<string, number[]>;
};

/** One upper level stacked above the base level (index 1, 2, ...). Level 0 comes from settings.height, layouts and openSeams. */
export type UpperLevel = {
 id: string;
 /** Tray height of this level, mm. */ height: number;
 /** Vertical clear space between the top of the level below and the bottom of this level, mm. */ lift: number;
 /** Per-module compartment layouts ('row-col' -> Layout). */ layouts: Record<string, Layout>;
 /** Open seams merging modules into bigger spaces on this level. */ openSeams: OpenSeam[];
 /** Optional list of module ids ('row-col') omitted on this level for partial upper shelves. */ excluded?: string[];
 /** This layer's own size and grid. Absent = the same grid as Layer 1. */ grid?: LevelGrid;
 /** Named-by-order groups of modules that select and delete together. */ groups?: string[][];
};

/** Uniform view of any level (level 0 or upper level k >= 1). */
export type LevelData = {
 index: number;
 id: string;
 height: number;
 lift: number;
 baseZ: number;
 layouts: Record<string, Layout>;
 openSeams: OpenSeam[];
 excluded: Set<string>;
 grid?: LevelGrid;
 groups?: string[][];
};

export type SocketCorner = 'lf' | 'rf' | 'lb' | 'rb';
/** A vertical rod socket integrated into a module corner boss. */
export type RodSocket = {
 /** Socket center in module-local coordinates, mm. */ x: number; y: number;
 /** Set when the boss sits in a module corner. Absent = anywhere else in the module (the layer above has its own grid). */ corner?: SocketCorner;
 /** Outer radius of the corner boss surrounding the socket, mm. */ bossR: number;
 /** Radius of the socket hole (diameter/2 + tolerance), mm. */ holeR: number;
 /** Depth of blind socket from top (z = H down), 0 if none. */ topDepth: number;
 /** Depth of blind socket from bottom (z = 0 up), 0 if none. */ bottomDepth: number;
 /** True when level is too thin for separate top & bottom blind sockets and merges into a through-hole. */ through?: boolean;
};

/** One physical support rod spanning between levelBelow and levelAbove. */
export type RodPart = {
 id: string;
 label: string;
 index: number;
 levelBelow: number;
 levelAbove: number;
 /** Drawer-space center coordinates, mm. */ x: number; y: number;
 /** Drawer-space bottom Z of the rod (inside lower socket), mm. */ z0: number;
 length: number;
 diameter: number;
};

/** Outer radius of a corner rod boss (guarantees >= max(wall, 1.6) mm solid wall around the socket). */
export function rodBossRadius(s: Settings, rod: RodConfig): number {
 return rod.diameter / 2 + rod.tolerance + Math.max(s.wall, 1.6);
}

/** Effective socket depth that fits inside a tray of height H (clamped to leave room for the base / conical roof). */
export function effectiveSocketDepth(height: number, rod: RodConfig, isBottom: boolean): number {
 const holeR = rod.diameter / 2 + rod.tolerance;
 const maxRoom = isBottom ? Math.max(0, height - holeR - 0.8) : Math.max(0, height - 1.2);
 return Math.min(rod.socketDepth, maxRoom);
}

/** Combine level 0 (from settings/layouts/openSeams/excluded) with any upperLevels and compute Z elevations. */
export function resolveLevels(settings: Settings, layouts: Record<string, Layout>, openSeams: OpenSeam[], upperLevels: UpperLevel[], excluded: string[] = [], groups: string[][] = []): LevelData[] {
 const all: LevelData[] = [{
  index: 0, id: 'L0', height: settings.height, lift: 0, baseZ: 0,
  layouts, openSeams, excluded: new Set(excluded), ...(groups.length ? { groups } : {}),
 }];
 let z = settings.height;
 upperLevels.forEach((u, i) => {
  const baseZ = z + (Number.isFinite(u.lift) ? u.lift : 0);
  all.push({
   index: i + 1, id: u.id || `L${i + 1}`, height: u.height, lift: u.lift, baseZ,
   layouts: u.layouts || {}, openSeams: u.openSeams || [], excluded: new Set(u.excluded || []),
   ...(u.grid ? { grid: u.grid } : {}), ...(u.groups?.length ? { groups: u.groups } : {}),
  });
  z = baseZ + (Number.isFinite(u.height) ? u.height : 0);
 });
 return all;
}

export function totalStackHeight(levels: LevelData[]): number {
 if (!levels.length) return 0;
 const top = levels[levels.length - 1];
 return top.baseZ + top.height;
}

/** Prints rods lying flat on a 45° chord; returns the printed Z height. */
export const rodPrintHeight = (diameter: number) => (diameter / 2) * (1 + Math.SQRT1_2);

type Box4 = [number, number, number, number];
/** Share of a module's footprint that rests over modules of the layer below (0..1). */
export function supportShare(t: Pick<Tile, 'x' | 'y' | 'width' | 'length'>, below: Tile[]): number {
 let area = 0;
 for (const b of below) area += Math.max(0, Math.min(t.x + t.width, b.x + b.width) - Math.max(t.x, b.x)) * Math.max(0, Math.min(t.y + t.length, b.y + b.length) - Math.max(t.y, b.y));
 return area / Math.max(1e-9, t.width * t.length);
}
/** A module may overhang the layer below by up to half its footprint. */
export const MIN_SUPPORT = 0.5;
export const isSupported = (t: Pick<Tile, 'x' | 'y' | 'width' | 'length'>, below: Tile[]) => supportShare(t, below) >= MIN_SUPPORT;

/** Where a full rod boss fits inside a module (drawer mm): `room` bounds its center, `keepouts` are joint receiver cavities it must clear. */
function bossRoom(t: Tile, s: Settings, bossR: number, c: Connection, oj: OpenSeamJoint): { room: Box4; keepouts: Box4[] } {
 const o = t.openEdges, socket = oj.floorDepth + oj.tolerance + 1, keepouts: Box4[] = [];
 const room: Box4 = [
  t.x + bossR + (o?.left ? socket : 0), t.y + bossR + (o?.front ? socket : 0),
  t.x + t.width - bossR - (o?.right ? 1 : 0), t.y + t.length - bossR - (o?.back ? 1 : 0),
 ];
 if (c.type !== 'none') {
  const slope = c.type === 'dovetail' ? (c.width * 0.15) / c.depth : 0;
  const half = c.width / 2 + slope * c.tolerance + c.tolerance * Math.sqrt(1 + slope * slope) + s.wall + 0.5, reach = c.depth + c.tolerance;
  for (const side of ['left', 'front'] as const) {
   if (!t.edges?.[side] || o?.[side]) continue;
   const span = side === 'left' ? t.length : t.width;
   for (let i = 1; i <= c.count; i++) {
    const at = (span * i) / (c.count + 1);
    keepouts.push(side === 'left' ? [t.x, t.y + at - half, t.x + reach, t.y + at + half] : [t.x + at - half, t.y, t.x + at + half, t.y + reach]);
   }
  }
 }
 return { room, keepouts };
}

/**
 * Computes where rods stand between each pair of levels, attaches RodSockets to both levels' tiles, and returns
 * the RodParts. Rods start from the upper level's corners. On layers that share one grid the module below has the same
 * corner; when a layer has its own size, the rod slides to the nearest spot where a full boss fits in one module
 * of each layer, clear of seams, joint receivers and other sockets.
 */
export function attachRods(levelTiles: Tile[][], levels: LevelData[], s: Settings, rod: RodConfig, connection: Connection = defaultConnection, openJoint: OpenSeamJoint = defaultOpenJoint): RodPart[] {
 if (levelTiles.length < 2) return [];
 const bossR = rodBossRadius(s, rod), holeR = rod.diameter / 2 + rod.tolerance;
 const rods: RodPart[] = [];
 // Accumulate socket requirements per tile across adjacent level pairs (one entry per position).
 type Sock = { x: number; y: number; top: number; bottom: number; corner?: SocketCorner };
 const sockMap = new Map<Tile, Sock[]>();
 const local = (tile: Tile, corner: SocketCorner): [number, number] => [corner[0] === 'l' ? bossR : tile.width - bossR, corner[1] === 'f' ? bossR : tile.length - bossR];
 const addSock = (tile: Tile, x: number, y: number, end: 'top' | 'bottom', depth: number) => {
  let list = sockMap.get(tile);
  if (!list) { list = []; sockMap.set(tile, list); }
  let cur = list.find(k => Math.hypot(k.x - x, k.y - y) < 1e-4);
  if (!cur) {
   const corner = (['lf', 'rf', 'lb', 'rb'] as const).find(k => { const [cx, cy] = local(tile, k); return Math.hypot(cx - x, cy - y) < 1e-4; });
   if (corner) [x, y] = local(tile, corner);
   cur = { x, y, top: 0, bottom: 0, ...(corner ? { corner } : {}) };
   list.push(cur);
  }
  cur[end] = Math.max(cur[end], depth);
 };
 const rooms = new Map<Tile, ReturnType<typeof bossRoom>>();
 const roomOf = (t: Tile) => { let r = rooms.get(t); if (!r) { r = bossRoom(t, s, bossR, connection, openJoint); rooms.set(t, r); } return r; };
 /** Solid material kept between two separate socket holes. */
 const apart = 2 * holeR + Math.max(s.wall, 1.6);
 /** Boss center to joint receiver: never exactly tangent, which would leave a zero-width sliver. */
 const off = bossR + 0.2;

 /** Nearest spot to (px, py) where a boss fits in both the upper tile and one lower tile. */
 const findSpot = (ut: Tile, lower: Tile[], px: number, py: number): { lt: Tile; x: number; y: number } | undefined => {
  let best: { lt: Tile; x: number; y: number; d: number } | undefined;
  const U = roomOf(ut);
  const near = lower.flatMap(lt => {
   const L = roomOf(lt), r: Box4 = [Math.max(U.room[0], L.room[0]), Math.max(U.room[1], L.room[1]), Math.min(U.room[2], L.room[2]), Math.min(U.room[3], L.room[3])];
   if (r[0] > r[2] + 1e-6 || r[1] > r[3] + 1e-6) return [];
   const x = Math.min(r[2], Math.max(r[0], px)), y = Math.min(r[3], Math.max(r[1], py));
   return [{ lt, r, x, y, d: Math.hypot(x - px, y - py) }];
  }).sort((a, b) => a.d - b.d);
  for (const { lt, r, x, y, d } of near) {
   if (best && d >= best.d - 1e-9) break;
   const boxes = [...U.keepouts, ...roomOf(lt).keepouts];
   const holes = [[lt, 1], [ut, 0]].flatMap(([t]) => (sockMap.get(t as Tile) || []).map(k => ({ x: (t as Tile).x + k.x, y: (t as Tile).y + k.y, top: k.top, lower: t === lt })));
   const clear = (qx: number, qy: number) => qx >= r[0] - 1e-6 && qx <= r[2] + 1e-6 && qy >= r[1] - 1e-6 && qy <= r[3] + 1e-6
    && boxes.every(b => Math.hypot(Math.max(b[0] - qx, 0, qx - b[2]), Math.max(b[1] - qy, 0, qy - b[3])) >= off - 1e-6)
    // Directly over the rod from the layer below is fine (they share one boss); otherwise keep solid material between holes.
    && holes.every(h => { const g = Math.hypot(h.x - qx, h.y - qy); return g >= apart - 1e-6 || h.lower && !h.top && g < 1e-4; });
   const xs = [x, ...boxes.flatMap(b => [b[0] - off, b[2] + off]), ...holes.flatMap(h => [h.x, h.x - apart, h.x + apart])];
   const ys = [y, ...boxes.flatMap(b => [b[1] - off, b[3] + off]), ...holes.flatMap(h => [h.y, h.y - apart, h.y + apart])];
   for (const qx of xs) for (const qy of ys) {
    const q = Math.hypot(qx - px, qy - py);
    if ((!best || q < best.d - 1e-9) && clear(qx, qy)) best = { lt, x: qx, y: qy, d: q };
   }
  }
  return best;
 };

 for (let lv = 0; lv < levelTiles.length - 1; lv++) {
  const lower = levelTiles[lv], upper = levelTiles[lv + 1];
  if (!upper.length) continue;
  const lowerByRC = new Map(lower.map(t => [`${t.row}-${t.column}`, t]));
  const upperByRC = new Map(upper.map(t => [`${t.row}-${t.column}`, t]));
  // Two layers on the base grid line up module by module.
  const aligned = !levels[lv].grid && !levels[lv + 1].grid;
  const hasU = (r: number, c: number) => upperByRC.has(`${r}-${c}`);
  const dTop = effectiveSocketDepth(levels[lv].height, rod, false);
  const dBot = effectiveSocketDepth(levels[lv + 1].height, rod, true);
  const rodLen = dTop + levels[lv + 1].lift + dBot;
  const z0 = levels[lv].baseZ + levels[lv].height - dTop;

  const cornerClear = (tile: Tile, corner: SocketCorner) => {
   const o = tile.openEdges;
   if (!o) return true;
   const sideX = corner[0] === 'l' ? 'left' : 'right';
   const sideY = corner[1] === 'f' ? 'front' : 'back';
   return !o[sideX] && !o[sideY];
  };

  const cornersFor = (ut: Tile, ok: (k: SocketCorner) => boolean): SocketCorner[] => {
   const r = ut.row, c = ut.column;
   const hasL = hasU(r, c - 1), hasR = hasU(r, c + 1), hasF = hasU(r - 1, c), hasB = hasU(r + 1, c);
   if (rod.placement === 'all') return (['lf', 'rf', 'lb', 'rb'] as SocketCorner[]).filter(ok);
   const out: SocketCorner[] = [];
   // Convex outer corners of the upper level's active footprint
   if (!hasL && !hasF) out.push('lf');
   if (!hasR && !hasF) out.push('rf');
   if (!hasL && !hasB) out.push('lb');
   if (!hasR && !hasB) out.push('rb');
   if (rod.placement === 'perimeter') {
    // Also place rods at closed perimeter module junctions along the outer edges
    if (!hasF && hasR && !out.includes('rf')) out.push('rf');
    if (!hasB && hasR && !out.includes('rb')) out.push('rb');
    if (!hasL && hasB && !out.includes('lb')) out.push('lb');
    if (!hasR && hasB && !out.includes('rb')) out.push('rb');
   }
   return out.filter(ok);
  };

  for (const ut of upper) {
   const same = aligned ? lowerByRC.get(`${ut.row}-${ut.column}`) : undefined;
   if (aligned && !same) continue;
   for (const corner of cornersFor(ut, k => cornerClear(ut, k) && (!same || cornerClear(same, k)))) {
    const [lx, ly] = local(ut, corner);
    const spot = same ? { lt: same, x: ut.x + lx, y: ut.y + ly } : findSpot(ut, lower, ut.x + lx, ut.y + ly);
    if (!spot) continue;
    addSock(spot.lt, spot.x - spot.lt.x, spot.y - spot.lt.y, 'top', dTop);
    addSock(ut, spot.x - ut.x, spot.y - ut.y, 'bottom', dBot);
    const idx = rods.length;
    rods.push({
     id: `rod-${idx + 1}`,
     label: `Rod ${String(idx + 1).padStart(2, '0')} (L${lv + 1}–L${lv + 2})`,
     index: idx,
     levelBelow: lv,
     levelAbove: lv + 1,
     x: spot.x,
     y: spot.y,
     z0,
     length: rodLen,
     diameter: rod.diameter,
    });
   }
  }
 }

 // Attach finalized RodSocket arrays to each tile
 for (const [tile, socks] of sockMap) {
  const h = tile.height ?? s.height;
  tile.sockets = socks.map(({ x, y, corner, top, bottom }): RodSocket => {
   // If both top and bottom sockets exist and their cavities would collide (bottom + 45° cone + top + 0.8 > H), merge into a through-hole.
   const through = top > 0 && bottom > 0 && bottom + holeR + top + 0.8 > h;
   return { x, y, ...(corner ? { corner } : {}), bossR, holeR, topDepth: top, bottomDepth: bottom, through };
  });
 }

 return rods;
}

// ── Rod 3D Geometry (100% watertight, manifold) ──
/**
 * Builds one watertight rod mesh:
 * - 'upright': vertical cylinder (z = 0..length, centered at x=0, y=0) with 45° end chamfers, for 3D preview.
 * - 'flat': lying along +X (x = 0..length, y = 0..D, z = 0..R*(1+√2/2)) with a 45° flat bottom chord for zero-overhang bed printing.
 */
export function rodGeometry(rod: Pick<RodPart, 'length' | 'diameter'>, orientation: 'flat' | 'upright' = 'flat'): THREE.BufferGeometry {
 const R = rod.diameter / 2, L = rod.length, segs = 24;
 const pos = new Soup();
 if (orientation === 'upright') {
  const ch = Math.min(0.6, R * 0.25, L * 0.15);
  const ring = (r: number) => Array.from({ length: segs }, (_, i) => {
   const a = (2 * Math.PI * i) / segs;
   return [r * Math.cos(a), r * Math.sin(a)] as [number, number];
  });
  const rEnd = ring(R - ch), rFull = ring(R);
  const levels: { z: number; pts: [number, number][] }[] = [
   { z: 0, pts: rEnd }, { z: ch, pts: rFull }, { z: L - ch, pts: rFull }, { z: L, pts: rEnd },
  ];
  for (let l = 0; l < levels.length - 1; l++) {
   const A = levels[l].pts, B = levels[l + 1].pts, z0 = levels[l].z, z1 = levels[l + 1].z;
   for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    pos.tri(A[i][0], A[i][1], z0, A[j][0], A[j][1], z0, B[j][0], B[j][1], z1);
    pos.tri(A[i][0], A[i][1], z0, B[j][0], B[j][1], z1, B[i][0], B[i][1], z1);
   }
  }
  // Bottom cap (z = 0, normal -Z) and top cap (z = L, normal +Z) from center (0, 0)
  for (let i = 0; i < segs; i++) {
   const j = (i + 1) % segs;
   pos.tri(0, 0, 0, rEnd[j][0], rEnd[j][1], 0, rEnd[i][0], rEnd[i][1], 0);
   pos.tri(0, 0, L, rEnd[i][0], rEnd[i][1], L, rEnd[j][0], rEnd[j][1], L);
  }
 } else {
  // Flat printable rod along X: circular cross-section centered at (cy = R, cz = R * cos(45°)) clipped at z = 0.
  // The bottom flat chord meets the arc at ±45°, so no overhang exceeds 45° anywhere.
  const cy = R, cz = R * Math.SQRT1_2;
  const ch = Math.min(0.5, R * 0.18, L * 0.15);
  const profile = (rad: number): [number, number][] => {
   const sinFloor = Math.max(-0.98, -cz / rad);
   const a0 = Math.asin(sinFloor); // right bed contact (negative angle, e.g. -45°)
   const a1 = Math.PI - a0;        // left bed contact (e.g. 225°)
   const pts: [number, number][] = [];
   for (let i = 0; i <= segs; i++) {
    const a = a0 + ((a1 - a0) * i) / segs;
    const z = i === 0 || i === segs ? 0 : cz + rad * Math.sin(a);
    pts.push([cy + rad * Math.cos(a), z]);
   }
   return pts; // CCW in (y, z) plane: from right-bottom around top to left-bottom, closing along z=0
  };
  const pEnd = profile(R - ch), pFull = profile(R), m = pFull.length;
  const slices: { x: number; pts: [number, number][] }[] = [
   { x: 0, pts: pEnd }, { x: ch, pts: pFull }, { x: L - ch, pts: pFull }, { x: L, pts: pEnd },
  ];
  // Check outward normal along +X: if (y, z) is CCW, walking p[i] -> p[j] has solid on LEFT;
  // moving +X with cross product (x1-x0, 0, 0) × (0, dy, dz) = (0, -dx*dz, dx*dy) points INWARD,
  // so (0, dy, dz) × (dx, 0, 0) = (0, dx*dz, -dx*dy) points OUTWARD!
  for (let l = 0; l < slices.length - 1; l++) {
   const A = slices[l].pts, B = slices[l + 1].pts, x0 = slices[l].x, x1 = slices[l + 1].x;
   for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    pos.tri(x0, A[i][0], A[i][1], x0, A[j][0], A[j][1], x1, B[j][0], B[j][1]);
    pos.tri(x0, A[i][0], A[i][1], x1, B[j][0], B[j][1], x1, B[i][0], B[i][1]);
   }
  }
  // End caps: x = 0 (normal -X → CW in yz), x = L (normal +X → CCW in yz)
  const capY = cy, capZ = cz;
  for (let i = 0; i < m; i++) {
   const j = (i + 1) % m;
   pos.tri(0, capY, capZ, 0, pEnd[j][0], pEnd[j][1], 0, pEnd[i][0], pEnd[i][1]);
   pos.tri(L, capY, capZ, L, pEnd[i][0], pEnd[i][1], L, pEnd[j][0], pEnd[j][1]);
  }
 }
 const g = new THREE.BufferGeometry();
 g.setAttribute('position', new THREE.BufferAttribute(pos.done(), 3));
 return g;
}

// ── Validation for open seams, levels, and rods ──
const mmTxt = (n: number) => Number(n.toFixed(1)).toString();

export function openSeamErrors(s: Settings, oj: OpenSeamJoint, tiles: Tile[], printer: Printer = defaultPrinter): string[] {
 const hasOpen = tiles.some(t => t.openEdges && (t.openEdges.left || t.openEdges.right || t.openEdges.front || t.openEdges.back));
 if (!hasOpen) return [];
 if (![oj.floorWidth, oj.floorDepth, oj.floorCount, oj.tolerance].every(Number.isFinite)) return ['Enter valid open-seam joint dimensions.'];
 const L = OPEN_JOINT_LIMITS;
 if (oj.floorWidth < L.floorWidth.min || oj.floorDepth < L.floorDepth.min || !Number.isInteger(oj.floorCount) || oj.floorCount < L.floorCount.min || oj.tolerance < L.tolerance.min) {
  return [`Open-seam floor dovetails need width ≥ ${L.floorWidth.min} mm, depth ≥ ${L.floorDepth.min} mm, clearance ≥ ${L.tolerance.min} mm, and at least 1 tooth per seam.`];
 }
 if ((s.flare ?? 0) > 0) return ['Wall flare must be 0° when tiles are merged into bigger spaces (vertical outer walls are needed for wall-end locks).'];
 const wl = wallLockMetrics(s, oj);
 for (const t of tiles) {
  const o = t.openEdges;
  if (!o) continue;
  const tileBottomless = t.layout.bottomless ?? !!s.bottomless;
  const tileOpenDepth = tileBottomless ? (oj.wallLock ? wl.depth : 0) : oj.floorDepth;
  const tileLim = axisLimits(s, printer, undefined, tileOpenDepth);
  const openExt = tileBottomless ? (oj.wallLock ? s.gap + wl.depth : Math.max(0, s.gap - oj.tolerance)) : s.gap + oj.floorDepth;
  const extX = o.right ? openExt : 0, extY = o.back ? openExt : 0;
  if (t.width + extX > tileLim.x + 1e-7 || t.length + extY > tileLim.y + 1e-7) {
   return [`A merged tile including its ${tileBottomless ? 'wall lock' : 'floor dovetail'} exceeds your ${printer.name}'s print limit. Reduce its custom size or seam joint depth.`];
  }
  for (const side of ['left', 'right', 'front', 'back'] as const) {
   if (!o[side]) continue;
   const vertical = side === 'left' || side === 'right';
   const span = vertical ? t.length : t.width;
   const depthSpan = vertical ? t.width : t.length;
   if (!tileBottomless) {
    if (!resolveSeamTeeth(span, s, oj)) {
     return ['This merged seam is too short for a floor dovetail. Reduce floor dovetail depth or turn off wall-end locks, or widen the module.'];
    }
    if (depthSpan < oj.floorDepth + oj.tolerance + s.wall + 4) {
     return ['A merged tile is too narrow for its floor dovetail depth. Reduce floor dovetail depth.'];
    }
   } else if (oj.wallLock && depthSpan < wl.bossLen + 4) {
    return ['A merged tile is too narrow for its wall-end lap lock. Reduce seam joint depth or widen the module.'];
   }
   if (oj.wallLock && span < wl.bossThick * 2 + 4) {
    return ['A merged tile is too narrow for wall-end locks on both ends.'];
   }
   // Check compartment dividers don't collide with seam sockets on negative open edges
   if (side === 'left' || side === 'front') {
    const firstDiv = dividerPositions(t, vertical ? 'x' : 'y')[0] ?? depthSpan;
    if (!tileBottomless && firstDiv < oj.floorDepth + oj.tolerance + s.wall + 1) {
     return ['A compartment divider sits inside an open-seam floor dovetail socket. Move the divider or reduce floor dovetail depth.'];
    }
    if (tileBottomless && oj.wallLock && firstDiv < wl.depth + oj.tolerance + s.wall / 2 + 0.2) {
     return ['A compartment divider sits inside a wall-end lap lock. Move the divider or reduce seam joint depth.'];
    }
   }
  }
 }
 return [];
}

export function multiLevelErrors(
 s: Settings,
 levels: LevelData[],
 levelTiles: Tile[][],
 rods: RodPart[],
 rod: RodConfig,
 connection: Connection,
 openJoint: OpenSeamJoint,
 printer: Printer = defaultPrinter,
): string[] {
 const errors: string[] = [];
 // Validate every level's height, lift, layout, joints, and open seams
 for (let i = 0; i < levels.length; i++) {
  const lv = levels[i], tiles = levelTiles[i] || [];
  const ls: Settings = { ...levelFrame(s, lv.grid).settings, height: lv.height, ...(i > 0 ? { bottomless: false } : {}) };
  if (i === 0 && !tiles.length) errors.push('Keep at least one module in the organizer.');
  if (i > 0) {
   if (!Number.isFinite(lv.height) || lv.height < 5) errors.push(`Level ${i + 1} height must be at least 5 mm.`);
   else if (lv.height > printer.height) errors.push(`Level ${i + 1} height exceeds your ${printer.name}'s ${printer.height} mm build height.`);
   if (lv.height <= s.base) errors.push(`Level ${i + 1} height must be taller than the ${mmTxt(s.base)} mm base.`);
   if (!Number.isFinite(lv.lift) || lv.lift < 0) errors.push(`Level ${i + 1} vertical spacing cannot be negative.`);
   if (!tiles.length) errors.push(`Level ${i + 1} must include at least one module.`);
   // Every active module on level i must sit over an active module on level i - 1
   const below = levelTiles[i - 1] || [], prevIds = new Set(below.map(t => `${t.row}-${t.column}`));
   const aligned = !lv.grid && !levels[i - 1].grid;
   if (aligned ? tiles.some(t => !prevIds.has(`${t.row}-${t.column}`)) : tiles.some(t => !isSupported(t, below))) {
    errors.push(`Every module on Level ${i + 1} must sit above an active module on Level ${i} so the rods have support.`);
   }
   if (lv.grid) {
    const small = [...(ls.zoneWidths || []), ...(ls.zoneLengths || [])].some(v => v < 20 - 1e-6);
    if (small) errors.push(`Level ${i + 1} has a space smaller than 20 mm. Use fewer columns or rows, or make the layer larger.`);
    errors.push(...gridErrors(ls, undefined, printer).map(e => `Level ${i + 1}: ${e}`));
   }
  }
  const issue = tiles.map(t => layoutIssue(t, ls)).find(Boolean);
  if (issue) errors.push(i > 0 ? `Level ${i + 1}: ${issue}` : issue);
  // Closed-seam connection errors only check non-open edges (handled by connectionErrors on tiles with openEdges stripped from edges)
  const closedTiles = tiles.map(t => t.openEdges ? {
   ...t,
   edges: {
    left: !!t.edges?.left && !t.openEdges.left,
    right: !!t.edges?.right && !t.openEdges.right,
    front: !!t.edges?.front && !t.openEdges.front,
    back: !!t.edges?.back && !t.openEdges.back,
   },
  } : t);
  errors.push(...connectionErrors(ls, connection, closedTiles, printer).map(e => i > 0 ? `Level ${i + 1}: ${e}` : e));
  errors.push(...openSeamErrors(ls, openJoint, tiles, printer).map(e => i > 0 ? `Level ${i + 1}: ${e}` : e));
  if ((s.flare ?? 0) > 0 && tiles.some(t => t.layout.openWalls?.some(side => !t.edges?.[side]))) {
   errors.push('Wall flare must be 0° when outer walls are removed.');
  }
 }

 if (levels.length > 1) {
  if ((s.flare ?? 0) > 0) errors.push('Wall flare must be 0° when using multiple levels (vertical edges are needed for support rods).');
  const totalH = totalStackHeight(levels);
  if (s.place !== 'shelf' && totalH > s.drawerHeight - 1 + 1e-7) {
   errors.push(`Total stacked height (${mmTxt(totalH)} mm across ${levels.length} levels) exceeds the drawer's ${mmTxt(s.drawerHeight - 1)} mm clearance. Raise drawer height or lower a level.`);
  }
  if (![rod.diameter, rod.tolerance, rod.socketDepth].every(Number.isFinite)) {
   errors.push('Enter valid rod dimensions.');
  } else {
   if (rod.diameter < ROD_LIMITS.diameter.min) errors.push(`Rod diameter must be at least ${ROD_LIMITS.diameter.min} mm.`);
   if (rod.tolerance < ROD_LIMITS.tolerance.min) errors.push(`Rod fit clearance must be at least ${ROD_LIMITS.tolerance.min} mm.`);
   if (rod.socketDepth < ROD_LIMITS.socketDepth.min) errors.push(`Rod socket depth must be at least ${ROD_LIMITS.socketDepth.min} mm.`);
  }
  const bossR = rodBossRadius(s, rod), holeR = rod.diameter / 2 + rod.tolerance;
  for (let i = 0; i < levels.length; i++) {
   const lv = levels[i], tiles = levelTiles[i] || [];
   if (i > 0 && tiles.length) {
    const levelRods = rods.filter(r => r.levelAbove === i);
    if (levelRods.length < 2) {
     errors.push(lv.grid || levels[i - 1].grid
      ? `Level ${i + 1} needs at least 2 rods, but there is no clear spot for them in the layer below. Move or resize the layer.`
      : `Level ${i + 1} needs at least 2 solid corner supports (its corners cannot sit on open merged seams).`);
    }
   }
   for (const t of tiles) {
    if (!t.sockets?.length) continue;
    if (2 * bossR + 2 > Math.min(t.width, t.length)) {
     errors.push(`Level ${i + 1}: rod boss (Ø${mmTxt(2 * bossR)} mm) is too large for a ${mmTxt(Math.min(t.width, t.length))} mm module. Reduce rod diameter.`);
     break;
    }
    if (connection.type !== 'none') {
     const slope = connection.type === 'dovetail' ? (connection.width * 0.15) / connection.depth : 0;
     const tipHalf = connection.width / 2 + slope * connection.tolerance + connection.tolerance * Math.sqrt(1 + slope * slope);
     for (const sk of t.sockets) {
      const checkEdge = (side: 'left' | 'front', span: number) => {
       if (!t.edges?.[side] || t.openEdges?.[side]) return false;
       const firstCenter = span / (connection.count + 1);
       // Sockets away from a corner were already placed clear of every receiver (attachRods).
       return !!sk.corner && firstCenter - tipHalf - s.wall < 2 * bossR + 0.5 && (side === 'left' ? sk.corner[0] === 'l' : sk.corner[1] === 'f');
      };
      if (checkEdge('left', t.length) || checkEdge('front', t.width)) {
       errors.push(`Level ${i + 1}: a corner rod boss overlaps a joint receiver socket. Reduce rod diameter or joint width/count.`);
       break;
      }
     }
    }
    for (const sk of t.sockets) {
     if (sk.topDepth > 0 && sk.topDepth < ROD_LIMITS.socketDepth.min) {
      errors.push(`Level ${i + 1} is too short for a ${ROD_LIMITS.socketDepth.min} mm top rod socket. Increase Level ${i + 1} height.`);
      break;
     }
     if (sk.bottomDepth > 0 && sk.bottomDepth < ROD_LIMITS.socketDepth.min) {
      errors.push(`Level ${i + 1} is too short for a ${ROD_LIMITS.socketDepth.min} mm bottom rod socket (plus 45° conical roof). Increase Level ${i + 1} height to at least ${mmTxt(ROD_LIMITS.socketDepth.min + holeR + 1)} mm.`);
      break;
     }
    }
   }
  }
  if (rod.printRods) {
   const lim = bedLimits(printer);
   for (const r of rods) {
    if (r.length > lim.long + 1e-7) {
     errors.push(`Support rod length (${mmTxt(r.length)} mm) exceeds your ${printer.name}'s ${mmTxt(lim.long)} mm printable length. Reduce level spacing or disable printed rods to use dowels.`);
     break;
    }
    if (r.diameter > lim.short + 1e-7 || rodPrintHeight(r.diameter) > printer.height + 1e-7) {
     errors.push(`Rod diameter (${mmTxt(r.diameter)} mm) exceeds your ${printer.name}'s build volume.`);
     break;
    }
   }
  }
 }
 // Deduplicate identical messages while preserving order
 return [...new Set(errors)];
}
