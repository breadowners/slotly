/**
 * App-wide state shared by the three workspaces (Design, Slicing, Manufacturing):
 * the design (settings, layouts, open seams, joints, multi-level stack, rods, printer, preview color)
 * and everything derived from it (levels, tiles, merged spaces, rods, validation errors, print plates),
 * plus theme and toast notifications. Design edits it; Slicing and Manufacturing read it.
 */
import { OPEN_KEY } from './designs/store';
import { storageKey } from './session';
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { buildLevels, startSettings, type Axis, type Layout, type Settings, type Tile } from './geometry';
import { axisLimits, startConnection, type Connection } from './connections';
import { planPlates, bedFor, type Bed, type PrintPlate } from './printing';
import { BED_MARGIN, defaultPrinter, maxTileFor, printerErrors, type Printer } from './printers';
import { parseProject, serializeProject, type Project } from './project';
import { plateHashes, type DesignInput } from './jobs';
import { changedPaths, emptyHistory, push, record, redo as redoStep, undo as undoStep, type History } from './history';
import { defaultOpenJoint, defaultRodConfig, type LevelData, type LevelGrid, type MergedSpace, type OpenSeam, type OpenSeamJoint, type RodConfig, type RodPart, type UpperLevel } from './levels';
import { buildJointTestPlate, DEFAULT_JOINT_TEST_CONFIG, type JointFamily, type JointTestBuild, type JointTestConfig } from './jointTest';
import { baseGrid, deleteModules as removeModules, followSpaces, layerGrid, newLayer, patchBaseGrid, patchUpperGrids, withLayerCount, withLayerGrid, withEvenGrid, withSize, type DeleteResult, type SizeOf, type Stack, type StackPatch } from './stack';
import { startingRods } from './structure';
import type { Theme } from './Viewport';

const KEY = OPEN_KEY, THEME_KEY = 'slotly-theme-v3', NAME_KEY = storageKey('slotly-project-name');
/** Preview materials (display only). `legacy` maps colors saved by earlier versions. */
export const COLORS = [
 { name: 'Chalk', hex: '#f0efeb', legacy: ['#ecebe6', '#e6e1d3', '#e8e4d6'] },
 { name: 'Stone', hex: '#c8c7c2', legacy: ['#b9b8b3'] },
 { name: 'Slate', hex: '#7c828d', legacy: ['#8c8c87', '#9db39a', '#a8b7a0'] },
 { name: 'Charcoal', hex: '#2f3136', legacy: ['#3a3a38', '#5d6664', '#737b78', '#1a1a18'] },
 { name: 'Sand', hex: '#d2c2a8', legacy: ['#b08a4d'] },
 { name: 'Sage', hex: '#8ea392', legacy: [] },
 { name: 'Clay', hex: '#c27c62', legacy: ['#b56b3f', '#c4876a', '#c68e70'] },
 { name: 'Cobalt', hex: '#3b6fd8', legacy: ['#e35a1e'] },
];
export const pickColor = (c?: string) => COLORS.find(x => x.hex === c || x.legacy.includes(c ?? ''))?.hex || COLORS[0].hex;
export function newDrawerId() {
 // crypto.randomUUID requires HTTPS, while static LAN previews can run over HTTP.
 if (crypto.randomUUID) return crypto.randomUUID();
 const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
 return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
function readSaved() {
 try {
  const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
  return { ...parseProject(raw), drawerId: raw.drawerId as string | undefined, revisionId: raw.revisionId as string | undefined, projectName: raw.projectName as string | undefined };
 } catch { return null; }
}
/** Paper is the default; the earlier dark/light preference is not carried over (new key). */
function readTheme(): Theme { try { return localStorage.getItem(THEME_KEY) === 'graphite' ? 'graphite' : 'paper'; } catch { return 'paper'; } }
function readName() { try { return localStorage.getItem(NAME_KEY) || 'Drawer 01'; } catch { return 'Drawer 01'; } }
/** Revision letter for the drawing title block: A, B … Z, AA, AB … */

export type ToastTone = 'ok' | 'error';
/** Everything one undo step restores. */
type Snapshot = {
 drawerId: string; revisionId?: string; projectName: string;
 settings: Settings; layouts: Record<string, Layout>; connection: Connection; printer: Printer; color: string;
 openSeams: OpenSeam[]; excluded: string[]; groups: string[][]; openJoint: OpenSeamJoint; upperLevels: UpperLevel[]; rodConfig: RodConfig;
};
const KEYS = ['drawerId', 'revisionId', 'projectName', 'settings', 'layouts', 'connection', 'printer', 'color', 'openSeams', 'excluded', 'groups', 'openJoint', 'upperLevels', 'rodConfig'] as const;
const same = (a: Snapshot, b: Snapshot) => KEYS.every(k => a[k] === b[k]);

export type AppState = {
 // Design inputs (Design edits these)
 printer: Printer; settings: Settings; layouts: Record<string, Layout>; connection: Connection; color: string;
 openSeams: OpenSeam[]; excluded: string[]; /** Layer 1's module groups (upper layers carry their own). */ groups: string[][]; openJoint: OpenSeamJoint; upperLevels: UpperLevel[]; rodConfig: RodConfig;
 activeLevel: number; setActiveLevel: React.Dispatch<React.SetStateAction<number>>;
 setSettings: React.Dispatch<React.SetStateAction<Settings>>;
 setLayouts: React.Dispatch<React.SetStateAction<Record<string, Layout>>>;
 setConnection: React.Dispatch<React.SetStateAction<Connection>>;
 setOpenSeams: React.Dispatch<React.SetStateAction<OpenSeam[]>>;
 setExcluded: React.Dispatch<React.SetStateAction<string[]>>;
 setGroups: React.Dispatch<React.SetStateAction<string[][]>>;
 setOpenJoint: React.Dispatch<React.SetStateAction<OpenSeamJoint>>;
 setUpperLevels: React.Dispatch<React.SetStateAction<UpperLevel[]>>;
 setRodConfig: React.Dispatch<React.SetStateAction<RodConfig>>;
 setColor: (hex: string) => void;
 /** Level-aware helpers for DesignView and Viewport. */
 setLevelLayout: (levelIndex: number, tileId: string, layout: Layout) => void;
 setLevelLayoutsAll: (levelIndex: number, next: Record<string, Layout>) => void;
 toggleLevelSeam: (levelIndex: number, seam: OpenSeam) => void;
 addLevel: () => void;
 removeLevel: (levelIndex: number) => void;
 updateUpperLevel: (levelIndex: number, patch: Partial<UpperLevel>) => void;
 /** Put a deleted module back. */
 restoreModule: (levelIndex: number, cellId: string) => void;
 /** Delete modules on any level, plus whatever above them loses its support. */
 deleteModules: (levelIndex: number, cellIds: string[]) => DeleteResult;
 /** Resize one layer's footprint or its columns/rows. Every other layer keeps its size. */
 editLayerGrid: (levelIndex: number, patch: Partial<LevelGrid>) => void;
 /** Set the drawer's (or shelf's) width, length or height, or the height of the trays (the whole stack of them). */
 resize: (of: SizeOf, size: number) => void;
 /** Take over a design that a drag has worked out. */ applyDesign: (next: StackPatch) => void;
 /** Give one layer `count` equal columns or rows. */
 setLayerCount: (levelIndex: number, axis: Axis, count: number) => void;
 /** Make one layer's columns and rows equal. */
 evenLayerGrid: (levelIndex: number) => void;
 setLevelGroups: (levelIndex: number, update: (groups: string[][]) => string[][]) => void;
 /** Switch printer; maxTile follows the new bed when it was at the old maximum, and is clamped when it no longer fits. */
 choosePrinter: (next: Printer) => void;
 /** Replace the whole design (opened project file). */
 loadProject: (data: Project, drawer?: { drawerId: string; name: string; id?: string }) => void;
 drawerId: string; setDrawerId: (id: string) => void; revisionId?: string; setRevisionId: (id: string | undefined) => void;
 /** Design undo/redo. Edits are recorded automatically; same-field edits in quick succession (slider scrubs) are one step. */
 undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean;
 /** Group every edit until endGesture into one undo step (a 3D drag). endGesture(false) reverts them (Esc). */
 beginGesture: () => void; endGesture: (commit: boolean) => void;
 // Derived (read-only)
 /** All active tiles across every level. */ tiles: Tile[];
 /** Tiles grouped by level index. */ levelTiles: Tile[][];
 /** Resolved level stack with Z elevations. */ levels: LevelData[];
 /** Support rods spanning between adjacent levels. */ rods: RodPart[];
 /** Multi-tile merged spaces per level. */ spaces: MergedSpace[][];
 /** All validation errors; empty when the design is printable. */ errors: string[];
 invalid: boolean;
 /** Print plates for the current printer; empty while the design is invalid. */ plates: PrintPlate[];
 /** 0-based plate index for each tile, keyed by `${tile.level ?? 0}:${tile.id}`. */ tilePlateIndex: Record<string, number>;
 /** Area fill 0..1 of each plate's usable bed. */ plateFill: number[];
 /** Slotly bed the plates are laid out on (origin 0,0). Send it to the slicer bridge. */ bed: Bed;
 /** Input for designHash()/plateHashes(). */ design: DesignInput;
 /** designHash per plate (index-aligned with `plates`). */ plateHashes: string[];
 /** Serialized project (version 5), for saving and print-pack manifests. */ project: ReturnType<typeof serializeProject>;
 // Joint Fit Test (shared across Design, Slicing, Manufacturing)
 jointTestConfig: JointTestConfig;
 setJointTestConfig: React.Dispatch<React.SetStateAction<JointTestConfig>>;
 jointTest: JointTestBuild;
 jointTestOpen: boolean;
 setJointTestOpen: React.Dispatch<React.SetStateAction<boolean>>;
 /** Apply a calibrated tolerance from a physical fit test directly to the design (undoable). */
 applyTestTolerance: (family: JointFamily, tolerance: number) => void;
 /** Pending plate (or 'test') to focus when switching to 02 Slice. */
 sliceTarget: number | 'test' | null;
 setSliceTarget: React.Dispatch<React.SetStateAction<number | 'test' | null>>;
 // Shell
 theme: Theme; setTheme: React.Dispatch<React.SetStateAction<Theme>>;
 /** Name of the open drawer (persisted). */
 projectName: string; setProjectName: (name: string) => void;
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
 const [settings, setSettings] = useState<Settings>(saved?.settings || startSettings);
 const [layouts, setLayouts] = useState<Record<string, Layout>>(saved?.layouts || {});
 const [connection, setConnection] = useState<Connection>(saved?.connection || startConnection);
 const [openSeams, setOpenSeams] = useState<OpenSeam[]>(saved?.openSeams || []);
 const [excluded, setExcluded] = useState<string[]>(saved?.excluded || []);
 const [groups, setGroups] = useState<string[][]>(saved?.groups || []);
 const [openJoint, setOpenJoint] = useState<OpenSeamJoint>(saved?.openJoint || defaultOpenJoint);
 const [upperLevels, setUpperLevels] = useState<UpperLevel[]>(saved?.upperLevels || []);
 const [rodConfig, setRodConfig] = useState<RodConfig>(saved?.rodConfig || defaultRodConfig);
 const [activeLevel, setActiveLevel] = useState<number>(0);
 const [color, setColor] = useState<string>(pickColor(saved?.color));
 const [jointTestConfig, setJointTestConfig] = useState<JointTestConfig>(DEFAULT_JOINT_TEST_CONFIG);
 const [jointTestOpen, setJointTestOpen] = useState(false);
 const [sliceTarget, setSliceTarget] = useState<number | 'test' | null>(null);
 const [theme, setTheme] = useState<Theme>(readTheme), [projectName, setName] = useState(() => saved?.projectName || readName()), [toast, setToast] = useState(''), [toastTone, setToastTone] = useState<ToastTone>('ok');

 const [revisionId, setRevisionId] = useState(saved?.revisionId);
 const [drawerId, setDrawerId] = useState(() => saved?.drawerId || newDrawerId());

 // Clamp activeLevel if upperLevels shrinks (e.g. via undo or removeLevel)
 useEffect(() => { if (activeLevel > upperLevels.length) setActiveLevel(upperLevels.length); }, [activeLevel, upperLevels.length]);

 // ── Undo history: every design change is recorded after it renders; gestures and undo/redo steer it. ──
 const snap = useMemo<Snapshot>(() => ({ drawerId, revisionId, projectName, settings, layouts, connection, printer, color, openSeams, excluded, groups, openJoint, upperLevels, rodConfig }), [drawerId, revisionId, projectName, settings, layouts, connection, printer, color, openSeams, excluded, groups, openJoint, upperLevels, rodConfig]);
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
 const apply = useCallback((s: Snapshot) => {
  applying.current = s;
  setDrawerId(s.drawerId); setRevisionId(s.revisionId); setName(s.projectName);
  setSettings(s.settings); setLayouts(s.layouts); setConnection(s.connection);
  setPrinter(s.printer); lastPrinter.current = s.printer; setColor(s.color);
  setOpenSeams(s.openSeams); setExcluded(s.excluded); setGroups(s.groups); setOpenJoint(s.openJoint); setUpperLevels(s.upperLevels); setRodConfig(s.rodConfig);
 }, []);
 useEffect(() => {
  const prev = lastSnap.current; lastSnap.current = snap;
  const end = ending.current;
  if (end) {
   ending.current = null; gesture.current = null;
   if (same(end.start, snap)) return;
   if (end.commit) { history.current = push(history.current, end.start); bump(); } else apply(end.start);
   return;
  }
  if (applying.current) { const target = applying.current; applying.current = null; if (same(target, snap)) return; }
  if (gesture.current || same(prev, snap)) return;
  history.current = record(history.current, prev, changedPaths(prev, snap).join('|'), Date.now(), press.current.down ? press.current.id : undefined); bump();
 }, [snap, gestureTick, apply]);
 const step = useCallback((fn: typeof undoStep) => { if (gesture.current) return; const r = fn(history.current, lastSnap.current); if (!r) return; history.current = r.history; bump(); apply(r.value); }, [apply]);
 const undo = useCallback(() => step(undoStep), [step]), redo = useCallback(() => step(redoStep), [step]);
 const beginGesture = useCallback(() => { if (!gesture.current) gesture.current = lastSnap.current; }, []);
 // Resolved in the effect above, after the gesture's last edit has rendered.
 const endGesture = useCallback((commit: boolean) => { if (!gesture.current) return; ending.current = { start: gesture.current, commit }; setGestureTick(n => n + 1); }, []);
 const canUndo = history.current.past.length > 0, canRedo = history.current.future.length > 0;

 // ── Derived multi-level build ──
 const built = useMemo(() => buildLevels(settings, layouts, connection, printer, openSeams, openJoint, upperLevels, rodConfig, excluded, groups), [settings, layouts, connection, printer, openSeams, openJoint, upperLevels, rodConfig, excluded, groups]);
 const { levels, levelTiles, allTiles: tiles, rods, spaces, errors } = built;
 const invalid = errors.length > 0;
 const plates = useMemo(() => invalid ? [] : planPlates(tiles, settings, connection, printer, openJoint, rods, rodConfig.printRods), [invalid, tiles, settings, connection, printer, openJoint, rods, rodConfig.printRods]);
 const tilePlateIndex = useMemo(() => {
  const map: Record<string, number> = {};
  for (const plate of plates) {
   for (const part of plate.parts) {
    if (part.tile) map[`${part.tile.level ?? 0}:${part.tile.id}`] = plate.index;
   }
  }
  return map;
 }, [plates]);
 const plateFill = useMemo(() => {
  const usable = (printer.width - 2 * BED_MARGIN) * (printer.length - 2 * BED_MARGIN);
  return plates.map(p => Math.min(1, p.parts.reduce((n, x) => n + (x.solidBoxes ? x.solidBoxes.reduce((a, [x0, y0, x1, y1]) => a + (x1 - x0) * (y1 - y0), 0) : x.placedWidth * x.placedLength), 0) / usable));
 }, [plates, printer]);
 const design = useMemo<DesignInput>(() => ({ settings, connection, printer, openJoint }), [settings, connection, printer, openJoint]);
 const hashes = useMemo(() => plateHashes(design, plates), [design, plates]);
 const project = useMemo(() => serializeProject({ settings, layouts, connection, color, printer, openSeams, excluded, groups, openJoint, upperLevels, rodConfig }), [settings, layouts, connection, color, printer, openSeams, excluded, groups, openJoint, upperLevels, rodConfig]);
 const bed = useMemo(() => bedFor(printer), [printer]);
 const jointTest = useMemo<JointTestBuild>(() => buildJointTestPlate(settings, connection, openJoint, rodConfig, printer, tiles, rods, jointTestConfig), [settings, connection, openJoint, rodConfig, printer, tiles, rods, jointTestConfig]);
 const applyTestTolerance = useCallback((family: JointFamily, tolerance: number) => {
  const rounded = Math.round(tolerance * 100) / 100;
  if (family === 'wall') {
   setConnection(c => ({
    ...c,
    type: c.type === 'none' ? jointTestConfig.fallbackWallType : c.type,
    tolerance: rounded,
   }));
   setToast(`Wall joint clearance set to ${rounded.toFixed(2)} mm.`);
   setToastTone('ok');
  } else if (family === 'open') {
   setOpenJoint(j => ({ ...j, tolerance: rounded }));
   setToast(`Merged seam clearance set to ${rounded.toFixed(2)} mm.`);
   setToastTone('ok');
  } else {
   setRodConfig(r => ({ ...r, tolerance: rounded }));
   setToast(`Rod socket clearance set to ${rounded.toFixed(2)} mm.`);
   setToastTone('ok');
  }
 }, [jointTestConfig.fallbackWallType]);

 useEffect(() => { if (!invalid) try { localStorage.setItem(KEY, JSON.stringify({ ...project, drawerId, revisionId, projectName })); } catch { /* Saving the file remains available. */ } }, [project, drawerId, revisionId, projectName, invalid]);
 // Layout effect: the theme attribute is in place before any child effect (the 3D views read the CSS tokens).
 useLayoutEffect(() => { document.documentElement.dataset.theme = theme; document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'graphite' ? '#0a0a0a' : '#ffffff'); try { localStorage.setItem(THEME_KEY, theme); } catch { /* Theme stays for this session. */ } }, [theme]);
 const setProjectName = useCallback((name: string) => { setName(name); try { localStorage.setItem(NAME_KEY, name); } catch { /* session only */ } }, []);
 useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), toastTone === 'error' ? 6000 : 3500); return () => clearTimeout(timer); }, [toast, toastTone]);

 // ── Level & seam editing actions ──
 const setLevelLayout = useCallback((levelIndex: number, tileId: string, layout: Layout) => {
  if (levelIndex === 0) setLayouts(l => ({ ...l, [tileId]: layout }));
  else setUpperLevels(prev => prev.map((u, i) => i === levelIndex - 1 ? { ...u, layouts: { ...u.layouts, [tileId]: layout } } : u));
 }, []);
 const setLevelLayoutsAll = useCallback((levelIndex: number, next: Record<string, Layout>) => {
  if (levelIndex === 0) setLayouts(next);
  else setUpperLevels(prev => prev.map((u, i) => i === levelIndex - 1 ? { ...u, layouts: next } : u));
 }, []);
 const toggleLevelSeam = useCallback((levelIndex: number, seam: OpenSeam) => {
  const toggle = (list: OpenSeam[]) => list.includes(seam) ? list.filter(x => x !== seam) : [...list, seam].sort();
  if (levelIndex === 0) setOpenSeams(toggle);
  else setUpperLevels(prev => prev.map((u, i) => i === levelIndex - 1 ? { ...u, openSeams: toggle(u.openSeams) } : u));
  // If custom column/row sizes would exceed the bed once floor dovetails are added, rebalance that axis.
  setSettings(s => {
   if (!s.columnWidths && !s.rowLengths) return s;
   const lim = axisLimits(s, printer, connection, openJoint.floorDepth);
   const ext = openJoint.floorDepth + s.gap;
   const badX = s.columnWidths?.some((v, i, a) => i < a.length - 1 && v + ext > lim.x + 1e-7);
   const badY = s.rowLengths?.some((v, i, a) => i < a.length - 1 && v + ext > lim.y + 1e-7);
   return badX || badY ? { ...s, ...(badX ? { columnWidths: undefined } : {}), ...(badY ? { rowLengths: undefined } : {}) } : s;
  });
 }, [printer, connection, openJoint.floorDepth]);
 const removeLevel = useCallback((levelIndex: number) => {
  if (levelIndex <= 0) return;
  setUpperLevels(prev => prev.filter((_, i) => i !== levelIndex - 1));
  setActiveLevel(cur => cur >= levelIndex ? Math.max(0, levelIndex - 1) : cur);
 }, []);
 const updateUpperLevel = useCallback((levelIndex: number, patch: Partial<UpperLevel>) => {
  if (levelIndex <= 0) return;
  setUpperLevels(prev => prev.map((u, i) => i === levelIndex - 1 ? { ...u, ...patch } : u));
 }, []);
 // Whole-stack edits (stack.ts) against the design as rendered.
 const stack = useMemo<Stack>(() => ({ settings, layouts, connection, printer, openSeams, excluded, groups, openJoint, upperLevels, rodConfig }), [settings, layouts, connection, printer, openSeams, excluded, groups, openJoint, upperLevels, rodConfig]);
 const applyDesign = useCallback((next: StackPatch) => {
  setSettings(next.settings); setLayouts(next.layouts); setOpenSeams(next.openSeams); setExcluded(next.excluded); setGroups(next.groups); setUpperLevels(next.upperLevels);
 }, []);
 const editLayerGrid = useCallback((levelIndex: number, patch: Partial<LevelGrid>) => {
  const shared = baseGrid(stack), from = gesture.current ?? stack, next = withLayerGrid(from, levelIndex, patch);
  // Base spaces past the bed are cut into joined pieces, which need straight walls.
  if (levelIndex === 0) setSettings(s => { const next = patchBaseGrid(s, patch); return (next.flare ?? 0) > 0 && layerGrid({ ...stack, settings: next }, 0).rz.hasAutoSplit ? { ...next, flare: 0 } : next; });
  // Dividers stay in their own space when it needs more parts. A drag starts from the design it began with, so going back brings all of them back.
  const cells = levelIndex === 0 ? next : next.upperLevels[levelIndex - 1], moved = !!gesture.current || cells?.layouts !== (levelIndex === 0 ? from : from.upperLevels[levelIndex - 1])?.layouts;
  if (moved && levelIndex === 0) { setLayouts(next.layouts); setOpenSeams(next.openSeams); setExcluded(next.excluded); setGroups(next.groups); }
  setUpperLevels(prev => patchUpperGrids(prev, levelIndex, patch, shared).map((u, i) => moved && cells && i === levelIndex - 1 ? { ...u, layouts: cells.layouts, openSeams: cells.openSeams, excluded: cells.excluded, groups: cells.groups } : u));
 }, [stack]);
 const resize = useCallback((of: SizeOf, size: number) => { applyDesign(withSize(stack, of, size, activeLevel)); }, [stack, activeLevel, applyDesign]);
 const setLayerCount = useCallback((levelIndex: number, axis: Axis, count: number) => applyDesign(withLayerCount(stack, levelIndex, axis, count)), [stack, applyDesign]);
 const evenLayerGrid = useCallback((levelIndex: number) => applyDesign(withEvenGrid(stack, levelIndex)), [stack, applyDesign]);
 const deleteModules = useCallback((levelIndex: number, cellIds: string[]) => {
  const res = removeModules(stack, levelIndex, cellIds);
  if (!res.error) { applyDesign(res.design); setActiveLevel(cur => Math.min(cur, res.design.upperLevels.length)); }
  return res;
 }, [stack, applyDesign]);
 const restoreModule = useCallback((levelIndex: number, cellId: string) => {
  if (levelIndex === 0) { setExcluded(prev => prev.filter(x => x !== cellId)); return; }
  setUpperLevels(prev => prev.map((u, i) => { if (i !== levelIndex - 1) return u; const left = (u.excluded || []).filter(x => x !== cellId); return { ...u, excluded: left.length ? left : undefined }; }));
 }, []);
 const setLevelGroups = useCallback((levelIndex: number, update: (groups: string[][]) => string[][]) => {
  if (levelIndex === 0) { setGroups(update); return; }
  setUpperLevels(prev => prev.map((u, i) => { if (i !== levelIndex - 1) return u; const next = update(u.groups || []); return { ...u, groups: next.length ? next : undefined }; }));
 }, []);

 const choosePrinter = useCallback((next: Printer) => {
  setPrinter(next);
  if (printerErrors(next).length) return;
  const oldMax = maxTileFor(lastPrinter.current), newMax = maxTileFor(next); lastPrinter.current = next;
  const s = stack.settings, maxTile = s.maxTile >= oldMax - 1e-9 || s.maxTile > newMax ? newMax : s.maxTile;
  applyDesign(followSpaces(stack, { ...stack, printer: next, settings: maxTile === s.maxTile && !s.columnWidths && !s.rowLengths ? s : { ...s, maxTile, columnWidths: undefined, rowLengths: undefined } }));
 }, [stack, applyDesign]);
 const loadProject = useCallback((data: Project, drawer?: { drawerId: string; name: string; id?: string }) => {
  setDrawerId(drawer?.drawerId || newDrawerId());
  setRevisionId(drawer?.id);
  setName(drawer?.name || 'Untitled');
  setPrinter(data.printer); lastPrinter.current = data.printer;
  setSettings(data.settings); setLayouts(data.layouts); setConnection(data.connection);
  setOpenSeams(data.openSeams || []); setExcluded(data.excluded || []); setGroups(data.groups || []); setOpenJoint(data.openJoint || defaultOpenJoint);
  setUpperLevels(data.upperLevels || []); setRodConfig(data.rodConfig || defaultRodConfig);
  setActiveLevel(0);
  setColor(pickColor(data.color));
 }, []);
 const notify = useCallback((text: string, tone: ToastTone = 'ok') => { setToast(text); setToastTone(tone); }, []), dismissToast = useCallback(() => setToast(''), []);
 const addLevel = useCallback(() => {
  const top = levels[levels.length - 1], { layer, needs } = newLayer(stack, levelTiles[0] ?? [], top ? top.baseZ + top.height : settings.height);
  const drawerHeight = settings.place !== 'shelf' && settings.drawerHeight < needs ? Math.ceil(needs / 10) * 10 : settings.drawerHeight;
  setSettings(s => ({ ...s, drawerHeight, ...(s.flare ? { flare: 0 } : {}) }));
  if (drawerHeight !== settings.drawerHeight) notify(`The drawer is now ${drawerHeight} mm high, so that a hand fits between the layers. Undo if yours is lower.`);
  // The first layer starts with rods that hold every tray; later ones keep whatever rods the design has by then.
  if (!upperLevels.length) {
   const placement = startingRods({ ...stack, settings: { ...settings, drawerHeight, flare: 0 }, upperLevels: [layer] });
   if (placement !== rodConfig.placement) setRodConfig(r => ({ ...r, placement }));
  }
  setUpperLevels(prev => [...prev, layer]);
  setActiveLevel(upperLevels.length + 1);
 }, [settings, rodConfig, levels, levelTiles, upperLevels, stack, notify]);

 const value = useMemo<AppState>(() => ({
  printer, settings, layouts, connection, color, openSeams, excluded, groups, openJoint, upperLevels, rodConfig, activeLevel, setActiveLevel,
  setSettings, setLayouts, setConnection, setOpenSeams, setExcluded, setGroups, setOpenJoint, setUpperLevels, setRodConfig, setColor,
  setLevelLayout, setLevelLayoutsAll, toggleLevelSeam, addLevel, removeLevel, updateUpperLevel, restoreModule, deleteModules, editLayerGrid, resize, applyDesign, setLayerCount, evenLayerGrid, setLevelGroups,
  choosePrinter, loadProject, drawerId, setDrawerId, revisionId, setRevisionId, undo, redo, canUndo, canRedo, beginGesture, endGesture,
  tiles, levelTiles, levels, rods, spaces, errors, invalid, plates, tilePlateIndex, plateFill, bed, design, plateHashes: hashes, project,
  jointTestConfig, setJointTestConfig, jointTest, jointTestOpen, setJointTestOpen, applyTestTolerance, sliceTarget, setSliceTarget,
  theme, setTheme, projectName, setProjectName, notify, toast, toastTone, dismissToast,
 }), [printer, settings, layouts, connection, color, openSeams, excluded, groups, openJoint, upperLevels, rodConfig, activeLevel,
  setLevelLayout, setLevelLayoutsAll, toggleLevelSeam, addLevel, removeLevel, updateUpperLevel, restoreModule, deleteModules, editLayerGrid, resize, applyDesign, setLayerCount, evenLayerGrid, setLevelGroups,
  choosePrinter, loadProject, drawerId, setDrawerId, revisionId, setRevisionId, undo, redo, canUndo, canRedo, beginGesture, endGesture,
  tiles, levelTiles, levels, rods, spaces, errors, invalid, plates, tilePlateIndex, plateFill, bed, design, hashes, project,
  jointTestConfig, jointTest, jointTestOpen, applyTestTolerance, sliceTarget,
  theme, projectName, setProjectName, notify, toast, toastTone, dismissToast]);
 return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
