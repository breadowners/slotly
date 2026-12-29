/**
 * Shared slicing state: per-plate slice results plus the selected slicer profile, filament and overrides.
 * Slicing writes it, Manufacturing reads finished results. A result is STALE when the plate's design hash
 * or the slicing config changed after it was sliced. Persisted in localStorage (memory-only where unavailable).
 */
import { storageKey } from './session';
import { useSyncExternalStore } from 'react';
import type { Settings } from './geometry';
import { resolveFinish } from './finish';
import type { Connection } from './connections';
import type { Printer } from './printers';
import type { PrintPlate } from './printing';
import type { OpenSeamJoint } from './levels';
import type { SliceStats } from '../server/profiles';

export type { SliceStats };
export type SliceStatus = 'idle' | 'queued' | 'slicing' | 'done' | 'error' | 'stale';
export type SliceConfig = {
 /** Bridge profile id; null = the bridge default (Ender-3 Pro Klipper · calibrated). */ profileId: string | null;
 /** PrusaSlicer filament preset id; null = the profile's own filament. */ filamentId: string | null;
 /** Quick overrides (server/profiles.ts OVERRIDES keys). Absent key = profile value. */ overrides: Record<string, number | string | boolean>;
 /** Advanced `key = value` overrides. */ advanced: [string, string][];
 /** Public site: build plate, for printers that take several; absent = the printer's usual one. */ plate?: string;
};
export type PlateJob = {
 plateIndex: number;
 designHash: string;
 configHash: string;
 status: Exclude<SliceStatus, 'idle' | 'stale'>;
 /** Monotonic slice version (v1, v2, …) for this plate or fit test. */
 version?: number;
 jobId?: string;
 stats?: SliceStats;
 filename?: string;
 warnings?: string[];
 error?: string;
 updatedAt: number;
 /** Set by Manufacturing after an upload: path relative to the gcodes root. */ uploaded?: { path: string; at: number; printerUrl: string };
};
export type JobsState = { config: SliceConfig; jobs: Record<number, PlateJob>; testJob?: PlateJob; versions?: Record<string, number> };
/** What a design hash covers. */
export type DesignInput = { settings: Settings; connection: Connection; printer: Printer; openJoint?: OpenSeamJoint };

export const DEFAULT_SLICE_CONFIG: SliceConfig = { profileId: null, filamentId: null, overrides: {}, advanced: [] };
const KEY = storageKey('slotly-slicing-v1');

// ---------- Hashing ----------
/** Deterministic JSON: sorted keys, numbers rounded to 1e-6, undefined dropped. */
export function stableStringify(value: unknown): string {
 if (value === null || value === undefined) return 'null';
 if (typeof value === 'number') return Number.isFinite(value) ? String(Math.round(value * 1e6) / 1e6) : 'null';
 if (typeof value !== 'object') return JSON.stringify(value);
 if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
 return `{${Object.keys(value).filter(k => (value as Record<string, unknown>)[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`).join(',')}}`;
}
/** cyrb53: fast 53-bit string hash, as 14 hex chars. */
export function hashString(str: string, seed = 0): string {
 let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
 for (let i = 0; i < str.length; i++) { const ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
 h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
 h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
 return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}
/**
 * Hash of everything that shapes one plate's printed geometry: settings, joints, printer, and the plate's parts
 * (placement, rotation, tile size, compartment layout and joint edges). Other plates' edits do not stale it.
 */
export function designHash(design: DesignInput, plate: PrintPlate): string {
 const { settings, connection, printer, openJoint } = design;
 // The finish in effect (older designs without one get the defaults, which change their geometry). Where the trays go does not change them, and
 // which outer walls that leaves away is in the parts.
 return hashString(stableStringify({
  settings: { ...settings, place: undefined, openSides: undefined, finish: resolveFinish(settings) }, connection, openJoint, printer: { id: printer.id, model: printer.model, width: printer.width, length: printer.length, height: printer.height },
  parts: plate.parts.map(({ tile, rod, solidBoxes: _sb, customSettings, customConnection, customOpenJoint, ...p }) => ({
   ...p,
   customSettings: customSettings && { height: customSettings.height, wall: customSettings.wall, base: customSettings.base, bottomless: customSettings.bottomless, gap: customSettings.gap },
   customConnection,
   customOpenJoint,
   tile: tile && { index: tile.index, level: tile.level, height: tile.height, row: tile.row, column: tile.column, width: tile.width, length: tile.length, layout: tile.layout, edges: tile.edges, openEdges: tile.openEdges, openSides: tile.layout.openWalls ? undefined : tile.openSides, wallLocks: tile.wallLocks, sockets: tile.sockets, testCoupon: tile.testCoupon, testMarks: tile.testMarks },
   rod: rod && { length: rod.length, diameter: rod.diameter },
  })),
 }));
}
export const plateHashes = (design: DesignInput, plates: PrintPlate[]) => plates.map(p => designHash(design, p));
export const configHash = (config: SliceConfig) => hashString(stableStringify({ ...config, advanced: config.advanced.filter(([k]) => k.trim()) }));

/** Status shown for a plate: finished results whose design/config hash no longer match are stale. */
export function effectiveStatus(job: PlateJob | undefined, design: string, config: string): SliceStatus {
 if (!job) return 'idle';
 if ((job.status === 'done' || job.status === 'error') && (job.designHash !== design || job.configHash !== config)) return 'stale';
 return job.status;
}
export type SlicingSummary = { total: number; done: number; stale: number; active: number; errors: number; printTimeSeconds: number; filamentGrams: number; filamentMm: number; filamentCost: number };
export function slicingSummary(state: JobsState, hashes: string[], cfg: string = configHash(state.config)): SlicingSummary {
 const sum: SlicingSummary = { total: hashes.length, done: 0, stale: 0, active: 0, errors: 0, printTimeSeconds: 0, filamentGrams: 0, filamentMm: 0, filamentCost: 0 };
 hashes.forEach((h, i) => {
  const job = state.jobs[i], status = effectiveStatus(job, h, cfg);
  if (status === 'done') { sum.done++; sum.printTimeSeconds += job!.stats?.printTimeSeconds || 0; sum.filamentGrams += job!.stats?.filamentGrams || 0; sum.filamentMm += job!.stats?.filamentMm || 0; sum.filamentCost += job!.stats?.filamentCost || 0; }
  else if (status === 'stale') sum.stale++;
  else if (status === 'queued' || status === 'slicing') sum.active++;
  else if (status === 'error') sum.errors++;
 });
 return sum;
}
/** Finished, current results (for Manufacturing). */
export const readyJobs = (state: JobsState, hashes: string[], cfg: string = configHash(state.config)) => hashes.map((h, i) => state.jobs[i]).filter((job, i): job is PlateJob => effectiveStatus(job, hashes[i], cfg) === 'done');

// ---------- Store ----------
type Listener = () => void;
function storage(): Storage | null { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } }
function load(): JobsState {
 try {
  const raw = JSON.parse(storage()?.getItem(KEY) || 'null') as Partial<JobsState> | null;
  if (!raw || typeof raw !== 'object') throw 0;
  const config = { ...DEFAULT_SLICE_CONFIG, ...(raw.config || {}) };
  if (!Array.isArray(config.advanced)) config.advanced = [];
  if (!config.overrides || typeof config.overrides !== 'object') config.overrides = {};
  const jobs: Record<number, PlateJob> = {};
  // In-flight work does not survive a reload.
  for (const [k, j] of Object.entries(raw.jobs || {})) if (j && typeof j === 'object' && (j.status === 'done' || j.status === 'error')) jobs[Number(k)] = j;
  const rawTest = raw.testJob;
  const testJob = rawTest && typeof rawTest === 'object' && (rawTest.status === 'done' || rawTest.status === 'error') ? rawTest : undefined;
  const versions = raw.versions && typeof raw.versions === 'object' && !Array.isArray(raw.versions)
   ? Object.fromEntries(Object.entries(raw.versions).filter(([, v]) => typeof v === 'number' && Number.isInteger(v) && v > 0))
   : undefined;
  return { config, jobs, testJob, ...(versions && Object.keys(versions).length ? { versions } : {}) };
 } catch { return { config: DEFAULT_SLICE_CONFIG, jobs: {} }; }
}
let state: JobsState = load();
const listeners = new Set<Listener>();
function commit(next: JobsState) {
 state = next;
 try { storage()?.setItem(KEY, JSON.stringify(next)); } catch { /* storage full or blocked; state stays in memory */ }
 for (const l of [...listeners]) l();
}
export const jobsStore = {
 getState: () => state,
 subscribe(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn); }; },
 setConfig(patch: Partial<SliceConfig>) { commit({ ...state, config: { ...state.config, ...patch } }); },
 /** Set (value) or reset to profile (undefined) one quick override. */
 setOverride(key: string, value: number | string | boolean | undefined) { const overrides = { ...state.config.overrides }; if (value === undefined) delete overrides[key]; else overrides[key] = value; commit({ ...state, config: { ...state.config, overrides } }); },
 /** Create or patch a plate's job. `designHash`/`configHash` are required when creating. */
 setJob(plateIndex: number, patch: Partial<PlateJob>) {
  const prev = state.jobs[plateIndex];
  const job = { ...(prev || { plateIndex, designHash: '', configHash: '', status: 'queued' }), ...patch, plateIndex, updatedAt: Date.now() } as PlateJob;
  commit({ ...state, jobs: { ...state.jobs, [plateIndex]: job } });
 },
 clearJob(plateIndex: number) { const jobs = { ...state.jobs }; delete jobs[plateIndex]; commit({ ...state, jobs }); },
 /** Create or patch the joint fit-test plate's slice job (tracked independently of organizer plates). */
 setTestJob(patch: Partial<PlateJob>) {
  const prev = state.testJob;
  const testJob = { ...(prev || { plateIndex: 0, designHash: '', configHash: '', status: 'queued' }), ...patch, plateIndex: 0, updatedAt: Date.now() } as PlateJob;
  commit({ ...state, testJob });
 },
 clearTestJob() { if (!state.testJob) return; const { testJob: _drop, ...rest } = state; commit(rest); },
 /** Another device may already have used the requested version. */
 recordVersion(key: string, version: number) {
  if (version > (state.versions?.[key] ?? 0)) commit({ ...state, versions: { ...state.versions, [key]: version } });
 },
 /** Increment and persist the slice version counter for a plate key ('test' or plate index). */
 nextVersion(key: string): number {
  const cur = state.versions?.[key] ?? 0;
  const next = cur + 1;
  commit({ ...state, versions: { ...(state.versions || {}), [key]: next } });
  return next;
 },
 /** Drop results for plates that no longer exist (plate count shrank). */
 prune(plateCount: number) { if (Object.keys(state.jobs).some(k => Number(k) >= plateCount)) commit({ ...state, jobs: Object.fromEntries(Object.entries(state.jobs).filter(([k]) => Number(k) < plateCount)) }); },
 clearAll() { commit({ ...state, jobs: {} }); },
 /** Tests only. */
 reset(next: JobsState = { config: DEFAULT_SLICE_CONFIG, jobs: {} }) { commit(next); },
};
export const useJobs = (): JobsState => useSyncExternalStore(jobsStore.subscribe, jobsStore.getState, jobsStore.getState);
