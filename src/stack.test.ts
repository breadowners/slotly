import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildLevels, cellRects, defaults, levelFrame, startSettings, tileGeometry, type Settings, type Tile } from './geometry';
import { defaultConnection, type Connection } from './connections';
import { defaultPrinter } from './printers';
import { defaultOpenJoint, defaultRodConfig, isSupported, seamKey, supportShare, type RodPlacement, type UpperLevel } from './levels';
import { finishPreset } from './finish';
import { analyzeStack, startingRods } from './structure';
import { planJointSeam, planLayerEdge, planZoneSeam, type EditContext } from './drag';
import { LATEST_PROJECT_VERSION, PROJECT_VERSION, parseProject, serializeProject } from './project';
import { baseGrid, buildStack, clickSelection, deleteModules, groupIds, HAND_GAP, layerGrid, maxDivisions, newLayer, pruneUnsupported, selectionUp, supportedCells, withEvenGrid, withGroup, withLayerCount, withLayerGrid, withoutGroups, type Pick3D, type Stack } from './stack';

function watertight(g: THREE.BufferGeometry, label: string) {
 const p = g.getAttribute('position'), edges = new Map<string, [number, number]>();
 let volume = 0;
 const v = (i: number) => new THREE.Vector3(p.getX(i), p.getY(i), p.getZ(i)), key = (a: THREE.Vector3) => a.toArray().map(n => n.toFixed(4)).join(',');
 for (let i = 0; i < p.count; i += 3) {
  const t = [v(i), v(i + 1), v(i + 2)];
  volume += t[0].dot(t[1].clone().cross(t[2])) / 6;
  for (let k = 0; k < 3; k++) {
   const a = key(t[k]), b = key(t[(k + 1) % 3]); assert.notEqual(a, b, `${label}: degenerate edge`);
   const id = a < b ? `${a}|${b}` : `${b}|${a}`, e = edges.get(id) || [0, 0]; e[0]++; e[1] += a < b ? 1 : -1; edges.set(id, e);
  }
 }
 for (const [e, [n, d]] of edges) assert.ok(n === 2 && d === 0, `${label}: open edge ${e} (${n}, ${d})`);
 assert.ok(volume > 0, label);
}
/** Number of separate solids (connected through shared vertices). */
function shells(g: THREE.BufferGeometry) {
 const p = g.getAttribute('position'), parent = new Map<string, string>();
 const find = (a: string): string => { let r = a; while (parent.get(r) !== r) r = parent.get(r)!; while (parent.get(a) !== r) { const n = parent.get(a)!; parent.set(a, r); a = n; } return r; };
 for (let i = 0; i < p.count; i += 3) { const k = [0, 1, 2].map(j => [p.getX(i + j), p.getY(i + j), p.getZ(i + j)].map(n => n.toFixed(4)).join(',')); for (const x of k) if (!parent.has(x)) parent.set(x, x); for (const x of k.slice(1)) parent.set(find(x), find(k[0])); }
 return new Set([...parent.keys()].map(find)).size;
}
/** Rods stand in a socket of one module on each layer, every boss is inside its module, and holes never break into each other. */
function rodsSeated(d: Stack, label: string) {
 const b = buildStack(d);
 for (const r of b.rods) for (const [lv, end] of [[r.levelBelow, 'topDepth'], [r.levelAbove, 'bottomDepth']] as const) {
  const host = b.levelTiles[lv].filter(t => t.sockets?.some(k => k[end] > 0 && Math.hypot(t.x + k.x - r.x, t.y + k.y - r.y) < 1e-3));
  assert.equal(host.length, 1, `${label}: ${r.label} sits in one module of L${lv + 1}`);
 }
 for (const t of b.allTiles) for (const [i, k] of (t.sockets || []).entries()) {
  assert.ok(k.x - k.bossR > -1e-6 && k.y - k.bossR > -1e-6 && k.x + k.bossR < t.width + 1e-6 && k.y + k.bossR < t.length + 1e-6, `${label}: boss inside module`);
  for (const o of t.sockets!.slice(i + 1)) assert.ok(Math.hypot(o.x - k.x, o.y - k.y) >= 2 * k.holeR + 1, `${label}: holes apart`);
 }
 return b;
}
const big: Settings = { ...defaults, width: 420, length: 500, drawerHeight: 386.6, height: 40, maxTile: 180 };
const layer = (over: Partial<UpperLevel> = {}): UpperLevel => ({ id: 'L1', height: 35, lift: 120, layouts: {}, openSeams: [], ...over });
const stack = (over: Partial<Stack> = {}): Stack => ({ settings: big, layouts: {}, connection: defaultConnection, printer: defaultPrinter, openSeams: [], excluded: [], groups: [], openJoint: defaultOpenJoint, upperLevels: [layer()], rodConfig: defaultRodConfig, ...over });
const widths = (tiles: Tile[]) => tiles.filter(t => t.row === tiles[0].row).map(t => +t.width.toFixed(3));

test('layers have their own sizes: editing one never moves the other', () => {
 const d = stack(), before = buildStack(d);
 assert.deepEqual(widths(before.levelTiles[0]), widths(before.levelTiles[1]), 'A new layer starts on the same grid');
 const z = layerGrid(d, 0).rz.zonesX, moved = [z[0] + 30, z[1] - 30, ...z.slice(2)];
 // Upper layer.
 const up = withLayerGrid(d, 1, { zoneWidths: moved }), b1 = buildStack(up);
 assert.deepEqual(b1.errors, []); assert.deepEqual(widths(b1.levelTiles[0]), widths(before.levelTiles[0])); assert.equal(b1.levelTiles[1][0].width, moved[0]);
 assert.equal(up.settings, d.settings, 'The base is untouched');
 // Base layer.
 const down = withLayerGrid(d, 0, { zoneWidths: moved }), b0 = buildStack(down);
 assert.deepEqual(b0.errors, []); assert.equal(b0.levelTiles[0][0].width, moved[0]); assert.deepEqual(widths(b0.levelTiles[1]), widths(before.levelTiles[1]));
 rodsSeated(up, 'upper'); rodsSeated(down, 'base');
});
test('a layer can be smaller than the drawer, sit anywhere in it, and follow a drawer resize without losing its size', () => {
 const d = withLayerGrid(stack(), 1, { width: 250, length: 300, x: 100, y: 60 }), b = rodsSeated(d, 'small layer');
 assert.deepEqual(b.errors, []);
 const t = b.levelTiles[1], x0 = Math.min(...t.map(k => k.x)), x1 = Math.max(...t.map(k => k.x + k.width)), y0 = Math.min(...t.map(k => k.y)), y1 = Math.max(...t.map(k => k.y + k.length));
 assert.ok(Math.abs(x0 - 102) < 1e-6 && Math.abs(x1 - 352) < 1e-6 && Math.abs(y0 - 62) < 1e-6 && Math.abs(y1 - 362) < 1e-6, `${x0} ${x1} ${y0} ${y1}`);
 assert.ok(b.rods.length >= 4, 'One rod per corner');
 const narrow = { ...d, settings: { ...d.settings, width: 200 } }, f = levelFrame(narrow.settings, narrow.upperLevels[0].grid);
 assert.equal(f.width, 196); assert.equal(f.dx, 0); assert.deepEqual(buildStack(narrow).errors, []);
 assert.equal(levelFrame(d.settings, narrow.upperLevels[0].grid).width, 250, 'Growing the drawer back restores it');
 const rects = cellRects(layerGrid(d, 1).frame, layerGrid(d, 1).rz);
 for (const k of t) { const r = rects.get(k.id)!; assert.ok(Math.abs(r.x - k.x) < 1e-6 && Math.abs(r.y - k.y) < 1e-6 && Math.abs(r.width - k.width) < 1e-6); }
});
test('each layer takes its own number of columns and rows', () => {
 const d0 = stack({ openSeams: [seamKey('x', 0, 0)], groups: [['1-0', '1-1']] });
 const d = withLayerCount(withLayerCount(d0, 1, 'x', 2), 1, 'y', 1), b = rodsSeated(d, '2x1 over 3x3');
 assert.deepEqual(b.errors, []); assert.equal(b.levelTiles[0].length, 9);
 assert.equal(layerGrid(d, 1).rz.zonesX.length, 2); assert.equal(layerGrid(d, 1).rz.zonesY.length, 1);
 assert.ok(b.levelTiles[1].length > 2, 'Spaces longer than the bed are still cut to print'); assert.deepEqual(d.openSeams, d0.openSeams, 'Base merges stay');
 const base = withLayerCount(d0, 0, 'x', 2); assert.deepEqual(base.openSeams, []); assert.deepEqual(base.groups, []); assert.equal(layerGrid(base, 1).rz.zonesX.length, 3);
 assert.equal(withLayerCount(d, 1, 'x', 99), d); assert.equal(maxDivisions(levelFrame({ ...big, width: 45 }), 'x'), 2);
 const uneven = withLayerGrid(d, 1, { zoneWidths: [100, 315.4] }), even = layerGrid(withEvenGrid(uneven, 1), 1).rz.zonesX;
 assert.ok(even.length === 2 && Math.abs(even[0] - even[1]) < 1e-9);
 assert.equal(withEvenGrid(withLayerGrid(d0, 0, { zoneWidths: [100, 150, 164.8] }), 0).settings.zoneWidths, undefined);
});
test('rods and trays stay printable for random layer sizes, joints, merges, finishes and open bottoms', () => {
 let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
 let valid = 0, free = 0;
 for (let n = 0; n < 160; n++) {
  const type = pick(['none', 'dovetail', 'tongue'] as const), connection: Connection = { ...defaultConnection, type };
  const settings: Settings = { ...big, width: 200 + Math.round(rnd() * 300), length: 200 + Math.round(rnd() * 300), bottomless: rnd() < 0.25 || undefined, };
  settings.finish = finishPreset(pick(['sharp', 'machined', 'standard', 'soft'] as const), settings);
  let d = stack({ settings, connection, rodConfig: { ...defaultRodConfig, placement: pick<RodPlacement>(['corners', 'perimeter', 'all']), diameter: pick([4, 6, 8]) }, upperLevels: [layer(), layer({ id: 'L2', height: pick([15, 30]), lift: 30 })] });
  if (rnd() < 0.4) d = { ...d, openSeams: [seamKey('x', 0, 0)] };
  for (const lv of [1, 2]) {
   d = withLayerCount(d, lv, 'x', pick([1, 2, 3])); d = withLayerCount(d, lv, 'y', pick([1, 2, 3]));
   d = withLayerGrid(d, lv, { width: 80 + rnd() * settings.width, length: 80 + rnd() * settings.length, x: rnd() * 150, y: rnd() * 150 });
  }
  d = pruneUnsupported(d).design;
  if (buildStack(d).errors.length) continue;
  valid++;
  const label = `#${n} ${type}`, b = rodsSeated(d, label);
  for (const t of b.allTiles) if (t.sockets?.length) {
   free += t.sockets.filter(k => !k.corner).length;
   const g = tileGeometry(t, d.settings, connection, defaultOpenJoint); watertight(g, `${label} L${t.level! + 1} ${t.id}`);
   // Socket cavities are closed surfaces of their own, so compare with the same tray without holes.
   const plain = tileGeometry({ ...t, sockets: t.sockets.map(k => ({ ...k, topDepth: 0, bottomDepth: 0, through: false })) }, d.settings, connection, defaultOpenJoint);
   assert.equal(shells(plain), 1, `${label} L${t.level! + 1} ${t.id}: one piece, no loose post`);
   g.dispose(); plain.dispose();
  }
 }
 assert.ok(valid > 80, `${valid} designs checked`); assert.ok(free > 200, `${free} free-standing sockets checked`);
});
test('deleting modules takes what they held up, and never the last base module', () => {
 const d = stack({ upperLevels: [layer({ groups: [['0-0', '0-1', '1-0']] })] });
 const one = deleteModules(d, 0, ['0-0']); assert.equal(one.modules, 1); assert.deepEqual(one.design.excluded, ['0-0']); assert.deepEqual(one.design.upperLevels[0].excluded, ['0-0']);
 assert.deepEqual(one.design.upperLevels[0].groups, [['0-1', '1-0']]); assert.deepEqual(buildStack(one.design).errors, []);
 // Own grid: one wide module over two base modules survives losing one of them, not both.
 const wide = withLayerGrid(withLayerCount(withLayerCount(stack(), 1, 'x', 1), 1, 'y', 1), 1, { width: 150, length: 150, x: 70, y: 0 });
 assert.equal(buildStack(wide).levelTiles[1].length, 1); assert.ok(supportShare(buildStack(wide).levelTiles[1][0], buildStack(wide).levelTiles[0]) > 0.97);
 assert.equal(deleteModules(wide, 0, ['0-0']).layers, 0);
 const both = deleteModules(wide, 0, ['0-0', '0-1']); assert.equal(both.layers, 1); assert.equal(both.design.upperLevels.length, 0);
 const all = buildStack(d).levelTiles.map(l => l.map(t => t.id));
 assert.match(deleteModules(d, 0, all[0]).error!, /at least one/); assert.equal(deleteModules(d, 0, all[0]).design, d);
 const top = deleteModules(d, 1, all[1]); assert.equal(top.layers, 1); assert.equal(top.design.upperLevels.length, 0); assert.deepEqual(top.design.excluded, []);
 assert.equal(deleteModules(d, 1, ['9-9']).design, d);
 const g = layerGrid(one.design, 1); assert.ok(!supportedCells(g.frame, g.rz, buildStack(one.design).levelTiles[0]).has('0-0'));
 assert.ok(!isSupported({ x: 1000, y: 0, width: 10, length: 10 }, buildStack(d).levelTiles[0]));
});
test('groups and depth: group, then module, then part, and back up', () => {
 const spaces = [{ tileIds: ['0-0', '0-1'] }], groups = withGroup([], ['0-1', '1-0', '1-1']);
 assert.deepEqual(groupIds('1-0', spaces, groups).sort(), ['0-0', '0-1', '1-0', '1-1'], 'A merged space joins whole');
 const regrouped = withGroup(groups, ['1-0', '2-2']); assert.deepEqual(regrouped, [['0-1', '1-1'], ['1-0', '2-2']]); assert.deepEqual(withoutGroups(regrouped, ['2-2']), [['0-1', '1-1']]);
 type P = Pick3D<string>; const none: P = { ids: [], part: null };
 const click = (cur: P, id: string, o = {}) => { const r = clickSelection(cur, { id, part: 'wall', ...o }, spaces, groups); return { ids: [...r.ids].sort(), part: r.part }; };
 const g = click(none, '1-1'); assert.equal(g.ids.length, 4); assert.equal(g.part, null);
 const m = click(g, '1-1', { deeper: true }); assert.deepEqual(m, { ids: ['1-1'], part: null });
 assert.deepEqual(click(m, '1-0'), { ids: ['1-0'], part: null }, 'Stays inside the group');
 const p = click(m, '1-1', { deeper: true }); assert.deepEqual(p, { ids: ['1-1'], part: 'wall' });
 assert.equal(click(p, '1-1').part, 'wall', 'Stays inside the module'); assert.deepEqual(click(p, '2-0'), { ids: ['2-0'], part: null });
 assert.deepEqual(click(click(none, '2-0'), '2-0', { deeper: true }), { ids: ['2-0'], part: 'wall' }, 'Ungrouped: double-click reaches the part');
 assert.deepEqual(click(none, '0-0', { direct: true }), { ids: ['0-0', '0-1'], part: 'wall' });
 const add = click(click(none, '2-0'), '1-1', { additive: true }); assert.equal(add.ids.length, 5); assert.deepEqual(click(add, '1-1', { additive: true }).ids, ['2-0']); assert.deepEqual(click(click(none, '2-0'), '2-0', { additive: true }).ids, ['2-0']);
 const up1 = selectionUp(p, spaces, groups)!; assert.equal(up1.part, null); assert.equal(selectionUp(up1, spaces, groups)!.ids.length, 4); assert.equal(selectionUp({ ids: ['2-0'], part: null }, spaces, groups), undefined);
});
test('a layer on the shared grid is unchanged when written out as its own', () => {
 for (const placement of ['corners', 'perimeter', 'all'] as const) {
  const d = stack({ rodConfig: { ...defaultRodConfig, placement } }), own = { ...d, upperLevels: [{ ...d.upperLevels[0], grid: baseGrid(d) }] };
  const strip = (b: ReturnType<typeof buildLevels>) => ({ rods: b.rods.map(r => [r.x.toFixed(4), r.y.toFixed(4), r.length]), tiles: b.allTiles.map(t => [t.id, t.level, t.x.toFixed(4), t.width.toFixed(4), t.sockets?.map(k => [k.corner, k.topDepth, k.bottomDepth])]) });
  assert.deepEqual(strip(buildStack(own)), strip(buildStack(d)), placement);
 }
});
const editing = (d: Stack, level: number): EditContext => { const lv = buildStack(d).levels[level]; return { ...d, settings: { ...d.settings, height: lv.height }, layouts: lv.layouts, level, base: { settings: d.settings, layouts: d.layouts } }; };
test('dragging a wall or an outer edge resizes only the layer being edited', () => {
 const d = stack(), before = buildStack(d), z = layerGrid(d, 1).rz.zonesX;
 for (const lv of [0, 1]) {
  const plan = planZoneSeam(editing(d, lv), 'x', 0, z, 25); assert.equal(plan.limit, undefined); assert.equal(plan.sizes[0], z[0] + 25);
  const b = buildStack(withLayerGrid(d, lv, { zoneWidths: plan.sizes })); assert.deepEqual(b.errors, []);
  assert.deepEqual(widths(b.levelTiles[1 - lv]), widths(before.levelTiles[1 - lv]), `Layer ${2 - lv} stays`); assert.equal(widths(b.levelTiles[lv])[0], +(z[0] + 25).toFixed(3));
 }
 const right = planLayerEdge(editing(d, 1), 'x', 1, -100.5); assert.equal(right.limit, undefined); assert.equal(right.grid.x, undefined); assert.ok(Math.abs(right.grid.width! - 315.5) < 1e-9);
 const small = withLayerGrid(d, 1, right.grid), left = planLayerEdge(editing(small, 1), 'x', 0, 40);
 assert.ok(Math.abs(left.grid.x! - 40) < 1e-9 && Math.abs(left.grid.width! - 275.5) < 1e-9, 'The other edge stays put');
 const both = buildStack(withLayerGrid(small, 1, left.grid)); assert.deepEqual(both.errors, []); assert.deepEqual(widths(both.levelTiles[0]), widths(before.levelTiles[0]));
 assert.ok(both.rods.length >= 4); rodsSeated(withLayerGrid(small, 1, left.grid), 'after edge drags');
 // Pulling an edge back to the drawer returns the layer to full size; pushing it too far stops at a buildable size.
 assert.deepEqual(planLayerEdge(editing(small, 1), 'x', 1, 500).grid, { width: undefined, x: undefined });
 const far = planLayerEdge(editing(d, 1), 'y', 1, -2000); assert.ok(far.limit && far.errors[0]); assert.deepEqual(buildStack(withLayerGrid(d, 1, far.grid)).errors, []);
});
test('a joint inside an oversized space moves on its own layer', () => {
 const d = withLayerCount(stack(), 1, 'x', 1), { rz } = layerGrid(d, 1), js = rz.jointSeams.find(s => s.axis === 'x')!;
 assert.ok(js, 'A 416 mm space is printed in pieces'); assert.equal(js.zoneIndex, 0);
 const pieces = buildStack(d).levelTiles[1].filter(t => t.row === 0).map(t => t.width), plan = planJointSeam(editing(d, 1), 'x', 0, 0, pieces, 5);
 const next = withLayerGrid(d, 1, { jointSplits: { 'x:0': plan.fractions } }), b = buildStack(next);
 assert.deepEqual(b.errors, []); assert.equal(next.settings, d.settings); assert.ok(Math.abs(b.levelTiles[1][0].width - plan.sizes[0]) < 1e-6);
});
test('layer sizes and groups survive saving; plain designs keep the older format', () => {
 const plain = stack(), save = (d: Stack) => JSON.parse(JSON.stringify(serializeProject(d)));
 assert.equal(save(plain).version, PROJECT_VERSION); assert.ok(!('grid' in save(plain).upperLevels[0]) && !('groups' in save(plain)));
 let d = withLayerGrid(withLayerCount(plain, 1, 'x', 2), 1, { width: 260, x: 50 });
 d = { ...d, groups: withGroup([], ['0-0', '0-1']), upperLevels: d.upperLevels.map(u => ({ ...u, groups: withGroup([], ['0-0', '1-0']) })) };
 const file = save(d), back = parseProject(file); assert.equal(file.version, LATEST_PROJECT_VERSION);
 assert.deepEqual(back.groups, d.groups); assert.deepEqual(back.upperLevels![0].grid, JSON.parse(JSON.stringify(d.upperLevels[0].grid))); assert.deepEqual(back.upperLevels![0].groups, d.upperLevels[0].groups);
 assert.deepEqual(save({ ...d, ...back } as Stack), file, 'Saving again writes the same file');
 const shape = (x: Stack) => { const b = buildStack(x); return [b.levels.map(l => l.groups), b.allTiles.map(t => [t.level, t.id, t.x, t.y, t.width, t.length])]; };
 assert.deepEqual(shape({ ...d, ...back } as Stack), shape(d)); assert.deepEqual(buildStack(d).levels.map(l => l.groups), [[['0-0', '0-1']], [['0-0', '1-0']]], 'Both layers keep their groups');
 assert.equal(buildStack({ ...d, groups: [['8-8', '9-9']] }).levels[0].groups, undefined, 'Groups of modules that are gone are dropped');
 for (const grid of [{ width: -1 }, { x: 'a' }, { zoneWidths: [] }, [], { jointSplits: { 'x:0': [NaN] } }]) assert.throws(() => parseProject({ ...file, upperLevels: [{ ...file.upperLevels[0], grid }] }), JSON.stringify(grid));
 assert.throws(() => parseProject({ ...file, groups: [[1, 2]] }));
});

test('a new layer leaves room for a hand, and in a drawer it leaves the front of the layer below open', () => {
 const design = (settings: Settings, more: Partial<Stack> = {}): Stack => ({ settings, layouts: {}, connection: defaultConnection, printer: defaultPrinter, openSeams: [], excluded: [], groups: [], openJoint: defaultOpenJoint, upperLevels: [], rodConfig: defaultRodConfig, ...more });
 const add = (d: Stack) => { const b = buildStack(d), top = b.levels[b.levels.length - 1], { layer, needs } = newLayer(d, b.levelTiles[0], top.baseZ + top.height), next = { ...d, settings: { ...d.settings, drawerHeight: Math.max(d.settings.drawerHeight, needs) }, upperLevels: [...d.upperLevels, layer] }; return { ...next, rodConfig: { ...d.rodConfig, placement: startingRods(next) } }; };
 const ids = (d: Stack, lv: number) => buildStack(d).levelTiles[lv].map(t => t.id).join(' ');
 for (const place of [undefined, 'shelf'] as const) {
  const two = add(design({ ...startSettings, place })), three = add(two);
  for (const d of [two, three]) { assert.deepEqual(buildStack(d).errors, []); assert.deepEqual(analyzeStack(d).weak, []); assert.ok(d.upperLevels.every(u => u.lift === HAND_GAP)); }
  assert.equal(ids(two, 1), place ? '0-0 0-1 0-2 1-0 1-1 1-2' : '1-0 1-1 1-2'); assert.equal(ids(three, 2), ids(three, 1)); assert.equal(three.upperLevels[1].id, 'L2');
 }
 // One row: the right half stays open. One tray: the layer covers it. A tray deleted below has nothing above it.
 assert.equal(ids(add(design({ ...startSettings, length: 180 })), 1), '0-0 0-1'); assert.equal(ids(add(design({ ...startSettings, width: 180, length: 180 })), 1), '0-0');
 assert.equal(ids(add(design(startSettings, { excluded: ['1-1'] })), 1), '1-0 1-2');
});
