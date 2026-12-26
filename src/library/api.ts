import type { Artifact, Catalog, PrintRecord, Revision, Snapshot } from '../../server/library';
import { originalName, originalSizes } from '../manufacturing/filament';
import { basename } from '../manufacturing/format';
import type { HistoryJob } from '../manufacturing/moonraker';
import { toBase64 } from '../slicing/api';

const BASE = '/api/slicer/library';
async function request<T>(path = '', data?: unknown): Promise<T> {
 const res = await fetch(BASE + path, data ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : { cache: 'no-store' });
 if (!res.headers.get('content-type')?.includes('application/json')) throw new Error('Open Slotly on your private server to use the library. You can still download projects from Design.');
 const body = await res.json();
 if (!res.ok) throw new Error(body.error || 'Could not reach the library.');
 return body;
}
export const catalog = () => request<Catalog>();
export const save = (data: Snapshot) => request<{ id: string }>('/design', data);
export const fileUrl = (id: string, kind: 'gcode' | '3mf' = 'gcode') => BASE + '/' + id + '/' + kind;
export const importGcode = async (filename: string, file: Blob, print?: PrintRecord) => {
 if (file.size > 70 * 1024 * 1024) throw new Error('Choose a G-code file smaller than 70 MB.');
 return request<{ id: string }>('/import', { filename, print, data: toBase64(new Uint8Array(await file.arrayBuffer())) });
};
export const printKey = (r: Pick<PrintRecord, 'printer' | 'job' | 'started'>) => JSON.stringify([r.printer, r.job, r.started]);
export const printRecords = (printer: string, jobs: HistoryJob[]) => jobs.map(j => ({
 printer, job: j.job_id, path: j.filename, status: j.status, started: j.start_time,
 seconds: j.print_duration, size: j.metadata?.size, modified: j.metadata?.modified,
} satisfies PrintRecord));
export const saveHistory = (printer: string, jobs: HistoryJob[]) => request('/history', printRecords(printer, jobs));

// Recurring filenames in the old cache are common. Never pick an arbitrary match.
export function matchPrint(slices: Artifact[], print: PrintRecord) {
 if (print.sliceId) return slices.find(s => s.id === print.sliceId);
 // A copy with a planned filament change is found by the name and size of the file it came from.
 const printed = basename(print.path), name = originalName(printed), sizes = originalSizes(printed, print.size);
 const candidates = slices.filter(s => (!sizes || sizes.includes(s.size)) &&
  (name.startsWith('reprint-' + s.id + '-') || (s.filename === name && s.source !== 'printer' && (s.source === 'import' || s.created <= print.started * 1000 + 1000))));
 return candidates.length === 1 ? candidates[0] : undefined;
}

export async function verifiedBlob(slice: Artifact) {
 const res = await fetch(fileUrl(slice.id), { cache: 'no-store' });
 if (!res.ok) throw new Error('Could not download the archived file.');
 const blob = await res.blob();
 const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
 if (blob.size !== slice.size || Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== slice.sha256)
  throw new Error('File verification failed. Nothing was sent to the printer.');
 return blob;
}

/** One entry per drawer, regardless of label or how often it has been saved. */
export function latestDrawers(designs: Revision[]) {
 const drawers = new Map<string, Revision>();
 for (const d of designs) {
  if ((drawers.get(d.drawerId)?.revision ?? 0) < d.revision) drawers.set(d.drawerId, d);
 }
 return [...drawers.values()];
}
