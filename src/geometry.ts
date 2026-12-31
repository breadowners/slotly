import * as THREE from 'three';
import { axisLimits, connectionErrors, gridErrors, moduleGrid, type Connection } from './connections';
import { finishErrors, isSharp, resolveFinish, trayGeometry, type Finish } from './finish';
import { BED_MARGIN, defaultPrinter, maxTileFor, printerErrors, type Printer } from './printers';
import { attachRods, connectedSpaces, defaultOpenJoint, defaultRodConfig, multiLevelErrors, resolveLevels, seamKey, type LevelData, type LevelGrid, type MergedSpace, type OpenSeam, type OpenSeamJoint, type RodConfig, type RodPart, type RodSocket, type UpperLevel } from './levels';
import { zStackTrayGeometry } from './zstack';

export type Settings = {
  width: number; length: number; /** Not used on a shelf, but kept for when the trays go back into a drawer. */ drawerHeight: number; height: number;
  /** Where the trays go. Absent = inside a drawer. A shelf has no walls around it and no height to stay under. */
  place?: 'shelf';
  wall: number; base: number; clearance: number; gap: number; maxTile: number;
  /** Outward lean of the drawer-facing (perimeter) walls, degrees from vertical. The top edge stays put; the base steps in by height·tan(flare). Absent = 0. */
  flare?: number;
  /** Print base-level divider frames with no floor (open through z = 0..height) to save filament and print time. Absent = false. */
  bottomless?: boolean;
  /** No walls along the drawer's own sides, which are walls already. Applies as sidesOpen says. Absent = false. */
  openSides?: boolean;
  columnWidths?: number[]; rowLengths?: number[];
  /** User-defined column/row space sizes (may exceed the printer bed — auto-subdivided into printable tiles with open-seam floor dovetails + wall-end locks). */
  zoneWidths?: number[]; zoneLengths?: number[];
  /** Custom sub-tile split fractions inside auto-tiled zones, keyed by `${axis}:${zoneIndex}` (sorted fractions in (0,1)). Absent = auto (centered). */
  jointSplits?: Record<string, number[]>;
  /** Edge finish (corners, fillets, edge breaks; see finish.ts). Absent fields take the STANDARD defaults fitted to the design (resolveFinish). */
  finish?: Finish;
};
/** xs/ys: sorted divider centers as fractions (0..1) of the module width/length (columns−1 / rows−1 values); absent = even spacing. `split` is the legacy 2-column percentage. `bottomless` overrides this tile's floor; `openWalls` lists the outer walls this tile goes without, whatever `openSides` says (empty: it has them all). */
export type Layout = { columns: number; rows: number; split?: number; xs?: number[]; ys?: number[]; bottomless?: boolean; openWalls?: Side[] };
export type Tile = {
  id: string; index: number; row: number; column: number; x: number; y: number; width: number; length: number; layout: Layout;
  edges?: { left: boolean; right: boolean; front: boolean; back: boolean };
  /** 0-based level index (absent = 0). */ level?: number;
  /** Base Z elevation in drawer coordinates, mm (absent = 0). */ z?: number;
  /** Tray height of this level, mm (absent = settings.height). */ height?: number;
  /** Shared edges whose dividing wall is removed to form a merged bigger space. */
  openEdges?: { left: boolean; right: boolean; front: boolean; back: boolean };
  /** Joints between the parts of one space that is larger than the printer bed: open, unless they are in heldEdges. */
  autoOpenEdges?: { left: boolean; right: boolean; front: boolean; back: boolean };
  /** Joints that keep their wall after all, because dividers end on it (holdDividers). Never in openEdges. */
  heldEdges?: { left: boolean; right: boolean; front: boolean; back: boolean };
  /** Sides at the drawer that need no wall (Settings.openSides), unless the layout has its own `openWalls`. */
  openSides?: Side[];
  /** User zone indices (before printer-bed auto-tiling). */
  zoneRow?: number; zoneCol?: number;
  /** For each open edge, whether [lo, hi] perpendicular ends both carry walls (receive vertical wall-end locks). */
  wallLocks?: { left?: [boolean, boolean]; right?: [boolean, boolean]; front?: [boolean, boolean]; back?: [boolean, boolean] };
  /** Integrated vertical corner rod sockets for multi-level stacking. */
  sockets?: RodSocket[];
  /** Test-print coupon flag: routes through zStackTrayGeometry for sharp functional faces. */
  testCoupon?: boolean;
  /** Number of tactile index pips (1..N) added to the free right edge of a tolerance test coupon. */
  testMarks?: number;
};
export type Axis = 'x' | 'y';
export type Side = 'left' | 'right' | 'front' | 'back';
export const defaults: Settings = { width: 480, length: 400, drawerHeight: 80, height: 45, wall: 1.6, base: 1.2, clearance: 2, gap: 0.6, maxTile: 210, flare: 0 };
/** What a new design starts with: in a drawer, which is the bottom and the outer walls of its trays. */
export const startSettings: Settings = { ...defaults, bottomless: true, openSides: true };
/** The highest tray that fits: under the drawer's top edge (1 mm spare), and in the printer. */
export const trayHeightLimit = (s: Settings, printer: Printer) => s.place === 'shelf' || !Number.isFinite(s.drawerHeight) ? printer.height : Math.min(s.drawerHeight - 1, printer.height);
export const defaultLayout: Layout = { columns: 1, rows: 2 };
/** FDM overhang limit: an outward-leaning wall overhangs by its lean angle. */
export const MAX_FLARE = 45;
const REQUIRED = ['width', 'length', 'drawerHeight', 'height', 'wall', 'base', 'clearance', 'gap', 'maxTile'] as const;
export function validate(s: Settings, printer: Printer = defaultPrinter): string[] {
  const errors: string[] = [];
  if (!s || typeof s !== 'object' || REQUIRED.some(k => !Number.isFinite(s[k]))) return ['Enter a valid number in every field.'];
  const printerIssues = printerErrors(printer);
  if (printerIssues.length) return printerIssues;
  const tileLimit = maxTileFor(printer), heightLimit = trayHeightLimit(s, printer), shelf = s.place === 'shelf';
  if (s.place !== undefined && !shelf) errors.push('Invalid place.');
  if (s.width - 2 * s.clearance < 20 || s.length - 2 * s.clearance < 20) errors.push('Allow at least 20 mm of usable space in each direction after edge clearance.');
  if (!shelf && s.drawerHeight < 6) errors.push('Drawer height must be at least 6 mm.');
  if (s.height < 5) errors.push('Trays must be at least 5 mm high.');
  else if (s.height > heightLimit) errors.push(shelf ? `The trays are too high. Your ${printer.name} prints up to ${printer.height} mm.` : printer.height < s.drawerHeight - 1
    ? `The trays are too high. They are limited by your ${printer.name}'s ${printer.height} mm build height; your drawer would allow ${mmText(s.drawerHeight - 1)} mm.`
    : `The trays are too high. At most ${mmText(s.drawerHeight - 1)} mm fits in your drawer.`);
  if (s.wall < 0.8) errors.push('Walls need at least 0.8 mm (two perimeters).');
  if (s.base < 0.6 || s.base >= s.height) errors.push('Base thickness must be at least 0.6 mm and below the organizer height.');
  if (s.bottomless !== undefined && typeof s.bottomless !== 'boolean') errors.push('Invalid bottomless setting.');
  if (s.openSides !== undefined && typeof s.openSides !== 'boolean') errors.push('Invalid outer walls setting.');
  if (s.clearance < 0 || s.gap < 0) errors.push('Edge clearance and module gap cannot be negative.');
  if (s.flare !== undefined && !(Number.isFinite(s.flare) && s.flare >= 0 && s.flare <= MAX_FLARE)) errors.push(`Wall flare must be 0–${MAX_FLARE}°. A steeper outward lean overhangs past the ${MAX_FLARE}° an FDM printer can print without supports.`);
  errors.push(...finishErrors(s));
  if (s.maxTile < 20 || s.maxTile > tileLimit + 1e-9) errors.push(`Maximum tile size must be 20–${mmText(tileLimit)} mm to fit your ${printer.name}'s ${printer.width} × ${printer.length} mm bed with a ${BED_MARGIN} mm margin.`);
  // Loose bound here; connectionErrors checks each module footprint against the per-axis bed limits.
  for(const [values,total] of [[s.columnWidths,s.width],[s.rowLengths,s.length]] as const){
    if(values!==undefined&&(!Array.isArray(values)||values.some(v=>!Number.isFinite(v)||v<20||v>Math.min(s.maxTile,tileLimit)+1e-9)||Math.abs(values.reduce((a,b)=>a+b,0)+(values.length-1)*s.gap+2*s.clearance-total)>0.01)) errors.push(`Custom module sizes must fill the drawer and stay within your ${printer.name}'s print limit.`);
  }
  for(const [values,total] of [[s.zoneWidths,s.width],[s.zoneLengths,s.length]] as const){
    if(values!==undefined&&(!Array.isArray(values)||values.length===0||values.some(v=>!Number.isFinite(v)||v<20)||Math.abs(values.reduce((a,b)=>a+b,0)+(values.length-1)*s.gap+2*s.clearance-total)>0.02)) errors.push('Custom space sizes must fill the drawer and be at least 20 mm each.');
  }
  return errors.length ? errors : gridErrors(s, undefined, printer);
}
const mmText = (n: number) => Number(n.toFixed(1)).toString();
export function makeTiles(s: Settings, layouts: Record<string, Layout> = {}, connection?:Connection, printer: Printer = defaultPrinter, openSeams: OpenSeam[] = [], openJoint: OpenSeamJoint = defaultOpenJoint): Tile[] {
  const hasOpen = openSeams.length > 0;
  if (validate(s, printer).length || connection && connectionErrors(s,connection,[],printer).length) return [];
  const {columns: cols, rows, width: tw, length: tl} = moduleGrid(s, connection, printer, hasOpen ? openJoint.floorDepth : 0);
  const widths=s.columnWidths?.length===cols?s.columnWidths:Array(cols).fill(tw) as number[];
  const lengths=s.rowLengths?.length===rows?s.rowLengths:Array(rows).fill(tl) as number[];
  const openSet = hasOpen ? new Set(openSeams) : null;
  const tiles: Tile[] = Array.from({length: rows * cols}, (_, i) => {
    const row = Math.floor(i / cols), column = i % cols, id = `${row}-${column}`;
    const layout = layouts[id] ? normalizeLayout(layouts[id]) : { columns: i === 1 || i === 5 ? 2 : 1, rows: i === 2 ? 1 : i === 4 ? 3 : 2, split: 50 };
    const edges = { left: column > 0, right: column < cols - 1, front: row > 0, back: row < rows - 1 };
    const openEdges = openSet ? {
      left: edges.left && openSet.has(seamKey('x', row, column - 1)),
      right: edges.right && openSet.has(seamKey('x', row, column)),
      front: edges.front && openSet.has(seamKey('y', row - 1, column)),
      back: edges.back && openSet.has(seamKey('y', row, column)),
    } : undefined;
    const anyOpen = openEdges && (openEdges.left || openEdges.right || openEdges.front || openEdges.back);
    return {
      id, index: i, row, column, edges,
      width: widths[column], length: lengths[row],
      x: s.clearance + widths.slice(0,column).reduce((a,b)=>a+b,0) + column*s.gap,
      y: s.clearance + lengths.slice(0,row).reduce((a,b)=>a+b,0) + row*s.gap,
      layout,
      ...(anyOpen ? { openEdges } : {}),
    };
  });
  if (hasOpen) holdDividers(tiles, s, connection, printer);
  if (sidesOpen(s)) openDrawerSides(tiles, cols, rows, s, !!connection && connection.type !== 'none', openJoint.wallLock);
  if (hasOpen) attachWallLocks(tiles);
  return tiles;
}

/** Whether trays go without walls along the drawer. A shelf has no sides, a flare needs a wall to lean, and with more layers the rods stand in the tray corners. */
export const sidesOpen = (s: Settings, layers = 1) => !!s.openSides && s.place !== 'shelf' && !((s.flare ?? 0) > 0) && layers === 1;
/** Outer sides this tray goes without a wall on. */
export const openSidesOf = (t: Tile): readonly Side[] => t.layout.openWalls ?? t.openSides ?? [];
export const hasWall = (t: Tile, side: Side) => !t.openEdges?.[side] && (!!t.edges?.[side] || !openSidesOf(t).includes(side));
/** The sides of a tray that lie along the drawer (not those beside a deleted tray). */
export const drawerSides = (t: Tile, cols: number, rows: number): Side[] => SIDES.filter(side => side === 'left' ? t.column === 0 : side === 'right' ? t.column === cols - 1 : side === 'front' ? t.row === 0 : t.row === rows - 1);
/**
 * Takes away the walls along the drawer, but never so many that something is left loose. Walls and dividers that cross hold
 * each other. A straight wall is held by a joint to a wall that is, beside it or in line with it. A tray with anything
 * else in it keeps one wall across, and a tray with no other wall at all keeps every one.
 */
function openDrawerSides(tiles: Tile[], cols: number, rows: number, s: Settings, joints: boolean, locks: boolean) {
  const byRC = new Map(tiles.map(t => [`${t.row}-${t.column}`, t])), auto = tiles.filter(t => !t.layout.openWalls);
  const beside = (t: Tile, side: Side) => byRC.get(side === 'left' ? `${t.row}-${t.column - 1}` : side === 'right' ? `${t.row}-${t.column + 1}` : side === 'front' ? `${t.row - 1}-${t.column}` : `${t.row + 1}-${t.column}`);
  /** Walls and dividers across x and across y; every one of the first kind meets every one of the second. */
  const lines = (t: Tile) => [Number(hasWall(t, 'left')) + Number(hasWall(t, 'right')) + t.layout.columns - 1, Number(hasWall(t, 'front')) + Number(hasWall(t, 'back')) + t.layout.rows - 1];
  for (const t of auto) t.openSides = drawerSides(t, cols, rows);
  const seen = new Set<Tile>();
  for (const t of tiles) {
    if (seen.has(t)) continue;
    const joined = [t]; seen.add(t);
    for (const u of joined) for (const side of SIDES) { const n = u.openEdges?.[side] ? beside(u, side) : undefined; if (n && !seen.has(n)) { seen.add(n); joined.push(n); } }
    if (joined.every(u => !lines(u).some(Boolean))) for (const u of joined) if (u.openSides) u.openSides = [];
  }
  const stands = (t: Tile) => lines(t).every(Boolean) || !tileSettings(t, s).bottomless;
  const held = new Set<string>(), name = (t: Tile, side: Side) => `${t.id} ${side}`;
  /** This wall is held, and with it every wall that is joined to it. */
  const hold = (t: Tile, side: Side) => {
    const todo: [Tile, Side][] = [[t, side]];
    for (const [w, at] of todo) {
      if (held.has(name(w, at)) || !hasWall(w, at)) continue;
      held.add(name(w, at));
      const next = joints && w.edges?.[at] ? beside(w, at) : undefined;
      if (next) todo.push([next, OPPOSITE[at]]);
      if (locks) for (const end of at === 'left' || at === 'right' ? ['front', 'back'] as const : ['left', 'right'] as const) { const on = w.openEdges?.[end] ? beside(w, end) : undefined; if (on) todo.push([on, at]); }
    }
  };
  const holdAll = (t: Tile) => SIDES.forEach(side => hold(t, side));
  tiles.filter(stands).forEach(holdAll);
  for (const t of auto) {
    const [x, y] = lines(t);
    if (stands(t) || !(x || y)) continue;
    if (t.layout.columns === 1 && t.layout.rows === 1 && SIDES.every(side => !hasWall(t, side) || held.has(name(t, side)))) continue;
    const keep = (x ? ['back', 'front'] as const : ['left', 'right'] as const).find(side => t.openSides!.includes(side));
    if (!keep) continue;
    t.openSides = t.openSides!.filter(side => side !== keep);
    holdAll(t);
  }
}

const OPPOSITE: Record<Side, Side> = { left: 'right', right: 'left', front: 'back', back: 'front' };
/** The dividers that run up to this side of a tray, and have no bottom to stand on. */
const endOn = (t: Tile, side: Side, s: Settings) => (side === 'left' || side === 'right' ? t.layout.rows : t.layout.columns) > 1 && tileSettings(t, s).bottomless;
/**
 * A divider must be held at both ends. Where one would end in mid-air at an open joint, the joint keeps its wall, which
 * then holds the dividers of both parts. That wall goes on until it meets another one, so it does not end in mid-air itself.
 */
function holdDividers(tiles: Tile[], s: Settings, connection: Connection | undefined, printer: Printer) {
  const byRC = new Map(tiles.map(t => [`${t.row}-${t.column}`, t]));
  const beside = (t: Tile, side: Side) => byRC.get(side === 'left' ? `${t.row}-${t.column - 1}` : side === 'right' ? `${t.row}-${t.column + 1}` : side === 'front' ? `${t.row - 1}-${t.column}` : `${t.row + 1}-${t.column}`);
  const none = { left: false, right: false, front: false, back: false };
  /** The tray with its wall back on `side`. A divider where the joint of that wall goes is not needed next to it. */
  const walled = (t: Tile, side: Side): Tile => {
    const next: Tile = { ...t, openEdges: { ...none, ...t.openEdges, [side]: false }, heldEdges: { ...none, ...t.heldEdges, [side]: true } };
    if (!connection || connection.type === 'none' || side === 'right' || side === 'back') return next;
    const axis = side === 'left' ? 'x' : 'y', room = connection.depth + connection.tolerance + 2 * s.wall + 2;
    while (dividerCount(next.layout, axis) > 0 && dividerPositions(next, axis)[0] < room) next.layout = withoutDivider(next.layout, axis, 0);
    return next;
  };
  const fits = (list: Tile[]) => !connection || !connectionErrors(s, connection, list.map(t => ({ ...t, edges: Object.fromEntries(SIDES.map(side => [side, !!t.edges?.[side] && !t.openEdges?.[side]])) as Tile['edges'] })), printer).length;
  const todo: [Tile, 'right' | 'back'][] = [];
  for (const t of tiles) for (const side of ['right', 'back'] as const) {
    const n = t.openEdges?.[side] ? beside(t, side) : undefined;
    if (n && (endOn(t, side, s) || endOn(n, OPPOSITE[side], s))) todo.push([t, side]);
  }
  for (const [t, side] of todo) {
    const n = t.openEdges?.[side] ? beside(t, side) : undefined;
    if (!n) continue;
    const pair = [walled(t, side), walled(n, OPPOSITE[side])];
    // Too little room for a joint here: better loose dividers than a design that cannot be printed.
    if (!fits(pair) && fits([t, n])) continue;
    Object.assign(t, pair[0]); Object.assign(n, pair[1]);
    for (const end of side === 'right' ? ['front', 'back'] as const : ['left', 'right'] as const) {
      const on = beside(t, end);
      if (on?.openEdges?.[side] && t.openEdges?.[end] && n.openEdges?.[end]) todo.push([on, side]);
    }
  }
  for (const t of tiles) if (t.openEdges && !hasOpenEdges(t)) delete t.openEdges;
}

/** Populate wallLocks on tiles with openEdges: a wall-end lock is placed where BOTH tiles meeting an open seam have a wall on that perpendicular side. */
function attachWallLocks(tiles: Tile[]) {
  const byRC = new Map(tiles.map(t => [`${t.row}-${t.column}`, t]));
  for (const t of tiles) {
    const o = t.openEdges;
    if (!o) continue;
    const locks: NonNullable<Tile['wallLocks']> = {};
    const check = (side: Side, dr: number, dc: number, lo: Side, hi: Side) => {
      if (!o[side]) return;
      const n = byRC.get(`${t.row + dr}-${t.column + dc}`);
      if (!n) return;
      locks[side] = [hasWall(t, lo) && hasWall(n, lo), hasWall(t, hi) && hasWall(n, hi)];
    };
    check('left', 0, -1, 'front', 'back');
    check('right', 0, 1, 'front', 'back');
    check('front', -1, 0, 'left', 'right');
    check('back', 1, 0, 'left', 'right');
    t.wallLocks = locks;
  }
}

export type MultiLevelBuild = {
  levels: LevelData[];
  levelTiles: Tile[][];
  allTiles: Tile[];
  rods: RodPart[];
  spaces: MergedSpace[][];
  errors: string[];
};

export type AutoJointSeam = {
  axis: Axis;
  zoneIndex: number;
  splitIndex: number;
  tileIndex: number;
  position: number;
  pieces: number[];
  zoneStart: number;
  custom: boolean;
};

export type ResolvedZones = {
  zonesX: number[]; zonesY: number[];
  widths: number[]; lengths: number[];
  zoneOfCol: number[]; zoneOfRow: number[];
  piecesX: number[]; piecesY: number[];
  autoOpenCols: Set<number>; autoOpenRows: Set<number>;
  jointSeams: AutoJointSeam[];
  hasAutoSplit: boolean;
  hasCustomJointSplits: boolean;
};

/**
 * Resolve user zones (`zoneWidths`/`zoneLengths`, or the default balanced grid) into printable
 * tile columns & rows. Any zone larger than the printer bed is automatically subdivided into
 * printable tiles joined by open-seam floor dovetails + vertical wall-end locks.
 * Optional `settings.jointSplits` lets the user drag an auto-tiled joint seam within bed/manufacturing limits.
 */
export function resolveZones(
  s: Settings,
  connection: Connection = { type: 'none', width: 12, depth: 4, tolerance: 0.2, count: 2 },
  printer: Printer = defaultPrinter,
  openJoint: OpenSeamJoint = defaultOpenJoint,
  hasManualOpen = false,
): ResolvedZones {
  const g = moduleGrid(s, connection, printer, hasManualOpen ? openJoint.floorDepth : 0);
  const rawLim = axisLimits(s, printer, connection);
  const closedExt = connection.type !== 'none' ? connection.depth + s.gap : 0;
  const openExt = openJoint.floorDepth + s.gap;
  const minPiece = Math.max(20, openJoint.floorDepth + openJoint.tolerance + s.wall + 4);
  const jointSeams: AutoJointSeam[] = [];
  let hasCustomJointSplits = false;

  const subdivide = (axis: Axis, zones: number[], limAxis: number) => {
    const sizes: number[] = [], zoneOf: number[] = [], pieces: number[] = [], autoOpen = new Set<number>();
    const tileCap = Math.max(20, limAxis - Math.max(closedExt, openExt));
    let cursor = s.clearance;
    zones.forEach((w, zi) => {
      const zoneStart = cursor;
      const maxSingle = limAxis - (zi < zones.length - 1 ? closedExt : 0);
      if (w <= maxSingle + 1e-7) {
        sizes.push(w); zoneOf.push(zi); pieces.push(1);
      } else {
        const k = Math.max(2, Math.ceil((w + s.gap) / (tileCap + s.gap)));
        const usable = w - (k - 1) * s.gap;
        const customRaw = s.jointSplits?.[`${axis}:${zi}`];
        let subs: number[] = Array(k).fill(usable / k);
        let custom = false;
        if (fractionsValid(customRaw, k - 1)) {
          const bounds = [0, ...customRaw, 1];
          const cand = bounds.slice(1).map((v, j) => (v - bounds[j]) * usable);
          const ok = cand.every((cw, j) => {
            const rightExt = j < k - 1 ? Math.max(openExt, closedExt) : zi < zones.length - 1 ? closedExt : 0;
            return cw >= minPiece - 1e-6 && cw <= limAxis - rightExt + 1e-6;
          });
          if (ok) { subs = cand; custom = true; hasCustomJointSplits = true; }
        }
        const firstTileIdx = sizes.length;
        let posCursor = zoneStart;
        for (let j = 0; j < k; j++) {
          sizes.push(subs[j]); zoneOf.push(zi);
          if (j < k - 1) {
            autoOpen.add(firstTileIdx + j);
            jointSeams.push({ axis, zoneIndex: zi, splitIndex: j, tileIndex: firstTileIdx + j, position: posCursor + subs[j] + s.gap / 2, pieces: subs, zoneStart, custom });
          }
          posCursor += subs[j] + s.gap;
        }
        pieces.push(k);
      }
      cursor += w + s.gap;
    });
    return { sizes, zoneOf, pieces, autoOpen };
  };

  const zonesX = s.zoneWidths?.length ? s.zoneWidths : s.columnWidths?.length === g.columns ? s.columnWidths : Array(g.columns).fill(g.width) as number[];
  const zonesY = s.zoneLengths?.length ? s.zoneLengths : s.rowLengths?.length === g.rows ? s.rowLengths : Array(g.rows).fill(g.length) as number[];
  const rx = subdivide('x', zonesX, rawLim.x), ry = subdivide('y', zonesY, rawLim.y);
  return {
    zonesX, zonesY,
    widths: rx.sizes, lengths: ry.sizes,
    zoneOfCol: rx.zoneOf, zoneOfRow: ry.zoneOf,
    piecesX: rx.pieces, piecesY: ry.pieces,
    autoOpenCols: rx.autoOpen, autoOpenRows: ry.autoOpen,
    jointSeams,
    hasAutoSplit: rx.autoOpen.size > 0 || ry.autoOpen.size > 0,
    hasCustomJointSplits,
  };
}

/** A layer's footprint in the drawer, plus settings that describe that footprint as if it were its own drawer. */
export type LevelFrame = {
  /** Same clearance and gap; width/length/zones are the layer's own. */ settings: Settings;
  /** Shift from those settings' coordinates to drawer coordinates, mm. */ dx: number; dy: number;
  /** Footprint, outer tray edge to outer tray edge, mm. */ width: number; length: number;
};
/** Scale sizes together so they and the gaps between them fill `span`. */
export function fitZones(zones: number[] | undefined, span: number, gap: number): number[] | undefined {
  if (!zones?.length) return undefined;
  const usable = span - (zones.length - 1) * gap, sum = zones.reduce((a, b) => a + b, 0);
  return Math.abs(sum - usable) < 1e-6 || !(sum > 0) ? zones : zones.map(v => v * usable / sum);
}
/** Resolve a layer's own grid against the drawer. No grid = the base layer's settings, unchanged. */
export function levelFrame(s: Settings, grid?: LevelGrid): LevelFrame {
  const W = s.width - 2 * s.clearance, L = s.length - 2 * s.clearance;
  if (!grid) return { settings: s, dx: 0, dy: 0, width: W, length: L };
  const size = (want: number | undefined, full: number) => want === undefined || want >= full - 1e-6 ? full : Math.max(Math.min(20, full), want);
  const width = size(grid.width, W), length = size(grid.length, L);
  const shift = (want: number | undefined, room: number) => Math.min(Math.max(0, room), Math.max(0, want ?? 0));
  return {
    settings: {
      ...s, width: width + 2 * s.clearance, length: length + 2 * s.clearance, columnWidths: undefined, rowLengths: undefined,
      zoneWidths: fitZones(grid.zoneWidths, width, s.gap), zoneLengths: fitZones(grid.zoneLengths, length, s.gap), jointSplits: grid.jointSplits,
    },
    dx: shift(grid.x, W - width), dy: shift(grid.y, L - length), width, length,
  };
}
/** Drawer-space rectangle of every cell in a layer's grid, keyed 'row-col' (deleted modules included). */
export function cellRects(frame: LevelFrame, rz: ResolvedZones): Map<string, { x: number; y: number; width: number; length: number }> {
  const { clearance, gap } = frame.settings, out = new Map<string, { x: number; y: number; width: number; length: number }>();
  let y = clearance + frame.dy;
  rz.lengths.forEach((length, r) => {
    let x = clearance + frame.dx;
    rz.widths.forEach((width, c) => { out.set(`${r}-${c}`, { x, y, width, length }); x += width + gap; });
    y += length + gap;
  });
  return out;
}

/** Build tiles, merged spaces, rods/sockets and validation errors across all levels (1 or more). */
export function buildLevels(
  s: Settings,
  layouts: Record<string, Layout>,
  connection: Connection,
  printer: Printer = defaultPrinter,
  openSeams: OpenSeam[] = [],
  openJoint: OpenSeamJoint = defaultOpenJoint,
  upperLevels: UpperLevel[] = [],
  rodConfig: RodConfig = defaultRodConfig,
  excluded: string[] = [],
  groups: string[][] = [],
): MultiLevelBuild {
  const levels = resolveLevels(s, layouts, openSeams, upperLevels, excluded, groups);
  const baseErrors = validate(s, printer);
  const anyManualOpen = levels.some(lv => lv.openSeams.length > 0);
  if (baseErrors.length || connectionErrors(s, connection, [], printer).length) {
    return { levels, levelTiles: levels.map(() => []), allTiles: [], rods: [], spaces: levels.map(() => []), errors: [...baseErrors, ...connectionErrors(s, connection, [], printer)] };
  }
  const baseZones = resolveZones(s, connection, printer, openJoint, anyManualOpen);

  const levelTiles: Tile[][] = levels.map((lv, levelIdx) => {
    // Layers without their own grid share the base one.
    const frame = levelFrame(s, lv.grid), rz = lv.grid ? resolveZones(frame.settings, connection, printer, openJoint, anyManualOpen) : baseZones;
    const widths = rz.widths, lengths = rz.lengths, cols = widths.length, rows = lengths.length;
    const openSet = lv.openSeams.length ? new Set(lv.openSeams) : null;
    const active = (r: number, c: number) => r >= 0 && r < rows && c >= 0 && c < cols && !lv.excluded.has(`${r}-${c}`);
    const list: Tile[] = [];
    for (let i = 0; i < rows * cols; i++) {
      const row = Math.floor(i / cols), column = i % cols, cellId = `${row}-${column}`;
      if (!active(row, column)) continue;
      const zr = rz.zoneOfRow[row], zc = rz.zoneOfCol[column];
      const splitX = rz.piecesX[zc] > 1, splitY = rz.piecesY[zr] > 1;
      const rawLayout = lv.layouts[cellId]
        ? normalizeLayout(lv.layouts[cellId])
        : (splitX || splitY)
          ? {
            columns: splitX ? 1 : (lv.layouts[`${zr}-${zc}`]?.columns ?? 1),
            rows: splitY ? 1 : (lv.layouts[`${zr}-${zc}`]?.rows ?? (levelIdx === 0 ? 2 : 1)),
            split: 50,
          }
          : levelIdx === 0
            ? { columns: i === 1 || i === 5 ? 2 : 1, rows: i === 2 ? 1 : i === 4 ? 3 : 2, split: 50 }
            : { columns: 1, rows: 1, split: 50 };
      const edges = {
        left: active(row, column - 1),
        right: active(row, column + 1),
        front: active(row - 1, column),
        back: active(row + 1, column),
      };
      const autoOpenEdges = {
        left: edges.left && rz.autoOpenCols.has(column - 1),
        right: edges.right && rz.autoOpenCols.has(column),
        front: edges.front && rz.autoOpenRows.has(row - 1),
        back: edges.back && rz.autoOpenRows.has(row),
      };
      const anyAuto = autoOpenEdges.left || autoOpenEdges.right || autoOpenEdges.front || autoOpenEdges.back;
      const openEdges = (openSet || anyAuto) ? {
        left: edges.left && (autoOpenEdges.left || !!openSet?.has(seamKey('x', row, column - 1))),
        right: edges.right && (autoOpenEdges.right || !!openSet?.has(seamKey('x', row, column))),
        front: edges.front && (autoOpenEdges.front || !!openSet?.has(seamKey('y', row - 1, column))),
        back: edges.back && (autoOpenEdges.back || !!openSet?.has(seamKey('y', row, column))),
      } : undefined;
      const anyTileOpen = openEdges && (openEdges.left || openEdges.right || openEdges.front || openEdges.back);
      list.push({
        id: cellId,
        index: list.length,
        row, column, edges,
        zoneRow: zr, zoneCol: zc,
        level: levelIdx,
        z: lv.baseZ,
        height: lv.height,
        width: widths[column], length: lengths[row],
        x: s.clearance + frame.dx + widths.slice(0, column).reduce((a, b) => a + b, 0) + column * s.gap,
        y: s.clearance + frame.dy + lengths.slice(0, row).reduce((a, b) => a + b, 0) + row * s.gap,
        layout: rawLayout,
        ...(anyTileOpen ? { openEdges } : {}),
        ...(anyAuto ? { autoOpenEdges } : {}),
      });
    }
    if (openSet || rz.hasAutoSplit) holdDividers(list, lv.height === s.height ? s : { ...s, height: lv.height }, connection, printer);
    if (sidesOpen(s, levels.length)) openDrawerSides(list, cols, rows, s, connection.type !== 'none', openJoint.wallLock);
    if (openSet || rz.hasAutoSplit) attachWallLocks(list);
    return list;
  });

  // Groups only ever refer to modules that exist (a drawer resize can change the grid).
  levels.forEach((lv, i) => {
    if (!lv.groups) return;
    const ids = new Set(levelTiles[i].map(t => t.id)), live = lv.groups.map(g => g.filter(id => ids.has(id))).filter(g => g.length > 1);
    if (live.length) lv.groups = live; else delete lv.groups;
  });

  const rods = attachRods(levelTiles, levels, s, rodConfig, connection, openJoint);
  const spaces = levelTiles.map(lt => connectedSpaces(lt, printer));
  const errors = multiLevelErrors(s, levels, levelTiles, rods, rodConfig, connection, openJoint, printer);
  const allTiles = levelTiles.flat();
  return { levels, levelTiles, allTiles, rods, spaces, errors };
}

// ── Divider positions ──
const key = (axis: Axis) => axis === 'x' ? 'xs' : 'ys';
const dividerCount = (l: Layout, axis: Axis) => (axis === 'x' ? l.columns : l.rows) - 1;
export const evenFractions = (n: number) => Array.from({length: Math.max(0, n)}, (_, i) => (i + 1) / (n + 1));
/** Finite, strictly increasing, inside (0,1), and n long. */
export const fractionsValid = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((f, i) => Number.isFinite(f) && f > 0 && f < 1 && (i === 0 || f > v[i - 1]));
/** Divider centers as fractions of the module size: custom xs/ys, else the legacy 2-column split, else even spacing. */
export function dividerFractions(l: Layout, axis: Axis): number[] {
  const n = dividerCount(l, axis), custom = l[key(axis)];
  if (fractionsValid(custom, n)) return custom;
  return axis === 'x' && n === 1 && Number.isFinite(l.split) && l.split! > 0 && l.split! < 100 ? [l.split! / 100] : evenFractions(n);
}
/** Divider centers in mm along the module width ('x') or length ('y'). */
export const dividerPositions = (tile: Tile, axis: Axis) => dividerFractions(tile.layout, axis).map(f => f * (axis === 'x' ? tile.width : tile.length));
const SIDES: readonly Side[] = ['left', 'right', 'front', 'back'];
/** Drops custom positions that do not match the division count (or are malformed) and the legacy split once custom xs exist. */
export function normalizeLayout(l: Layout): Layout {
  const next = {...l};
  for (const axis of ['x', 'y'] as const) if (next[key(axis)] !== undefined && !fractionsValid(next[key(axis)], dividerCount(next, axis))) delete next[key(axis)];
  if (next.xs) delete next.split;
  if (next.bottomless !== undefined && typeof next.bottomless !== 'boolean') delete next.bottomless;
  if (next.openWalls !== undefined) {
    if (Array.isArray(next.openWalls)) next.openWalls = [...new Set(next.openWalls.filter(s => SIDES.includes(s)))].sort(); else delete next.openWalls;
  }
  return next;
}
/** Sets the columns ('x') or rows ('y'); that axis's dividers return to even spacing. */
export function withDivisions(l: Layout, axis: Axis, count: number): Layout {
  const next: Layout = {...l, [axis === 'x' ? 'columns' : 'rows']: count};
  delete next[key(axis)];
  if (axis === 'x') delete next.split;
  return next;
}
/** Moves one divider to `fraction` of the module size, kept strictly between its neighbors. Use clampDivider first for the physical limit. */
export function withDivider(l: Layout, axis: Axis, index: number, fraction: number): Layout {
  const f = [...dividerFractions(l, axis)];
  if (!Number.isInteger(index) || index < 0 || index >= f.length || !Number.isFinite(fraction)) return l;
  const lo = index ? f[index - 1] : 0, hi = index < f.length - 1 ? f[index + 1] : 1, eps = 1e-6;
  f[index] = Math.min(hi - eps, Math.max(lo + eps, fraction));
  const next: Layout = {...l, [key(axis)]: f};
  if (axis === 'x') delete next.split;
  return next;
}
/** Removes one divider at `index` along `axis`, keeping all remaining dividers at their exact positions. */
export function withoutDivider(l: Layout, axis: Axis, index: number): Layout {
  const f = dividerFractions(l, axis);
  if (!Number.isInteger(index) || index < 0 || index >= f.length) return l;
  const remaining = f.filter((_, i) => i !== index);
  const count = remaining.length + 1;
  if (!remaining.length) return withDivisions(l, axis, 1);
  const even = evenFractions(remaining.length);
  if (remaining.every((v, i) => Math.abs(v - even[i]) < 1e-5)) return withDivisions(l, axis, count);
  const next: Layout = { ...l, [axis === 'x' ? 'columns' : 'rows']: count, [key(axis)]: remaining };
  if (axis === 'x') delete next.split;
  return next;
}
/** Smallest compartment span (center to center, outer face to center) that keeps a printable opening. Physical, not a cap. */
export const minSpan = (s: Settings) => 2 * s.wall + 2;
/** Extra span a compartment beside a leaning wall needs: the wider top of the wall plus the base inset. */
const leanAllowance = (f: Flare, s: Settings, side: Side) => f.lean[side] ? f.wall(side) - s.wall + f.inset : 0;
const axisSides = (axis: Axis) => axis === 'x' ? ['left', 'right'] as const : ['front', 'back'] as const;
/** Allowed fraction range [min, max] for one divider so both neighboring compartments keep the physical minimum (flare included). min > max means no position fits. */
export function dividerRange(tile: Tile, s: Settings, axis: Axis, index: number): [number, number] {
  const size = axis === 'x' ? tile.width : tile.length, f = flareOf(tile, s), [lo, hi] = axisSides(axis), c = dividerPositions(tile, axis), m = minSpan(s);
  const left = index ? c[index - 1] : 0, right = index < c.length - 1 ? c[index + 1] : size;
  return [(left + m + (index === 0 ? leanAllowance(f, s, lo) : 0)) / size, (right - m - (index === c.length - 1 ? leanAllowance(f, s, hi) : 0)) / size];
}
export function clampDivider(tile: Tile, s: Settings, axis: Axis, index: number, fraction: number): number {
  const [min, max] = dividerRange(tile, s, axis, index);
  return Math.min(max, Math.max(min, fraction));
}

// ── Perimeter flare ──
export type Flare = { inset: number; lean: Record<Side, boolean>; wall: (side: Side) => number };
/** Which sides of a module lean (drawer-facing edges when flare > 0), the base inset height·tanθ, and each wall's horizontal top thickness (wall/cosθ keeps the true thickness = wall). */
export function flareOf(tile: Tile, s: Settings): Flare {
  const deg = Number.isFinite(s.flare) ? Math.min(MAX_FLARE, Math.max(0, s.flare!)) : 0, r = deg * Math.PI / 180, on = deg > 0, e = tile.edges;
  const lean = { left: on && !e?.left, right: on && !e?.right, front: on && !e?.front, back: on && !e?.back }, thick = s.wall / Math.cos(r);
  return { inset: on ? s.height * Math.tan(r) : 0, lean, wall: side => lean[side] ? thick : s.wall };
}
export const isFlared = (f: Flare) => f.inset > 0 && Object.values(f.lean).some(Boolean);
export type Warp = (x: number, y: number, z: number) => [number, number];
/** Vertex map for leaning walls: points within a leaning wall's top thickness move inward by (height − z)·tanθ; all else stays. Undefined when nothing leans. */
export function flareWarp(tile: Tile, s: Settings): Warp | undefined {
  const f = flareOf(tile, s);
  if (!isFlared(f)) return;
  const tan = f.inset / s.height, tol = 1e-6;
  const along = (size: number, lo: Side, hi: Side) => (v: number, a: number) => v + (f.lean[lo] && v <= f.wall(lo) + tol ? a : 0) - (f.lean[hi] && v >= size - f.wall(hi) - tol ? a : 0);
  const fx = along(tile.width, 'left', 'right'), fy = along(tile.length, 'front', 'back');
  return (x, y, z) => { const a = (s.height - z) * tan; return [fx(x, a), fy(y, a)]; };
}
/** The warp must keep every coordinate in order at z = 0 (largest lean), or the mesh would fold. layoutIssue/connectionErrors rule this out first. */
export function checkWarp(warp: Warp, xs: number[], ys: number[]) {
  for (const [values, k] of [[xs, 0], [ys, 1]] as const) {
    const sorted = [...values].sort((a, b) => a - b).filter((v, i, a) => i === 0 || v - a[i - 1] > 1e-7), mapped = sorted.map(v => warp(v, v, 0)[k]);
    for (let i = 1; i < sorted.length; i++) if (mapped[i] - mapped[i - 1] < Math.min(sorted[i] - sorted[i - 1], 1e-4)) throw new Error('The wall flare would fold into a divider or joint.');
  }
}

/** Physical fit of one module's compartments (a flared wall must leave each compartment beside it its minimum floor); undefined when it fits. */
export function layoutIssue(tile: Tile, s: Settings): string | undefined {
  const f = flareOf(tile, s), m = minSpan(s);
  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? tile.width : tile.length, [lo, hi] = axisSides(axis);
    // Average span first (arithmetic): an impossible count is rejected before any divider array is built.
    if (size / (axis === 'x' ? tile.layout.columns : tile.layout.rows) < m - 1e-9) return 'A compartment is too narrow. Reduce its rows or columns, move its dividers, or use thinner walls.';
    const b = [0, ...dividerPositions(tile, axis), size];
    for (let i = 0; i < b.length - 1; i++) {
      const extra = (i === 0 ? leanAllowance(f, s, lo) : 0) + (i === b.length - 2 ? leanAllowance(f, s, hi) : 0);
      if (b[i + 1] - b[i] - extra < m - 1e-9) return extra > 0 ? 'A flared wall leaves too little floor in the compartment beside it. Reduce the flare or height, or move the divider.' : 'A compartment is too narrow. Reduce its rows or columns, move its dividers, or use thinner walls.';
    }
  }
}
export const layoutFits = (tile: Tile, s: Settings): boolean => !layoutIssue(tile, s);

export const hasOpenEdges = (tile: Tile) => !!(tile.openEdges && (tile.openEdges.left || tile.openEdges.right || tile.openEdges.front || tile.openEdges.back));
export const hasRemovedWalls = (tile: Tile) => openSidesOf(tile).some(side => !tile.edges?.[side]);
export const hasSockets = (tile: Tile) => !!(tile.sockets && tile.sockets.length > 0);
/** True when a tile produces printable solid geometry (a bottomless tile with all 4 walls open/removed and no dividers or sockets is empty air). */
export const tileHasSolid = (tile: Tile, s: Settings): boolean => {
  const ts = tileSettings(tile, s);
  if (!ts.bottomless) return true;
  if (SIDES.some(side => hasWall(tile, side))) return true;
  return tile.layout.columns > 1 || tile.layout.rows > 1 || hasSockets(tile) || (tile.testMarks ?? 0) > 0;
};
/** Effective settings for one tile (respects per-tile floor override; upper stacked layers keep solid floors unless overridden). */
export const tileSettings = (tile: Tile, s: Settings): Settings => {
  const heightDiff = tile.height !== undefined && tile.height !== s.height;
  const effectiveBottomless = tile.layout.bottomless !== undefined
    ? tile.layout.bottomless
    : (tile.level ?? 0) === 0 && !!s.bottomless;
  if (!heightDiff && effectiveBottomless === !!s.bottomless) return s;
  return { ...s, ...(heightDiff ? { height: tile.height! } : {}), bottomless: effectiveBottomless };
};
/** One closed solid: floor (unless bottomless), walls, compartments, integral joints (or open-seam floor dovetails + wall-end locks + rod sockets), flare and edge finish. */
export function tileGeometry(tile: Tile, s: Settings, connection?: Connection, openJoint: OpenSeamJoint = defaultOpenJoint): THREE.BufferGeometry {
  const ts = tileSettings(tile, s);
  if (tile.testCoupon || (tile.testMarks ?? 0) > 0 || hasOpenEdges(tile) || hasRemovedWalls(tile) || hasSockets(tile)) return zStackTrayGeometry(tile, ts, connection, openJoint);
  return trayGeometry(tile, ts, connection);
}
/** Signed volume of a closed triangle mesh, mm³. */
export function meshVolume(g:THREE.BufferGeometry):number {
  const p=g.getAttribute('position'),a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3();let volume=0;
  for(let i=0;i<p.count;i+=3){a.fromBufferAttribute(p,i);b.fromBufferAttribute(p,i+1);c.fromBufferAttribute(p,i+2);volume+=a.dot(b.cross(c))/6;}
  return volume;
}
export function tileVolume(tile:Tile,s:Settings,connection?:Connection,openJoint:OpenSeamJoint=defaultOpenJoint):number {
  const ts = tileSettings(tile, s);
  if(tile.testCoupon||(tile.testMarks??0)>0||hasOpenEdges(tile)||hasRemovedWalls(tile)||hasSockets(tile)||connection&&connection.type!=='none'||isFlared(flareOf(tile,ts))||!isSharp(resolveFinish(ts))){const g=tileGeometry(tile,ts,connection,openJoint),volume=meshVolume(g);g.dispose();return volume;}
  const innerW=tile.width-2*ts.wall,innerL=tile.length-2*ts.wall;
  const openArea=(innerW-(tile.layout.columns-1)*ts.wall)*(innerL-(tile.layout.rows-1)*ts.wall);
  const effBase=ts.bottomless?0:ts.base;
  return tile.width*tile.length*ts.height-openArea*(ts.height-effBase);
}
export function binarySTL(tile:Tile,s:Settings,connection?:Connection,openJoint:OpenSeamJoint=defaultOpenJoint):Uint8Array {
  const g=tileGeometry(tile,s,connection,openJoint),p=g.getAttribute('position'),count=p.count/3;
  const bytes=new Uint8Array(84+50*count),v=new DataView(bytes.buffer);
  new TextEncoder().encodeInto(`Slotly | tile ${tile.index+1} | millimeters`,bytes.subarray(0,80));
  v.setUint32(80,count,true);
  const a=new THREE.Vector3(),b=new THREE.Vector3(),c=new THREE.Vector3(),n=new THREE.Vector3();
  for(let i=0;i<count;i++){
    a.fromBufferAttribute(p,i*3);b.fromBufferAttribute(p,i*3+1);c.fromBufferAttribute(p,i*3+2);
    n.subVectors(b,a).cross(new THREE.Vector3().subVectors(c,a)).normalize();
    let offset=84+i*50;
    for(const value of [...n.toArray(),...a.toArray(),...b.toArray(),...c.toArray()]) {v.setFloat32(offset,value,true);offset+=4;}
  }
  g.dispose();return bytes;
}
