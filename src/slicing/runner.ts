/**
 * Client-side slicing queue. Plates are sliced one after another (the bridge runs one PrusaSlicer at a time
 * anyway), so each plate's status is exact: queued → slicing → done | error. Cancel aborts the running
 * request (the bridge then stops PrusaSlicer) and puts every unfinished plate back to its previous result.
 * Lives outside React so a run survives tab switches.
 */
import { useSyncExternalStore } from 'react';
import type { PrintPlate } from '../printing';
import { configHash, jobsStore, type PlateJob, type SliceConfig } from '../jobs';
import { BridgeError, slicePlate, type PlateDesign, type SliceProgress } from './api';

export type SliceItem = { plate: PrintPlate; designHash: string };
type Task = SliceItem & { design: PlateDesign; config: SliceConfig; previous?: PlateJob; isTest?: boolean };
export type RunnerState = { running: boolean; current: number | null; currentIsTest?: boolean; queue: number[]; testQueued?: boolean; total: number; finished: number; failed: number; lastError?: string; /** Of the plate being sliced (public site). */ progress?: SliceProgress };

/** Results sliced in this session (known to exist on the bridge; no need to re-check them). */
export const freshJobs = new Set<string>();
const idle: RunnerState = { running: false, current: null, queue: [], total: 0, finished: 0, failed: 0 };
let state = idle, tasks: Task[] = [], controller: AbortController | null = null, currentTask: Task | null = null;
const listeners = new Set<() => void>();
const set = (patch: Partial<RunnerState>) => {
 state = { ...state, ...patch };
 if (!state.currentIsTest) delete state.currentIsTest;
 if (!state.testQueued) delete state.testQueued;
 for (const l of [...listeners]) l();
};
const restore = (t: Task) => {
 if (t.isTest) { if (t.previous) jobsStore.setTestJob(t.previous); else jobsStore.clearTestJob(); }
 else if (t.previous) jobsStore.setJob(t.plate.index, t.previous);
 else jobsStore.clearJob(t.plate.index);
};

async function loop() {
 while (tasks.length) {
  const task = tasks.shift()!; currentTask = task;
  const ctrl = controller = new AbortController(), cfg = configHash(task.config);
  set({
   current: task.isTest ? null : task.plate.index,
   currentIsTest: !!task.isTest,
   queue: tasks.filter(t => !t.isTest).map(t => t.plate.index),
   testQueued: tasks.some(t => t.isTest),
  });
  const setTarget = (patch: Partial<PlateJob>) => task.isTest ? jobsStore.setTestJob(patch) : jobsStore.setJob(task.plate.index, patch);
  const versionKey = task.isTest ? 'test' : String(task.plate.index);
  const version = task.design.snapshot ? undefined : jobsStore.nextVersion(versionKey);
  setTarget({ designHash: task.designHash, configHash: cfg, status: 'slicing', version, error: undefined, warnings: undefined });
  let shown = 0;
  const onProgress = (progress: SliceProgress) => { const now = performance.now(); if (now - shown < 100 && progress.text === state.progress?.text) return; shown = now; set({ progress }); };
  try {
   const r = await slicePlate(task.plate, task.design, task.config, { name: task.isTest ? 'slotly-joint-test' : undefined, version, signal: ctrl.signal, onProgress });
   freshJobs.add(r.jobId);
   if (version && r.version && r.version > version) jobsStore.recordVersion(versionKey, r.version);
   setTarget({ designHash: task.designHash, configHash: cfg, status: 'done', version: r.version ?? version, jobId: r.jobId, stats: r.stats, filename: r.filename, warnings: r.warnings, error: undefined, uploaded: undefined });
   set({ finished: state.finished + 1 });
  } catch (e) {
   if (ctrl.signal.aborted) { restore(task); continue; }
   const err = e as BridgeError;
   setTarget({ designHash: task.designHash, configHash: cfg, status: 'error', error: err.message });
   set({ failed: state.failed + 1, lastError: err.message });
   // Without a bridge or PrusaSlicer nothing else can succeed: stop and put the rest back.
   if (err instanceof BridgeError && (err.unavailable || err.status === 503)) { tasks.splice(0).forEach(restore); }
  } finally { currentTask = null; controller = null; if (state.progress) set({ progress: undefined }); }
 }
 set({ running: false, current: null, currentIsTest: false, queue: [], testQueued: false });
}

export const sliceRunner = {
 getState: () => state,
 subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
 /** Queue plates (skipping ones already queued or running) with the current design and slicing config. */
 start(items: SliceItem[], design: PlateDesign, config: SliceConfig = jobsStore.getState().config) {
  const busy = new Set([...tasks.filter(t => !t.isTest).map(t => t.plate.index), ...(currentTask && !currentTask.isTest ? [currentTask.plate.index] : [])]);
  const fresh = items.filter(i => !busy.has(i.plate.index));
  if (!fresh.length) return;
  const cfg = configHash(config);
  for (const item of fresh) {
   const previous = jobsStore.getState().jobs[item.plate.index];
   tasks.push({ ...item, design, config, previous: previous && previous.status !== 'queued' && previous.status !== 'slicing' ? previous : undefined });
   jobsStore.setJob(item.plate.index, { designHash: item.designHash, configHash: cfg, status: 'queued', error: undefined });
  }
  if (state.running) { set({ total: state.total + fresh.length, queue: tasks.filter(t => !t.isTest).map(t => t.plate.index) }); return; }
  set({ ...idle, running: true, total: fresh.length, queue: tasks.filter(t => !t.isTest).map(t => t.plate.index) });
  void loop();
 },
 /** Queue the Joint Fit Test plate for slicing on the same PrusaSlicer bridge. */
 startTest(item: SliceItem, design: PlateDesign, config: SliceConfig = jobsStore.getState().config) {
  if (currentTask?.isTest || tasks.some(t => t.isTest)) return;
  const cfg = configHash(config);
  const previous = jobsStore.getState().testJob;
  tasks.push({ ...item, design, config, isTest: true, previous: previous && previous.status !== 'queued' && previous.status !== 'slicing' ? previous : undefined });
  jobsStore.setTestJob({ designHash: item.designHash, configHash: cfg, status: 'queued', error: undefined });
  if (state.running) { set({ total: state.total + 1, testQueued: true }); return; }
  set({ ...idle, running: true, total: 1, testQueued: true });
  void loop();
 },
 /** Stop the run: abort the plate being sliced and drop the queue; those plates keep their previous results. */
 cancel() {
  tasks.splice(0).forEach(restore);
  controller?.abort();
  set({ queue: [], testQueued: false });
 },
 /** Remove one plate from the queue (not the one being sliced). */
 dequeue(plateIndex: number) {
  const i = tasks.findIndex(t => !t.isTest && t.plate.index === plateIndex);
  if (i < 0) return;
  restore(tasks.splice(i, 1)[0]);
  set({ total: Math.max(0, state.total - 1), queue: tasks.filter(t => !t.isTest).map(t => t.plate.index) });
 },
 /** Remove the Joint Fit Test plate from the queue (not if it is actively slicing). */
 dequeueTest() {
  const i = tasks.findIndex(t => t.isTest);
  if (i < 0) return;
  restore(tasks.splice(i, 1)[0]);
  set({ total: Math.max(0, state.total - 1), testQueued: false });
 },
};
export const useSliceRunner = () => useSyncExternalStore(sliceRunner.subscribe, sliceRunner.getState, sliceRunner.getState);
