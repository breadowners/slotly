/** The macro file and the edits the installer makes. The macros themselves were run in Klipper (printer/README.md). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PACK, addInclude, commentOut, plan } from '../tools/install-printer-macros';

const MACROS = `[gcode_macro START_PRINT]
gcode:
  G28

[gcode_macro PAUSE]
rename_existing: PAUSE_BASE
gcode:
  PAUSE_BASE

  G1 X0
[gcode_macro resume]
gcode:
  RESUME_BASE

[gcode_macro END_PRINT]
gcode:
  M84
`;
const PRINTER = `[include mainsail.cfg]
[printer]
kinematics: cartesian
[include macros.cfg]

#*# <- SAVE_CONFIG ->
#*# [bed_mesh default]
`;
test('only the old pause macros become comments', () => {
 const { text, found } = commentOut(MACROS, ['PAUSE', 'RESUME', 'CANCEL_PRINT']);
 assert.deepEqual(found, ['PAUSE', 'RESUME']);
 const live = text.split('\n').filter(l => l && !l.startsWith('#'));
 assert.deepEqual(live, ['[gcode_macro START_PRINT]', 'gcode:', '  G28', '[gcode_macro END_PRINT]', 'gcode:', '  M84']);
 assert.equal(commentOut(text, ['PAUSE', 'RESUME', 'CANCEL_PRINT']).text, text);
});
test('the include goes below the last one, once, and the saved block stays last', () => {
 const once = addInclude(PRINTER);
 assert.ok(once.includes(`[include macros.cfg]\n[include ${PACK}]\n`)); assert.equal(addInclude(once), once);
 assert.equal(once.replace(`[include ${PACK}]\n`, ''), PRINTER);
 const p = plan({ printer: PRINTER, macros: MACROS }); assert.deepEqual(p.replaced, ['PAUSE', 'RESUME']);
});
test('the macro file has no "{-": Klipper drops that minus sign, and unload would push', () => {
 const cfg = readFileSync(new URL(`../printer/${PACK}`, import.meta.url), 'utf8');
 const code = cfg.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
 assert.doesNotMatch(code, /\{-/); assert.match(code, /_FILAMENT_FEED LENGTH=\{0 - tube - 40\}/);
 for (const m of ['M600', 'UNLOAD_FILAMENT', 'LOAD_FILAMENT', 'PURGE_FILAMENT']) assert.ok(code.includes(`[gcode_macro ${m}]`));
 assert.doesNotMatch(code, /^\[filament_switch_sensor/m, 'the sensor stays off until there is one');
});
