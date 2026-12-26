import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_BOOK, byEye, changeBefore, changeName, fits, gramsLeft, gramsOf, insertChange, layerUse, loadedSpool, materialOf, mmOf, originalName, originalSizes, parseBook, putOn, removeSpool, saveSpool, sincePrint, spareOf, thicknessOf, type Book, type Spool } from './filament';
import type { HistoryJob } from './moonraker';

const spool = (id: string, grams = 1000): Spool => ({ id, name: `Spool ${id}`, material: 'PLA', color: '#202020', full: 1000, grams });
const job = (id: string, start: number, end: number | null, mm: number): HistoryJob => ({ job_id: id, filename: `${id}.gcode`, status: end === null ? 'in_progress' : 'completed', start_time: start, end_time: end, print_duration: 0, total_duration: 0, filament_used: mm } as unknown as HistoryJob);
const near = (a: number, b: number, d = 0.2) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b} ± ${d}`);

test('grams and millimetres agree with PrusaSlicer', () => {
 near(gramsOf(19410), 57.9, 0.05); // plate 03 on the printer: 19.41 m, 57.9 g
 near(gramsOf(mmOf(86.2, 'PETG'), 'PETG'), 86.2, 1e-9);
 assert.equal(materialOf('Generic PETG'), 'PETG'); assert.equal(materialOf('pla+'), 'PLA'); assert.equal(materialOf('PLASTIC'), null); assert.equal(materialOf(undefined), null);
});
test('what is left follows the print history, whoever started the print', () => {
 let b: Book = saveSpool(EMPTY_BOOK, spool('a'), [], undefined);
 b = putOn(b, 'a', [], undefined, 1000);
 const jobs = [job('3', 1300, 1400, 10000), job('2', 1100, 1200, 20000), job('1', 100, 900, 99999)];
 near(gramsLeft(b, b.spools[0], jobs, undefined), 1000 - gramsOf(30000)); // the print before it was put on does not count
});
test('the running print counts live', () => {
 const b = putOn(saveSpool(EMPTY_BOOK, spool('a'), [], undefined), 'a', [], undefined, 1000);
 near(gramsLeft(b, b.spools[0], [job('1', 1100, null, 0)], 5000), 1000 - gramsOf(5000));
 near(gramsLeft(b, b.spools[0], [job('1', 1100, null, 0)], undefined), 1000); // stale entry after a crash
});
test('a change in the middle of a print splits it over both spools', () => {
 let b = saveSpool(saveSpool(EMPTY_BOOK, spool('a', 40), [], undefined), spool('b'), [], undefined);
 b = putOn(b, 'a', [], undefined, 1000);
 b = putOn(b, 'b', [job('1', 1100, null, 0)], 10000, 2000);
 near(b.spools[0].grams, 40 - gramsOf(10000)); assert.equal(loadedSpool(b)?.id, 'b');
 near(gramsLeft(b, b.spools[1], [job('1', 1100, null, 0)], 16000), 1000 - gramsOf(6000));
 near(gramsLeft(b, b.spools[1], [job('1', 1100, 3000, 25000)], undefined), 1000 - gramsOf(15000));
 near(gramsLeft(b, b.spools[0], [job('1', 1100, 3000, 25000)], undefined), 40 - gramsOf(10000)); // no longer on the printer
});
test('never below zero; weighing the loaded spool starts counting again', () => {
 let b = putOn(saveSpool(EMPTY_BOOK, spool('a', 5), [], undefined), 'a', [], undefined, 1000);
 const jobs = [job('1', 1100, 1200, 90000)];
 assert.equal(gramsLeft(b, b.spools[0], jobs, undefined), 0);
 b = saveSpool(b, { ...b.spools[0], grams: 600 }, jobs, undefined, 1300);
 assert.equal(gramsLeft(b, b.spools[0], jobs, undefined), 600);
 assert.deepEqual(removeSpool(b, 'a'), EMPTY_BOOK);
});
test('a damaged book gives an empty or repaired one', () => {
 assert.deepEqual(parseBook(null), EMPTY_BOOK); assert.deepEqual(parseBook({ spools: 'x' }), EMPTY_BOOK);
 const b = parseBook({ spools: [{ id: 'a', name: 'A', material: 'wood', color: 'red', full: -1, grams: NaN }, null, { name: 'no id' }], loaded: { id: 'gone', since: 1 } });
 assert.deepEqual(b, { version: 1, spools: [{ id: 'a', name: 'A', material: 'PLA', color: '#202020', full: 1000, grams: 0 }], loaded: null });
});
test('since a print: a full spool minus every print since, and no older than it can be', () => {
 const jobs = [job('1', 100, 200, mmOf(500)), job('2', 300, 400, mmOf(300)), job('test', 450, 460, 10), job('3', 500, 600, mmOf(400))];
 assert.deepEqual(sincePrint(jobs, 1000, 'PLA', undefined).map(o => [o.id, o.left]), [['3', 600], ['2', 300]]); // not 1: that would be 1200 g
 assert.deepEqual(sincePrint([job('now', 700, null, 0), ...jobs], 1000, 'PLA', mmOf(100)).map(o => [o.id, o.left]), [['now', 900], ['3', 500], ['2', 200]]);
});
test('by eye: bare, full, and half as thick is well under half', () => {
 assert.equal(byEye(0, 1000), 0); assert.equal(byEye(1, 1000), 1000); assert.equal(byEye(.5, 1000), 430); assert.ok(Math.abs(thicknessOf(430, 1000) - .5) < .01); assert.equal(thicknessOf(0, 1000), 0); assert.equal(thicknessOf(1200, 1000), 1); assert.equal(byEye(9, 750), 750);
 const s = { ...spool('a', 400), rough: true }; assert.equal(spareOf(s), 100); assert.equal(fits(350, 400, spareOf(s)), 'tight'); assert.equal(fits(350, 400), 'ok');
 assert.equal(parseBook({ spools: [s] }).spools[0].rough, true);
});
test('enough, close, not enough', () => { assert.equal(fits(80, 100), 'ok'); assert.equal(fits(95, 100), 'tight'); assert.equal(fits(101, 100), 'short'); });

const layers = (n: number, rel = true) => [rel ? 'M83' : 'M82', 'START_PRINT BED=60', ...Array.from({ length: n }, (_, i) => [`;LAYER_CHANGE`, `;Z:${(i + 1) * 0.2}`, 'G92 E0', 'G1 X10 Y10 E100 F1800 ; E999', `G1 E${rel ? -2 : 98} F2400`, `G1 X0 E${rel ? 2 : 100}`]).flat(), 'END_PRINT', ''].join('\n');
test('filament per layer, relative and absolute E; retractions cancel out', () => {
 for (const rel of [true, false]) assert.deepEqual(layerUse(layers(4, rel)).mm, [100, 200, 300, 400]);
 assert.deepEqual(layerUse('G1 X1 E5\n'), { at: [], mm: [] });
});
test('the change goes in front of the layer the spool does not reach', () => {
 const use = layerUse(layers(4));
 assert.equal(changeBefore(use, 250), 3); assert.equal(changeBefore(use, 200), 3); assert.equal(changeBefore(use, 199), 2);
 assert.equal(changeBefore(use, 400), null); assert.equal(changeBefore(use, 50), null);
});
test('the pause is one block between two layers and nothing else changes', () => {
 const g = layers(4), use = layerUse(g), out = insertChange(g, use, 3, 'M600');
 assert.equal(out.replace('; Slotly: filament change before layer 3\nM600\n', ''), g);
 assert.ok(out.includes('M600\n;LAYER_CHANGE\n;Z:0.6')); assert.deepEqual(layerUse(out).mm, use.mm);
 assert.throws(() => insertChange(g, use, 1, 'PAUSE'), /2 to 4/); assert.throws(() => insertChange(g, use, 5, 'PAUSE'), /2 to 4/);
 assert.equal(changeName('slotly-plate-01_v2.gcode', 58), 'slotly-plate-01_v2_change-L58.gcode');
 assert.equal(changeName('slotly-plate-01_v2_change-L58.gcode', 60), 'slotly-plate-01_v2_change-L60.gcode');
 assert.equal(originalName('slotly-plate-01_v2_change-L58.gcode'), 'slotly-plate-01_v2.gcode');
 assert.ok(originalSizes('p_change-L3.gcode', out.length)!.includes(g.length)); assert.deepEqual(originalSizes('p.gcode', 5), [5]); assert.equal(originalSizes('p.gcode'), null);
});
