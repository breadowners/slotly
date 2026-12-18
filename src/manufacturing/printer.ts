/**
 * App-wide printer connection (one MoonrakerClient), so the top bar can show printer state on every tab
 * and the Manufacturing view keeps its live data across tab switches.
 * Base URL and auto-connect are persisted in localStorage. Connecting only reads (info + subscriptions).
 */
import { storageKey, isOwner } from '../session';
import { useSyncExternalStore } from 'react';
import { MoonrakerClient, defaultPrinterUrl, mixedContent, normalizeBaseUrl, type ConnectionState, type ErrorKind, type KlippyState, type PrinterInfo, type PrinterStatus, type ServerInfo, type Transport } from './moonraker';

export type PrinterSnapshot = {
 url: string;
 conn: ConnectionState;
 transport: Transport;
 klippy: KlippyState;
 klippyMessage: string;
 status: PrinterStatus;
 server?: ServerInfo;
 printer?: PrinterInfo;
 error?: { kind: ErrorKind; message: string };
 /** Reconnect on app start (cleared by an explicit Disconnect). */
 autoConnect: boolean;
};

const URL_KEY = storageKey('slotly-printer-url'), AUTO_KEY = storageKey('slotly-printer-autoconnect');
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* session only */ } };
function initialUrl() {
 const saved = read(URL_KEY);
 if (saved) try { return normalizeBaseUrl(saved); } catch { /* use the default */ }
 return isOwner() ? defaultPrinterUrl() : '';
}

let client: MoonrakerClient | null = null, offs: (() => void)[] = [];
let snap: PrinterSnapshot = { url: initialUrl(), conn: 'idle', transport: null, klippy: 'unknown', klippyMessage: '', status: {}, autoConnect: read(AUTO_KEY) === '1' };
const listeners = new Set<() => void>();
function set(patch: Partial<PrinterSnapshot>) { snap = { ...snap, ...patch }; for (const l of [...listeners]) l(); }
function sync() { if (client) set({ conn: client.state, transport: client.transport, klippy: client.klippy, klippyMessage: client.klippyMessage, status: client.status, server: client.serverInfo, printer: client.printerInfo }); }

export const printerStore = {
 getState: () => snap,
 subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
 /** The live client (null until connected once). Use it for reads and, after confirmation, writes. */
 client: () => client,
 /** Connect (optionally to a new address, which is persisted). Resolves when the printer answered; errors land in `error`. */
 async connect(url?: string): Promise<boolean> {
  let base: string;
  try { base = normalizeBaseUrl(url ?? snap.url); } catch (e) { set({ error: { kind: 'invalid-url', message: (e as Error).message } }); return false; }
  printerStore.disconnect(false);
  write(URL_KEY, base); write(AUTO_KEY, '1');
  const c = client = new MoonrakerClient({ baseUrl: base });
  offs = [c.on('state', sync), c.on('transport', sync), c.on('klippy', sync), c.on('status', sync), c.on('error', e => set({ error: { kind: e.kind, message: e.message } }))];
  set({ url: base, autoConnect: true, error: undefined, status: {}, server: undefined, printer: undefined, klippy: 'unknown', klippyMessage: '' });
  try { await c.connect(); if (client === c) set({ error: undefined }); sync(); return true; } catch { sync(); return false; }
 },
 /** Close the connection. `remember` = false keeps auto-connect on (used when switching address). */
 disconnect(remember = true) {
  for (const off of offs) off(); offs = [];
  client?.disconnect(); client = null;
  if (remember) write(AUTO_KEY, '0');
  set({ conn: 'closed', transport: null, ...(remember ? { autoConnect: false } : {}) });
 },
 /** Called once at startup: reconnect to the saved printer unless the user disconnected (or the page is https → http). */
 init() {
  if (client || !snap.url || !snap.autoConnect || typeof window === 'undefined') return;
  if (mixedContent(snap.url)) { set({ conn: 'offline', error: { kind: 'mixed-content', message: 'This page is served over https, so the browser blocks calls to an http printer. Run Slotly locally (npm run dev) to connect.' } }); return; }
  void printerStore.connect();
 },
};
export const usePrinter = (): PrinterSnapshot => useSyncExternalStore(printerStore.subscribe, printerStore.getState, printerStore.getState);
/** Subscribe to one derived primitive (string/number/boolean) to avoid re-rendering on every status update. */
export function usePrinterValue<T extends string | number | boolean | null | undefined>(select: (s: PrinterSnapshot) => T): T {
 return useSyncExternalStore(printerStore.subscribe, () => select(printerStore.getState()), () => select(printerStore.getState()));
}
