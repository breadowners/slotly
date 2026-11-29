import test from 'node:test';
import assert from 'node:assert/strict';
import { baseValues, changedKeys, checkAdvanced, clampOverride, effectiveValue, formatDuration, formatGrams, formatMeters, fromIni, normalizeOverride } from './settings';

const profile = { defaults: { layer_height: '0.28', fill_density: '10%', support_material: '1', fill_pattern: 'rectilinear', temperature: '220', perimeters: '2' } };
const filament = { defaults: { temperature: '215' } };

test('base values: the filament preset sits on top of the profile', () => {
 const base = baseValues(profile, filament);
 assert.equal(base.temperature, '215'); assert.equal(base.layer_height, '0.28');
 assert.deepEqual(baseValues(null, null), {});
});

test('INI values become typed override values', () => {
 assert.equal(fromIni('fill_density', '10%'), 10); assert.equal(fromIni('layer_height', '0.28'), 0.28);
 assert.equal(fromIni('support_material', '1'), true); assert.equal(fromIni('support_material', '0'), false);
 assert.equal(fromIni('fill_pattern', 'gyroid'), 'gyroid'); assert.equal(fromIni('layer_height', 'abc'), undefined);
 assert.equal(fromIni('not_an_override', '1'), undefined); assert.equal(fromIni('layer_height', undefined), undefined);
});

test('overrides equal to the profile value are dropped (changed-from-profile markers)', () => {
 const base = baseValues(profile, filament);
 assert.equal(normalizeOverride('layer_height', 0.28, base), undefined);
 assert.equal(normalizeOverride('layer_height', 0.2, base), 0.2);
 assert.equal(normalizeOverride('fill_density', 10, base), undefined);
 assert.equal(normalizeOverride('support_material', false, base), false);
 assert.equal(normalizeOverride('support_material', true, base), undefined);
 assert.equal(normalizeOverride('temperature', 215, base), undefined, 'the filament preset value counts as the base');
 assert.equal(normalizeOverride('temperature', 220, base), 220);
 assert.equal(normalizeOverride('perimeters', 2.6, base), 3, 'whole numbers are rounded');
 assert.equal(normalizeOverride('layer_height', 9, base), 0.6, 'clamped to the bridge bounds');
 assert.equal(normalizeOverride('layer_height', NaN, base), undefined);
 assert.equal(clampOverride('fill_density', 140), 100); assert.equal(clampOverride('seam_position', 3), 3);
 assert.deepEqual(changedKeys({ layer_height: 0.2, fill_density: 10, temperature: 220, bogus: 1 }, base), ['layer_height', 'temperature']);
 assert.equal(effectiveValue('layer_height', { layer_height: 0.2 }, base), 0.2);
 assert.equal(effectiveValue('layer_height', {}, base), 0.28);
});

test('advanced key = value rows', () => {
 const allowed = { infill_speed: '80', perimeter_speed: '45', retract_length: '0.8' };
 const blocked = 'cannot be changed from Slotly. Speeds, cooling, infill, walls, supports and retraction can.';
 assert.deepEqual(checkAdvanced([['infill_speed', '90'], ['', ''], ['start_gcode', 'G28'], ['layer_height', '0.2'], ['made_up', '1'], ['Bad Key', '1'], ['infill_speed', '70'], ['perimeter_speed', ''], ['perimeter_speed', '{x}'], ['infill_anchor', '2'], ['retract_length', '30']], allowed), [
  null, null, `start_gcode ${blocked}`, 'Use the control above for this setting.', `made_up ${blocked}`,
  'Use a PrusaSlicer setting name, e.g. infill_speed.', 'Duplicate setting.', 'Enter a value.', 'Duplicate setting.', 'infill_anchor is not a setting in this profile.', 'retract_length must be between 0 and 10.',
 ]);
 assert.deepEqual(checkAdvanced([['infill_anchor', '2']]), [null], 'without the profile key list only the allowlist and value are checked');
 assert.deepEqual(checkAdvanced([['post_process', '/bin/sh'], ['', 'x'], ['extrusion_axis', 'Z'], ['infill_speed', '{x}']]), [`post_process ${blocked}`, 'Enter a setting name.', `extrusion_axis ${blocked}`, 'Use a plain value: numbers, %, words, commas.']);
});

test('formatting', () => {
 assert.equal(formatDuration(14105), '3h 55m'); assert.equal(formatDuration(2525), '42m 05s'); assert.equal(formatDuration(35), '35s');
 assert.equal(formatDuration(90000), '1d 1h'); assert.equal(formatDuration(NaN), '—');
 assert.equal(formatGrams(114.42), '114 g'); assert.equal(formatGrams(12.34), '12.3 g'); assert.equal(formatGrams(1234.5), '1,235 g');
 assert.equal(formatMeters(38363.47), '38.36 m'); assert.equal(formatMeters(230000), '230.0 m');
});
