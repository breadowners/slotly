import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, makeTiles } from './geometry';
import { defaultConnection } from './connections';
import { PRINTERS, defaultPrinter } from './printers';
import { planPlates } from './printing';
import { DEFAULT_SLICE_CONFIG, configHash, designHash, effectiveStatus, hashString, jobsStore, plateHashes, readyJobs, slicingSummary, stableStringify, type DesignInput } from './jobs';

const design = (patch: Partial<DesignInput> = {}): DesignInput => ({ settings: defaults, connection: defaultConnection, printer: defaultPrinter, ...patch });
const plan = (d: DesignInput, layouts = {}) => planPlates(makeTiles(d.settings, layouts, d.connection, d.printer), d.settings, d.connection, d.printer);
const stats = { printTimeSeconds: 3600, printTimeText: '1h', filamentGrams: 50, filamentMm: 16000, filamentCm3: 40, layers: 160, maxZ: 45, filamentCost: 1 };

test('stable hashing ignores key order and float noise', () => {
 assert.equal(stableStringify({ b: 1, a: [1, { d: undefined, c: 0.1 + 0.2 }] }), '{"a":[1,{"c":0.3}],"b":1}');
 assert.equal(hashString('slotly'), hashString('slotly')); assert.notEqual(hashString('slotly'), hashString('slotlz'));
 assert.match(hashString(''), /^[0-9a-f]{14}$/);
 const d = design(), plates = plan(d);
 assert.deepEqual(plateHashes(d, plates), plateHashes(design(), plan(design())), 'Same design, same hashes');
 assert.equal(new Set(plateHashes(d, plates)).size, plates.length, 'Plates with different parts hash differently');
});

test('design changes stale only the affected plates; settings, joints and printer stale all', () => {
 const d = design(), plates = plan(d), before = plateHashes(d, plates);
 const tile = plates[0].parts[0].tile!;
 const edited = plateHashes(d, plan(d, { [tile.id]: { columns: 2, rows: 3, split: 50 } }));
 assert.notEqual(edited[0], before[0]);
 assert.deepEqual(edited.slice(1), before.slice(1), 'Other plates keep their results');
 for (const changed of [design({ settings: { ...defaults, wall: 2 } }), design({ connection: { ...defaultConnection, type: 'dovetail' } }), design({ printer: PRINTERS.find(p => p.id === 'ender3v3se')! })]) {
  const h = plateHashes(changed, plan(changed));
  assert.ok(h.every((x, i) => x !== before[i]), 'Every plate goes stale');
 }
});

test('effective status and summary', () => {
 const d = design(), plates = plan(d), hashes = plateHashes(d, plates), cfg = configHash(DEFAULT_SLICE_CONFIG);
 jobsStore.reset();
 assert.equal(effectiveStatus(undefined, hashes[0], cfg), 'idle');
 let notified = 0; const off = jobsStore.subscribe(() => notified++);
 jobsStore.setJob(0, { designHash: hashes[0], configHash: cfg, status: 'done', jobId: 'a', stats, filename: 'p1.gcode' });
 jobsStore.setJob(1, { designHash: hashes[1], configHash: cfg, status: 'slicing' });
 jobsStore.setJob(2, { designHash: 'old', configHash: cfg, status: 'done', stats });
 jobsStore.setJob(3, { designHash: hashes[3], configHash: cfg, status: 'error', error: 'boom' });
 assert.equal(notified, 4); off();
 const s = jobsStore.getState();
 assert.equal(effectiveStatus(s.jobs[0], hashes[0], cfg), 'done');
 assert.equal(effectiveStatus(s.jobs[1], 'anything', cfg), 'slicing', 'In-flight work is never stale');
 assert.equal(effectiveStatus(s.jobs[2], hashes[2], cfg), 'stale');
 assert.equal(effectiveStatus(s.jobs[3], hashes[3], cfg), 'error');
 assert.deepEqual(slicingSummary(s, hashes), { total: plates.length, done: 1, stale: 1, active: 1, errors: 1, printTimeSeconds: 3600, filamentGrams: 50, filamentMm: 16000, filamentCost: 1 });
 assert.deepEqual(readyJobs(s, hashes).map(j => j.plateIndex), [0]);
 // Changing a slicing setting stales every finished result.
 jobsStore.setOverride('layer_height', 0.2);
 const cfg2 = configHash(jobsStore.getState().config);
 assert.notEqual(cfg2, cfg);
 assert.equal(effectiveStatus(jobsStore.getState().jobs[0], hashes[0], cfg2), 'stale');
 jobsStore.setOverride('layer_height', undefined);
 assert.equal(configHash(jobsStore.getState().config), cfg, 'Resetting to the profile value restores the hash');
 assert.equal(configHash({ ...DEFAULT_SLICE_CONFIG, advanced: [['', '']] }), cfg, 'Blank advanced rows do not count');
 jobsStore.prune(2); assert.deepEqual(Object.keys(jobsStore.getState().jobs), ['0', '1']);
 jobsStore.clearJob(0); assert.deepEqual(Object.keys(jobsStore.getState().jobs), ['1']);
 jobsStore.reset();
});
