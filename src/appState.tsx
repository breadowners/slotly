/**
 * App-wide state shared by the three workspaces (Design, Slicing, Manufacturing):
 * the design (settings, layouts, joints, printer, preview color) and everything derived from it
 * (tiles, validation errors, print plates), plus theme and toast notifications.
 * Design edits it; Slicing and Manufacturing read it.
 */
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { defaults, makeTiles, validate, layoutIssue, type Settings, type Layout, type Tile } from './geometry';
import { defaultConnection, connectionErrors, type Connection } from './connections';
import { planPlates, bedFor, type Bed, type PrintPlate } from './printing';
import { BED_MARGIN, defaultPrinter, maxTileFor, printerErrors, type Printer } from './printers';
import { parseProject, serializeProject, type Project } from './project';
import { hashString, plateHashes, stableStringify, type DesignInput } from './jobs';
import { changedPaths, emptyHistory, push, record, redo as redoStep, undo as undoStep, type History } from './history';
import type { Theme } from './Viewport';

const KEY = 'slotly-project-v1', THEME_KEY = 'slotly-theme-v3', NAME_KEY = 'slotly-project-name';
/** Preview materials (display only). `legacy` maps colors saved by earlier versions. */
export const COLORS = [
 { name: 'PLA White', hex: '#ecebe6', legacy: ['#e6e1d3', '#e8e4d6'] }, { name: 'Stainless', hex: '#b9b8b3', legacy: [] }, { name: 'Titanium', hex: '#8c8c87', legacy: ['#9db39a', '#a8b7a0'] }, { name: 'Graphite', hex: '#3a3a38', legacy: ['#5d6664', '#737b78'] },
 { name: 'Brass', hex: '#b08a4d', legacy: [] }, { name: 'Copper', hex: '#b56b3f', legacy: ['#c4876a', '#c68e70'] }, { name: 'Cerakote', hex: '#1a1a18', legacy: [] }, { name: 'Signal', hex: '#e35a1e', legacy: [] },
];
export const pickColor = (c?: string) => COLORS.find(x => x.hex === c || x.legacy.includes(c ?? ''))?.hex || COLORS[0].hex;
function readSaved() { try { return parseProject(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch { return null; } }
/** Paper is the default; the earlier dark/light preference is not carried over (new key). */
function readTheme(): Theme { try { return localStorage.getItem(THEME_KEY) === 'graphite' ? 'graphite' : 'paper'; } catch { return 'paper'; } }
function readName() { try { return localStorage.getItem(NAME_KEY) || 'Drawer 01'; } catch { return 'Drawer 01'; } }
/** Revision letter for the drawing title block: A, B … Z, AA, AB … */
export const revLetter = (n: number): string => (n >= 26 ? revLetter(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + n % 26);

export type ToastTone = 'ok' | 'error';
/** Everything one undo step restores. */
type Snapshot = { settings: Settings; layouts: Record<string, Layout>; connection: Connection; printer: Printer; color: string };
const KEYS = ['settings', 'layouts', 'connection', 'printer', 'color'] as const;
const same = (a: Snapshot, b: Snapshot) => KEYS.every(k => a[k] === b[k]);

export type AppState = {
 // Design inputs (Design edits these)
 printer: Printer; settings: Settings; layouts: Record<string, Layout>; connection: Connection; color: string;
 setSettings: React.Dispatch<React.SetStateAction<Settings>>;
 setLayouts: React.Dispatch<React.SetStateAction<Record<string, Layout>>>;
 setConnection: React.Dispatch<React.SetStateAction<Connection>>;
 setColor: (hex: string) => void;
 /** Switch printer; maxTile follows the new bed when it was at the old maximum, and is clamped when it no longer fits. */
 choosePrinter: (next: Printer) => void;
 /** Replace the whole design (opened project file). */
 loadProject: (data: Project) => void;
 /** Design undo/redo (settings, layouts, joints, printer, color). Edits are recorded automatically; same-field edits in quick succession (slider scrubs) are one step. */
 undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean;
 /** Group every edit until endGesture into one undo step (a 3D drag). endGesture(false) reverts them (Esc). */
 beginGesture: () => void; endGesture: (commit: boolean) => void;
 // Derived (read-only)
 tiles: Tile[];
 /** All validation errors; empty when the design is printable. */ errors: string[];
 invalid: boolean;
 /** Print plates for the current printer; empty while the design is invalid. */ plates: PrintPlate[];
 /** Area fill 0..1 of each plate's usable bed. */ plateFill: number[];
 /** Slotly bed the plates are laid out on (origin 0,0). Send it to the slicer bridge. */ bed: Bed;
 /** Input for designHash()/plateHashes(). */ design: DesignInput;
 /** designHash per plate (index-aligned with `plates`). */ plateHashes: string[];
 /** Serialized project (version 3), for saving and print-pack manifests. */ project: ReturnType<typeof serializeProject>;
 // Shell
 theme: Theme; setTheme: React.Dispatch<React.SetStateAction<Theme>>;
 /** Drawing title block: project name (persisted), drawing number (from the design), revision (undo-history depth). */
 projectName: string; setProjectName: (name: string) => void; drawingNo: string; revision: number;
 /** Show a short toast; 'error' for limits and failures. */ notify: (text: string, tone?: ToastTone) => void;
 toast: string; toastTone: ToastTone; dismissToast: () => void;
};

const Ctx = createContext<AppState | null>(null);
export function useAppState(): AppState {
 const v = useContext(Ctx);
 if (!v) throw new Error('useAppState must be used inside <AppStateProvider>.');
 return v;
}

export function AppStateProvider({ children }: { children: React.ReactNode }) {
 const saved = useMemo(readSaved, []);
 const [printer, setPrinter] = useState<Printer>(saved?.printer || defaultPrinter), lastPrinter = useRef(printer);
 const [settings, setSettings] = useState<Settings>(saved?.settings || defaults);
 const [layouts, setLayouts] = useState<Record<string, Layout>>(saved?.layouts || {});
 const [connection, setConnection] = useState<Connection>(saved?.connection || defaultConnection);
 const [color, setColor] = useState<string>(pickColor(saved?.color));
 const [theme, setTheme] = useState<Theme>(readTheme), [projectName, setName] = useState(readName), [toast, setToast] = useState(''), [toastTone, setToastTone] = useState<ToastTone>('ok');

 // ── Undo history: every design change is recorded after it renders; gestures and undo/redo steer it. ──
 const snap = useMemo<Snapshot>(() => ({ settings, layouts, connection, printer, color }), [settings, layouts, connection, printer, color]);
 const history = useRef<History<Snapshot>>(emptyHistory()), lastSnap = useRef(snap), applying = useRef<Snapshot | null>(null);
 const gesture = useRef<Snapshot | null>(null), ending = useRef<{ start: Snapshot; commit: boolean } | null>(null);
 // Pointer presses in progress (a slider or label scrub): edits during one press coalesce into one step.
 const press = useRef<{ id: number; down: boolean }>({ id: 0, down: false });
 useEffect(() => {
  const down = () => { press.current = { id: press.current.id + 1, down: true }; }, up = () => { press.current.down = false; };
  window.addEventListener('pointerdown', down, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', up, true);
  return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true); };
 }, []);
 const [, setHistoryTick] = useState(0), [gestureTick, setGestureTick] = useState(0), bump = () => setHistoryTick(n => n + 1);
 const apply = useCallback((s: Snapshot) => { applying.current = s; setSettings(s.settings); setLayouts(s.layouts); setConnection(s.connection); setPrinter(s.printer); lastPrinter.current = s.printer; setColor(s.color); }, []);
 useEffect(() => {
  const prev = lastSnap.current; lastSnap.current = snap;
  const end = ending.current;
  if (end) {
   ending.current = null; gesture.current = null;
   if (same(end.start, snap)) return;
   if (end.commit) { history.current = push(history.current, end.start); bump(); } else apply(end.start);
   return;
  }
  if (applying.current) { if (same(applying.current, snap)) applying.current = null; return; }
  if (gesture.current || same(prev, snap)) return;
  history.current = record(history.current, prev, changedPaths(prev, snap).join('|'), Date.now(), press.current.down ? press.current.id : undefined); bump();
 }, [snap, gestureTick, apply]);
 const step = useCallback((fn: typeof undoStep) => { if (gesture.current) return; const r = fn(history.current, lastSnap.current); if (!r) return; history.current = r.history; bump(); apply(r.value); }, [apply]);
 const undo = useCallback(() => step(undoStep), [step]), redo = useCallback(() => step(redoStep), [step]);
 const beginGesture = useCallback(() => { if (!gesture.current) gesture.current = lastSnap.current; }, []);
 // Resolved in the effect above, after the gesture's last edit has rendered.
 const endGesture = useCallback((commit: boolean) => { if (!gesture.current) return; ending.current = { start: gesture.current, commit }; setGestureTick(n => n + 1); }, []);
 const canUndo = history.current.past.length > 0, canRedo = history.current.future.length > 0;

 const tiles = useMemo(() => makeTiles(settings, layouts, connection, printer), [settings, layouts, connection, printer]);
 const errors = useMemo(() => {
  const issue = tiles.map(t => layoutIssue(t, settings)).find(Boolean), layoutErrors = issue ? [issue] : [];
  return [...validate(settings, printer), ...layoutErrors, ...connectionErrors(settings, connection, tiles, printer)];
 }, [tiles, settings, connection, printer]);
 const invalid = errors.length > 0;
 const plates = useMemo(() => invalid ? [] : planPlates(tiles, settings, connection, printer), [invalid, tiles, settings, connection, printer]);
 const plateFill = useMemo(() => { const usable = (printer.width - 2 * BED_MARGIN) * (printer.length - 2 * BED_MARGIN); return plates.map(p => Math.min(1, p.parts.reduce((n, x) => n + x.placedWidth * x.placedLength, 0) / usable)); }, [plates, printer]);
 const design = useMemo<DesignInput>(() => ({ settings, connection, printer }), [settings, connection, printer]);
 const hashes = useMemo(() => plateHashes(design, plates), [design, plates]);
 const project = useMemo(() => serializeProject({ settings, layouts, connection, color, printer }), [settings, layouts, connection, color, printer]);
 const bed = useMemo(() => bedFor(printer), [printer]);

 useEffect(() => { if (!invalid) try { localStorage.setItem(KEY, JSON.stringify(project)); } catch { /* Saving the file remains available. */ } }, [project, invalid]);
 // Layout effect: the theme attribute is in place before any child effect (the 3D views read the CSS tokens).
 useLayoutEffect(() => { document.documentElement.dataset.theme = theme; document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'graphite' ? '#171715' : '#fbfaf7'); try { localStorage.setItem(THEME_KEY, theme); } catch { /* Theme stays for this session. */ } }, [theme]);
 const setProjectName = useCallback((name: string) => { setName(name); try { localStorage.setItem(NAME_KEY, name); } catch { /* session only */ } }, []);
 const drawingNo = useMemo(() => `SLT-${hashString(stableStringify(project)).slice(-4).toUpperCase().padStart(4, '0')}`, [project]);
 const revision = history.current.past.length;
 useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), toastTone === 'error' ? 6000 : 3500); return () => clearTimeout(timer); }, [toast, toastTone]);

 const choosePrinter = useCallback((next: Printer) => {
  setPrinter(next);
  if (printerErrors(next).length) return;
  const oldMax = maxTileFor(lastPrinter.current), newMax = maxTileFor(next); lastPrinter.current = next;
  setSettings(s => { const maxTile = s.maxTile >= oldMax - 1e-9 || s.maxTile > newMax ? newMax : s.maxTile; return maxTile === s.maxTile && !s.columnWidths && !s.rowLengths ? s : { ...s, maxTile, columnWidths: undefined, rowLengths: undefined }; });
 }, []);
 const loadProject = useCallback((data: Project) => { setPrinter(data.printer); lastPrinter.current = data.printer; setSettings(data.settings); setLayouts(data.layouts); setConnection(data.connection); setColor(pickColor(data.color)); }, []);
 const notify = useCallback((text: string, tone: ToastTone = 'ok') => { setToast(text); setToastTone(tone); }, []), dismissToast = useCallback(() => setToast(''), []);

 const value = useMemo<AppState>(() => ({ printer, settings, layouts, connection, color, setSettings, setLayouts, setConnection, setColor, choosePrinter, loadProject, undo, redo, canUndo, canRedo, beginGesture, endGesture, tiles, errors, invalid, plates, plateFill, bed, design, plateHashes: hashes, project, theme, setTheme, projectName, setProjectName, drawingNo, revision, notify, toast, toastTone, dismissToast }),
  [printer, settings, layouts, connection, color, choosePrinter, loadProject, undo, redo, canUndo, canRedo, beginGesture, endGesture, tiles, errors, invalid, plates, plateFill, bed, design, hashes, project, theme, projectName, setProjectName, drawingNo, revision, notify, toast, toastTone, dismissToast]);
 return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
