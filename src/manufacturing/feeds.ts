/**
 * Live data feeds for the Manufacturing workspace, bound to the app-wide printer client (printer.ts):
 * file list + metadata cache, job queue, print history, webcams, temperature history (charts) and the console.
 * Lists refresh on Moonraker notifications (filelist / job queue / history changed), so they stay current
 * without polling. Only read methods are called here; writes go through `actions` and must be confirmed in the UI.
 */
import { useSyncExternalStore } from 'react';
import { printerStore } from './printer';
import { appendSample, emptySeries, seriesFromStore, trimSeries, type TempSeries } from './format';
import type { FileEntry, FileMetadata, HistoryJob, JobQueueStatus, MoonrakerClient, Webcam } from './moonraker';

/** Chart window (seconds). */
export const TEMP_WINDOW = 600;
export type ConsoleLine = { id: number; time: number; kind: 'command' | 'response' | 'error'; text: string };
export type Heater = 'extruder' | 'heater_bed';
export type FeedsState = {
 /** Bumps every time the feeds bind to a new client (new address / reconnect from scratch). */ epoch: number;
 files: FileEntry[] | null; filesError?: string;
 /** Metadata by path relative to gcodes (null = not available for that file). */ meta: Record<string, FileMetadata | null>;
 queue: JobQueueStatus | null; queueError?: string;
 history: HistoryJob[] | null; historyError?: string;
 webcams: Webcam[] | null; webcamError?: string;
 temps: Record<Heater, TempSeries>;
 /** Temperature history came from Moonraker's temperature_store (not only live samples). */ tempsBackfilled: boolean;
 console: ConsoleLine[];
 refreshing: boolean;
};

const MAX_CONSOLE = 400;
const fresh = (epoch: number): FeedsState => ({ epoch, files: null, meta: {}, queue: null, history: null, webcams: null, temps: { extruder: emptySeries(), heater_bed: emptySeries() }, tempsBackfilled: false, console: [], refreshing: false });

let state = fresh(0);
const listeners = new Set<() => void>();
function set(patch: Partial<FeedsState> | ((s: FeedsState) => Partial<FeedsState>)) {
 state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
 for (const l of [...listeners]) l();
}
const msg = (e: unknown) => (e as Error)?.message || String(e);

let bound: MoonrakerClient | null = null, offs: (() => void)[] = [], started = false, lineId = 1, consoleLoaded: MoonrakerClient | null = null;
const inflightMeta = new Set<string>();
let filesTimer: ReturnType<typeof setTimeout> | null = null;

function pushConsole(kind: ConsoleLine['kind'], text: string) {
 set(s => ({ console: [...s.console.slice(-(MAX_CONSOLE - 1)), { id: lineId++, time: Date.now(), kind, text }] }));
}
/** Is this the client the feeds are bound to (results of stale requests are dropped). */
const current = (c: MoonrakerClient) => bound === c;

async function refreshFiles(c: MoonrakerClient) {
 try {
  const files = (await c.listFiles('gcodes')).slice().sort((a, b) => b.modified - a.modified);
  if (!current(c)) return;
  // Drop cached metadata for files that changed or vanished.
  const meta = { ...state.meta };
  for (const p of Object.keys(meta)) { const f = files.find(x => x.path === p); if (!f || (meta[p] && meta[p]!.modified !== undefined && Math.abs((meta[p]!.modified ?? 0) - f.modified) > 0.5)) delete meta[p]; }
  set({ files, meta, filesError: undefined });
 } catch (e) { if (current(c)) set({ filesError: msg(e) }); }
}
async function refreshQueue(c: MoonrakerClient) {
 try { const queue = await c.jobQueue(); if (current(c)) set({ queue, queueError: undefined }); }
 catch (e) { if (current(c)) set({ queueError: msg(e) }); }
}
async function refreshHistory(c: MoonrakerClient) {
 try { const h = await c.history({ limit: 30, order: 'desc' }); if (current(c)) set({ history: h.jobs, historyError: undefined }); }
 catch (e) { if (current(c)) set({ historyError: msg(e) }); }
}
async function refreshWebcams(c: MoonrakerClient) {
 try { const webcams = (await c.webcams()).filter(w => w.enabled !== false); if (current(c)) set({ webcams, webcamError: undefined }); }
 catch (e) { if (current(c)) set({ webcams: [], webcamError: msg(e) }); }
}
/** Backfill the charts from Moonraker's 1 Hz temperature store, keeping live samples newer than it. */
async function backfillTemps(c: MoonrakerClient) {
 try {
  const store = await c.temperatureStore();
  if (!current(c)) return;
  // The store ends "now", so it already covers every live sample taken so far.
  const now = Date.now() / 1000, temps = { ...state.temps };
  for (const h of ['extruder', 'heater_bed'] as const) {
   const base = seriesFromStore(store[h], now, TEMP_WINDOW);
   temps[h] = trimSeries(base.t.length ? base : state.temps[h], TEMP_WINDOW);
  }
  set({ temps, tempsBackfilled: true });
 } catch { /* temperature_store unavailable: charts build from live updates */ }
}
function sampleTemps(c: MoonrakerClient) {
 const st = c.status, t = Date.now() / 1000;
 let temps = state.temps, changed = false;
 for (const h of ['extruder', 'heater_bed'] as const) {
  const v = st[h]; if (!v || !Number.isFinite(v.temperature)) continue;
  const next = appendSample(temps[h], t, v.temperature, v.target ?? 0, v.power ?? 0, TEMP_WINDOW);
  if (next !== temps[h]) { temps = { ...temps, [h]: next }; changed = true; }
 }
 if (changed) set({ temps });
}
function loadAll(c: MoonrakerClient) {
 if (c.state !== 'connected') return;
 set({ refreshing: true });
 void Promise.allSettled([refreshFiles(c), refreshQueue(c), refreshHistory(c), refreshWebcams(c), backfillTemps(c)]).then(() => { if (current(c)) set({ refreshing: false }); });
}

function bind(c: MoonrakerClient | null) {
 if (c === bound) return;
 for (const off of offs) off(); offs = [];
 bound = c;
 inflightMeta.clear();
 state = fresh(state.epoch + 1);
 for (const l of [...listeners]) l();
 if (!c) return;
 offs = [
  c.on('state', s => { if (s === 'connected') loadAll(c); }),
  c.on('klippy', k => { if (k === 'ready') { void refreshWebcams(c); void backfillTemps(c); } }),
  c.on('status', diff => { if (diff.extruder || diff.heater_bed) sampleTemps(c); }),
  c.on('filelist_changed', () => { if (filesTimer) clearTimeout(filesTimer); filesTimer = setTimeout(() => void refreshFiles(c), 250); }),
  c.on('job_queue_changed', e => { if (e?.updated_queue) set(s => ({ queue: { queued_jobs: e.updated_queue!, queue_state: e.queue_state ?? s.queue?.queue_state ?? 'ready' } })); else if (e?.queue_state && state.queue) set(s => ({ queue: { ...s.queue!, queue_state: e.queue_state } })); else void refreshQueue(c); }),
  c.on('history_changed', () => void refreshHistory(c)),
  c.on('gcode_response', line => pushConsole(/^!!/.test(line) ? 'error' : 'response', line)),
 ];
 loadAll(c);
}

export const feeds = {
 getState: () => state,
 subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
 /** Start following the printer client (idempotent). Called when the Manufacturing view first mounts. */
 start() {
  if (started) return;
  started = true;
  bind(printerStore.client());
  printerStore.subscribe(() => { const c = printerStore.client(); if (c !== bound) bind(c); });
 },
 refresh() { if (bound) loadAll(bound); },
 refreshFiles() { if (bound) void refreshFiles(bound); },
 refreshQueue() { if (bound) void refreshQueue(bound); },
 refreshHistory() { if (bound) void refreshHistory(bound); },
 /** Fetch metadata once per file (cached until the file changes). */
 ensureMeta(path: string) {
  const c = bound; if (!c || !path || path in state.meta || inflightMeta.has(path)) return;
  inflightMeta.add(path);
  c.fileMetadata(path).then(m => { if (current(c)) set(s => ({ meta: { ...s.meta, [path]: m } })); }, () => { if (current(c)) set(s => ({ meta: { ...s.meta, [path]: null } })); }).finally(() => inflightMeta.delete(path));
 },
 /** Console: record a line typed or issued by Slotly. */
 log(kind: ConsoleLine['kind'], text: string) { pushConsole(kind, text); },
 /** Load recent console history from Moonraker's gcode store (once, when the console opens). */
 async loadConsoleHistory() {
  const c = bound; if (!c || consoleLoaded === c) return;
  consoleLoaded = c;
  try {
   const r = await c.gcodeStore(80); if (!current(c)) return;
   set(s => {
    const first = s.console[0]?.time ?? Infinity;
    const older: ConsoleLine[] = r.gcode_store.filter(g => g.time * 1000 < first - 50).map(g => ({ id: -(lineId++), time: g.time * 1000, kind: g.type === 'command' ? 'command' : /^!!/.test(g.message) ? 'error' : 'response', text: g.message }));
    return { console: [...older, ...s.console].slice(-MAX_CONSOLE) };
   });
  } catch { /* gcode store unavailable: live responses only */ }
 },
 clearConsole() { set({ console: [] }); },
};
export const useFeeds = (): FeedsState => useSyncExternalStore(feeds.subscribe, feeds.getState, feeds.getState);
