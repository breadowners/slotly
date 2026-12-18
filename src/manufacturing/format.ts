/**
 * Pure helpers for the Manufacturing workspace: formatting, print progress / ETA, layer math,
 * temperature-series windowing and job-queue reordering. No React, no network (unit-tested).
 */
import type { FileMetadata, PrinterStatus, PrintState, QueuedJob } from './moonraker';

/** 3725 → "1h 02m", 59 → "59s", 0/NaN → "—". */
export function duration(seconds: number | null | undefined): string {
 if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
 const s = Math.round(seconds), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
 if (d) return `${d}d ${h}h`;
 if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
 if (m) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
 return `${s}s`;
}
/** Clock time of a future instant, e.g. "14:32" (adds the weekday when it is not today). */
export function clockAt(epochMs: number, now = Date.now()): string {
 const d = new Date(epochMs), today = new Date(now);
 const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
 return d.toDateString() === today.toDateString() ? hm : `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${hm}`;
}
/** Relative age of an epoch-seconds timestamp: "now", "5m ago", "3h ago", "Nov 12". */
export function ago(epochSeconds: number | null | undefined, now = Date.now()): string {
 if (!epochSeconds) return '—';
 const s = Math.max(0, now / 1000 - epochSeconds);
 if (s < 60) return 'now';
 if (s < 3600) return `${Math.floor(s / 60)}m ago`;
 if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
 if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
 return new Date(epochSeconds * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
export function bytes(n: number | null | undefined): string {
 if (!n || !Number.isFinite(n)) return '—';
 if (n < 1024) return `${n} B`;
 if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
 return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
}
/** Filament: grams when known, else metres from mm. */
export function filament(grams?: number | null, mm?: number | null): string {
 if (grams && Number.isFinite(grams)) return `${grams < 10 ? grams.toFixed(1) : Math.round(grams)} g`;
 if (mm && Number.isFinite(mm)) return `${(mm / 1000).toFixed(mm < 10000 ? 2 : 1)} m`;
 return '—';
}
export const temp = (n: number | null | undefined, digits = 1) => n === null || n === undefined || !Number.isFinite(n) ? '—' : `${n.toFixed(digits)}°`;
/** Path relative to the gcodes root → display name (last segment). */
export const basename = (path: string) => path.split('/').pop() || path;
export const dirname = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
/** Extract a print version label like "v2" from a filename (e.g. `slotly-plate-01_v2_0.28mm_PLA.gcode`), or null. */
export function fileVersion(path: string | null | undefined): string | null {
 if (!path) return null;
 const m = basename(path).match(/-plate-\d+_v(\d+)_/i) || basename(path).match(/(?:^|[_-])v(\d+)(?:[_.-]|$)/i);
 return m ? `v${Number(m[1])}` : null;
}

export const PRINT_STATE_LABEL: Record<PrintState, string> = { standby: 'Standby', printing: 'Printing', paused: 'Paused', complete: 'Complete', cancelled: 'Cancelled', error: 'Error' };
/** A print is loaded (printing or paused): print controls show, new prints and heater presets are blocked. */
export const isActive = (state: PrintState | undefined) => state === 'printing' || state === 'paused';

export type PrintProgress = {
 /** 0..1 progress through the G-code body (Mainsail's "file" progress), or virtual_sdcard / display_status. */ progress: number;
 /** Seconds since the job started, including pauses and heat-up. */ elapsed: number;
 /** Seconds spent actually printing. */ printing: number;
 /** Best estimate of seconds left (blend of file-relative and slicer estimates); null when unknown. */ remaining: number | null;
 /** Slicer estimate for the whole file. */ estimate: number | null;
 currentLayer: number | null;
 totalLayers: number | null;
};

/**
 * Progress, layer and time-left for the loaded job, the way Mainsail derives them:
 * progress from the file position within [gcode_start_byte, gcode_end_byte]; remaining time as the
 * average of (a) the file-relative extrapolation and (b) the slicer estimate minus time printed,
 * with the slicer estimate weighted out as the print advances.
 */
export function printProgress(status: PrinterStatus, meta?: FileMetadata | null): PrintProgress {
 const ps = status.print_stats, sd = status.virtual_sdcard;
 let progress = status.display_status?.progress ?? sd?.progress ?? 0;
 const start = meta?.gcode_start_byte, end = meta?.gcode_end_byte, pos = sd?.file_position;
 if (start !== undefined && end !== undefined && end > start && pos !== undefined && pos > 0) progress = Math.min(1, Math.max(0, (pos - start) / (end - start)));
 if (ps?.state === 'complete') progress = 1;
 progress = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
 const printing = ps?.print_duration ?? 0, elapsed = ps?.total_duration ?? 0;
 const estimate = meta?.estimated_time && meta.estimated_time > 0 ? meta.estimated_time : null;
 const byFile = progress > 0.005 && printing > 0 ? printing / progress - printing : null;
 const bySlicer = estimate !== null ? Math.max(0, estimate - printing) : null;
 let remaining: number | null;
 if (ps?.state === 'complete') remaining = 0;
 else if (byFile !== null && bySlicer !== null) remaining = bySlicer * (1 - progress) + byFile * progress;
 else remaining = byFile ?? bySlicer;
 const totalLayers = ps?.info?.total_layer ?? meta?.layer_count ?? (meta?.object_height && meta.layer_height ? Math.ceil((meta.object_height - (meta.first_layer_height ?? meta.layer_height)) / meta.layer_height + 1) : null);
 let currentLayer = ps?.info?.current_layer ?? null;
 const z = status.toolhead?.position?.[2];
 if ((currentLayer === null || currentLayer === undefined) && isActive(ps?.state) && z !== undefined && meta?.layer_height) {
  const first = meta.first_layer_height ?? meta.layer_height;
  currentLayer = z <= first ? 1 : Math.ceil((z - first) / meta.layer_height + 1);
  if (totalLayers) currentLayer = Math.min(currentLayer, totalLayers);
 }
 return { progress, elapsed, printing, remaining: remaining === null || !Number.isFinite(remaining) ? null : remaining, estimate, currentLayer: currentLayer ?? null, totalLayers: totalLayers ?? null };
}

// ---------- Temperature series ----------
/** One sample per second: temperature, target, power (0..1). */
export type TempSeries = { t: number[]; temp: number[]; target: number[]; power: number[] };
export const emptySeries = (): TempSeries => ({ t: [], temp: [], target: [], power: [] });
/** Keep only samples newer than `windowS` seconds before the latest one. Returns a new object when trimmed. */
export function trimSeries(s: TempSeries, windowS: number): TempSeries {
 const last = s.t[s.t.length - 1]; if (last === undefined) return s;
 let i = 0; while (i < s.t.length && s.t[i] <= last - windowS) i++;
 return i ? { t: s.t.slice(i), temp: s.temp.slice(i), target: s.target.slice(i), power: s.power.slice(i) } : s;
}
/** Moonraker temperature_store arrays (1 Hz, oldest first, ending now) → timestamped series. */
export function seriesFromStore(store: { temperatures?: number[]; targets?: number[]; powers?: number[] } | undefined, nowS: number, windowS: number): TempSeries {
 const temps = store?.temperatures ?? [], n = temps.length, keep = Math.min(n, Math.ceil(windowS)), from = n - keep;
 const out = emptySeries();
 for (let i = from; i < n; i++) { out.t.push(nowS - (n - 1 - i)); out.temp.push(temps[i]); out.target.push(store?.targets?.[i] ?? 0); out.power.push(store?.powers?.[i] ?? 0); }
 return out;
}
/** Append a sample (immutably) if at least `minGapS` passed since the last one. */
export function appendSample(s: TempSeries, t: number, temp: number, target: number, power: number, windowS: number, minGapS = 1): TempSeries {
 const last = s.t[s.t.length - 1];
 if (last !== undefined && t - last < minGapS) return s;
 return trimSeries({ t: [...s.t, t], temp: [...s.temp, temp], target: [...s.target, target], power: [...s.power, power] }, windowS);
}

// ---------- Job queue ----------
/** Move the job at `from` by `delta` and return the filenames in the new order (re-posted with reset=true). */
export function reorderQueue(jobs: QueuedJob[], from: number, delta: number): string[] | null {
 const to = from + delta;
 if (from < 0 || from >= jobs.length || to < 0 || to >= jobs.length || delta === 0) return null;
 const names = jobs.map(j => j.filename);
 const [moved] = names.splice(from, 1); names.splice(to, 0, moved);
 return names;
}

/** Klipper console input: one command per line, trimmed; refuses empty input. */
export function consoleScript(input: string): string | null {
 const lines = input.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
 return lines.length ? lines.join('\n') : null;
}
/** Heater-preset G-code isn't sent while a print is loaded. */
export const PRESETS = [{ id: 'pla', label: 'PLA', extruder: 220, bed: 60 }, { id: 'petg', label: 'PETG', extruder: 240, bed: 80 }] as const;
