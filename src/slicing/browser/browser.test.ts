import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { parseBedShape, parseGcodeStats } from '../../../server/profiles';
import { DEFAULT_SLICE_CONFIG, configHash, designHash } from '../../jobs';
import { defaults, makeTiles } from '../../geometry';
import { defaultConnection } from '../../connections';
import { planPlates } from '../../printing';
import { PRINTERS, parsePrinter } from '../../printers';
import { parseGcode } from '../gcode';
import { POPULAR, PRESET_MODELS, brandOf, filamentGroup, modelOf, presetLabel, printerFor, printerKey, usualNozzle, type Catalog } from './catalog';
import { JobError, engineWarnings, sliceJob, type Checked } from './job';
import { first, quickDefaults, repairedMachine, sliceConfigs } from './presets';

const cat: Catalog = JSON.parse(readFileSync('site/printers.json', 'utf8'));
const machine = { nozzle_diameter: ['0.4'], printable_area: ['0x0', '220x0', '220x220', '0x220'], printable_height: '250', use_relative_e_distances: '1', layer_change_gcode: ';AFTER', before_layer_change_gcode: ';BEFORE\n;G92 E0.0' };
const process = { layer_height: '0.2', initial_layer_print_height: '0.2', wall_loops: '2', sparse_infill_density: '15%', sparse_infill_pattern: 'tri-hexagon', seam_position: 'back', skirt_loops: '2', brim_type: 'auto_brim', enable_support: '0' };
const filament = { nozzle_temperature: ['210', '215'], nozzle_temperature_initial_layer: ['215', '220'], hot_plate_temp: ['60', '60'], hot_plate_temp_initial_layer: ['65', '65'], cool_plate_temp: ['35', '35'] };

test('catalogue: every printer of Slotly’s list and every common one exists, with a bed of its own', () => {
 for (const [id, key] of Object.entries(PRESET_MODELS)) { assert.ok(PRINTERS.some(p => p.id === id), id); assert.ok(brandOf(cat, key), key); }
 for (const key of POPULAR) assert.ok(brandOf(cat, key), key);
 for (const brand of cat.vendors) {
  const presets = JSON.parse(readFileSync(`site/presets/${brand.id}.json`, 'utf8'));
  for (const m of brand.models) for (const n of m.nozzles) {
   assert.ok(n.bed[2] - n.bed[0] >= 50 && n.bed[3] - n.bed[1] >= 50 && n.height >= 50, n.machine);
   const p = presets.machines[n.machine]; assert.ok(presets.lists[p.processes].includes(p.process) && presets.lists[p.filaments].includes(p.filament), n.machine);
   assert.notEqual(p.plate, 'Cool Plate', n.machine);
  }
 }
 assert.equal(readdirSync('site/presets').length, cat.vendors.length);
});
test('a chosen printer becomes Slotly’s own entry when it is the same, and keeps its exact model otherwise', () => {
 const pick = (key: string) => { const { brand, model } = brandOf(cat, key)!; return printerFor(brand, model); };
 assert.equal(pick('Creality/Creality Ender-3 Pro').id, 'ender3pro');
 const p1s = pick('BBL/Bambu Lab P1S');
 // Its blocked corner (18 mm) is cut off up to Slotly's 5 mm border.
 assert.deepEqual([p1s.width, p1s.length, p1s.model], [242, 256, 'BBL/Bambu Lab P1S']);
 assert.deepEqual(parsePrinter(JSON.parse(JSON.stringify(p1s))), p1s);
 assert.equal(modelOf(PRINTERS.find(p => p.id === 'bambu256')!), undefined, 'three printers in one entry: has to be asked');
 assert.equal(parsePrinter({ id: 'custom', width: 200, length: 200, height: 200, model: 7 })?.model, undefined);
 assert.notEqual(printerKey(p1s), printerKey(pick('BBL/Bambu Lab X1 Carbon')));
 // Same bed, other printer: earlier G-code is out of date.
 const plate = planPlates(makeTiles(defaults, {}, defaultConnection, p1s), defaults, defaultConnection, p1s)[0], hash = (printer: typeof p1s) => designHash({ settings: defaults, connection: defaultConnection, printer }, plate);
 assert.notEqual(hash(p1s), hash(pick('BBL/Bambu Lab X1 Carbon')));
 assert.equal(configHash({ ...DEFAULT_SLICE_CONFIG, plate: undefined }), configHash(DEFAULT_SLICE_CONFIG));
 assert.equal(usualNozzle(brandOf(cat, 'Prusa/Prusa MK4S')!.model).n, '0.4');
});
test('preset names are shown without OrcaSlicer’s suffix', () => {
 assert.equal(presetLabel('0.20mm Standard @BBL A1'), '0.20 mm Standard'); assert.equal(presetLabel('Generic PLA @System'), 'Generic PLA');
 assert.deepEqual(['Generic PLA+', 'eSUN PETG', 'Generic ABS', 'Generic TPU', 'Generic PA-CF'].map(filamentGroup), ['PLA', 'PETG', 'ABS and ASA', 'Flexible', 'Other']);
});
test('quick settings read from and write to OrcaSlicer’s names, on the chosen plate', () => {
 const base = quickDefaults(process, filament, 'High Temp Plate');
 assert.deepEqual([base.fill_pattern, base.seam_position, base.bed_temperature, base.first_layer_bed_temperature, base.brim_width, base.perimeters], ['stars', 'rear', '60', '65', '0', '2']);
 const plain = sliceConfigs({ machine, process, filament, plate: 'High Temp Plate' });
 assert.deepEqual([plain.process.curr_bed_type, plain.process.brim_type, plain.process.print_sequence], ['High Temp Plate', 'no_brim', 'by layer']);
 const c = sliceConfigs({ machine, process, filament, plate: 'High Temp Plate', overrides: { fill_pattern: 'gyroid', seam_position: 'rear', brim_width: '4', temperature: '205', bed_temperature: '55', perimeters: '3' } });
 assert.deepEqual([c.process.sparse_infill_pattern, c.process.seam_position, c.process.brim_type, c.process.brim_width, c.process.wall_loops], ['gyroid', 'back', 'outer_only', '4', '3']);
 assert.deepEqual([c.filaments[0].nozzle_temperature, c.filaments[0].hot_plate_temp, c.filaments[0].cool_plate_temp], [['205', '205'], ['55', '55'], ['35', '35']]);
 assert.equal(process.wall_loops, '2', 'presets are not changed');
 assert.deepEqual(sliceConfigs({ machine, process, filament, plate: 'High Temp Plate', bed: { width: 300, length: 310, height: 320 } }).machine.printable_area, ['0x0', '300x0', '300x310', '0x310']);
});
test('repairs: a layer reset that is only a comment does not count; cut lengths stay in range', () => {
 assert.match(first(repairedMachine(machine).layer_change_gcode), /\nG92 E0$/);
 assert.equal(first(repairedMachine({ ...machine, before_layer_change_gcode: 'G92 E0 ; reset' }).layer_change_gcode), ';AFTER');
 assert.deepEqual(repairedMachine({ ...machine, retraction_distances_when_cut: ['30', '0'] }).retraction_distances_when_cut, ['18', '18']);
});
test('a skirt that leaves the bed is dropped with a warning; a brim is the visitor’s to change; a missing part fails', async () => {
 const bed = parseBedShape('0x0,220x0,220x220,0x220'), parts = [{ name: 'Tray', minX: 5, minY: 5, minZ: 0, maxX: 215, maxY: 215, maxZ: 10 }];
 const go = (overrides: Record<string, string>, m: Record<string, string | string[]> = machine, hits = 9) => sliceJob({
  input: { machine: m, process, filament, plate: 'High Temp Plate', overrides }, parts, bed, maxHeight: 250,
  run: async c => ({ gcode: new Uint8Array(), skirts: c.process.skirt_loops, brim: c.process.brim_width }),
  check: async (gcode, seen): Promise<Checked> => { const d = overrides.skirts === undefined && calls++ === 0 || overrides.brim_width ? 5.4 : 0; return { gcode, layers: 1, maxZ: 10, hits: [hits], extents: { minX: seen[0].minX - d, minY: 5, maxX: 215, maxY: 215, maxZ: 10 } }; },
 });
 let calls = 0;
 const dropped = await go({}); assert.equal(dropped.result.skirts, '0'); assert.match(dropped.warnings[0], /without the skirt/);
 calls = 0; await assert.rejects(go({ brim_width: '6', skirts: '0' }), (e: Error) => e instanceof JobError && /brim does not fit/.test(e.message));
 await assert.rejects(go({ skirts: '0' }, machine, 0), /no toolpaths for Tray/);
 // G-code of a printer whose nozzle sits 32 mm beside the point its firmware counts from.
 calls = 1; assert.equal((await go({}, { ...machine, extruder_offset: ['-32x0'] })).warnings.length, 0);
});
test('trays nested into each other are not called too close when they have room; every other warning stays', () => {
 const close = 'Module 04 is too close to others, and collisions may be caused.', area = 'Module 04 is too close to exclusion area. There may be collisions when printing.', other = 'No layers were detected.';
 assert.deepEqual(engineWarnings([close, other, area, other, ''], 10.3, 0), [other, area]);
 assert.deepEqual(engineWarnings([close], 10.3, 5), []);
 assert.deepEqual(engineWarnings([close], 10.3, 6), [close], 'the brims touch');
 assert.deepEqual(engineWarnings([close], 0, 0), [close], 'the parts touch');
});
test('an engine crash is passed on, not mistaken for a problem of the plate', async () => {
 const parts = [{ name: 'T', minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 }], input = { machine, process, filament, plate: 'High Temp Plate' };
 await assert.rejects(sliceJob({ input, parts, bed: undefined, maxHeight: 0, run: async () => { throw Object.assign(new Error('gone'), { code: 2 }); }, check: async g => ({ gcode: g, layers: 0, maxZ: 0 }) }), (e: Error & { code?: number }) => e.code === 2);
});
test('G-code in Bambu’s comment spelling: layers, features and parts are found; the purge line is not part of the print', () => {
 const text = ['M83', '; FEATURE: Custom', 'G1 X-10 Y0 Z0.3', 'G1 X-10 Y90 E9', '; CHANGE_LAYER', '; Z_HEIGHT: 0.2', '; LAYER_HEIGHT: 0.2', '; FEATURE: Skirt', 'G1 X4 Y4 Z0.2', 'G1 X30 Y4 E1', '; FEATURE: Outer wall', 'G1 X10 Y10', 'G1 X20 Y10 E1', '; CHANGE_LAYER', '; Z_HEIGHT: 0.4', '; FEATURE: Sparse infill', 'G1 X10 Y10 Z0.4', 'G1 X20 Y20 E1'].join('\n');
 const m = parseGcode(text);
 assert.equal(m.layerZ.length, 2); assert.equal(m.bounds!.minX, 4);
 assert.deepEqual(m.features.filter(f => f.segments && f.filament).map(f => f.segments), [1, 1, 1]);
 const part = [{ name: 'A', minX: 9, minY: 9, minZ: 0, maxX: 21, maxY: 21, maxZ: 1 }], { stats, extents, hits } = parseGcodeStats(text, part, { afterStart: true });
 assert.deepEqual([stats.layers, stats.maxZ, extents!.minX, hits![0]], [2, 0.4, 4, 2]);
 assert.equal(parseGcodeStats(text).extents!.minX, -10, 'the private bridge still counts everything');
});
test('an error after a lazy import stays that error: the build wraps import().then() whole and would report it as a failed update', () => {
 const files = (readdirSync('src', { recursive: true }) as string[]).filter(f => /\.tsx?$/.test(f) && !/\.test\.ts$/.test(f));
 assert.ok(files.length > 50);
 assert.deepEqual(files.filter(f => /\bimport\((['"`])[^'"`]+\1\)\s*\.then\(/.test(readFileSync(`src/${f}`, 'utf8'))), []);
});
