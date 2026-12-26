/**
 * Spools and filament changes of the connected printer. The spool book lives in Moonraker's database, so laptop and
 * phone see the same; what is left on the loaded spool is worked out from the print history (filament.ts).
 */
import { useSyncExternalStore } from 'react';
import { feeds } from './feeds';
import { isActive } from './format';
import { gramsLeft, loadedSpool, parseBook, putOn, removeSpool, saveSpool, type Book, type Live, type Spool } from './filament';
import type { HistoryJob, MoonrakerClient } from './moonraker';
import { printerStore } from './printer';

const KEY = 'filament';
/** What the printer can do by itself. */
export type Abilities = {
 /** printer/slotly-filament.cfg is installed: M600, load, unload, and a pause that may last. */ macros: boolean;
 /** Klipper name of a runout sensor, e.g. `filament_switch_sensor runout`. */ sensor: string | null;
};
export type SpoolState = {
 /** Null until read from the printer. */ book: Book | null;
 can: Abilities | null;
 /** Prints since the loaded spool was put on. */ jobs: HistoryJob[];
 error?: string;
 /** Filament command running now (it takes minutes). */ working: 'unload' | 'load' | 'purge' | null;
 /** When Slotly saw the print pause (ms). */ pausedAt: number | null;
 dialog: 'spools' | 'change' | null;
};
const fresh = (): SpoolState => ({ book: null, can: null, jobs: [], working: null, pausedAt: null, dialog: null });

let state = fresh();
const listeners = new Set<() => void>();
function set(patch: Partial<SpoolState>) { state = { ...state, ...patch }; for (const l of [...listeners]) l(); }

let bound: MoonrakerClient | null = null, offs: (() => void)[] = [], started = false, wasPaused: boolean | null = null;
const current = (c: MoonrakerClient) => bound === c;
const fail = (c: MoonrakerClient) => (e: unknown) => { if (current(c)) set({ error: (e as Error)?.message || String(e) }); };

/** Prints that may have used the loaded spool. A print that was running when it was put on started earlier, hence the week. */
const readJobs = async (c: MoonrakerClient, book: Book) => book.loaded ? (await c.history({ since: book.loaded.since - 7 * 86400, limit: 1000, order: 'desc' })).jobs : (await c.history({ limit: 1, order: 'desc' })).jobs;
async function readBook(c: MoonrakerClient) {
 const book = parseBook(await c.dbGet(KEY)), jobs = await readJobs(c, book);
 if (current(c)) set({ book, jobs, error: undefined });
 return { book, jobs };
}
async function readAbilities(c: MoonrakerClient) {
 const objects = await c.listObjects(), has = (m: string) => objects.some(o => o.toLowerCase() === `gcode_macro ${m}`);
 const sensor = objects.find(o => /^filament_(switch|motion)_sensor /.test(o)) ?? null;
 if (!current(c)) return;
 set({ can: { macros: has('m600') && has('load_filament') && has('unload_filament'), sensor } });
 if (sensor && !(sensor in c.status)) await c.watch({ [sensor]: null });
}
function load(c: MoonrakerClient) {
 if (c.state !== 'connected') return;
 readBook(c).catch(fail(c));
 if (c.klippy === 'ready') readAbilities(c).catch(fail(c));
}
function bind(c: MoonrakerClient | null) {
 if (c === bound) return;
 for (const off of offs) off(); offs = [];
 bound = c; wasPaused = null; state = fresh(); for (const l of [...listeners]) l();
 if (!c) return;
 offs = [
  c.on('state', s => { if (s === 'connected') load(c); }),
  c.on('klippy', k => { if (k === 'ready') readAbilities(c).catch(fail(c)); }),
  c.on('history_changed', () => { readBook(c).catch(fail(c)); }),
  c.on('status', () => { 
   const st = c.status.print_stats?.state; if (!st) return;
   // Already paused when the page opened: nobody knows since when.
   const paused = st === 'paused'; if (paused !== wasPaused) { set({ pausedAt: paused && wasPaused === false ? Date.now() : null }); wasPaused = paused; }
  }),
 ];
 load(c);
}
const need = () => { if (!bound || bound.state !== 'connected') throw new Error('Not connected to the printer.'); return bound; };
/** Millimetres the running print used so far. */
export const liveUse = (c: MoonrakerClient | null = bound): Live => { const ps = c?.status.print_stats; return ps && isActive(ps.state) ? ps.filament_used : undefined; };
/** Read, change, write: another device may have changed the book since. */
async function change(fn: (book: Book, jobs: HistoryJob[], live: Live) => Book) {
 const c = need(), { book, jobs } = await readBook(c), next = fn(book, jobs, liveUse(c));
 await c.dbSet(KEY, next);
 await readBook(c);
}

export const spools = {
 getState: () => state,
 subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
 start() {
  if (started) return;
  started = true;
  bind(printerStore.client());
  printerStore.subscribe(() => { const c = printerStore.client(); if (c !== bound) bind(c); });
  // Another device may have changed the spools while this one was away.
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden && bound?.state === 'connected') readBook(bound).catch(fail(bound)); });
 },
 open(dialog: SpoolState['dialog']) { set({ dialog }); },
 putOn: (id: string | null) => change((b, jobs, live) => b.loaded?.id === id && id ? b : putOn(b, id, jobs, live)),
 /** Every print the printer remembers, newest first. */
 history: async () => (await need().history({ limit: 1000, order: 'desc' })).jobs,
 save: (spool: Spool) => change((b, jobs, live) => saveSpool(b, spool, jobs, live)),
 remove: (id: string) => change(b => removeSpool(b, id)),
 /** Heat and move filament with the macros on the printer. Resolves when it is done. */
 async run(what: 'unload' | 'load' | 'purge', tempC?: number) {
  const c = need(), script = `${{ unload: 'UNLOAD_FILAMENT', load: 'LOAD_FILAMENT', purge: 'PURGE_FILAMENT' }[what]}${tempC ? ` TEMP=${Math.round(tempC)}` : ''}`;
  if (state.working) throw new Error('The printer is still busy with the last step.');
  set({ working: what }); feeds.log('command', script);
  try { await c.gcode(script, 15 * 60_000); } catch (e) { feeds.log('error', `!! ${(e as Error).message}`); throw e; } finally { if (current(c)) set({ working: null }); }
 },
};
export const useSpools = (): SpoolState => useSyncExternalStore(spools.subscribe, spools.getState, spools.getState);
/** The loaded spool and the grams left on it, given the live print. */
export function onPrinter(s: SpoolState, live: Live): { spool: Spool; left: number } | null {
 const spool = s.book && loadedSpool(s.book);
 return spool ? { spool, left: gramsLeft(s.book!, spool, s.jobs, live) } : null;
}
