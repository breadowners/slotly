import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, makeTiles } from '../geometry';
import { defaultConnection } from '../connections';
import { defaultPrinter } from '../printers';
import { planPlates } from '../printing';
import { configHash, effectiveStatus, jobsStore, plateHashes, slicingSummary, type DesignInput } from '../jobs';
import { sliceRunner } from './runner';

const design: DesignInput = { settings: defaults, connection: defaultConnection, printer: defaultPrinter };
const plates = planPlates(makeTiles(defaults), defaults, defaultConnection, defaultPrinter), hashes = plateHashes(design, plates);
const stats = { printTimeSeconds: 60, printTimeText: '1m 0s', filamentGrams: 2, filamentMm: 600, filamentCm3: 1.6, layers: 10, maxZ: 2 };
const idle = () => new Promise<void>(ok => { if (!sliceRunner.getState().running) return ok(); const off = sliceRunner.subscribe(() => { if (!sliceRunner.getState().running) { off(); ok(); } }); });

/** Fake bridge: each slice resolves when `release()` is called; aborts reject like fetch does. */
function fakeBridge(fail?: (index: number) => Response | undefined) {
 const pending: { index: number; resolve: () => void }[] = [], calls: number[] = [];
 globalThis.fetch = (async (_url: string, init: RequestInit) => {
  const body = JSON.parse(String(init.body)), index = body.plateIndex as number;
  calls.push(index);
  assert.equal(typeof body.plate, 'string'); assert.deepEqual(body.bed.width, 220);
  const failure = fail?.(index); if (failure) return failure;
  await new Promise<void>((resolve, reject) => {
   pending.push({ index, resolve });
   init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  return new Response(JSON.stringify({ jobId: `job-${index}`, filename: `p${index}.gcode`, stats, warnings: [], log: '' }), { headers: { 'Content-Type': 'application/json' } });
 }) as typeof fetch;
 const release = async () => { while (!pending.length) await new Promise(r => setTimeout(r, 1)); pending.shift()!.resolve(); await new Promise(r => setTimeout(r, 5)); };
 return { calls, release, waiting: () => pending.map(p => p.index) };
}
const status = (i: number) => { const s = jobsStore.getState(); return effectiveStatus(s.jobs[i], hashes[i], configHash(s.config)); };

test('plates slice one at a time: queued → slicing → done', async () => {
 jobsStore.reset();
 const bridge = fakeBridge();
 sliceRunner.start([0, 1, 2].map(i => ({ plate: plates[i], designHash: hashes[i] })), design);
 await new Promise(r => setTimeout(r, 5));
 assert.deepEqual([0, 1, 2].map(status), ['slicing', 'queued', 'queued']);
 assert.deepEqual(bridge.calls, [0], 'only one request in flight');
 sliceRunner.start([{ plate: plates[1], designHash: hashes[1] }, { plate: plates[3], designHash: hashes[3] }], design);
 assert.deepEqual(sliceRunner.getState().queue, [1, 2, 3], 'already queued plates are not added twice');
 assert.equal(sliceRunner.getState().total, 4);
 await bridge.release();
 assert.equal(status(0), 'done'); assert.equal(status(1), 'slicing');
 await bridge.release(); await bridge.release(); await bridge.release(); await idle();
 assert.deepEqual(bridge.calls, [0, 1, 2, 3]);
 assert.equal(slicingSummary(jobsStore.getState(), hashes).done, 4);
 assert.deepEqual(sliceRunner.getState(), { running: false, current: null, queue: [], total: 4, finished: 4, failed: 0 });
 assert.equal(jobsStore.getState().jobs[2].jobId, 'job-2');
});

test('cancel stops the running plate and restores previous results', async () => {
 jobsStore.reset();
 jobsStore.setJob(1, { designHash: hashes[1], configHash: configHash(jobsStore.getState().config), status: 'done', jobId: 'old-1', stats });
 const bridge = fakeBridge();
 sliceRunner.start([0, 1, 2].map(i => ({ plate: plates[i], designHash: hashes[i] })), design);
 await new Promise(r => setTimeout(r, 5));
 sliceRunner.dequeue(2);
 assert.equal(status(2), 'idle', 'a dequeued plate goes back to not sliced');
 sliceRunner.cancel(); await idle();
 assert.equal(status(0), 'idle'); assert.equal(status(1), 'done'); assert.equal(jobsStore.getState().jobs[1].jobId, 'old-1');
 assert.deepEqual(bridge.calls, [0]);
});

test('errors are per plate; a missing bridge stops the run', async () => {
 jobsStore.reset();
 const json = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json' } });
 let bridge = fakeBridge(i => i === 0 ? json(422, 'Empty layers') : undefined);
 sliceRunner.start([0, 1].map(i => ({ plate: plates[i], designHash: hashes[i] })), design);
 await bridge.release(); await idle();
 assert.equal(status(0), 'error'); assert.equal(jobsStore.getState().jobs[0].error, 'Empty layers'); assert.equal(status(1), 'done');
 assert.equal(sliceRunner.getState().failed, 1);
 jobsStore.reset();
 bridge = fakeBridge(() => json(503, 'PrusaSlicer was not found.'));
 sliceRunner.start([0, 1, 2].map(i => ({ plate: plates[i], designHash: hashes[i] })), design);
 await idle();
 assert.deepEqual(bridge.calls, [0], 'the run stops after the bridge reports no slicer');
 assert.deepEqual([0, 1, 2].map(status), ['error', 'idle', 'idle']);
 jobsStore.reset();
});
