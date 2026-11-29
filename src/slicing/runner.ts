/**
 * Client-side slicing queue. Plates are sliced one after another (the bridge runs one PrusaSlicer at a time
 * anyway), so each plate's status is exact: queued → slicing → done | error. Cancel aborts the running
 * request (the bridge then stops PrusaSlicer) and puts every unfinished plate back to its previous result.
 * Lives outside React so a run survives tab switches.
 */
import { useSyncExternalStore } from 'react';
import type { PrintPlate } from '../printing';
import { configHash, jobsStore, type PlateJob, type SliceConfig } from '../jobs';
import { BridgeError, slicePlate, type PlateDesign } from './api';

export type SliceItem = { plate: PrintPlate; designHash: string };
type Task = SliceItem & { design: PlateDesign; config: SliceConfig; previous?: PlateJob };
export type RunnerState = { running: boolean; current: number | null; queue: number[]; total: number; finished: number; failed: number; lastError?: string };

/** Results sliced in this session (known to exist on the bridge; no need to re-check them). */
export const freshJobs = new Set<string>();
const idle: RunnerState = { running: false, current: null, queue: [], total: 0, finished: 0, failed: 0 };
let state = idle, tasks: Task[] = [], controller: AbortController | null = null, currentTask: Task | null = null;
const listeners = new Set<() => void>();
const set = (patch: Partial<RunnerState>) => { state = { ...state, ...patch }; for (const l of [...listeners]) l(); };
const restore = (t: Task) => t.previous ? jobsStore.setJob(t.plate.index, t.previous) : jobsStore.clearJob(t.plate.index);

async function loop() {
 while (tasks.length) {
  const task = tasks.shift()!; currentTask = task;
  const ctrl = controller = new AbortController(), cfg = configHash(task.config);
  set({ current: task.plate.index, queue: tasks.map(t => t.plate.index) });
  jobsStore.setJob(task.plate.index, { designHash: task.designHash, configHash: cfg, status: 'slicing', error: undefined, warnings: undefined });
  try {
   const r = await slicePlate(task.plate, task.design, task.config, { signal: ctrl.signal });
   freshJobs.add(r.jobId);
   jobsStore.setJob(task.plate.index, { designHash: task.designHash, configHash: cfg, status: 'done', jobId: r.jobId, stats: r.stats, filename: r.filename, warnings: r.warnings, error: undefined, uploaded: undefined });
   set({ finished: state.finished + 1 });
  } catch (e) {
   if (ctrl.signal.aborted) { restore(task); continue; }
   const err = e as BridgeError;
   jobsStore.setJob(task.plate.index, { designHash: task.designHash, configHash: cfg, status: 'error', error: err.message });
   set({ failed: state.failed + 1, lastError: err.message });
   // Without a bridge or PrusaSlicer nothing else can succeed: stop and put the rest back.
   if (err instanceof BridgeError && (err.unavailable || err.status === 503)) { tasks.splice(0).forEach(restore); }
  } finally { currentTask = null; controller = null; }
 }
 set({ running: false, current: null, queue: [] });
}

export const sliceRunner = {
 getState: () => state,
 subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
 /** Queue plates (skipping ones already queued or running) with the current design and slicing config. */
 start(items: SliceItem[], design: PlateDesign, config: SliceConfig = jobsStore.getState().config) {
  const busy = new Set([...tasks.map(t => t.plate.index), ...(currentTask ? [currentTask.plate.index] : [])]);
  const fresh = items.filter(i => !busy.has(i.plate.index));
  if (!fresh.length) return;
  const cfg = configHash(config);
  for (const item of fresh) {
   const previous = jobsStore.getState().jobs[item.plate.index];
   tasks.push({ ...item, design, config, previous: previous && previous.status !== 'queued' && previous.status !== 'slicing' ? previous : undefined });
   jobsStore.setJob(item.plate.index, { designHash: item.designHash, configHash: cfg, status: 'queued', error: undefined });
  }
  if (state.running) { set({ total: state.total + fresh.length, queue: tasks.map(t => t.plate.index) }); return; }
  set({ ...idle, running: true, total: fresh.length, queue: tasks.map(t => t.plate.index) });
  void loop();
 },
 /** Stop the run: abort the plate being sliced and drop the queue; those plates keep their previous results. */
 cancel() {
  tasks.splice(0).forEach(restore);
  controller?.abort();
  set({ queue: [] });
 },
 /** Remove one plate from the queue (not the one being sliced). */
 dequeue(plateIndex: number) {
  const i = tasks.findIndex(t => t.plate.index === plateIndex);
  if (i < 0) return;
  restore(tasks.splice(i, 1)[0]);
  set({ total: Math.max(0, state.total - 1), queue: tasks.map(t => t.plate.index) });
 },
};
export const useSliceRunner = () => useSyncExternalStore(sliceRunner.subscribe, sliceRunner.getState, sliceRunner.getState);
