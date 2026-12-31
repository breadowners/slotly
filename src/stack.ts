/**
 * Whole-stack edits: per-layer size and grid, deleting modules (with everything that loses its support), groups,
 * and what a click selects. Pure; appState applies the results and drag.ts plans against the same functions,
 * so what a drag previews is what gets committed.
 */
import { buildLevels, cellRects, dividerPositions, evenFractions, fitZones, layoutIssue, levelFrame, minSpan, openSidesOf, resolveZones, type Axis, type Layout, type LevelFrame, type ResolvedZones, type Settings, type Side, type Tile } from './geometry';
import { moduleGrid, type Connection } from './connections';
import type { Printer } from './printers';
import { finishable, followFinish } from './finish';
import { connectedSpaces, isSupported, jointRoom, seamKey, totalStackHeight, withoutTwins, type LevelGrid, type OpenSeam, type OpenSeamJoint, type RodConfig, type UpperLevel } from './levels';

export type Stack = {
 settings: Settings; layouts: Record<string, Layout>; connection: Connection; printer: Printer;
 openSeams: OpenSeam[]; excluded: string[]; groups: string[][]; openJoint: OpenSeamJoint; upperLevels: UpperLevel[]; rodConfig: RodConfig;
};
/** The fields a stack edit can change. */
export type StackPatch = Pick<Stack, 'settings' | 'layouts' | 'openSeams' | 'excluded' | 'groups' | 'upperLevels'>;

export const buildStack = (d: Stack) => buildLevels(d.settings, d.layouts, d.connection, d.printer, d.openSeams, d.openJoint, d.upperLevels, d.rodConfig, d.excluded, d.groups);
const anyManualOpen = (d: Pick<Stack, 'openSeams' | 'upperLevels'>) => d.openSeams.length > 0 || d.upperLevels.some(u => u.openSeams.length > 0);

// ── Layer size and grid ──
/** Footprint and resolved columns/rows of one layer. */
export function layerGrid(d: Pick<Stack, 'settings' | 'connection' | 'printer' | 'openJoint' | 'openSeams' | 'upperLevels'>, level: number): { frame: LevelFrame; rz: ResolvedZones } {
 const frame = levelFrame(d.settings, level > 0 ? d.upperLevels[level - 1]?.grid : undefined);
 return { frame, rz: resolveZones(frame.settings, d.connection, d.printer, d.openJoint, anyManualOpen(d)) };
}
/** The base layer's current grid, written out so a layer that shared it keeps it when the base changes. */
export function baseGrid(d: Parameters<typeof layerGrid>[0]): LevelGrid {
 const { rz } = layerGrid(d, 0);
 return { zoneWidths: [...rz.zonesX], zoneLengths: [...rz.zonesY], ...(d.settings.jointSplits ? { jointSplits: d.settings.jointSplits } : {}) };
}
type ZonePatch = Pick<LevelGrid, 'zoneWidths' | 'zoneLengths' | 'jointSplits'>;
const definedOnly = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
/** Base-layer settings with new space sizes. */
export function patchBaseGrid(s: Settings, patch: ZonePatch): Settings {
 const next: Settings = { ...s };
 if ('zoneWidths' in patch) { next.zoneWidths = patch.zoneWidths; next.columnWidths = undefined; }
 if ('zoneLengths' in patch) { next.zoneLengths = patch.zoneLengths; next.rowLengths = undefined; }
 if ('jointSplits' in patch) next.jointSplits = patch.jointSplits;
 return next;
}
/**
 * Upper layers after a grid edit on `level`. Each layer's grid is its own: editing the base first writes the shared
 * grid (`shared`, as it was before the edit) into every layer still using it, so only the base changes.
 */
export function patchUpperGrids(upper: UpperLevel[], level: number, patch: Partial<LevelGrid>, shared: LevelGrid): UpperLevel[] {
 if (level === 0) return upper.every(u => u.grid) ? upper : upper.map(u => u.grid ? u : { ...u, grid: shared });
 return upper.map((u, i) => i === level - 1 ? { ...u, grid: definedOnly({ ...(u.grid ?? shared), ...patch }) } : u);
}
/** One layer's grid edit applied to the whole design. */
export function withLayerGrid(d: Stack, level: number, patch: Partial<LevelGrid>): Stack {
 return followSpaces(d, { ...d, settings: level === 0 ? patchBaseGrid(d.settings, patch) : d.settings, upperLevels: patchUpperGrids(d.upperLevels, level, patch, baseGrid(d)) });
}
type Cells = Pick<Stack, 'layouts' | 'openSeams' | 'excluded' | 'groups'>;
/**
 * Cells are numbered by printed part, so all of them move up when a space starts or stops needing more than one. What
 * is kept per cell (dividers, joined, deleted and grouped trays) stays with its own space here. `to` is `from` with other
 * sizes or another printer. The same object comes back when no space changed its number of parts.
 */
export function followSpaces(from: Stack, to: Stack): Stack {
 let out = to, tiles: Tile[][] | undefined;
 for (let lv = 0; lv <= to.upperLevels.length; lv++) {
  const a = layerGrid(from, lv).rz, b = layerGrid(to, lv).rz, same = (x: number[], y: number[]) => x.every((v, i) => v === y[i]);
  if (a.zonesX.length !== b.zonesX.length || a.zonesY.length !== b.zonesY.length || same(a.piecesX, b.piecesX) && same(a.piecesY, b.piecesY)) continue;
  const old = (tiles ??= buildStack(from).levelTiles)[lv];
  if (!old?.length) continue;
  const u = lv ? to.upperLevels[lv - 1] : undefined;
  const cells = movedCells(a, b, old, lv ? { layouts: u!.layouts, openSeams: u!.openSeams, excluded: u!.excluded || [], groups: u!.groups || [] } : to, to);
  out = lv === 0 ? { ...out, ...cells } : { ...out, upperLevels: out.upperLevels.map((x, i) => {
   if (i !== lv - 1) return x;
   const next: UpperLevel = { ...x, ...cells };
   if (!cells.excluded.length) delete next.excluded;
   if (!cells.groups.length) delete next.groups;
   return next;
  }) };
  // A divider beside a joint that got a wall is the same wall twice.
  const built = buildStack(out), s = lv ? { ...out.settings, height: built.levels[lv].height } : out.settings;
  const layouts = jointed(built.levelTiles[lv]).reduce((all, space) => withoutTwins(space, all, s, to.openJoint), cells.layouts);
  out = lv === 0 ? { ...out, layouts } : { ...out, upperLevels: out.upperLevels.map((x, i) => i === lv - 1 ? { ...x, layouts } : x) };
 }
 return out;
}
/** Spaces made of several parts, as if every joint between their parts were open. */
const jointed = (tiles: Tile[]) => connectedSpaces(tiles.map(t => t.autoOpenEdges ? { ...t, openEdges: { left: false, right: false, front: false, back: false, ...t.openEdges, ...Object.fromEntries(Object.entries(t.autoOpenEdges).filter(([, on]) => on)) } } : t));
function movedCells(a: ResolvedZones, b: ResolvedZones, old: Tile[], was: Cells, d: Stack): Cells {
 const byId = new Map(old.map(t => [t.id, t])), { gap } = d.settings, room = Math.max(minSpan(d.settings), jointRoom(d.settings, d.openJoint)), least = minSpan(d.settings);
 const rowsX = b.lengths.length, colsX = b.widths.length;
 /** Where a part sits in its space, and the old part it takes over from. */
 const part = (zoneOf: number[], pieces: number[], oldZoneOf: number[], oldPieces: number[], i: number) => {
  const zone = zoneOf[i], k = i - zoneOf.indexOf(zone), n = pieces[zone], m = oldPieces[zone], first = oldZoneOf.indexOf(zone);
  return { zone, k, n, first, last: first + m - 1, from: first + Math.min(m - 1, Math.floor((k + 0.5) / n * m - 1e-9)) };
 };
 const row = (r: number) => part(b.zoneOfRow, b.piecesY, a.zoneOfRow, a.piecesY, r), col = (c: number) => part(b.zoneOfCol, b.piecesX, a.zoneOfCol, a.piecesX, c);
 const fromId = (r: number, c: number) => `${row(r).from}-${col(c).from}`, gone = new Set(was.excluded), joined = new Set(was.openSeams);
 const out: Cells = { layouts: {}, openSeams: [], excluded: [], groups: was.groups.map(() => []) };
 /** Divider centers of one new part along an axis, from all old parts of its space. */
 const dividers = (axis: Axis, r: number, c: number): number[] => {
  const x = axis === 'x', p = x ? col(c) : row(r), sizes = x ? a.widths : a.lengths, now = x ? b.widths : b.lengths, i = x ? c : r, start = i - p.k;
  const span = (list: number[], at: number, n: number) => list.slice(at, at + n).reduce((sum, v) => sum + v, 0) + (n - 1) * gap;
  const whole = span(sizes, p.first, p.last - p.first + 1), scale = span(now, start, p.n) / whole, lo = p.k ? span(now, start, p.k) + gap : 0, size = now[i];
  const all: number[] = [];
  for (let q = p.first; q <= p.last; q++) {
   const t = byId.get(x ? `${row(r).from}-${q}` : `${q}-${col(c).from}`), offset = q > p.first ? span(sizes, p.first, q - p.first) + gap : 0;
   // One that only made room for the old joint goes back to where the joint was.
   const at = (v: number) => q < p.last && Math.abs(sizes[q] - v - least) < 0.05 ? sizes[q] + gap / 2 : q > p.first && Math.abs(v - room) < 0.05 ? -gap / 2 : v;
   if (t) all.push(...dividerPositions(t, axis).map(v => (offset + at(v)) * scale - lo));
  }
  const at: number[] = [], from = p.k ? room : least, to = size - least;
  for (const v of all) if ((v > -gap / 2 || !p.k) && (v <= size + gap / 2 || p.k === p.n - 1)) { const w = Math.min(to, Math.max(from, v)); if (!at.length || w - at[at.length - 1] >= least - 1e-6) at.push(w); }
  return at.map(v => v / size);
 };
 for (let r = 0; r < rowsX; r++) for (let c = 0; c < colsX; c++) {
  const id = `${r}-${c}`, src = fromId(r, c), t = byId.get(src), pr = row(r), pc = col(c);
  if (gone.has(src)) out.excluded.push(id);
  was.groups.forEach((g, i) => { if (g.includes(src)) out.groups[i].push(id); });
  if (c + 1 < colsX && b.zoneOfCol[c] !== b.zoneOfCol[c + 1] && joined.has(seamKey('x', pr.from, pc.last))) out.openSeams.push(seamKey('x', r, c));
  if (r + 1 < rowsX && b.zoneOfRow[r] !== b.zoneOfRow[r + 1] && joined.has(seamKey('y', pr.last, pc.from))) out.openSeams.push(seamKey('y', r, c));
  if (!t) continue;
  const layout: Layout = { columns: 1, rows: 1 };
  for (const [axis, count, own] of [['x', 'columns', 'xs'], ['y', 'rows', 'ys']] as const) {
   const at = dividers(axis, r, c), even = evenFractions(at.length);
   layout[count] = at.length + 1;
   if (at.some((v, i) => Math.abs(v - even[i]) > 1e-5)) layout[own] = at;
  }
  if (t.layout.bottomless !== undefined) layout.bottomless = t.layout.bottomless;
  // Outer walls taken away by hand: each side looks at the old part that was on that side.
  const edge: [Side, Tile | undefined][] = [['left', byId.get(`${pr.from}-${pc.first}`)], ['right', byId.get(`${pr.from}-${pc.last}`)], ['front', byId.get(`${pr.first}-${pc.from}`)], ['back', byId.get(`${pr.last}-${pc.from}`)]];
  if (edge.some(([, e]) => e?.layout.openWalls)) layout.openWalls = edge.filter(([side, e]) => e && !e.edges?.[side] && openSidesOf(e).includes(side)).map(([side]) => side).sort();
  out.layouts[id] = layout;
 }
 out.groups = out.groups.filter(g => g.length > 1); out.openSeams.sort(); out.excluded.sort();
 return out;
}
/** Most columns ('x') or rows ('y') a layer can have with 20 mm spaces. */
export function maxDivisions(frame: LevelFrame, axis: Axis): number {
 const span = axis === 'x' ? frame.width : frame.length, gap = frame.settings.gap;
 return Math.max(1, Math.min(12, Math.floor((span + gap + 1e-6) / (20 + gap))));
}
export const evenZones = (span: number, gap: number, count: number): number[] => Array(count).fill((span - (count - 1) * gap) / count) as number[];

/** Give a layer `count` equal columns or rows. Cell ids change meaning, so its merges, groups and deleted modules start over; dividers stay where they still fit. */
export function withLayerCount(d: Stack, level: number, axis: Axis, count: number): Stack {
 const { frame, rz } = layerGrid(d, level), s = frame.settings;
 if (count < 1 || count > maxDivisions(frame, axis) || (axis === 'x' ? rz.zonesX : rz.zonesY).length === count) return d;
 const splits = Object.fromEntries(Object.entries(s.jointSplits || {}).filter(([k]) => !k.startsWith(`${axis}:`)));
 let next = withLayerGrid(d, level, {
  [axis === 'x' ? 'zoneWidths' : 'zoneLengths']: evenZones(axis === 'x' ? frame.width : frame.length, s.gap, count),
  jointSplits: Object.keys(splits).length ? splits : undefined,
 });
 next = level === 0 ? { ...next, openSeams: [], excluded: [], groups: [] }
  : { ...next, upperLevels: next.upperLevels.map((u, i) => i === level - 1 ? { ...u, openSeams: [], excluded: undefined, groups: undefined } : u) };
 const built = buildStack(next), height = built.levels[level]?.height ?? d.settings.height;
 const clean = (layouts: Record<string, Layout>) => Object.fromEntries(Object.entries(layouts).filter(([id]) => { const t = built.levelTiles[level]?.find(x => x.id === id); return t && !layoutIssue(t, { ...next.settings, height }); }));
 return pruneUnsupported(level === 0 ? { ...next, layouts: clean(next.layouts) } : { ...next, upperLevels: next.upperLevels.map((u, i) => i === level - 1 ? { ...u, layouts: clean(u.layouts) } : u) }).design;
}
/** Equal columns and rows, keeping their number. */
export function withEvenGrid(d: Stack, level: number): Stack {
 const { frame, rz } = layerGrid(d, level), { gap } = frame.settings;
 if (level === 0) {
  // The automatic grid needs no stored sizes.
  const g = moduleGrid(d.settings, d.connection, d.printer, anyManualOpen(d) ? d.openJoint.floorDepth : 0);
  return withLayerGrid(d, 0, {
   zoneWidths: g.columns === rz.zonesX.length ? undefined : evenZones(frame.width, gap, rz.zonesX.length),
   zoneLengths: g.rows === rz.zonesY.length ? undefined : evenZones(frame.length, gap, rz.zonesY.length), jointSplits: undefined,
  });
 }
 return withLayerGrid(d, level, { zoneWidths: evenZones(frame.width, gap, rz.zonesX.length), zoneLengths: evenZones(frame.length, gap, rz.zonesY.length), jointSplits: undefined });
}
export const isUneven = (rz: ResolvedZones) => rz.hasCustomJointSplits || [rz.zonesX, rz.zonesY].some(z => z.some(v => Math.abs(v - z[0]) > 0.05));

// ── Size of the drawer or shelf, and of the trays in it ──
/** What can be resized as a whole: the space's width, length and (a drawer's) height, and the height of the trays. */
export type SizeOf = 'width' | 'length' | 'drawer' | 'height';
/**
 * A new width or length. Columns or rows the user chose stretch with it, automatic ones are worked out again. A size too
 * small for them (half typed, say) leaves them alone, so they are back once it is large enough.
 */
export function withSpace(d: Stack, key: 'width' | 'length', size: number): Stack {
 const s = d.settings, zones = key === 'width' ? s.zoneWidths ?? s.columnWidths : s.zoneLengths ?? s.rowLengths, span = size - 2 * s.clearance;
 const fitted = zones && span - (zones.length - 1) * s.gap > 0 ? fitZones(zones, span, s.gap) : zones;
 let settings: Settings = key === 'width' ? { ...s, width: size, zoneWidths: fitted, columnWidths: undefined } : { ...s, length: size, zoneLengths: fitted, rowLengths: undefined };
 if (!(span > 0)) return { ...d, settings };
 const { rz } = layerGrid({ ...d, settings }, 0);
 // Spaces past the bed are cut into joined pieces, which need straight walls.
 if ((s.flare ?? 0) > 0 && zones && rz.hasAutoSplit) settings = { ...settings, flare: 0 };
 const next = followSpaces(d, { ...d, settings });
 // Deleted trays that are no longer in the grid; never all of the ones that are.
 const excluded = next.excluded.filter(id => { const [r, c] = id.split('-').map(Number); return r < rz.lengths.length && c < rz.widths.length; });
 return { ...next, excluded: excluded.length >= rz.widths.length * rz.lengths.length ? [] : excluded.length === next.excluded.length ? next.excluded : excluded };
}
const withTrayHeight = (d: Stack, height: number): Stack => {
 const next = { ...d.settings, height };
 return { ...d, settings: { ...next, finish: followFinish(finishable(d.settings) ? d.settings : next, next, buildStack(d).allTiles, d.connection) } };
};
/** One size of the design changed. A lower drawer takes its trays down with it; in a stack, the height of layer `level` takes up the difference. */
export function withSize(d: Stack, of: SizeOf, size: number, level = 0): Stack {
 if (of === 'width' || of === 'length') return withSpace(d, of, size);
 if (of === 'drawer') {
  const next = { ...d, settings: { ...d.settings, drawerHeight: size } };
  return !d.upperLevels.length && size >= 6 && d.settings.height > size - 1 ? withTrayHeight(next, size - 1) : next;
 }
 if (!d.upperLevels.length) return withTrayHeight(d, size);
 const levels = buildStack(d).levels, k = levels[level] ? level : levels.length - 1, height = Math.max(5, Number((levels[k].height + size - totalStackHeight(levels)).toFixed(1)));
 return k === 0 ? withTrayHeight(d, height) : { ...d, upperLevels: d.upperLevels.map((u, i) => i === k - 1 ? { ...u, height } : u) };
}
/** The present value of a size. */
export const sizeOf = (d: Stack, of: SizeOf): number => of === 'drawer' ? d.settings.drawerHeight : of !== 'height' ? d.settings[of] : d.upperLevels.length ? totalStackHeight(buildStack(d).levels) : d.settings.height;

// ── Deleting modules ──
const keep = (groups: string[][] | undefined, gone: Set<string>) => (groups || []).map(g => g.filter(id => !gone.has(id))).filter(g => g.length > 1);
const without = (u: UpperLevel, ids: Iterable<string>): UpperLevel => {
 const gone = new Set([...(u.excluded || []), ...ids]), groups = keep(u.groups, gone);
 const next: UpperLevel = { ...u, excluded: [...gone].sort(), groups };
 if (!gone.size) delete next.excluded;
 if (!groups.length) delete next.groups;
 return next;
};
export type PruneResult = { design: Stack; /** Modules removed because nothing holds them up. */ modules: number; /** Layers removed because they became empty. */ layers: number };
/** Remove upper modules left mostly over empty space, bottom up; a layer with nothing left goes, with every layer on it. */
export function pruneUnsupported(d: Stack): PruneResult {
 let design = d, modules = 0;
 for (let lv = 1; lv <= design.upperLevels.length; lv++) {
  const { levelTiles } = buildStack(design), tiles = levelTiles[lv], below = levelTiles[lv - 1];
  // No tiles at all means the settings themselves are invalid, not that support is missing.
  if (!levelTiles[0].length) break;
  const lost = tiles.filter(t => !isSupported(t, below));
  if (lost.length === tiles.length) {
   const layers = design.upperLevels.length - lv + 1;
   return { design: { ...design, upperLevels: design.upperLevels.slice(0, lv - 1) }, modules: modules + levelTiles.slice(lv).flat().length, layers };
  }
  if (!lost.length) continue;
  modules += lost.length;
  design = { ...design, upperLevels: design.upperLevels.map((u, i) => i === lv - 1 ? without(u, lost.map(t => t.id)) : u) };
 }
 return { design, modules, layers: 0 };
}
export type DeleteResult = PruneResult & { error?: string };
/** Delete modules from one layer, then whatever above can no longer stand. Deleting all of an upper layer removes the layer. */
export function deleteModules(d: Stack, level: number, ids: string[]): DeleteResult {
 const { levelTiles } = buildStack(d), gone = new Set(ids), tiles = levelTiles[level] || [];
 if (!tiles.some(t => gone.has(t.id))) return { design: d, modules: 0, layers: 0 };
 if (tiles.every(t => gone.has(t.id))) {
  if (level === 0) return { design: d, modules: 0, layers: 0, error: 'Keep at least one module on Layer 1.' };
  const res = pruneUnsupported({ ...d, upperLevels: d.upperLevels.filter((_, i) => i !== level - 1) });
  return { ...res, layers: res.layers + 1 };
 }
 return pruneUnsupported(level === 0
  ? { ...d, excluded: [...new Set([...d.excluded, ...ids])].sort(), groups: keep(d.groups, gone) }
  : { ...d, upperLevels: d.upperLevels.map((u, i) => i === level - 1 ? without(u, ids) : u) });
}
/** Ids of a layer's cells (deleted ones included) that the layer below can hold up. */
/** Room for a hand with something in it between two layers, mm. A flat hand still gets in at LOW_GAP. */
export const HAND_GAP = 80;
export const LOW_GAP = 60;
/**
 * A new layer you can live with: a hand fits under it, and in a drawer, which opens at the top, it covers only the back
 * half, so the front of the layer below stays open. On a shelf you reach in from the front, so there it covers everything.
 */
export function newLayer(d: Stack, tiles: Tile[], baseZ: number): { layer: UpperLevel; needs: number } {
 const below = d.upperLevels[d.upperLevels.length - 1], height = Math.max(20, Math.min(35, Math.round(d.settings.height * 0.8)));
 const rows = Math.max(0, ...tiles.map(t => t.row)) + 1, columns = Math.max(0, ...tiles.map(t => t.column)) + 1;
 const away = below || d.settings.place === 'shelf' ? [] : tiles.filter(t => rows > 1 ? t.row < Math.floor(rows / 2) : t.column >= Math.ceil(columns / 2)).map(t => t.id);
 const gone = [...new Set([...(below ? below.excluded ?? [] : d.excluded), ...(away.length < tiles.length ? away : [])])].sort();
 return {
  layer: { id: `L${d.upperLevels.length + 1}`, height, lift: HAND_GAP, layouts: {}, openSeams: [], ...(gone.length ? { excluded: gone } : {}), ...(below?.grid ? { grid: below.grid } : {}) },
  needs: baseZ + HAND_GAP + height + 1,
 };
}

export function supportedCells(frame: LevelFrame, rz: ResolvedZones, below: Tile[] | undefined): Set<string> {
 const cells = [...cellRects(frame, rz)];
 return new Set(cells.filter(([, r]) => !below || isSupported(r, below)).map(([id]) => id));
}

// ── Groups ──
type Merged = { tileIds: string[] }[];
/** Merged space (or single tile) containing `id`: the smallest thing that counts as a module. */
export const moduleIds = (id: string, spaces: Merged): string[] => spaces.find(s => s.tileIds.includes(id))?.tileIds ?? [id];
/** Everything selected with `id`: its group, with merged spaces kept whole. */
export function groupIds(id: string, spaces: Merged, groups: string[][] = []): string[] {
 const out = new Set(moduleIds(id, spaces)), todo = [...out];
 while (todo.length) {
  const cur = todo.pop()!, linked = [...groups.filter(g => g.includes(cur)).flat(), ...moduleIds(cur, spaces)];
  for (const x of linked) if (!out.has(x)) { out.add(x); todo.push(x); }
 }
 return [...out];
}
/** Put modules in one group; they leave any group they were in. */
export function withGroup(groups: string[][], ids: string[]): string[][] {
 const set = new Set(ids);
 return set.size < 2 ? groups : [...keep(groups, set), [...set].sort()];
}
export const withoutGroups = (groups: string[][], ids: string[]): string[][] => groups.filter(g => !g.some(id => ids.includes(id)));

// ── What a click selects: group → module → part ──
export type Pick3D<P> = { ids: string[]; part: P | null };
export type Click<P> = {
 id: string; /** Wall, divider or floor under the pointer. */ part: P | null;
 /** Shift, Ctrl or Cmd: add or remove. */ additive?: boolean; /** Second click of a double-click: go one step deeper. */ deeper?: boolean; /** Ctrl/Cmd+Shift: straight to the part. */ direct?: boolean;
};
const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x));
/**
 * A click takes the whole group. A double-click goes one step deeper: group → module → part. After that, clicks
 * stay at that depth inside the same group or module, and clicking elsewhere starts again from the top.
 */
export function clickSelection<P>(cur: Pick3D<P>, click: Click<P>, spaces: Merged, groups: string[][] = []): Pick3D<P> {
 const unit = moduleIds(click.id, spaces), group = groupIds(click.id, spaces, groups);
 if (click.direct) return { ids: unit, part: click.part };
 if (click.additive) {
  const has = group.every(x => cur.ids.includes(x)), rest = cur.ids.filter(x => !group.includes(x));
  return { ids: has ? (rest.length ? rest : cur.ids) : [...rest, ...group], part: null };
 }
 if (click.deeper) return !sameIds(unit, group) && sameIds(cur.ids, group) ? { ids: unit, part: null } : { ids: unit, part: click.part };
 if (cur.part && sameIds(cur.ids, unit)) return { ids: unit, part: click.part };
 const entered = cur.ids.length < group.length && cur.ids.length > 0 && cur.ids.every(x => group.includes(x));
 return { ids: entered ? unit : group, part: null };
}
/** Esc: part → module → group. */
export function selectionUp<P>(cur: Pick3D<P>, spaces: Merged, groups: string[][] = []): Pick3D<P> | undefined {
 if (cur.part) return { ids: cur.ids, part: null };
 const group = cur.ids.length ? groupIds(cur.ids[0], spaces, groups) : [];
 return cur.ids.length < group.length && cur.ids.every(x => group.includes(x)) ? { ids: group, part: null } : undefined;
}
