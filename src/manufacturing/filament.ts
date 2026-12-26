/**
 * Filament bookkeeping, without React or network (unit-tested).
 *
 * A spool stores the grams it had when it was put on the printer. What is left follows from the printer's own
 * print history, so prints started elsewhere (Mainsail, the display) count too and nothing has to be kept in step.
 * The second half reads G-code: how much filament each layer needs, and where to stop for a new spool.
 */
import type { HistoryJob } from './moonraker';

export const MATERIALS = ['PLA', 'PETG', 'TPU', 'ABS', 'ASA'] as const;
export type Material = typeof MATERIALS[number];
/** g/cm³ */
const DENSITY: Record<Material, number> = { PLA: 1.24, PETG: 1.27, TPU: 1.21, ABS: 1.04, ASA: 1.07 };
/** Nozzle temperature for loading when no print decides it. */
export const LOAD_TEMP: Record<Material, number> = { PLA: 220, PETG: 240, TPU: 225, ABS: 245, ASA: 250 };
const AREA = Math.PI * (1.75 / 2) ** 2;
export const gramsOf = (mm: number, material: Material = 'PLA') => mm * AREA * DENSITY[material] / 1000;
export const mmOf = (grams: number, material: Material = 'PLA') => grams * 1000 / (AREA * DENSITY[material]);
/** "PLA", "pla+", "Generic PETG" → a known material, or null. */
export const materialOf = (type?: string | null): Material | null => MATERIALS.find(m => new RegExp(`(^|[^a-z])${m}([^a-z]|$)`, 'i').test(type ?? '')) ?? null;

export type Spool = {
 id: string; name: string; material: Material;
 /** Colour of the plastic, #rrggbb. */ color: string;
 /** Grams when new. */ full: number;
 /** Grams on it when it was last put on or taken off. */ grams: number;
 /** The amount was judged by eye. */ rough?: boolean;
};
export type Loaded = { id: string; /** Epoch seconds. */ since: number; /** The print it was put on in the middle of, and what that print had used by then. */ job?: { id: string; mm: number } };
export type Book = { version: 1; spools: Spool[]; loaded: Loaded | null };
export const EMPTY_BOOK: Book = { version: 1, spools: [], loaded: null };

/** Read a stored book; anything unusable is dropped. */
export function parseBook(raw: unknown): Book {
 const b = raw as Partial<Book> | null;
 if (!b || typeof b !== 'object' || !Array.isArray(b.spools)) return EMPTY_BOOK;
 const num = (v: unknown, fallback: number) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback;
 const spools = b.spools.filter(s => s && typeof s.id === 'string' && typeof s.name === 'string').map(s => ({
  id: s.id, name: s.name, material: materialOf(s.material) ?? 'PLA', color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#202020', full: num(s.full, 1000), grams: num(s.grams, 0), ...(s.rough === true ? { rough: true } : {}),
 }));
 const l = b.loaded, ok = l && spools.some(s => s.id === l.id) && Number.isFinite(l.since);
 return { version: 1, spools, loaded: ok ? { id: l.id, since: l.since, ...(l.job && typeof l.job.id === 'string' ? { job: { id: l.job.id, mm: num(l.job.mm, 0) } } : {}) } : null };
}

/** The print running now: millimetres it used so far (print_stats.filament_used). Undefined when nothing runs. */
export type Live = number | undefined;
const running = (jobs: HistoryJob[]) => jobs.find(j => j.status === 'in_progress');
/** Millimetres pulled off the loaded spool since it was put on. */
export function usedSince(loaded: Loaded, jobs: HistoryJob[], live: Live): number {
 const now = running(jobs); let mm = 0;
 for (const j of jobs) {
  const isNow = j === now && live !== undefined;
  if (!isNow && (j.end_time ?? j.start_time) <= loaded.since) continue;
  mm += Math.max(0, (isNow ? live : j.filament_used ?? 0) - (loaded.job?.id === j.job_id ? loaded.job.mm : 0));
 }
 return mm;
}
export function gramsLeft(book: Book, spool: Spool, jobs: HistoryJob[], live: Live): number {
 return book.loaded?.id === spool.id ? Math.max(0, spool.grams - gramsOf(usedSince(book.loaded, jobs, live), spool.material)) : spool.grams;
}
export const loadedSpool = (book: Book) => book.spools.find(s => s.id === book.loaded?.id) ?? null;

/** Write down what is left on the spool that comes off, then put `id` on (null = printer is empty). */
export function putOn(book: Book, id: string | null, jobs: HistoryJob[], live: Live, now = Date.now() / 1000): Book {
 const spools = book.spools.map(s => s.id === book.loaded?.id ? { ...s, grams: Math.round(gramsLeft(book, s, jobs, live) * 10) / 10 } : s), job = running(jobs);
 return { ...book, spools, loaded: id && spools.some(s => s.id === id) ? { id, since: now, ...(job && live !== undefined ? { job: { id: job.job_id, mm: live } } : {}) } : null };
}
/** Add or change a spool. New grams on the loaded spool count from now on. */
export function saveSpool(book: Book, spool: Spool, jobs: HistoryJob[], live: Live, now = Date.now() / 1000): Book {
 if (!book.spools.some(s => s.id === spool.id)) return { ...book, spools: [...book.spools, spool] };
 const spools = book.spools.map(s => s.id === spool.id ? spool : s);
 return book.loaded?.id === spool.id ? putOn({ ...book, spools, loaded: null }, spool.id, jobs, live, now) : { ...book, spools };
}
export const removeSpool = (book: Book, id: string): Book => ({ ...book, spools: book.spools.filter(s => s.id !== id), loaded: book.loaded?.id === id ? null : book.loaded });

/** Grams to keep spare: the amount is never known exactly, and by eye only to about a tenth of a spool. */
export const spareOf = (spool: Spool) => spool.rough ? spool.full / 10 : 10;
export type Fit = 'ok' | 'tight' | 'short';
export const fits = (need: number, left: number, spare = 10): Fit => left < need ? 'short' : left < need + spare ? 'tight' : 'ok';

// ---------- How much is on a spool nobody weighed ----------
/** "It was new at this print": what is left now, for every print a full spool can have lasted since. Newest first. */
export function sincePrint(jobs: HistoryJob[], full: number, material: Material, live: Live): { id: string; name: string; at: number; left: number }[] {
 const now = running(jobs), out = []; let used = 0;
 for (const j of [...jobs].sort((a, b) => b.start_time - a.start_time)) {
  const grams = gramsOf(j === now && live !== undefined ? live : j.filament_used ?? 0, material);
  used += grams; if (used > full) break;
  if (grams >= 1) out.push({ id: j.job_id, name: j.filename, at: j.start_time, left: Math.round(full - used) });
 }
 return out;
}
/** Hub and full winding of an ordinary 1 kg spool, as radii in mm: about 60 mm wide, that holds 1 kg of PLA. */
export const HUB = 50, WOUND = 90;
/** Grams from how thick the filament still sits on the hub (0 = bare, 1 = full). The outer turns are longer, so half as thick is well under half. */
export function byEye(thickness: number, full: number): number {
 const r = HUB + Math.min(1, Math.max(0, thickness)) * (WOUND - HUB);
 return Math.round(full * (r * r - HUB * HUB) / (WOUND * WOUND - HUB * HUB) / 10) * 10;
}
/** The other way round, to start the picture at the amount known so far. */
export const thicknessOf = (grams: number, full: number) => (Math.sqrt(HUB * HUB + Math.min(1, Math.max(0, grams / full || 0)) * (WOUND * WOUND - HUB * HUB)) - HUB) / (WOUND - HUB);

// ---------- G-code ----------
/** Per layer: where it starts in the text and the filament used by the end of it (mm, from the start of the file). */
export type LayerUse = { at: number[]; mm: number[] };
/** Read the filament need of every layer (PrusaSlicer and Orca `;LAYER_CHANGE` marks). Retractions cancel out. */
export function layerUse(gcode: string): LayerUse {
 const at: number[] = [], mm: number[] = [];
 let relative = false, moveRelative = false, e = 0, total = 0, start = 0;
 while (start < gcode.length) {
  let end = gcode.indexOf('\n', start); if (end < 0) end = gcode.length;
  const c = gcode.charCodeAt(start);
  if (c === 59) { if (gcode.startsWith(';LAYER_CHANGE', start)) { if (at.length) mm.push(total); at.push(start); } }
  else if (c === 71 || c === 77) {
   const line = gcode.slice(start, end);
   if (/^G[0-3]\s/.test(line)) {
    const m = /\sE(-?\d*\.?\d+)/.exec(line.split(';', 1)[0]);
    if (m) { const v = Number(m[1]); if (relative || moveRelative) total += v; else { total += v - e; e = v; } }
   } else if (line.startsWith('M83')) relative = true;
   else if (line.startsWith('M82')) relative = false;
   else if (/^G91\b/.test(line)) moveRelative = true;
   else if (/^G90\b/.test(line)) moveRelative = false;
   else if (/^G92\b/.test(line)) { const m = /\sE(-?\d*\.?\d+)/.exec(line); if (m) e = Number(m[1]); }
  }
  start = end + 1;
 }
 if (at.length) mm.push(total);
 return { at, mm };
}
/** The layer (1 = first) before which to stop, so that `left` mm are not used up. Null when it all fits, or when not even layer 1 does. */
export function changeBefore(use: LayerUse, left: number): number | null {
 const i = use.mm.findIndex(v => v > left);
 return i <= 0 ? null : i + 1;
}
type Stop = 'M600' | 'PAUSE';
const block = (layer: number, command: Stop) => `; Slotly: filament change before layer ${layer}\n${command}\n`;
/** Put a pause for a filament change in front of a layer. */
export function insertChange(gcode: string, use: LayerUse, layer: number, command: Stop): string {
 const at = use.at[layer - 1];
 if (layer < 2 || at === undefined) throw new Error(`Choose a layer from 2 to ${use.at.length}.`);
 return gcode.slice(0, at) + block(layer, command) + gcode.slice(at);
}
/** File name of a copy with a planned change. The Library uses it to find the original. */
export const changeName = (filename: string, layer: number) => filename.replace(/(_change-L\d+)?\.gcode$/i, `_change-L${layer}.gcode`);
export const originalName = (filename: string) => filename.replace(/_change-L\d+(?=\.gcode$)/i, '');
/** The planned change in a file name, if any. */
export const changeLayer = (filename?: string): number | null => Number(/_change-L(\d+)\.gcode$/i.exec(filename ?? '')?.[1]) || null;
/** Sizes the original can have, given a printed file's name and size. */
export function originalSizes(filename: string, size?: number): number[] | null {
 const layer = changeLayer(filename);
 return !size ? null : layer ? (['M600', 'PAUSE'] as const).map(c => size - block(layer, c).length) : [size];
}
