import test from 'node:test';
import assert from 'node:assert/strict';
import { manufacturingHint } from './hint';
import { slicingHint } from '../slicing/hint';
import type { PrinterSnapshot } from './printer';

const snap = (status: PrinterSnapshot['status'], patch: Partial<PrinterSnapshot> = {}): PrinterSnapshot => ({ url: 'http://mainsailos.local', conn: 'connected', transport: 'websocket', klippy: 'ready', klippyMessage: '', status, autoConnect: true, ...patch });

test('manufacturing hint: print_stats words and file-relative progress', () => {
 assert.equal(manufacturingHint(snap({ print_stats: { state: 'standby' } as never }))!.text, 'Standby', 'same word as the Printer panel, not "Ready"');
 const printing = snap({ print_stats: { state: 'printing', filename: 'a.gcode' } as never, display_status: { progress: 0.1 } as never, virtual_sdcard: { progress: 0.1, file_position: 19_000 } as never });
 assert.equal(manufacturingHint(printing)!.text, 'Printing 10%');
 // With metadata, progress is relative to the G-code body (PrusaSlicer headers and thumbnails excluded), like the stage.
 assert.equal(manufacturingHint(printing, { gcode_start_byte: 10_000, gcode_end_byte: 110_000 } as never)!.text, 'Printing 9%');
 assert.equal(manufacturingHint(snap({}, { conn: 'offline' }))!.tone, 'error');
});

test('slicing hint reports an unavailable engine', () => {
 const sum = { total: 6, done: 0, active: 0, errors: 0, stale: 0, printTimeSeconds: 0, filamentGrams: 0, filamentMm: 0, filamentCost: 0 } as never;
 assert.deepEqual(slicingHint(sum, { state: 'unavailable', reason: 'PrusaSlicer was not found.' }), { text: 'Unavailable', tone: 'error', title: 'PrusaSlicer was not found.' });
 assert.equal(slicingHint(sum, { state: 'ready' })!.text, '0/6 sliced');
});
