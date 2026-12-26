import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, type Settings } from './geometry';
import { defaultConnection } from './connections';
import { defaultPrinter } from './printers';
import { defaultOpenJoint, defaultRodConfig, seamKey, type RodPlacement, type UpperLevel } from './levels';
import { withLayerCount, withLayerGrid, type Stack } from './stack';
import { MAX_SAG, analyzeStack, floorCapacity, insideBy, reactions, rodCapacity, rodFix, rodSection, startingRods } from './structure';

const big: Settings = { ...defaults, width: 420, length: 500, drawerHeight: 386.6, height: 40, maxTile: 180 };
const layer = (over: Partial<UpperLevel> = {}): UpperLevel => ({ id: 'L1', height: 35, lift: 120, layouts: {}, openSeams: [], ...over });
const stack = (placement: RodPlacement, over: Partial<Stack> = {}): Stack => ({ settings: big, layouts: {}, connection: { ...defaultConnection, type: 'dovetail' }, printer: defaultPrinter, openSeams: [], excluded: [], groups: [], openJoint: defaultOpenJoint, upperLevels: [layer()], rodConfig: { ...defaultRodConfig, placement }, ...over });
const backRow = layer({ excluded: ['0-0', '0-1', '0-2', '1-0', '1-1', '1-2'] });
const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} ≈ ${b}`);

test('statics: loads split like a rigid tray on supports that only push', () => {
 const sq = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }];
 reactions(sq, 40, { x: 50, y: 50 }).forEach(r => near(r, 10));
 for (const at of [{ x: 20, y: 70 }, { x: 95, y: 90 }, { x: 50, y: 2 }]) {
  const r = reactions(sq, 40, at); assert.ok(r.every(v => v >= 0)); near(r.reduce((a, b) => a + b, 0), 40, 1e-4);
  near(r.reduce((a, v, i) => a + v * sq[i].x, 0) / 40, at.x, 1e-2); near(r.reduce((a, v, i) => a + v * sq[i].y, 0) / 40, at.y, 1e-2);
 }
 near(insideBy(sq, { x: 50, y: 30 }), 30); assert.ok(insideBy(sq, { x: 120, y: 50 }) < 0); assert.equal(insideBy(sq.slice(0, 2), { x: 50, y: 0 }), -Infinity);
 near(insideBy(sq.slice(0, 3), { x: 50, y: 50 }), 0, 1e-9);
});
test('strength: textbook rod and floor values, and the right trends', () => {
 near(rodSection(6, false).I, Math.PI * 6 ** 4 / 64, 1e-3); near(rodSection(6, false).area, Math.PI * 9, 1e-3);
 const cut = rodSection(6, true); assert.ok(cut.I < 63.6 && cut.I > 40 && cut.area < 28.3, 'The printed flat costs a little stiffness');
 const pla = { diameter: 6, printRods: true }, c = rodCapacity(pla, 120);
 near(c, Math.PI ** 2 * 2500 * cut.I / 240 ** 2 / 3, 1e-9); near(rodCapacity(pla, 240), c / 4); near(rodCapacity({ ...pla, diameter: 12 }, 120), 16 * c, 1e-6);
 assert.ok(rodCapacity({ diameter: 6, printRods: false }, 120) > 3 * c, 'Wooden dowels are stiffer');
 const t = { id: '0-0', index: 0, row: 0, column: 0, x: 0, y: 0, width: 101.6, length: 101.6, layout: { columns: 1, rows: 1 } };
 const a = floorCapacity(t, big); near(a, MAX_SAG * 2500 * 1.2 ** 3 / ((0.0284 / 2.056 + 0.1421 / 3.21) / 2 * 100 ** 4), 1e-9);
 assert.ok(floorCapacity({ ...t, layout: { columns: 2, rows: 1 } }, big) > 3 * a, 'Dividers stiffen the floor'); assert.equal(floorCapacity({ ...t, layout: { ...t.layout, bottomless: true } }, big), Infinity);
});
test('three trays in a row on four corner rods do not stay up; a rod at every tray corner fixes it', () => {
 const d = stack('corners', { upperLevels: [backRow] }), r = analyzeStack(d);
 assert.deepEqual(r.trays.map(t => [t.id, t.rods, t.state]), [['2-0', 2, 'tips'], ['2-1', 0, 'falls'], ['2-2', 2, 'tips']]); assert.equal(r.holds, undefined);
 const fix = rodFix(d, r.weak.length)!; assert.deepEqual(fix, { placement: 'all', rods: 12, left: 0 });
 const ok = analyzeStack(stack('all', { upperLevels: [backRow] })); assert.equal(ok.weak.length, 0); assert.ok(ok.holds!.kg[1] > 0.5 && ok.holds!.kg[1] < 20 && ok.holds!.kg[0] === 0, `${ok.holds!.kg}`);
 assert.equal(analyzeStack(stack('perimeter')).trays.find(t => t.id === '1-1')!.state, 'falls', 'Edge rods leave the middle tray hanging');
});
test('one tray on its own four corners is fine, with any placement', () => {
 const one = { ...big, width: 200, length: 180, maxTile: 210 };
 for (const p of ['corners', 'perimeter', 'all'] as const) { const r = analyzeStack(stack(p, { settings: one })); assert.deepEqual(r.trays.map(t => [t.rods, t.state]), [[4, 'ok']]); assert.equal(rodFix(stack(p, { settings: one }), 0), undefined); }
});
test('the first stacked layer starts with rods that hold every tray', () => {
 const full = stack('corners', { upperLevels: [layer({ lift: 25 })] }), p = startingRods(full); assert.ok(analyzeStack(full).weak.length); assert.equal(analyzeStack({ ...full, rodConfig: { ...defaultRodConfig, placement: p } }).weak.length, 0);
 assert.equal(startingRods(stack('corners', { settings: { ...big, width: 200, length: 180, maxTile: 210 } })), 'corners', 'One tray keeps its four corners');
 assert.equal(startingRods(stack('all', { upperLevels: [backRow] })), 'all', 'Rods that already hold stay as they are');
});
test('taller gaps, thinner rods and extra layers hold less; the rods below carry every layer above', () => {
 const one = { ...big, width: 200, length: 180, maxTile: 210, drawerHeight: 900 }, kg = (u: UpperLevel[], diameter = 6) => analyzeStack(stack('corners', { settings: one, upperLevels: u, rodConfig: { ...defaultRodConfig, diameter } })).holds!;
 // Dividers stiffen the floors, so the rods are what gives way first.
 const at = (lift: number, id = 'L1') => layer({ id, lift, layouts: { '0-0': { columns: 3, rows: 3 } } });
 const short = kg([at(60)]), tall = kg([at(180)]); assert.equal(tall.by, 'rods'); assert.ok(tall.kg[1] < short.kg[1]); assert.ok(kg([at(180)], 8).kg[1] > 2 * tall.kg[1]);
 const two = kg([at(180), at(180, 'L2')]); assert.ok(two.kg[1] < 0.55 * tall.kg[1] && two.kg.length === 3, `${two.kg} vs ${tall.kg}`);
 assert.equal(kg([layer({ lift: 25 })], 10).by, 'floor');
});
test('no rod gap: trays stand on the rims below', () => {
 const r = analyzeStack(stack('corners', { upperLevels: [layer({ lift: 0 })] })); assert.equal(r.weak.length, 0); assert.equal(r.holds!.by, 'floor');
});
test('own-size layers and merged trays: checked by where the rods really are', () => {
 const small = withLayerCount(withLayerCount(withLayerGrid(stack('corners'), 1, { width: 170, length: 170, x: 120, y: 160 }), 1, 'x', 1), 1, 'y', 1), r = analyzeStack(small);
 assert.deepEqual(r.trays.map(t => [t.rods, t.state]), [[4, 'ok']]);
 // Merged pieces have no corner posts along their open edge, so rods alone cannot hold both halves.
 const merged = stack('all', { upperLevels: [{ ...backRow, openSeams: [seamKey('x', 2, 0)] }] }), m = analyzeStack(merged);
 assert.deepEqual(m.trays.map(t => t.state), ['tips', 'tips', 'ok']); assert.equal(rodFix(merged, 2), undefined);
});
