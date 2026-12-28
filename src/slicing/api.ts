/**
 * Browser client for the local PrusaSlicer bridge (server/slicer-bridge.ts, /api/slicer/*).
 * The bridge only exists when Slotly runs locally (npm run dev / npm start); on a static host
 * every call reports `unavailable` instead of throwing at import time. On the public site the same calls go to
 * OrcaSlicer's engine in the visitor's browser (./browser) instead.
 */
import type { Snapshot } from '../../server/library';
import type { Settings } from '../geometry';
import type { Connection } from '../connections';
import type { Printer } from '../printers';
import type { OpenSeamJoint } from '../levels';
import { bedFor, plate3MF, type PrintPlate } from '../printing';
import { configHash, jobsStore, type SliceConfig } from '../jobs';
import { PUBLIC } from '../site';
import { BridgeError } from './errors';
import type { SliceResponse, SlicerStatus, ProfileInfo, FilamentInfo } from '../../server/slicer-bridge';

export type { SliceResponse, SlicerStatus, ProfileInfo, FilamentInfo };
export { OVERRIDES, OVERRIDE_KEYS, FILL_PATTERNS, SEAM_POSITIONS, isBlockedKey, isAdvancedKey } from '../../server/profiles';

const BASE = '/api/slicer';
export { BridgeError };

async function request<T>(path: string, init?: RequestInit): Promise<T> {
 let res: Response;
 try { res = await fetch(`${BASE}${path}`, init); } catch { throw new BridgeError('The Slotly slicer bridge is not reachable. Run Slotly locally with npm run dev or npm start.', 0); }
 const type = res.headers.get('content-type') || '';
 if (!type.includes('application/json')) throw new BridgeError(res.ok ? 'The slicer bridge is not available on this server. Run Slotly locally with npm run dev or npm start.' : `Slicer bridge error ${res.status}.`, res.ok ? 404 : res.status);
 const body = await res.json();
 if (!res.ok) throw new BridgeError(body?.error || `Slicer bridge error ${res.status}.`, res.status, body?.log);
 return body as T;
}

/** Last known engine availability (for the Slicing tab hint on every workspace). */
export type EngineState = { state: 'unknown' | 'ready' | 'unavailable'; reason?: string };
let engine: EngineState = { state: 'unknown' };
const engineListeners = new Set<() => void>();
const setEngine = (next: EngineState) => { if (next.state === engine.state && next.reason === engine.reason) return; engine = next; for (const l of [...engineListeners]) l(); };
export const engineStore = { getState: () => engine, subscribe(fn: () => void) { engineListeners.add(fn); return () => { engineListeners.delete(fn); }; } };

/** Bridge + PrusaSlicer availability, profiles and filament presets (also updates engineStore). */
export function slicerStatus(signal?: AbortSignal): Promise<SlicerStatus> {
 if (PUBLIC) {
  const error = typeof WebAssembly === 'undefined' || typeof Worker === 'undefined' ? 'This browser cannot run the slicing engine. Try a current Chrome, Edge, Firefox or Safari.' : undefined;
  setEngine(error ? { state: 'unavailable', reason: error } : { state: 'ready' });
  return Promise.resolve({ available: !error, binary: null, version: null, error, busy: false, queued: 0, profiles: [], filaments: [], defaultProfile: null, userPresetDir: null, jobs: 0 });
 }
 return request<SlicerStatus>('/status', { signal, cache: 'no-store' }).then(s => {
  setEngine(s.available ? { state: 'ready' } : { state: 'unavailable', reason: s.error || 'PrusaSlicer is not available.' });
  return s;
 }, e => { if ((e as Error)?.name !== 'AbortError') setEngine({ state: 'unavailable', reason: (e as Error).message }); throw e; });
}

/** Uint8Array → base64 without blowing the call stack on large plates. */
export function toBase64(bytes: Uint8Array): string {
 let s = '';
 for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
 return btoa(s);
}

/** How far a slice is (public site; the bridge does not report it). */
export type SliceProgress = { percent?: number; text: string };
export type PlateDesign = { snapshot?: Snapshot; settings: Settings; connection: Connection; printer: Printer; openJoint?: OpenSeamJoint };
/** Slice one plate: builds its 3MF client-side (plate3MF) and runs PrusaSlicer with the given config. */
export async function slicePlate(plate: PrintPlate, design: PlateDesign, config: SliceConfig, opts: { name?: string; version?: number; signal?: AbortSignal; onProgress?: (p: SliceProgress) => void } = {}): Promise<SliceResponse> {
 // Not import().then(): the build would take every slicing error for a part of Slotly that did not load (see bootstrap.ts).
 if (PUBLIC) { const engine = await import('./browser/engine'); return engine.slicePlate(plate, design, config, opts); }
 const body = {
  plate: toBase64(plate3MF(plate, design.settings, design.connection, design.printer, design.openJoint)), plateIndex: plate.index,
  profileId: config.profileId ?? undefined, filamentId: config.filamentId, overrides: config.overrides, advanced: config.advanced.filter(([k]) => k.trim()),
  bed: bedFor(design.printer), snapshot: design.snapshot, name: opts.name, version: opts.version,
 };
 return request<SliceResponse>('/slice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: opts.signal });
}

/**
 * Slice a plate and record the outcome in the shared jobs store (queued → slicing → done | error).
 * The bridge runs one PrusaSlicer at a time, so calling this for every plate queues them server-side.
 */
export async function slicePlateIntoStore(plate: PrintPlate, design: PlateDesign, designHash: string, config: SliceConfig = jobsStore.getState().config, opts: { name?: string; signal?: AbortSignal } = {}): Promise<SliceResponse | null> {
 const cfg = configHash(config);
 jobsStore.setJob(plate.index, { designHash, configHash: cfg, status: 'slicing', error: undefined, warnings: undefined });
 try {
  const r = await slicePlate(plate, design, config, opts);
  jobsStore.setJob(plate.index, { designHash, configHash: cfg, status: 'done', version: r.version, jobId: r.jobId, stats: r.stats, filename: r.filename, warnings: r.warnings, error: undefined, uploaded: undefined });
  return r;
 } catch (e) {
  jobsStore.setJob(plate.index, { designHash, configHash: cfg, status: 'error', error: (e as Error).message });
  return null;
 }
}

/** URL of a sliced plate's G-code (served from the bridge's temp folder; ?inline=1 for in-browser viewing). */
export const gcodeUrl = (jobId: string, inline = false) => `${BASE}/gcode/${encodeURIComponent(jobId)}${inline ? '?inline=1' : ''}`;
/** G-code text, e.g. for the preview parser or uploading to Moonraker. 404 → the bridge restarted; slice again. */
export async function fetchGcode(jobId: string, signal?: AbortSignal): Promise<string> {
 const res = await fetch(gcodeUrl(jobId, true), { signal });
 if (!res.ok) throw new BridgeError(res.status === 404 ? 'This slice is no longer on the bridge. Slice the plate again.' : `Could not load G-code (${res.status}).`, res.status);
 return res.text();
}
/** Whether the bridge still has a result (results are kept per user across restarts, newest 48). */
export async function gcodeExists(jobId: string, signal?: AbortSignal): Promise<boolean> {
 if (PUBLIC) return (await import('./browser/store')).hasGcode(jobId);
 try { return (await fetch(gcodeUrl(jobId), { method: 'HEAD', signal, cache: 'no-store' })).ok; } catch { return true; /* bridge unreachable: unknown, keep the result */ }
}
export async function fetchGcodeBlob(jobId: string, signal?: AbortSignal): Promise<Blob> {
 if (PUBLIC) {
  const blob = await (await import('./browser/store')).gcodeBlob(jobId);
  if (!blob) throw new BridgeError('This result is no longer in this browser. Slice the plate again.', 404);
  return blob;
 }
 const res = await fetch(gcodeUrl(jobId, true), { signal });
 if (!res.ok) throw new BridgeError(res.status === 404 ? 'This slice is no longer on the bridge. Slice the plate again.' : `Could not load G-code (${res.status}).`, res.status);
 return res.blob();
}

/** Open a plate in the PrusaSlicer desktop app (centered on the selected profile's bed). */
export function openInPrusaSlicer(plate: PrintPlate, design: PlateDesign, profileId?: string | null) {
 const body = { plate: toBase64(plate3MF(plate, design.settings, design.connection, design.printer, design.openJoint)), plateIndex: plate.index, profileId: profileId ?? undefined, bed: bedFor(design.printer) };
 return request<{ ok: true; file: string }>('/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

/** Whether the Design printer matches a slicer profile's bed and height (Slotly plates are centered on the profile bed). */
/** The Design printer's bed is larger than the profile's: PrusaSlicer would drop parts, so slicing is blocked. */
export const profileTooSmall = (printer: Printer, profile: ProfileInfo | undefined) => !!profile?.bed && (printer.width > profile.bed.width + 1e-6 || printer.length > profile.bed.length + 1e-6);
export function profileMismatch(printer: Printer, profile: ProfileInfo | undefined): string | null {
 if (!profile?.bed) return null;
 const bed = profile.bed, issues: string[] = [];
 if (printer.width > bed.width + 1e-6 || printer.length > bed.length + 1e-6) issues.push(`its ${printer.width} × ${printer.length} mm bed is larger than the profile's ${bed.width} × ${bed.length} mm`);
 if (profile.maxHeight && printer.height > profile.maxHeight + 1e-6) issues.push(`its ${printer.height} mm height exceeds the profile's ${profile.maxHeight} mm`);
 if (!issues.length && (bed.width - printer.width > 30 || bed.length - printer.length > 30)) issues.push(`the profile bed (${bed.width} × ${bed.length} mm) is much larger; plates use only ${printer.width} × ${printer.length} mm`);
 return issues.length ? `Design printer “${printer.name}” does not match this profile: ${issues.join('; ')}.` : null;
}
