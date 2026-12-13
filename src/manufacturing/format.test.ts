import test from 'node:test';
import assert from 'node:assert/strict';
import { ago, appendSample, basename, bytes, consoleScript, dirname, duration, emptySeries, filament, fileVersion, printProgress, reorderQueue, seriesFromStore, trimSeries } from './format';
import type { QueuedJob } from './moonraker';

test('formatting helpers', () => {
 assert.equal(duration(3725), '1h 02m'); assert.equal(duration(59), '59s'); assert.equal(duration(125), '2m 05s'); assert.equal(duration(90000), '1d 1h');
 assert.equal(duration(NaN), '—'); assert.equal(duration(null), '—'); assert.equal(duration(-1), '—');
 assert.equal(bytes(512), '512 B'); assert.equal(bytes(2048), '2 KB'); assert.equal(bytes(3.5 * 1024 ** 2), '3.5 MB'); assert.equal(bytes(0), '—');
 assert.equal(filament(114.42), '114 g'); assert.equal(filament(3.68), '3.7 g'); assert.equal(filament(undefined, 1234.5), '1.23 m'); assert.equal(filament(), '—');
 assert.equal(basename('slotly/plate.gcode'), 'plate.gcode'); assert.equal(dirname('slotly/plate.gcode'), 'slotly'); assert.equal(dirname('plate.gcode'), '');
 assert.equal(fileVersion('slotly/slotly-joint-test-plate-01_v2_0.28mm_PLA_ENDER3PRO.gcode'), 'v2');
 assert.equal(fileVersion('CE3PRO_sandisk_extreme_pro_v3.gcode'), 'v3');
 assert.equal(fileVersion('slotly-plate-01_0.28mm_PLA.gcode'), null);
 const now = Date.UTC(2026, 10, 28, 12); assert.equal(ago(now / 1000 - 30, now), 'now'); assert.equal(ago(now / 1000 - 300, now), '5m ago'); assert.equal(ago(now / 1000 - 7200, now), '2h ago');
 assert.equal(consoleScript('  G28 \n\n M114 '), 'G28\nM114'); assert.equal(consoleScript('   \n'), null);
});

test('print progress, remaining time and layers', () => {
 const meta = { estimated_time: 3600, gcode_start_byte: 1000, gcode_end_byte: 11000, layer_height: 0.28, first_layer_height: 0.24, object_height: 45.04, layer_count: 161 };
 // Halfway through the G-code body after 30 min: both estimates agree on 30 min left.
 const mid = printProgress({ print_stats: { filename: 'a.gcode', state: 'printing', print_duration: 1800, total_duration: 1900, filament_used: 0, message: '', info: { total_layer: null, current_layer: null } }, virtual_sdcard: { file_path: null, progress: 0.4, is_active: true, file_position: 6000 }, toolhead: { homed_axes: 'xyz', position: [0, 0, 22.5, 0] } }, meta);
 assert.equal(mid.progress, 0.5); assert.equal(mid.remaining, 1800); assert.equal(mid.elapsed, 1900); assert.equal(mid.totalLayers, 161);
 assert.equal(mid.currentLayer, 81, 'Layer derived from Z when Klipper does not report it');
 // Running slow: the file-based extrapolation takes over as progress grows.
 const slow = printProgress({ print_stats: { filename: 'a.gcode', state: 'printing', print_duration: 4000, total_duration: 4100, filament_used: 0, message: '', info: { total_layer: 161, current_layer: 130 } }, virtual_sdcard: { file_path: null, progress: 0.8, is_active: true, file_position: 9000 } }, meta);
 assert.equal(slow.progress, 0.8); assert.equal(slow.currentLayer, 130); assert.ok(Math.abs(slow.remaining! - (0 * 0.2 + 1000 * 0.8)) < 1e-6);
 // No metadata: virtual_sdcard progress and file-only estimate.
 const bare = printProgress({ print_stats: { filename: 'b.gcode', state: 'printing', print_duration: 600, total_duration: 650, filament_used: 0, message: '' }, virtual_sdcard: { file_path: null, progress: 0.25, is_active: true, file_position: 10 } });
 assert.equal(bare.progress, 0.25); assert.equal(bare.remaining, 1800); assert.equal(bare.totalLayers, null);
 const done = printProgress({ print_stats: { filename: 'b.gcode', state: 'complete', print_duration: 600, total_duration: 650, filament_used: 0, message: '' }, virtual_sdcard: { file_path: null, progress: 0.999, is_active: false, file_position: 10 } });
 assert.equal(done.progress, 1); assert.equal(done.remaining, 0);
 assert.equal(printProgress({}).remaining, null);
});

test('temperature series: backfill, append, window', () => {
 const store = { temperatures: Array.from({ length: 1200 }, (_, i) => 20 + i / 100), targets: Array(1200).fill(0), powers: Array(1200).fill(0) };
 const s = seriesFromStore(store, 10_000, 600);
 assert.equal(s.t.length, 600); assert.equal(s.t[599], 10_000); assert.equal(s.t[0], 10_000 - 599); assert.equal(s.temp[599], 20 + 1199 / 100);
 const same = appendSample(s, 10_000.5, 50, 60, 0.5, 600); assert.equal(same, s, 'Samples closer than 1 s are dropped');
 const next = appendSample(s, 10_001, 50, 60, 0.5, 600);
 assert.equal(next.t.length, 600, 'Window keeps 10 minutes'); assert.equal(next.target[599], 60); assert.equal(next.t[0], 10_001 - 599);
 assert.equal(trimSeries(emptySeries(), 600).t.length, 0);
 assert.equal(seriesFromStore(undefined, 0, 600).t.length, 0);
});

test('queue reordering', () => {
 const jobs = ['a', 'b', 'c'].map((f, i) => ({ filename: f, job_id: String(i), time_added: 0, time_in_queue: 0 })) as QueuedJob[];
 assert.deepEqual(reorderQueue(jobs, 2, -1), ['a', 'c', 'b']);
 assert.deepEqual(reorderQueue(jobs, 0, 1), ['b', 'a', 'c']);
 assert.equal(reorderQueue(jobs, 0, -1), null); assert.equal(reorderQueue(jobs, 2, 1), null);
});
