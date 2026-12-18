/** Top-bar hint for the Manufacturing tab: printer connection / print state. Owned by the Manufacturing workspace. */
import { useSyncExternalStore } from 'react';
import type { TabHint } from '../shell';
import { printerStore, type PrinterSnapshot } from './printer';
import { feeds } from './feeds';
import { PRINT_STATE_LABEL, printProgress } from './format';
import type { FileMetadata } from './moonraker';

/**
 * Pure: snapshot (+ the loaded file's metadata) → hint. Progress uses printProgress() like the webcam overlay and the
 * job strip, so the tab, the status bar and the stage always show the same percentage. State words follow print_stats.
 */
export function manufacturingHint(s: PrinterSnapshot, meta?: FileMetadata | null): TabHint {
 if (s.conn === 'idle' || s.conn === 'closed') return { text: 'Offline', tone: 'idle', title: s.url ? `Not connected to ${s.url}` : 'Connect your printer in Print' };
 if (s.conn === 'connecting' || s.conn === 'reconnecting') return { text: 'Connecting', tone: 'busy', title: `Connecting to ${s.url}` };
 if (s.conn === 'offline') return { text: 'Offline', tone: 'error', title: s.error?.message || `Cannot reach ${s.url}` };
 if (s.klippy !== 'ready') return { text: s.klippy === 'shutdown' ? 'Shutdown' : s.klippy === 'startup' ? 'Starting' : s.klippy === 'unknown' ? 'Connecting' : 'Klippy offline', tone: s.klippy === 'startup' || s.klippy === 'unknown' ? 'busy' : 'error', title: s.klippyMessage };
 const ps = s.status.print_stats, state = ps?.state;
 switch (state) {
  case 'printing': return { text: `Printing ${Math.floor(printProgress(s.status, meta).progress * 100)}%`, tone: 'busy', title: ps?.filename };
  case 'paused': return { text: 'Paused', tone: 'warn', title: ps?.filename };
  case 'error': return { text: 'Error', tone: 'error', title: ps?.message };
  case 'complete': return { text: 'Complete', tone: 'ok', title: ps?.filename };
  case 'cancelled': return { text: 'Cancelled', tone: 'idle' };
  default: return { text: PRINT_STATE_LABEL.standby, tone: 'ok', title: `${s.printer?.hostname || s.url} · Klipper ready, nothing printing` };
 }
}
const loadedMeta = () => { const file = printerStore.getState().status.print_stats?.filename; return file ? feeds.getState().meta[file] : undefined; };
const hintKey = () => JSON.stringify(manufacturingHint(printerStore.getState(), loadedMeta()));
const subscribe = (fn: () => void) => { const a = printerStore.subscribe(fn), b = feeds.subscribe(fn); return () => { a(); b(); }; };
/** Encoded as a string so the top bar only re-renders when the hint changes. */
export function useManufacturingHint(): TabHint {
 return JSON.parse(useSyncExternalStore(subscribe, hintKey, hintKey)) as TabHint;
}
