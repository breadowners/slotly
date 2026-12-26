/**
 * Loads a sliced plate's toolpaths for the preview: fetch + parse in a Web Worker (multi-MB G-code stays off
 * the main thread), falling back to the main thread where workers are unavailable. Keeps the last few models.
 */
import { parseGcode, type GcodeModel } from './gcode';
import { PUBLIC } from '../site';
import { BridgeError, fetchGcodeBlob, gcodeUrl } from './api';

const CACHE = 4;
const cache = new Map<string, GcodeModel>();
const pending = new Map<number, { resolve: (m: GcodeModel) => void; reject: (e: Error) => void }>();
let worker: Worker | null | undefined, seq = 0;

function getWorker(): Worker | null {
 if (worker !== undefined) return worker;
 try {
  worker = new Worker(new URL('./gcode.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<{ id: number; model?: GcodeModel; error?: string; status?: number }>) => {
   const p = pending.get(e.data.id); if (!p) return;
   pending.delete(e.data.id);
   e.data.model ? p.resolve(e.data.model) : p.reject(new BridgeError(e.data.error || 'Could not read the G-code.', e.data.status ?? 0));
  };
  worker.onerror = () => { worker?.terminate(); worker = null; for (const [id, p] of pending) { pending.delete(id); p.reject(new Error('retry')); } };
 } catch { worker = null; }
 return worker;
}

const remember = (jobId: string, model: GcodeModel) => { cache.delete(jobId); cache.set(jobId, model); while (cache.size > CACHE) cache.delete(cache.keys().next().value!); return model; };
export const cachedModel = (jobId: string) => cache.get(jobId) ?? null;

/** Parsed toolpaths of a slice result. Rejects with BridgeError (status 404 = result gone, slice again). */
export async function loadGcodeModel(jobId: string, url = gcodeUrl(jobId, true)): Promise<GcodeModel> {
 const hit = cache.get(jobId); if (hit) return remember(jobId, hit);
 if (!PUBLIC) return read(jobId, url);
 const local = URL.createObjectURL(await fetchGcodeBlob(jobId));
 try { return await read(jobId, local); } finally { URL.revokeObjectURL(local); }
}
async function read(jobId: string, url: string): Promise<GcodeModel> {
 const w = getWorker();
 if (w) {
  try {
   const model = await new Promise<GcodeModel>((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); w.postMessage({ id, url: new URL(url, location.href).href }); });
   return remember(jobId, model);
  } catch (e) { if ((e as Error).message !== 'retry') throw e; }
 }
 const response = await fetch(url);
 if (!response.ok) throw new BridgeError('Could not load G-code.', response.status);
 return remember(jobId, parseGcode(await response.text()));
}
