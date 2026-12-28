import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, startSettings, type Settings } from './geometry';
import { startConnection } from './connections';
import { defaultPrinter } from './printers';
import { defaultOpenJoint, defaultRodConfig, type UpperLevel } from './levels';
import { buildStack, layerGrid, sizeOf, withLayerCount, withSize, withSpace, type Stack } from './stack';
import { planSize, sizeStep, startSize, type EditContext } from './drag';

const stack = (settings: Partial<Settings> = {}, more: Partial<Stack> = {}): Stack => ({ settings: { ...startSettings, ...settings }, layouts: {}, connection: startConnection, printer: defaultPrinter, openSeams: [], excluded: [], groups: [], openJoint: defaultOpenJoint, upperLevels: [], rodConfig: defaultRodConfig, ...more });
const ctx = (d: Stack, level = 0): EditContext => ({ ...d, level, base: { settings: d.settings, layouts: d.layouts } });
const committed = (d: Stack, plan: ReturnType<typeof planSize>): Stack => { const next = { ...d, ...plan.design }; assert.deepEqual(buildStack(next).errors, []); return next; };
const upper = (u: Partial<UpperLevel> = {}): UpperLevel => ({ id: 'L2', height: 30, lift: 25, layouts: {}, openSeams: [], ...u });

test('columns the user chose stretch with the drawer; automatic ones are worked out again', () => {
 const chosen = withLayerCount(stack(), 0, 'x', 2), uneven = { ...chosen, settings: { ...chosen.settings, zoneWidths: [100, 480 - 4 - 0.6 - 100] } };
 const wide = withSpace(uneven, 'width', 600), z = wide.settings.zoneWidths!;
 assert.equal(z.length, 2); assert.ok(Math.abs(z[0] / z[1] - 100 / 375.4) < 1e-9); assert.ok(Math.abs(z[0] + z[1] + 0.6 + 4 - 600) < 1e-9);
 assert.deepEqual(buildStack(wide).errors, []);
 // Out and back again, and through a half-typed figure: nothing is lost.
 for (const via of [600, 5, 0, -40, NaN]) { const back = withSpace(withSpace(uneven, 'width', via), 'width', 480); back.settings.zoneWidths!.forEach((v, i) => assert.ok(Math.abs(v - uneven.settings.zoneWidths![i]) < 1e-9, `via ${via}`)); }
 // The other direction is left alone.
 assert.equal(wide.settings.zoneLengths, uneven.settings.zoneLengths);
 assert.equal(withSpace(stack(), 'width', 900).settings.zoneWidths, undefined);
 assert.ok(layerGrid(withSpace(stack(), 'width', 900), 0).rz.widths.length > layerGrid(stack(), 0).rz.widths.length);
});
test('spaces stretched past the bed are cut into joined pieces, so their walls get straight', () => {
 const d = withLayerCount(stack({ flare: 8, width: 600 }), 0, 'x', 4); assert.equal(d.settings.zoneWidths?.length, 4);
 assert.equal(withSpace(d, 'width', 700).settings.flare, 8);
 const wide = withSpace(d, 'width', 1200); assert.equal(wide.settings.flare, 0); assert.deepEqual(buildStack(wide).errors, []);
});
test('deleted trays outside a smaller drawer are forgotten, and never every tray is deleted', () => {
 const d = stack({}, { excluded: ['0-0', '0-2'] });
 assert.deepEqual(withSpace(d, 'width', 300).excluded, ['0-0']); assert.equal(withSpace(d, 'width', 500).excluded, d.excluded);
 assert.deepEqual(withSpace(stack({ length: 100 }, { excluded: ['0-0'] }), 'width', 100).excluded, []);
});
test('a lower drawer takes its trays down; a stack keeps the drawer above it', () => {
 const d = stack(), low = committed(d, planSize(ctx(d), 'drawer', 40)); assert.equal(low.settings.height, 39); assert.equal(low.settings.drawerHeight, 40);
 assert.equal(withSize(d, 'drawer', 60).settings.height, 45);
 const two = stack({ drawerHeight: 130 }, { upperLevels: [upper()] }), total = sizeOf(two, 'height'); assert.equal(total, 100);
 const plan = planSize(ctx(two), 'drawer', 50); assert.equal(plan.size, 101); assert.ok(plan.limit); committed(two, plan);
});
test('the height of a stack changes the layer being edited', () => {
 const two = stack({ drawerHeight: 130 }, { upperLevels: [upper()] });
 const top = committed(two, planSize(ctx(two, 1), 'height', 110)); assert.equal(top.upperLevels[0].height, 40); assert.equal(top.settings.height, 45);
 const bottom = committed(two, planSize(ctx(two, 0), 'height', 110)); assert.equal(bottom.settings.height, 55); assert.equal(bottom.upperLevels[0].height, 30);
 assert.equal(startSize(ctx(two, 1), 'height'), 100);
});
test('a resize stops at the closest size that still works, and says why', () => {
 const d = stack();
 const tall = planSize(ctx(d), 'height', 300); assert.equal(tall.size, 79); assert.match(tall.limit!.message, /At most 79 mm fits in your drawer/); committed(d, tall);
 const flat = planSize(ctx(d), 'height', -20); assert.equal(flat.size, 5); assert.match(flat.limit!.message, /at least 5 mm/);
 for (const want of [60, 10, 0, -500]) {
  const plan = planSize(ctx(d), 'width', want); committed(d, plan);
  assert.ok(plan.size >= 24 && (plan.limit ? plan.size > want : plan.size === want), `${want} → ${plan.size}`);
 }
 // On a shelf only the printer limits the height.
 const shelf = stack({ place: 'shelf' }); assert.equal(planSize(ctx(shelf), 'height', 900).size, defaultPrinter.height);
 // Columns the user chose need 20 mm each.
 const many = withLayerCount(stack({}, { connection: { ...startConnection, type: 'none' } }), 0, 'x', 6), least = planSize(ctx(many), 'width', 30); committed(many, least);
 assert.equal(least.design.settings.zoneWidths!.length, 6); assert.ok(least.size >= 6 * 20 + 5 * many.settings.gap + 2 * many.settings.clearance);
});
test('sizes snap to whole millimetres', () => {
 assert.equal(sizeStep({}), 1); assert.equal(sizeStep({ shiftKey: true }), 5); assert.equal(sizeStep({ altKey: true }), 0);
 assert.equal(defaults.width, 480);
});
