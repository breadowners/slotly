/**
 * Write flows for the Manufacturing workspace. Each one moves or changes the real printer, so the UI calls
 * them only from a confirmed dialog (or the press-and-hold emergency stop). Every call is echoed to the console.
 */
import { jobsStore, type PlateJob } from '../jobs';
import { BridgeError, fetchGcodeBlob } from '../slicing/api';
import { printerStore } from './printer';
import { feeds } from './feeds';
import { MoonrakerError, SLOTLY_DIR, type MoonrakerClient } from './moonraker';
import { basename, isActive } from './format';
import { changeName, insertChange, layerUse } from './filament';
import { spools } from './spools';

export function liveClient(): MoonrakerClient {
 const c = printerStore.client();
 if (!c || c.state !== 'connected') throw new MoonrakerError('Not connected to the printer.', 'closed');
 return c;
}
function readyClient(): MoonrakerClient {
 const c = liveClient();
 if (c.klippy !== 'ready') throw new MoonrakerError(`Klipper is not ready (${c.klippy}).`, 'rpc');
 return c;
}
/** Starting a print requires an idle printer (never queue behind a running job implicitly). */
function idleClient(): MoonrakerClient {
 const c = readyClient(), state = c.status.print_stats?.state;
 if (isActive(state)) throw new MoonrakerError(`The printer is ${state}. Wait for the current job to finish.`, 'rpc');
 return c;
}
const logged = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
 feeds.log('command', `// ${label}`);
 try { return await fn(); }
 catch (e) { feeds.log('error', `!! ${label}: ${(e as Error).message}`); throw e; }
};

/** Prepared G-code of a sliced plate: the blob (uploaded later) and what the confirm dialog shows. */
export type PreparedPlate = { blob: Blob; temps: { extruder?: number; bed?: number }; filament?: string; /** Material it was sliced for. */ type?: string };
/** Fetch a sliced plate's G-code from the local bridge and read its temperatures from the config footer. */
export async function preparePlate(job: PlateJob): Promise<PreparedPlate> {
 if (!job.jobId) throw new BridgeError('This plate has not been sliced yet.', 404);
 return describePlate(await fetchGcodeBlob(job.jobId));
}
export async function describePlate(blob: Blob): Promise<PreparedPlate> {
 const tail = await blob.slice(Math.max(0, blob.size - 160_000)).text();
 const num = (key: string) => { const m = tail.match(new RegExp(`^; ${key} = ([\\d.]+)`, 'm')); return m ? Number(m[1]) : undefined; };
 const str = (key: string) => tail.match(new RegExp(`^; ${key} = (.+)$`, 'm'))?.[1]?.trim().replace(/^"|"$/g, '');
 return { blob, temps: { extruder: num('first_layer_temperature') ?? num('temperature'), bed: num('first_layer_bed_temperature') ?? num('bed_temperature') }, filament: str('filament_settings_id') ?? str('filament_type'), type: str('filament_type') };
}

/** Upload a sliced plate to gcodes/slotly and remember where it went. Returns the path relative to gcodes. */
export async function uploadPlate(job: PlateJob, prepared?: PreparedPlate, onProgress?: (f: number) => void, isTest = false): Promise<string> {
 const c = liveClient();
 const blob = prepared?.blob ?? (await preparePlate(job)).blob;
 const filename = job.filename || (isTest ? 'slotly-joint-test.gcode' : `slotly-plate-${String(job.plateIndex + 1).padStart(2, '0')}.gcode`);
 const r = await logged(`upload ${SLOTLY_DIR}/${filename}`, () => c.upload(blob, filename, { path: SLOTLY_DIR, onProgress }));
 const uploaded = { path: r.item.path, at: Date.now(), printerUrl: c.baseUrl };
 if (isTest) jobsStore.setTestJob({ uploaded });
 else jobsStore.setJob(job.plateIndex, { uploaded });
 return r.item.path;
}
/** Upload, then start the print (only after the print confirmation). */
export async function uploadAndPrint(job: PlateJob, prepared?: PreparedPlate, onProgress?: (f: number) => void, isTest = false): Promise<string> {
 idleClient();
 const path = await uploadPlate(job, prepared, onProgress, isTest);
 await startPrint(path);
 return path;
}
/** Print a copy of a file that pauses for a filament change in front of `layer`. The file itself stays as it is. */
export async function printWithChange(blob: Blob, filename: string, layer: number, onProgress?: (f: number) => void): Promise<string> {
 const c = idleClient(), gcode = await blob.text();
 const out = insertChange(gcode, layerUse(gcode), layer, spools.getState().can?.macros ? 'M600' : 'PAUSE'), name = changeName(basename(filename), layer);
 const r = await logged(`upload ${SLOTLY_DIR}/${name}`, () => c.upload(new Blob([out], { type: 'text/x-gcode' }), name, { path: SLOTLY_DIR, onProgress }));
 await startPrint(r.item.path);
 return r.item.path;
}
export async function startPrint(path: string) { const c = idleClient(); await logged(`print ${path}`, () => c.startPrint(path)); }
export async function pausePrint() { const c = readyClient(); await logged('pause', () => c.pausePrint()); }
export async function resumePrint() { const c = readyClient(); await logged('resume', () => c.resumePrint()); }
export async function cancelPrint() { const c = readyClient(); await logged('cancel', () => c.cancelPrint()); }
/** No confirmation dialog: guarded by press-and-hold. Works whatever Klippy's state. */
export async function emergencyStop() { const c = liveClient(); await logged('EMERGENCY STOP', () => c.emergencyStop()); }
export async function firmwareRestart() { const c = liveClient(); await logged('FIRMWARE_RESTART', () => c.firmwareRestart()); }
export async function setTemperatures(t: { extruder?: number; bed?: number }) {
 const c = readyClient();
 if (isActive(c.status.print_stats?.state)) throw new MoonrakerError('Temperature presets are disabled while a print is loaded.', 'rpc');
 await logged(`heat nozzle ${t.extruder ?? '-'}° bed ${t.bed ?? '-'}°`, () => c.setTemperatures(t));
}
export async function cooldown() { const c = readyClient(); await logged('TURN_OFF_HEATERS', () => c.cooldown()); }
export async function deleteFile(path: string) {
 const c = liveClient();
 await logged(`delete ${path}`, () => c.deleteFile(`gcodes/${path}`));
 // Forget the upload marker of any plate that pointed at this file.
 const { jobs, testJob } = jobsStore.getState();
 for (const j of Object.values(jobs)) if (j.uploaded?.path === path && j.uploaded.printerUrl === c.baseUrl) jobsStore.setJob(j.plateIndex, { uploaded: undefined });
 if (testJob?.uploaded?.path === path && testJob.uploaded.printerUrl === c.baseUrl) jobsStore.setTestJob({ uploaded: undefined });
}
export async function queueFiles(paths: string[]) { const c = liveClient(); return logged(`queue ${paths.length} job${paths.length === 1 ? '' : 's'}`, () => c.queueJobs(paths)); }
/** Re-post the queue in a new order (Moonraker only supports "jump to front"). */
export async function setQueueOrder(paths: string[]) { const c = liveClient(); return logged('reorder queue', () => c.queueJobs(paths, true)); }
export async function removeQueued(ids: string[] | 'all') { const c = liveClient(); return logged(ids === 'all' ? 'clear queue' : 'remove from queue', () => c.deleteJobs(ids)); }
/** Starting the queue loads the next job right away when the printer is idle: confirm like a print. */
export async function startQueue() { const c = readyClient(); return logged('start queue', () => c.startQueue()); }
export async function pauseQueue() { const c = liveClient(); return logged('pause queue', () => c.pauseQueue()); }
/** Console G-code (confirmed once per session). */
export async function sendGcode(script: string) {
 const c = readyClient();
 for (const line of script.split('\n')) feeds.log('command', line);
 try { await c.gcode(script); }
 catch (e) { feeds.log('error', `!! ${(e as Error).message}`); throw e; }
}

/** A library reprint never changes the current design's upload markers or overwrites the original. */
export async function reprintArchive(expected: MoonrakerClient, id: string, blob: Blob) {
 if (printerStore.client() !== expected) throw new Error('Printer changed. Review the new printer before starting.');
 idleClient();
 const filename = `reprint-${id}-${crypto.randomUUID().slice(0, 8)}.gcode`;
 const r = await logged(`upload ${filename}`, () => expected.upload(blob, filename, { path: SLOTLY_DIR }));
 if (printerStore.client() !== expected || r.item.path !== `${SLOTLY_DIR}/${filename}`) throw new Error('Printer or file changed during upload. Print was not started.');
 await startPrint(r.item.path);
}
