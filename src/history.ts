/** Undo/redo for design edits: whole-design snapshots, capped. Consecutive edits of the same fields within COALESCE_MS (a slider scrub) form one step; a gesture (a 3D drag) is pushed as one step. Pure. */
export const HISTORY_LIMIT = 100, COALESCE_MS = 600;
export type History<T> = { past: T[]; future: T[]; /** Fields, time and pointer press of the last recorded edit, for coalescing. */ sig?: string; at?: number; press?: number };
export const emptyHistory = <T>(): History<T> => ({ past: [], future: [] });
/** Record that the design changed from `prev`. `sig` names the changed fields (see changedPaths); `press` identifies the pointer press in progress, if any, so one slider drag stays one step however slow it renders. */
export function record<T>(h: History<T>, prev: T, sig: string, now: number, press?: number): History<T> {
 if (h.sig === sig && h.past.length && (press !== undefined && h.press === press || h.at !== undefined && now - h.at < COALESCE_MS)) return { ...h, future: [], at: now };
 return { past: [...h.past, prev].slice(-HISTORY_LIMIT), future: [], sig, at: now, press };
}
/** One step that never merges with its neighbors. */
export const push = <T>(h: History<T>, prev: T): History<T> => ({ past: [...h.past, prev].slice(-HISTORY_LIMIT), future: [] });
export function undo<T>(h: History<T>, current: T): { history: History<T>; value: T } | undefined {
 if (!h.past.length) return;
 return { history: { past: h.past.slice(0, -1), future: [current, ...h.future].slice(0, HISTORY_LIMIT) }, value: h.past[h.past.length - 1] };
}
export function redo<T>(h: History<T>, current: T): { history: History<T>; value: T } | undefined {
 if (!h.future.length) return;
 return { history: { past: [...h.past, current].slice(-HISTORY_LIMIT), future: h.future.slice(1) }, value: h.future[0] };
}
const plain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Dotted paths whose values differ by reference, `depth` levels deep (e.g. "settings.width", "layouts.0-1"). */
export function changedPaths(a: unknown, b: unknown, depth = 2, prefix = ''): string[] {
 if (a === b) return [];
 if (depth <= 0 || !plain(a) || !plain(b)) return [prefix || '.'];
 return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap(k => changedPaths(a[k], b[k], depth - 1, prefix ? `${prefix}.${k}` : k));
}
