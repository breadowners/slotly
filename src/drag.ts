/**
 * Direct manipulation in the 3D view: moving the seam between two module columns/rows, and moving a
 * compartment divider inside one module. Pure math; the only limits are the printer bed (per axis,
 * joint footprint included) and the physical checks the rest of the app already enforces.
 * A plan always carries a valid value to commit plus what the pointer asked for, so the view can show
 * the over-limit request without ever committing it.
 */
import { buildLevels, validate, makeTiles, layoutIssue, dividerFractions, dividerRange, minSpan, trayHeightLimit, withDivider, flareOf, type Axis, type Layout, type Settings, type Tile } from './geometry';
import { axisLimits, connectionErrors, type Connection } from './connections';
import { BED_MARGIN, bedLimits, type Printer } from './printers';
import { layerGrid, sizeOf, withLayerGrid, withSize, type SizeOf, type Stack, type StackPatch } from './stack';
import { defaultOpenJoint, defaultRodConfig, openSeamErrors, placeSpaceDividers, spaceDividerCoords, type LevelGrid, type MergedSpace, type OpenSeam, type OpenSeamJoint, type RodConfig, type UpperLevel } from './levels';

export type EditContext = {
 settings: Settings; layouts: Record<string, Layout>; connection: Connection; printer: Printer;
 openJoint?: OpenSeamJoint; openSeams?: OpenSeam[]; upperLevels?: UpperLevel[]; rodConfig?: RodConfig; excluded?: string[]; /** Layer 1's. */ groups?: string[][];
 /** Layer being edited (absent = 0). `settings` and `layouts` above are that layer's; `base` holds Layer 1's. */
 level?: number; base?: { settings: Settings; layouts: Record<string, Layout> };
};
const stackOf = (ctx: EditContext): Stack => ({
 settings: ctx.base?.settings ?? ctx.settings, layouts: ctx.base?.layouts ?? ctx.layouts, connection: ctx.connection, printer: ctx.printer,
 openSeams: ctx.openSeams ?? [], excluded: ctx.excluded ?? [], groups: ctx.groups ?? [], openJoint: ctx.openJoint ?? defaultOpenJoint, upperLevels: ctx.upperLevels ?? [], rodConfig: ctx.rodConfig ?? defaultRodConfig,
});
const stackIssue = (d: Stack): string | undefined => buildLevels(d.settings, d.layouts, d.connection, d.printer, d.openSeams, d.openJoint, d.upperLevels, d.rodConfig, d.excluded).errors[0];
export type LimitKind = 'bed' | 'tile' | 'min' | 'fit';
/** The binding limit of a drag: `at` is the closest valid value (seam: offset in mm from the start; divider: fraction). `side` is the span that hit it (0 before the handle, 1 after). */
export type Limit = { kind: LimitKind; side: 0 | 1; label: string; message: string; at: number; max?: number };
/** A marker line where a limit sits, in the same units as Limit.at. */
export type Mark = { at: number; kind: LimitKind; label: string };
/** Smallest module, the same rule as gridErrors/validate. */
export const MIN_MODULE = 20;
/** Snap steps in mm: fine by default, coarse with Shift; Alt drags freely. */
export const SNAP = { fine: 0.5, coarse: 5 };
export const snapStep = (mods: { shiftKey?: boolean; altKey?: boolean }) => mods.altKey ? 0 : mods.shiftKey ? SNAP.coarse : SNAP.fine;
export const snapTo = (v: number, step: number) => step > 0 ? Math.round(v / step) * step : v;
const n1 = (v: number) => Number(v.toFixed(1)).toString();
const EPS = 1e-9;

/** Module sizes along an axis: column widths ('x') or row lengths ('y'). */
export const moduleSizes = (tiles: Tile[], axis: Axis) => axis === 'x' ? tiles.filter(t => t.row === 0).map(t => t.width) : tiles.filter(t => t.column === 0).map(t => t.length);
/** Start of module `index` along the axis, drawer coordinates. */
export const moduleStart = (s: Settings, sizes: number[], index: number) => s.clearance + sizes.slice(0, index).reduce((a, b) => a + b, 0) + index * s.gap;
/** Middle of the gap between module `index` and `index + 1`, drawer coordinates. */
export const seamAt = (s: Settings, sizes: number[], index: number) => moduleStart(s, sizes, index + 1) - s.gap / 2;
/** Largest body size per module along the axis: the per-axis bed limit (or the smaller maximum tile size), minus the joint tab on every module that carries one (all but the last). */
export function bodyLimits(s: Settings, c: Connection, p: Printer, axis: Axis, count: number): number[] {
 const lim = axisLimits(s, p, c)[axis], joint = c.type !== 'none' ? c.depth + s.gap : 0;
 return Array.from({ length: count }, (_, i) => lim - (i < count - 1 ? joint : 0));
}
/** 'tile' when the user's maximum tile size, not the bed, sets this axis's limit. */
const limitSource = (s: Settings, c: Connection, p: Printer, axis: Axis): 'bed' | 'tile' => axisLimits(s, p, c)[axis] >= s.maxTile - EPS && s.maxTile < bedLimits(p).long - EPS ? 'tile' : 'bed';
const overLabel = (kind: 'bed' | 'tile', p: Printer, max: number) => kind === 'bed' ? `EXCEEDS ${p.name.toUpperCase()} BED (MAX ${n1(max)} mm)` : `EXCEEDS MAX TILE SIZE (MAX ${n1(max)} mm)`;
const minLabel = `BELOW MIN ${MIN_MODULE} mm`;
/** Short callout label for a fit message from layoutIssue/connectionErrors. */
export const fitLabel = (message: string) => /receiver|joint/i.test(message) ? 'NO ROOM FOR JOINT' : /flare/i.test(message) ? 'FLARE NEEDS MORE FLOOR' : /narrow/i.test(message) ? 'COMPARTMENT TOO NARROW' : 'DOES NOT FIT';

/** First physical problem with these module sizes (compartments, flared floor, joints) in the modules next to the seam. */
export function seamIssue(ctx: EditContext, axis: Axis, index: number, sizes: number[]): string | undefined {
 const { settings, layouts, connection: c, printer: p } = ctx, s = { ...settings, [axis === 'x' ? 'columnWidths' : 'rowLengths']: sizes };
 const invalid = validate(s, p)[0]; if (invalid) return invalid;
 const tiles = makeTiles(s, layouts, c, p); if (!tiles.length) return 'These module sizes do not fit.';
 const near = tiles.filter(t => { const k = axis === 'x' ? t.column : t.row; return k === index || k === index + 1; });
 return near.map(t => layoutIssue(t, s)).find(Boolean) || connectionErrors(s, c, near, p)[0];
}
/** Largest step from `ok` toward `bad` that passes `fits` (bisection, then rounded toward `ok` to 0.01). */
function backOff(fits: (v: number) => boolean, ok: number, bad: number, round = 100): number {
 for (let k = 0; k < 40; k++) { const m = (ok + bad) / 2; if (fits(m)) ok = m; else bad = m; }
 const r = (bad > ok ? Math.floor : Math.ceil)(ok * round) / round;
 return fits(r) ? r : ok;
}

export type SeamPlan = {
 /** Sizes to commit: always valid. */ sizes: number[];
 /** The two adjacent sizes the pointer asks for (may be over a limit). */ requested: [number, number];
 /** Per-span callout error for the requested sizes. */ errors: [string | undefined, string | undefined];
 /** Optional per-span info badge (e.g. auto-tiled into 2 pieces with floor dovetails). */ notes?: [string | undefined, string | undefined];
 limit?: Limit; marks: Mark[];
};
/**
 * Move the seam after module `index` by `delta` mm from `start` sizes: module index grows, index + 1 shrinks, the sum stays.
 * Bounded by the printer bed per axis (joint footprint included), the 20 mm module minimum, then every compartment/joint fit check.
 */
export function planSeam(ctx: EditContext, axis: Axis, index: number, start: number[], delta: number): SeamPlan {
 const { settings: s, connection: c, printer: p } = ctx, lim = bodyLimits(s, c, p, axis, start.length), source = limitSource(s, c, p, axis);
 const a = start[index], b = start[index + 1], requested: [number, number] = [a + delta, b - delta];
 const bedHi = lim[index] - a, bedLo = b - lim[index + 1], minHi = b - MIN_MODULE, minLo = MIN_MODULE - a;
 const hi = Math.min(bedHi, minHi), lo = Math.max(bedLo, minLo);
 const sizesAt = (d: number) => start.map((v, i) => i === index ? a + d : i === index + 1 ? b - d : v);
 const errors: SeamPlan['errors'] = [undefined, undefined], marks: Mark[] = [];
 const span = (side: 0 | 1) => {
  const v = requested[side], max = lim[index + side];
  if (v > max + EPS) { errors[side] = overLabel(source, p, max); marks.push({ at: side ? bedLo : bedHi, kind: source, label: source === 'bed' ? 'BED LIMIT' : 'TILE LIMIT' }); }
  else if (v < MIN_MODULE - EPS) { errors[side] = minLabel; marks.push({ at: side ? minHi : minLo, kind: 'min', label: `MIN ${MIN_MODULE} mm` }); }
 };
 span(0); span(1);
 let d = lo > hi ? 0 : Math.min(hi, Math.max(lo, delta)), limit: Limit | undefined;
 if (delta > hi + EPS || delta < lo - EPS) {
  const grow = delta > 0, side: 0 | 1 = grow ? (bedHi <= minHi ? 0 : 1) : (bedLo >= minLo ? 1 : 0), over = grow ? bedHi <= minHi : bedLo >= minLo;
  const max = lim[index + side], joint = c.type !== 'none' && index + side < start.length - 1;
  limit = over
   ? { kind: source, side, at: d, max, label: errors[side] || overLabel(source, p, max), message: source === 'bed' ? `Module limited to ${n1(max)} mm: the ${p.name} bed is ${p.width} × ${p.length} mm with a ${BED_MARGIN} mm margin${joint ? `, and its ${n1(c.depth + s.gap)} mm joint tab counts too` : ''}.` : `Module limited to ${n1(max)} mm by the maximum tile size. Raise it (up to the ${p.name} bed) for larger modules.` }
   : { kind: 'min', side, at: d, label: minLabel, message: `Module limited to ${MIN_MODULE} mm, the smallest printable module.` };
 }
 const fits = (x: number) => !seamIssue(ctx, axis, index, sizesAt(x));
 if (!fits(d)) {
  const far = d;
  d = fits(0) ? backOff(fits, 0, d) : 0;
  // Name the check that binds just past the stop, not whatever fails further out.
  const message = seamIssue(ctx, axis, index, sizesAt(d + Math.sign(far - d) * 0.02)) || seamIssue(ctx, axis, index, sizesAt(far))!;
  const side: 0 | 1 = delta >= 0 ? 1 : 0, label = fitLabel(message);
  if (!errors[side]) errors[side] = label;
  marks.push({ at: d, kind: 'fit', label: 'FIT LIMIT' });
  limit = { kind: 'fit', side, at: d, label, message: `Module stopped at ${n1(sizesAt(d)[index + side])} mm. ${message}` };
 }
 return { sizes: sizesAt(d), requested, errors, limit, marks };
}

/**
 * Free user-zone seam drag: moves the divider between two adjacent spaces without a hard printer-bed
 * wall. Whenever a space grows larger than the printer bed, it automatically tiles into printable
 * pieces joined by open-seam floor dovetails + vertical wall-end locks.
 */
export function planZoneSeam(ctx: EditContext, axis: Axis, index: number, start: number[], delta: number): SeamPlan {
 const stack = stackOf(ctx), level = ctx.level ?? 0;
 const a = start[index], b = start[index + 1], requested: [number, number] = [a + delta, b - delta];
 const minHi = b - MIN_MODULE, minLo = MIN_MODULE - a;
 const sizesAt = (d: number) => start.map((v, i) => i === index ? a + d : i === index + 1 ? b - d : v);
 const errors: SeamPlan['errors'] = [undefined, undefined], marks: Mark[] = [];
 if (requested[0] < MIN_MODULE - EPS) { errors[0] = minLabel; marks.push({ at: minLo, kind: 'min', label: `MIN ${MIN_MODULE} mm` }); }
 if (requested[1] < MIN_MODULE - EPS) { errors[1] = minLabel; marks.push({ at: minHi, kind: 'min', label: `MIN ${MIN_MODULE} mm` }); }

 let d = minLo > minHi ? 0 : Math.min(minHi, Math.max(minLo, delta)), limit: Limit | undefined;
 if (delta > minHi + EPS || delta < minLo - EPS) {
  const side: 0 | 1 = delta > 0 ? 1 : 0;
  limit = { kind: 'min', side, at: d, label: minLabel, message: `Space limited to ${MIN_MODULE} mm, the smallest printable size.` };
 }

 const zoneKey = axis === 'x' ? 'zoneWidths' : 'zoneLengths';
 const issueAt = (x: number): string | undefined => {
  const next = withLayerGrid(stack, level, { [zoneKey]: sizesAt(x) });
  return stackIssue((next.settings.flare ?? 0) > 0 && layerGrid(next, level).rz.hasAutoSplit ? { ...next, settings: { ...next.settings, flare: 0 } } : next);
 };
 const fits = (x: number) => !issueAt(x);
 if (!fits(d)) {
  const far = d;
  d = fits(0) ? backOff(fits, 0, d) : 0;
  const message = issueAt(d + Math.sign(far - d) * 0.02) || issueAt(far) || 'Does not fit.';
  const side: 0 | 1 = delta >= 0 ? 1 : 0, label = fitLabel(message);
  if (!errors[side]) errors[side] = label;
  marks.push({ at: d, kind: 'fit', label: 'FIT LIMIT' });
  limit = { kind: 'fit', side, at: d, label, message: `Space stopped at ${n1(sizesAt(d)[index + side])} mm. ${message}` };
 }

 const committed = sizesAt(d);
 const { rz } = layerGrid(withLayerGrid(stack, level, { [zoneKey]: committed }), level);
 const pcs = axis === 'x' ? rz.piecesX : rz.piecesY;
 const notes: [string | undefined, string | undefined] = [
  pcs[index] > 1 ? `prints in ${pcs[index]} pieces` : undefined,
  pcs[index + 1] > 1 ? `prints in ${pcs[index + 1]} pieces` : undefined,
 ];
 return { sizes: committed, requested, errors, notes, limit, marks };
}

export type JointSeamPlan = SeamPlan & {
 /** Sorted split fractions (0..1) of the zone's usable span to store in settings.jointSplits[key]. */
 fractions: number[];
};

/**
 * Constrained drag of an auto-tiled open-seam joint inside an oversized zone.
 * Enforces every manufacturing constraint: printer bed limit on both pieces (including the floor
 * dovetail tab on the male piece), minimum piece size for floor dovetail sockets, and divider/joint clearance.
 */
export function planJointSeam(
 ctx: EditContext,
 axis: Axis,
 zoneIndex: number,
 splitIndex: number,
 startPieces: number[],
 delta: number,
): JointSeamPlan {
 const { connection: c, printer: p, openJoint = defaultOpenJoint } = ctx, stack = stackOf(ctx), level = ctx.level ?? 0;
 const { frame, rz: rz0 } = layerGrid(stack, level), s = frame.settings;
 const limAxis = axisLimits(s, p, c)[axis], source = limitSource(s, c, p, axis);
 const closedExt = c.type !== 'none' ? c.depth + s.gap : 0;
 const openExt = openJoint.floorDepth + s.gap;
 const zoneCount = (axis === 'x' ? rz0.zonesX : rz0.zonesY).length;
 const k = startPieces.length;
 // The joint can keep its wall, and then has the joints of a wall.
 const jointExt = Math.max(openExt, closedExt);
 const maxA = limAxis - jointExt;
 const maxB = limAxis - (splitIndex + 1 < k - 1 ? jointExt : zoneIndex < zoneCount - 1 ? closedExt : 0);
 const minPiece = Math.max(MIN_MODULE, openJoint.floorDepth + openJoint.tolerance + s.wall + 4);

 const a = startPieces[splitIndex], b = startPieces[splitIndex + 1];
 const requested: [number, number] = [a + delta, b - delta];
 const bedHi = maxA - a, bedLo = b - maxB, minHi = b - minPiece, minLo = minPiece - a;
 const hi = Math.min(bedHi, minHi), lo = Math.max(bedLo, minLo);
 const piecesAt = (d: number) => startPieces.map((v, i) => i === splitIndex ? a + d : i === splitIndex + 1 ? b - d : v);
 const usable = startPieces.reduce((n, v) => n + v, 0);
 const fractionsOf = (pcs: number[]) => {
  const out: number[] = [];
  let acc = 0;
  for (let i = 0; i < pcs.length - 1; i++) { acc += pcs[i]; out.push(acc / usable); }
  return out;
 };

 const errors: SeamPlan['errors'] = [undefined, undefined], marks: Mark[] = [];
 const checkSide = (side: 0 | 1) => {
  const v = requested[side], max = side === 0 ? maxA : maxB;
  if (v > max + EPS) { errors[side] = overLabel(source, p, max); marks.push({ at: side ? bedLo : bedHi, kind: source, label: source === 'bed' ? 'BED LIMIT' : 'TILE LIMIT' }); }
  else if (v < minPiece - EPS) { errors[side] = `BELOW MIN ${n1(minPiece)} mm`; marks.push({ at: side ? minHi : minLo, kind: 'min', label: `MIN ${n1(minPiece)} mm` }); }
 };
 checkSide(0); checkSide(1);

 let d = lo > hi ? 0 : Math.min(hi, Math.max(lo, delta)), limit: Limit | undefined;
 if (delta > hi + EPS || delta < lo - EPS) {
  const grow = delta > 0, side: 0 | 1 = grow ? (bedHi <= minHi ? 0 : 1) : (bedLo >= minLo ? 1 : 0), over = grow ? bedHi <= minHi : bedLo >= minLo;
  const max = side === 0 ? maxA : maxB;
  limit = over
   ? { kind: source, side, at: d, max, label: errors[side] || overLabel(source, p, max), message: `Joint seam limited to ${n1(max)} mm: piece plus its ${n1(jointExt)} mm joint must fit the ${p.name} bed.` }
   : { kind: 'min', side, at: d, label: `BELOW MIN ${n1(minPiece)} mm`, message: `Joint seam limited to ${n1(minPiece)} mm so the joint fits.` };
 }

 const key = `${axis}:${zoneIndex}`;
 const issueAt = (x: number): string | undefined => {
  const fr = fractionsOf(piecesAt(x));
  return stackIssue(withLayerGrid(stack, level, { jointSplits: { ...(s.jointSplits || {}), [key]: fr } }));
 };
 const fits = (x: number) => !issueAt(x);
 if (!fits(d)) {
  const far = d;
  d = fits(0) ? backOff(fits, 0, d) : 0;
  const message = issueAt(d + Math.sign(far - d) * 0.02) || issueAt(far) || 'Does not fit.';
  const side: 0 | 1 = delta >= 0 ? 1 : 0, label = fitLabel(message);
  if (!errors[side]) errors[side] = label;
  marks.push({ at: d, kind: 'fit', label: 'FIT LIMIT' });
  limit = { kind: 'fit', side, at: d, label, message: `Joint seam stopped at ${n1(piecesAt(d)[splitIndex + side])} mm. ${message}` };
 }

 const committed = piecesAt(d);
 return { sizes: committed, fractions: fractionsOf(committed), requested, errors, limit, marks };
}

export type EdgePlan = {
 /** Footprint change to commit: always valid. */ grid: Pick<LevelGrid, 'width' | 'length' | 'x' | 'y'>;
 /** Committed footprint along the axis, drawer mm. */ span: [number, number];
 /** Drawer coordinate the pointer asks for. */ requested: number;
 errors: [string | undefined, string | undefined]; limit?: Limit; marks: Mark[];
};
/** Resize a stacked layer by dragging its low (0) or high (1) outer edge by `delta` mm; its columns or rows scale with it. */
export function planLayerEdge(ctx: EditContext, axis: Axis, side: 0 | 1, delta: number): EdgePlan {
 const stack = stackOf(ctx), level = ctx.level ?? 0, { frame, rz } = layerGrid(stack, level), isX = axis === 'x', { clearance, gap } = frame.settings;
 const full = (isX ? stack.settings.width : stack.settings.length) - 2 * clearance, from = isX ? frame.dx : frame.dy, to = from + (isX ? frame.width : frame.length);
 const count = (isX ? rz.zonesX : rz.zonesY).length, least = Math.min(to - from, count * MIN_MODULE + (count - 1) * gap);
 const start = side ? to : from, lo = side ? from + least : 0, hi = side ? full : to - least, want = start + delta;
 const spanAt = (at: number): [number, number] => side ? [from, at] : [at, to];
 const gridAt = (at: number): EdgePlan['grid'] => {
  const [u0, u1] = spanAt(at), whole = u0 < 1e-6 && u1 > full - 1e-6, size = whole ? undefined : u1 - u0, pos = u0 < 1e-6 ? undefined : u0;
  return isX ? { width: size, x: pos } : { length: size, y: pos };
 };
 let at = Math.min(hi, Math.max(lo, want)), limit: Limit | undefined;
 const errors: EdgePlan['errors'] = [undefined, undefined], marks: Mark[] = [], name = `Layer ${level + 1}`;
 // Reaching the drawer's edge is the normal way to end a drag, not an error.
 if (side ? want < lo - EPS : want > hi + EPS) {
  errors[0] = `BELOW MIN ${n1(least)} mm`; marks.push({ at: at - start, kind: 'min', label: `MIN ${n1(least)} mm` });
  limit = { kind: 'min', side, at: at - start, label: errors[0], message: `${name} stopped at ${n1(least)} mm: each of its ${count} ${isX ? 'columns' : 'rows'} needs ${MIN_MODULE} mm. Use fewer to go smaller.` };
 }
 const issueAt = (v: number) => stackIssue(withLayerGrid(stack, level, gridAt(v))), fits = (v: number) => !issueAt(v);
 if (!fits(at)) {
  const far = at; at = fits(start) ? backOff(fits, start, at) : start;
  const message = issueAt(at + Math.sign(far - at) * 0.02) || issueAt(far) || 'Does not fit.';
  errors[0] = fitLabel(message); marks.push({ at: at - start, kind: 'fit', label: 'FIT LIMIT' });
  limit = { kind: 'fit', side, at: at - start, label: errors[0], message: `${name} stopped at ${n1(spanAt(at)[1] - spanAt(at)[0])} mm. ${message}` };
 }
 const [u0, u1] = spanAt(at);
 return { grid: gridAt(at), span: [u0 + clearance, u1 + clearance], requested: want + clearance, errors, limit, marks };
}

export type SizePlan = {
 /** Size to commit, mm: always valid. */ size: number; /** What changes in the design for it. */ design: StackPatch;
 /** Size the pointer asks for. */ requested: number;
 errors: [string | undefined, string | undefined]; limit?: Limit; marks: Mark[];
};
/** Snap steps for whole sizes: nobody measures a drawer to half a millimetre. */
export const sizeStep = (mods: { shiftKey?: boolean; altKey?: boolean }) => Math.max(snapStep(mods), mods.altKey ? 0 : 1);
/** The size a drag of the drawer (or shelf), or of the height of the trays, starts from. */
export const startSize = (ctx: EditContext, of: SizeOf) => sizeOf(stackOf(ctx), of);
/** Resize the drawer, the shelf or the trays as a whole to `want` mm, stopping at the closest size at which everything still fits. */
export function planSize(ctx: EditContext, of: SizeOf, want: number): SizePlan {
 const stack = stackOf(ctx), level = ctx.level ?? 0, start = sizeOf(stack, of), { clearance, gap } = stack.settings, single = !stack.upperLevels.length;
 const at = (v: number) => withSize(stack, of, v, level), issueAt = (v: number) => stackIssue(at(v)), fits = (v: number) => !issueAt(v);
 const zones = of === 'width' ? stack.settings.zoneWidths : of === 'length' ? stack.settings.zoneLengths : undefined;
 // Where the simple rules stop it. Joints, compartments and flared walls can stop it earlier (below).
 const lo = of === 'drawer' ? single ? 6 : sizeOf(stack, 'height') + 1 : of === 'height' ? single ? 5 : 0
  : Math.max(20, zones ? MIN_MODULE * zones.reduce((a, b) => a + b, 0) / Math.min(...zones) + (zones.length - 1) * gap : 0) + 2 * clearance;
 const hi = of === 'height' && single ? trayHeightLimit(stack.settings, stack.printer) : Infinity, up = (v: number) => Math.ceil(v * 10 - 1e-6) / 10;
 let size = Math.min(hi, Math.max(up(lo), want));
 const errors: SizePlan['errors'] = [undefined, undefined]; let limit: Limit | undefined;
 if (!fits(size)) size = fits(start) ? backOff(fits, start, size, 10) : start;
 if (Math.abs(size - want) > 1e-6) {
  // The rule that binds just past the stop, not whatever fails further out.
  const message = issueAt(size + Math.sign(want - size) * 0.11) || issueAt(want) || 'Does not fit.', label = fitLabel(message);
  errors[0] = label; limit = { kind: 'fit', side: 0, at: size, label, message: `Stopped at ${n1(size)} mm. ${message}` };
 }
 const { settings, layouts, openSeams, excluded, groups, upperLevels } = at(size);
 return { size, design: { settings, layouts, openSeams, excluded, groups, upperLevels }, requested: want, errors, limit, marks: [] };
}

/** Clear openings (top, inside the walls) of every compartment along the axis for these divider fractions. */
export function openings(tile: Tile, s: Settings, axis: Axis, fractions = dividerFractions(tile.layout, axis)): number[] {
 const size = axis === 'x' ? tile.width : tile.length, f = flareOf(tile, s), [lo, hi] = axis === 'x' ? ['left', 'right'] as const : ['front', 'back'] as const;
 const b = [0, ...fractions.map(v => v * size), size];
 return b.slice(1).map((v, k) => v - b[k] - (k === 0 ? f.wall(lo) : s.wall / 2) - (k === b.length - 2 ? f.wall(hi) : s.wall / 2));
}
export type DividerPlan = {
 /** Layout to commit: always valid. */ layout: Layout; fraction: number;
 /** Fraction the pointer asks for, kept between the neighbors. */ requested: number;
 errors: [string | undefined, string | undefined]; limit?: Limit; marks: Mark[];
};
/** Move divider `index` of a module to `fraction`, limited by the minimum opening, the flare floor and the joint receivers. */
export function planDivider(ctx: EditContext, tile: Tile, axis: Axis, index: number, fraction: number): DividerPlan {
 const { settings: s, connection: c, printer: p } = ctx, f = dividerFractions(tile.layout, axis), size = axis === 'x' ? tile.width : tile.length;
 const gap = 1e-3, lo = (index ? f[index - 1] : 0) + gap, hi = (index < f.length - 1 ? f[index + 1] : 1) - gap;
 const requested = Math.min(hi, Math.max(lo, Number.isFinite(fraction) ? fraction : f[index]));
 const issueAt = (x: number) => { const t = { ...tile, layout: withDivider(tile.layout, axis, index, x) }; return layoutIssue(t, s) || connectionErrors(s, c, [t], p)[0] || openSeamErrors(s, ctx.openJoint || defaultOpenJoint, [t], p)[0]; };
 const [min, max] = dividerRange(tile, s, axis, index);
 let at = min > max ? f[index] : Math.min(max, Math.max(min, requested));
 if (issueAt(at)) at = issueAt(f[index]) ? f[index] : backOff(x => !issueAt(x), f[index], at, 1e6);
 const errors: DividerPlan['errors'] = [undefined, undefined], marks: Mark[] = [];
 let limit: Limit | undefined;
 if (Math.abs(requested - at) * size > 1e-6) {
  const side: 0 | 1 = requested < at ? 0 : 1, message = issueAt(at + Math.sign(requested - at) * Math.min(Math.abs(requested - at), 0.02 / size)) || issueAt(requested) || 'This position does not fit.', label = fitLabel(message);
  errors[side] = label; marks.push({ at, kind: 'fit', label: 'MIN OPENING' });
  limit = { kind: 'fit', side, at, label, message: `Divider stopped at ${n1(at * size)} mm. ${message}` };
 }
 return { layout: withDivider(tile.layout, axis, index, at), fraction: at, requested, errors, limit, marks };
}

export type SpaceDividerPlan = {
 /** Per-tile layouts to commit across the entire merged wall-bounded cell. */ layouts: Record<string, Layout>;
 /** Committed global coordinate along `axis`, mm. */ position: number;
 /** Requested global coordinate along `axis`, mm. */ requested: number;
 /** Neighboring wall/divider global bounds [prev, next], mm. */ bounds: [number, number];
 /** True clear openings [left/front, right/back] inside the wall-bounded cell, mm. */ openings: [number, number];
 errors: [string | undefined, string | undefined];
 limit?: Limit;
 marks: Mark[];
};

/**
 * Move divider `index` inside a merged wall-bounded cell to `targetPos` (drawer-space mm).
 * Operates from outer wall to outer wall: seamlessly hops across internal open floor-joint seams
 * and measures true compartment openings between the cell's actual walls and dividers.
 */
export function planSpaceDivider(
 ctx: EditContext,
 space: MergedSpace,
 axis: Axis,
 index: number,
 targetPos: number,
): SpaceDividerPlan {
 const { settings: s, layouts, connection: c, printer: p, openJoint = defaultOpenJoint } = ctx;
 const isX = axis === 'x';
 const coords = spaceDividerCoords(space, axis);
 const u0 = Math.min(...space.tiles.map(t => isX ? t.x : t.y));
 const u1 = Math.max(...space.tiles.map(t => (isX ? t.x : t.y) + (isX ? t.width : t.length)));
 const cur = coords[index] ?? (u0 + u1) / 2;
 const prevBound = index > 0 ? coords[index - 1] : u0;
 const nextBound = index < coords.length - 1 ? coords[index + 1] : u1;
 const m = minSpan(s);
 const requested = Math.min(nextBound - 0.1, Math.max(prevBound + 0.1, Number.isFinite(targetPos) ? targetPos : cur));
 const minAt = prevBound + m, maxAt = nextBound - m;
 const clamped = minAt > maxAt ? cur : Math.min(maxAt, Math.max(minAt, requested));

 const tryAt = (pos: number) => {
  const targets = coords.map((v, i) => i === index ? pos : v);
  return placeSpaceDividers(space, axis, targets, s, openJoint, layouts, p, c);
 };
 let res = tryAt(clamped);
 if (!res) {
  // Back off toward current position if an outer-wall closed joint blocks this spot
  const ok = (x: number) => !!tryAt(x);
  const safe = ok(cur) ? backOff(ok, cur, clamped, 1e3) : cur;
  res = tryAt(safe) || { layouts: Object.fromEntries(space.tiles.map(t => [t.id, layouts[t.id] ?? t.layout])), placed: coords };
 }
 const at = res.placed[index] ?? cur;
 const leftFace = index === 0 ? u0 + s.wall : prevBound + s.wall / 2;
 const rightFace = index === coords.length - 1 ? u1 - s.wall : nextBound - s.wall / 2;
 const open0 = Math.max(0, (at - s.wall / 2) - leftFace);
 const open1 = Math.max(0, rightFace - (at + s.wall / 2));

 const errors: SpaceDividerPlan['errors'] = [undefined, undefined], marks: Mark[] = [];
 let limit: Limit | undefined;
 if (requested < minAt - 1e-4) {
  errors[0] = 'MIN OPENING';
  marks.push({ at: minAt, kind: 'fit', label: 'MIN OPENING' });
  limit = { kind: 'fit', side: 0, at: minAt, label: 'MIN OPENING', message: `Divider stopped at ${n1(at - u0)} mm so the compartment keeps at least ${n1(m - 1.5 * s.wall)} mm clear opening.` };
 } else if (requested > maxAt + 1e-4) {
  errors[1] = 'MIN OPENING';
  marks.push({ at: maxAt, kind: 'fit', label: 'MIN OPENING' });
  limit = { kind: 'fit', side: 1, at: maxAt, label: 'MIN OPENING', message: `Divider stopped at ${n1(at - u0)} mm so the compartment keeps at least ${n1(m - 1.5 * s.wall)} mm clear opening.` };
 }

 return { layouts: res.layouts, position: at, requested, bounds: [prevBound, nextBound], openings: [open0, open1], errors, limit, marks };
}
