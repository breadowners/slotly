/** Design workspace: calm defaults with toggle-driven progressive disclosure. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Viewport, { type ElementSelection, type PickClick } from '../Viewport';
import { clickSelection, groupIds, isUneven, layerGrid, maxDivisions, moduleIds, selectionUp, supportedCells, withGroup, withoutGroups, type Click, type Pick3D } from '../stack';
import { defaults, makeTiles, layoutFits, binarySTL, tileVolume, tileHasSolid, tileSettings, withDivisions, withoutDivider, dividerPositions, levelFrame, resolveZones, MAX_FLARE, type Settings, type Layout, type Side, type Tile } from '../geometry';
import { defaultConnection, jointCount, openSeamCount, connectionErrors, moduleGrid, JOINT_LIMITS, type Connection } from '../connections';
import { printPack, plateSVG, printPackName } from '../printing';
import { PRINTERS, BED_MARGIN, PART_GAP, customPrinter, maxTileFor, printerErrors } from '../printers';
import { parseProject } from '../project';
import { planDivider, planJointSeam, planSpaceDivider, type DividerPlan, type SpaceDividerPlan } from '../drag';
import { DimField, MiniTile, NumField, ProjectCell, Range, Stepper, fmt, mm, pad } from '../ui';
import { COLORS, newDrawerId, useAppState } from '../appState';
import MyDesigns, { KeptNote } from '../designs/MyDesigns';
import { designs, fileName } from '../designs/store';
import SaveDialog from '../library/SaveDialog';
import { PUBLIC } from '../site';
import { isGeneric } from '../slicing/browser/catalog';
import { PrinterRow } from '../slicing/browser/ui';
import FinishPanel from './FinishPanel';
import { clampFinish, finishName, finishable, fittedPreset, followFinish, resolveFinish, type FinishPreset } from '../finish';
import { defaultOpenJoint, defaultRodConfig, divideMergedSpace, placeSpaceDividers, OPEN_JOINT_LIMITS, ROD_LIMITS, seamKey, spaceDividerCoords, spaceDividerCount, totalStackHeight, type MergedSpace, type OpenSeamJoint, type RodConfig, type RodPlacement } from '../levels';
import { analyzeStructure, rodFix, trayKey, type StructureReport } from '../structure';
import { StatusbarSlot, TopbarSlot, useShell, useViewActive } from '../shell';

/** Space between trays in the plan, px: wide enough to click the wall between them. */ const PLAN_GAP = 9;
const ROUNDED_PRESETS: { id: FinishPreset; label: string }[] = [{ id: 'machined', label: 'Crisp' }, { id: 'standard', label: 'Standard' }, { id: 'soft', label: 'Soft' }];
const ROD_PLACEMENTS: { id: RodPlacement; label: string }[] = [{ id: 'corners', label: 'Corners' }, { id: 'perimeter', label: 'Edges' }, { id: 'all', label: 'All' }];
const PRESETS: { columns: number; rows: number; split: number; title: string }[] = [
 { columns: 1, rows: 1, split: 50, title: 'Open (no dividers)' },
 { columns: 2, rows: 1, split: 50, title: '1 vertical divider (2 columns)' },
 { columns: 3, rows: 1, split: 50, title: '2 vertical dividers (3 columns)' },
 { columns: 1, rows: 2, split: 50, title: '1 horizontal divider (2 rows)' },
 { columns: 1, rows: 3, split: 50, title: '2 horizontal dividers (3 rows)' },
 { columns: 2, rows: 2, split: 50, title: 'Grid (1 vertical + 1 horizontal)' },
];

export function download(data: Uint8Array | string, name: string, type: string) {
 const blob = new Blob([typeof data === 'string' ? data : new Uint8Array(data)], { type });
 const url = URL.createObjectURL(blob);
 const a = document.createElement('a'); a.href = url; a.download = name; a.click();
 setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function DividerField({ label, value, size, plan, onCommit, onLimit }: { label: string; value: number; size: number; plan: (mm: number) => DividerPlan; onCommit: (l: Layout) => void; onLimit: (message: string) => void }) {
 const [draft, setDraft] = useState<number | null>(null), box = useRef<HTMLDivElement>(null);
 const commit = (n: number) => { const p = plan(n); onCommit(p.layout); if (p.limit) onLimit(p.limit.message); setDraft(null); };
 const change = (n: number) => {
  if (!Number.isFinite(n)) { setDraft(n); return; }
  const p = plan(n);
  if (!p.limit && Math.abs(p.fraction * size - n) < 1e-6) { onCommit(p.layout); setDraft(null); }
  else if (box.current?.contains(document.activeElement)) setDraft(n);
  else commit(n);
 };
 return <div ref={box} onBlur={() => { if (draft !== null && Number.isFinite(draft)) commit(draft); else setDraft(null); }} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLElement).blur?.(); }}>
  <NumField label={label} value={draft ?? Number(value.toFixed(2))} min={0} step={0.5} onChange={change} />
 </div>;
}

function SpaceDividerField({ label, value, origin, plan, onCommit, onLimit }: { label: string; value: number; origin: number; plan: (pos: number) => SpaceDividerPlan; onCommit: (patch: Record<string, Layout>) => void; onLimit: (message: string) => void }) {
 const [draft, setDraft] = useState<number | null>(null), box = useRef<HTMLDivElement>(null);
 const commit = (n: number) => { const p = plan(origin + n); onCommit(p.layouts); if (p.limit) onLimit(p.limit.message); setDraft(null); };
 const change = (n: number) => {
  if (!Number.isFinite(n)) { setDraft(n); return; }
  const p = plan(origin + n);
  if (!p.limit && Math.abs((p.position - origin) - n) < 0.05) { onCommit(p.layouts); setDraft(null); }
  else if (box.current?.contains(document.activeElement)) setDraft(n);
  else commit(n);
 };
 return <div ref={box} onBlur={() => { if (draft !== null && Number.isFinite(draft)) commit(draft); else setDraft(null); }} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLElement).blur?.(); }}>
  <NumField label={label} value={draft ?? Number(value.toFixed(2))} min={0} step={0.5} onChange={change} />
 </div>;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x));
const Group = ({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) => (
 <section className="panel-group">
  <header className="group-head"><h3>{title}</h3>{aside}</header>
  {children}
 </section>
);

/** Clean toggle row: shows child detail controls only while checked. */
function ToggleOption({ label, meta, checked, disabled, onChange, children }: { label: string; meta?: string; checked: boolean; disabled?: boolean; onChange: (next: boolean) => void; children?: React.ReactNode }) {
 return <div className="opt-block" data-open={checked || undefined}>
  <label className="opt-row">
   <span className="opt-text"><span>{label}</span>{meta && <small className="mono">{meta}</small>}</span>
   <input type="checkbox" className="switch" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
  </label>
  {checked && children && <div className="opt-body">{children}</div>}
 </div>;
}

const kilos = (kg: number) => kg < 0.1 ? 'less than 0.1' : kg < 10 ? (Math.floor(kg * 10) / 10).toFixed(1) : String(Math.floor(kg));
/** Do the stacked layers stay up, and roughly how much do they hold? */
function Strength({ report, rods, fix, onFix }: { report: StructureReport; rods: number; fix?: { rods: number; left: number }; onFix: () => void }) {
 const { trays, weak, holds } = report, falls = weak.filter(t => t.state === 'falls').length, tips = weak.length - falls;
 if (!trays.length) return null;
 if (!weak.length) return holds ? <div className="strength" title="Estimate for contents spread evenly, with every layer loaded alike and a 3× safety margin. Knocks, weak prints and heat are not covered.">
  <strong>Every tray is held up</strong>
  <p>Holds about {holds.kg.slice(1).map((kg, i) => `${kilos(kg)} kg on L${i + 2}`).join(', ')}, spread evenly. {holds.by === 'rods' ? 'The rods are the limit: thicker or shorter ones hold more.' : 'The tray floors are the limit: dividers or a thicker base hold more.'}</p>
 </div> : null;
 return <div className="strength weak" role="status">
  <strong>{weak.length} of {trays.length} upper trays would not stay up</strong>
  <p>{[falls && `${falls} ${falls === 1 ? 'has' : 'have'} no rods and would drop`, tips && `${tips} would tip over`].filter(Boolean).join(', ')}. Joints only stop trays sliding apart, so each tray needs its own rods.</p>
  {fix && <button type="button" className="btn primary small" onClick={onFix}>Add rods ({rods} → {fix.rods})</button>}
  {(!fix || fix.left > 0) && <p>{fix ? `${fix.left} would still not stay up. ` : ''}Rods cannot go inside a merged cell or past the edge of the layer below: split the cell, or resize or move the layer.</p>}
 </div>;
}

export default function DesignView() {
 const {
  printer, settings, layouts, connection, color, openSeams, excluded, openJoint, upperLevels, rodConfig, activeLevel, setActiveLevel,
  setSettings, setLayouts, setConnection, setOpenSeams, setExcluded, setOpenJoint, setUpperLevels, setRodConfig, setColor,
  setLevelLayout, setLevelLayoutsAll, toggleLevelSeam, addLevel, removeLevel, updateUpperLevel, restoreModule, deleteModules, editLayerGrid, setLayerCount, evenLayerGrid, setGroups, setLevelGroups,
  choosePrinter, loadProject, drawerId, setDrawerId, setRevisionId, setProjectName, tiles, levelTiles, levels, rods, spaces, errors: allErrors, invalid, plates, tilePlateIndex, plateFill, project, theme, notify, undo, redo, projectName, jointTestOpen, setJointTestOpen, setSliceTarget, drawingNo,
} = useAppState();
 const { setTab } = useShell();
 const jumpToPlate = (plateIndex: number) => {
  setSliceTarget(plateIndex);
  setTab('slicing');
 };
 const active = useViewActive(), [flash, setFlash] = useState('');
 const [selectedIds, setSelectedIds] = useState<string[]>(['0-0']);
 const [selectedElement, setSelectedElement] = useState<ElementSelection | null>(null);
 /** Layer the user last clicked a module on. Null while the selection is only the default one, which Delete must not act on. */
 const [picked, setPicked] = useState<number | null>(null);
 const [saveOpen, setSaveOpen] = useState(false);
 const [exportOpen, setExportOpen] = useState(false), [helpOpen, setHelpOpen] = useState(false), [exportScope, setExportScope] = useState('all');
 const input = useRef<HTMLInputElement>(null);

 const tileLimit = maxTileFor(printer);
 const activeTiles = levelTiles[activeLevel] || levelTiles[0] || [];
 const activeSpaces = spaces[activeLevel] || [];
 const activeLv = levels[activeLevel] || levels[0];
 const activeSettings: Settings = activeLevel > 0 && activeLv ? { ...settings, height: activeLv.height } : settings;
 // Selection always follows the wall-bounded cell (entire merged space if merged, else single tile).
 const unitIdsFor = (id: string): string[] => moduleIds(id, activeSpaces);
 const selectedTiles = useMemo(() => {
  const expanded = new Set<string>();
  for (const id of selectedIds) {
   if (!activeTiles.some(t => t.id === id)) continue;
   for (const uid of unitIdsFor(id)) expanded.add(uid);
  }
  const found = activeTiles.filter(t => expanded.has(t.id));
  if (found.length) return found;
  if (!activeTiles.length) return [];
  const firstUnit = new Set(unitIdsFor(activeTiles[0].id));
  return activeTiles.filter(t => firstUnit.has(t.id));
 }, [activeTiles, activeSpaces, selectedIds]);
 const selectedSet = useMemo(() => new Set(selectedTiles.map(t => t.id)), [selectedTiles]);
 const current = selectedTiles[0] || activeTiles[0];
 /** The selection was clicked and still exists (not the default, nor the stand-in for modules that are gone). */
 const isPicked = picked === activeLevel && selectedIds.some(id => activeTiles.some(t => t.id === id));
 // Would the stacked layers stay up, and what can they carry? (Layer 1 stands on the drawer.)
 const structure = useMemo<StructureReport>(() => invalid || levels.length < 2 ? { trays: [], weak: [] } : analyzeStructure(levelTiles, levels, rods, settings, rodConfig), [invalid, levelTiles, levels, rods, settings, rodConfig]);
 const moreRods = useMemo(() => structure.weak.length ? rodFix({ settings, layouts, connection, printer, openSeams, excluded, groups: [], openJoint, upperLevels, rodConfig }, structure.weak.length) : undefined, [structure, settings, layouts, connection, printer, openSeams, excluded, openJoint, upperLevels, rodConfig]);
 const weakKeys = useMemo(() => structure.weak.map(trayKey), [structure]);
 const previewState = useRef({ settings: defaults, tiles: makeTiles(defaults), connection: defaultConnection, openJoint: defaultOpenJoint, rods, levels });
 if (!invalid) previewState.current = { settings, tiles, connection, openJoint, rods, levels };

 const volume = useMemo(() => invalid ? 0 : tiles.reduce((n, t) => n + tileVolume(t, settings, connection, openJoint), 0) / 1000, [tiles, settings, connection, openJoint, invalid]);

 useEffect(() => { if (!exportOpen && !helpOpen) return; const listener = (e: KeyboardEvent) => { if (e.key === 'Escape') { setExportOpen(false); setHelpOpen(false); } }; window.addEventListener('keydown', listener); return () => window.removeEventListener('keydown', listener); }, [exportOpen, helpOpen]);
 useEffect(() => { if (!flash) return; const timer = setTimeout(() => setFlash(''), 6000); return () => clearTimeout(timer); }, [flash]);
 useEffect(() => {
  if (!active || saveOpen || exportOpen || helpOpen || jointTestOpen) return;
  const onKey = (e: KeyboardEvent) => {
   if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
   const k = e.key.toLowerCase();
   const isZ = k === 'z' || e.code === 'KeyZ';
   const isY = k === 'y' || e.code === 'KeyY';
   const isRedo = (isZ && e.shiftKey) || (isY && e.ctrlKey && !e.metaKey);
   if (PUBLIC && k === 's' && !e.shiftKey) { e.preventDefault(); setSaveOpen(true); return; }
   if (!isZ && !isRedo) return;
   if ((e.target as HTMLElement | null)?.closest?.('input[type="text"], input[type="search"], textarea, [contenteditable="true"]')) return;
   e.preventDefault();
   if (isRedo) redo(); else undo();
  };
  window.addEventListener('keydown', onKey, { capture: true });
  return () => window.removeEventListener('keydown', onKey, { capture: true });
 }, [active, saveOpen, exportOpen, helpOpen, jointTestOpen, undo, redo]);

 const finishRef = useRef(settings); if (finishable(settings)) finishRef.current = settings;
 const update = (key: keyof Settings, value: number) => {
  setSettings(s => {
   const next = { ...s, [key]: value, ...(['width', 'length', 'maxTile', 'gap', 'clearance'].includes(key) ? { columnWidths: undefined, rowLengths: undefined, zoneWidths: undefined, zoneLengths: undefined, jointSplits: undefined } : {}) };
   if (['width', 'length', 'maxTile'].includes(key) && excluded.length) {
    const nextRz = resolveZones(next, connection, printer, openJoint, anyManualOpen);
    const total = nextRz.widths.length * nextRz.lengths.length;
    const valid = excluded.filter(id => { const [r, c] = id.split('-').map(Number); return r >= 0 && r < nextRz.lengths.length && c >= 0 && c < nextRz.widths.length; });
    if (valid.length >= total) setExcluded([]);
    else if (valid.length !== excluded.length) setExcluded(valid);
   }
   return key === 'wall' || key === 'base' || key === 'height' ? { ...next, finish: followFinish(finishable(s) ? s : { ...finishRef.current, finish: s.finish }, next, tiles, connection) } : next;
  });
 };
 const updateConnection = (value: Partial<Connection>) => { setConnection(c => ({ ...c, ...value })); if (value.type !== undefined || value.depth !== undefined) setSettings(s => ({ ...s, columnWidths: undefined, rowLengths: undefined })); };
 const updateOpenJoint = (value: Partial<OpenSeamJoint>) => { setOpenJoint(j => ({ ...j, ...value })); if (value.floorDepth !== undefined) setSettings(s => ({ ...s, columnWidths: undefined, rowLengths: undefined })); };
 const updateRod = (value: Partial<RodConfig>) => setRodConfig(r => ({ ...r, ...value }));

 const anyManualOpen = openSeams.length > 0 || upperLevels.some(u => u.openSeams.length > 0);
 // The active layer's own footprint and columns/rows.
 const { frame, rz } = useMemo(() => layerGrid({ settings, connection, printer, openJoint, openSeams, upperLevels }, activeLevel), [settings, connection, printer, openJoint, openSeams, upperLevels, activeLevel]);
 const baseSplit = useMemo(() => activeLevel === 0 ? rz.hasAutoSplit : layerGrid({ settings, connection, printer, openJoint, openSeams, upperLevels }, 0).rz.hasAutoSplit, [settings, connection, printer, openJoint, openSeams, upperLevels, activeLevel, rz]);
 const anyOpenSeams = anyManualOpen || tiles.some(t => t.autoOpenEdges);
 const grid = moduleGrid(settings, connection, printer, anyOpenSeams ? openJoint.floorDepth : 0);
 const baseTiles = levelTiles[0] || [];
 const colsCount = rz.widths.length || grid.columns;
 const rowsCount = rz.lengths.length || grid.rows;
 // A part picked directly on another layer switches layers with it; anything left over from the previous layer goes.
 useEffect(() => { setSelectedElement(el => el && el.level !== activeLevel ? null : el); }, [activeLevel]);
 const liveSelectedElement = useMemo<ElementSelection | null>(() => {
  if (!selectedElement || selectedElement.level !== activeLevel) return null;
  if (selectedElement.kind === 'divider') {
   const t = activeTiles.find(x => x.id === selectedElement.tileId);
   if (!t) return null;
   const count = (selectedElement.axis === 'x' ? t.layout.columns : t.layout.rows) - 1;
   return selectedElement.index >= 0 && selectedElement.index < count ? selectedElement : null;
  }
  if (selectedElement.kind === 'space-divider') {
   const sp = activeSpaces.find(s => s.id === selectedElement.spaceId);
   if (!sp) return null;
   const count = spaceDividerCount(sp, selectedElement.axis);
   return selectedElement.index >= 0 && selectedElement.index < count ? selectedElement : null;
  }
  const t = activeTiles.find(x => x.id === selectedElement.tileId);
  if (!t) return null;
  if (selectedElement.kind === 'seam-wall') {
   return t.edges?.[selectedElement.side] && !t.openEdges?.[selectedElement.side] ? selectedElement : null;
  }
  if (selectedElement.kind === 'outer-wall') {
   return !t.edges?.[selectedElement.side] && !t.layout.openWalls?.includes(selectedElement.side) ? selectedElement : null;
  }
  if (selectedElement.kind === 'floor') {
   return !tileSettings(t, activeSettings).bottomless ? selectedElement : null;
  }
  return null;
 }, [selectedElement, activeLevel, activeTiles, activeSpaces, activeSettings]);
 // Partition the selection into merged wall-bounded cells and standalone tiles.
 const selectedGroups = useMemo(() => {
  const spaceList: MergedSpace[] = [], seenSpace = new Set<string>(), standalone: Tile[] = [];
  for (const t of selectedTiles) {
   const sp = activeSpaces.find(s => s.tileIds.includes(t.id));
   if (sp) { if (!seenSpace.has(sp.id)) { seenSpace.add(sp.id); spaceList.push(sp); } }
   else standalone.push(t);
  }
  return { spaces: spaceList, standalone };
 }, [activeSpaces, selectedTiles]);
 const selectedUnitCount = selectedGroups.spaces.length + selectedGroups.standalone.length;
 const multiSelect = selectedUnitCount > 1;
 const totalUnitCount = activeSpaces.length + activeTiles.filter(t => !activeSpaces.some(sp => sp.tileIds.includes(t.id))).length;
 const activeSpace = selectedGroups.spaces.length === 1 && selectedGroups.standalone.length === 0 ? selectedGroups.spaces[0] : undefined;
 const currentSpace = activeSpace || (current ? activeSpaces.find(sp => sp.tileIds.includes(current.id)) : undefined);
 const editCtx = useMemo(() => ({
  settings: activeSettings, layouts: activeLv?.layouts || layouts, connection, printer, openJoint, openSeams, upperLevels, rodConfig, excluded,
  level: activeLevel, base: { settings, layouts },
 }), [activeSettings, activeLv, activeLevel, settings, layouts, connection, printer, openJoint, openSeams, upperLevels, rodConfig, excluded]);
 const sideLabel = (side: Side) => side === 'front' ? 'Front' : side === 'back' ? 'Back' : side === 'left' ? 'Left' : 'Right';
 const deleteElement = (el: ElementSelection) => {
  if (el.kind === 'divider') {
   const t = activeTiles.find(x => x.id === el.tileId);
   if (!t) return;
   setLevelLayout(activeLevel, t.id, withoutDivider(t.layout, el.axis, el.index));
   setSelectedElement(null);
   notify('Divider deleted.');
   return;
  }
  if (el.kind === 'space-divider') {
   const sp = activeSpaces.find(s => s.id === el.spaceId);
   if (!sp) return;
   const remaining = spaceDividerCoords(sp, el.axis).filter((_, i) => i !== el.index);
   const res = placeSpaceDividers(sp, el.axis, remaining, activeSettings, openJoint, activeLv?.layouts, printer, connection);
   if (res) {
    setLevelLayoutsAll(activeLevel, { ...(activeLv?.layouts || {}), ...res.layouts });
    setSelectedElement(null);
    notify('Divider deleted.');
   }
   return;
  }
  if (el.kind === 'seam-wall') {
   toggleSeam(el.seam);
   setSelectedElement(null);
   notify('Shared wall deleted (cells merged).');
   return;
  }
  if (el.kind === 'outer-wall') {
   const t = activeTiles.find(x => x.id === el.tileId);
   if (!t) return;
   const nextWalls = [...new Set([...(t.layout.openWalls || []), el.side])].sort() as Side[];
   const nextLayout: Layout = { ...t.layout, openWalls: nextWalls };
   if (!tileHasSolid({ ...t, layout: nextLayout }, activeSettings)) {
    notify('Cannot remove the last remaining part of this tray.', 'error');
    return;
   }
   if ((settings.flare ?? 0) > 0) setSettings(s => ({ ...s, flare: 0 }));
   setLevelLayout(activeLevel, t.id, nextLayout);
   setSelectedElement(null);
   notify(`${sideLabel(el.side)} wall deleted.`);
   return;
  }
  if (el.kind === 'floor') {
   const t = activeTiles.find(x => x.id === el.tileId);
   if (!t) return;
   const sp = activeSpaces.find(s => s.tileIds.includes(t.id));
   const targets = sp ? sp.tiles : [t];
   const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
   for (const mt of targets) {
    const nl: Layout = { ...mt.layout, bottomless: true };
    if (!tileHasSolid({ ...mt, layout: nl }, activeSettings)) {
     notify('Cannot remove the floor when no walls remain.', 'error');
     return;
    }
    nextMap[mt.id] = nl;
   }
   if (sp) setLevelLayoutsAll(activeLevel, nextMap);
   else setLevelLayout(activeLevel, t.id, nextMap[t.id]);
   setSelectedElement(null);
   notify(sp ? 'Merged cell floor deleted.' : 'Cell floor deleted.');
  }
 };
 const restoreCellElements = (kind: 'walls' | 'floor') => {
  if (!current) return;
  const targets = activeSpace ? activeSpace.tiles : [current];
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
  for (const t of targets) {
   const nl: Layout = { ...t.layout };
   if (kind === 'walls') delete nl.openWalls;
   else {
    if (activeLevel === 0 && settings.bottomless) nl.bottomless = false;
    else delete nl.bottomless;
   }
   nextMap[t.id] = nl;
  }
  if (activeSpace) setLevelLayoutsAll(activeLevel, nextMap);
  else setLevelLayout(activeLevel, current.id, nextMap[current.id]);
  notify(kind === 'walls' ? 'Outer walls restored.' : 'Floor restored.');
 };
 /** Keyboard actions on the selection (set below, once everything they need exists). */
 const selectionKeys = useRef<{ remove: () => void; up: () => boolean; group: () => void; ungroup: () => void }>({ remove: () => {}, up: () => false, group: () => {}, ungroup: () => {} });
 useEffect(() => {
  if (!active || saveOpen || exportOpen || helpOpen || jointTestOpen) return;
  const onKey = (e: KeyboardEvent) => {
   const el = e.target as HTMLElement | null;
   if (el?.closest?.('input:not([type="range"]):not([type="checkbox"]), textarea, select, [contenteditable="true"]') || e.altKey) return;
   if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'g') { e.preventDefault(); if (e.shiftKey) selectionKeys.current.ungroup(); else selectionKeys.current.group(); return; }
   if (e.metaKey || e.ctrlKey) return;
   if (e.key === 'Escape') { if (selectionKeys.current.up()) e.preventDefault(); return; }
   if (e.key !== 'Delete' && e.key !== 'Backspace') return;
   e.preventDefault();
   selectionKeys.current.remove();
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
 }, [active, saveOpen, exportOpen, helpOpen, jointTestOpen]);
 const setLayout = (next: Layout) => {
  if (!current) return;
  if (!activeSpace) { setLevelLayout(activeLevel, current.id, next); return; }
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}), [current.id]: next };
  const xChanged = JSON.stringify(next.xs) !== JSON.stringify(current.layout.xs);
  const yChanged = JSON.stringify(next.ys) !== JSON.stringify(current.layout.ys);
  for (const other of activeSpace.tiles) {
   if (other.id === current.id) continue;
   if (yChanged && Math.abs(other.y - current.y) < 1e-4 && Math.abs(other.length - current.length) < 1e-4 && other.layout.rows === next.rows && next.ys) {
    nextMap[other.id] = { ...other.layout, ys: [...next.ys] };
   }
   if (xChanged && Math.abs(other.x - current.x) < 1e-4 && Math.abs(other.width - current.width) < 1e-4 && other.layout.columns === next.columns && next.xs) {
    nextMap[other.id] = { ...other.layout, xs: [...next.xs] };
   }
  }
  setLevelLayoutsAll(activeLevel, nextMap);
 };
 const applyToAllCells = () => {
  const nx = activeSpace ? spaceDividerCount(activeSpace, 'x') : current ? current.layout.columns - 1 : 0;
  const ny = activeSpace ? spaceDividerCount(activeSpace, 'y') : current ? current.layout.rows - 1 : 0;
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
  const mergedIds = new Set<string>();
  for (const sp of activeSpaces) {
   for (const tid of sp.tileIds) mergedIds.add(tid);
   const p1 = divideMergedSpace(sp, 'x', nx, activeSettings, openJoint, nextMap, printer, connection);
   const p2 = p1 && divideMergedSpace(sp, 'y', ny, activeSettings, openJoint, p1, printer, connection);
   if (p2) Object.assign(nextMap, p2);
  }
  for (const t of activeTiles) {
   if (mergedIds.has(t.id)) continue;
   const next = withDivisions(withDivisions(t.layout, 'x', nx + 1), 'y', ny + 1);
   if (layoutFits({ ...t, layout: next }, activeSettings)) nextMap[t.id] = next;
  }
  setLevelLayoutsAll(activeLevel, nextMap);
  notify(`Applied to all cells on L${activeLevel + 1}.`);
 };
 const applyDividersToSelection = (axis: 'x' | 'y', count: number) => {
  if (!selectedTiles.length) return;
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
  let applied = 0;
  for (const sp of selectedGroups.spaces) {
   const patch = divideMergedSpace(sp, axis, count, activeSettings, openJoint, nextMap, printer);
   if (patch) { Object.assign(nextMap, patch); applied++; }
  }
  for (const t of selectedGroups.standalone) {
   const next = withDivisions(t.layout, axis, count + 1);
   if (layoutFits({ ...t, layout: next }, activeSettings)) { nextMap[t.id] = next; applied++; }
  }
  if (applied) setLevelLayoutsAll(activeLevel, nextMap);
 };
 const applyPresetToSelection = (columns: number, rows: number, split: number) => {
  if (!selectedTiles.length) return;
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
  let applied = 0;
  for (const sp of selectedGroups.spaces) {
   const p1 = divideMergedSpace(sp, 'x', columns - 1, activeSettings, openJoint, nextMap, printer);
   const p2 = p1 && divideMergedSpace(sp, 'y', rows - 1, activeSettings, openJoint, p1, printer);
   if (p2) { Object.assign(nextMap, p2); applied++; }
  }
  for (const t of selectedGroups.standalone) {
   const next: Layout = { columns, rows, split, ...(t.layout.bottomless !== undefined ? { bottomless: t.layout.bottomless } : {}), ...(t.layout.openWalls?.length ? { openWalls: t.layout.openWalls } : {}) };
   if (layoutFits({ ...t, layout: next }, activeSettings)) { nextMap[t.id] = next; applied++; }
  }
  if (applied) setLevelLayoutsAll(activeLevel, nextMap);
 };
 const spaceHasOffCenterJoint = (space: MergedSpace) => {
  const cols = [...new Set(space.tiles.map(t => t.zoneCol ?? t.column))];
  const rows = [...new Set(space.tiles.map(t => t.zoneRow ?? t.row))];
  if (rz.jointSeams.some(js => js.custom && (js.axis === 'x' ? cols.includes(js.zoneIndex) : rows.includes(js.zoneIndex)))) return true;
  if (cols.length > 1) {
   const avg = cols.reduce((n, i) => n + (rz.zonesX[i] ?? 0), 0) / cols.length;
   if (cols.some(i => Math.abs((rz.zonesX[i] ?? 0) - avg) > 0.05)) return true;
  }
  if (rows.length > 1) {
   const avg = rows.reduce((n, i) => n + (rz.zonesY[i] ?? 0), 0) / rows.length;
   if (rows.some(i => Math.abs((rz.zonesY[i] ?? 0) - avg) > 0.05)) return true;
  }
  return false;
 };
 /** The active layer's space sizes with the given columns (rows) set to their average; undefined when already equal. */
 const averaged = (zones: number[], picked: number[]) => {
  if (picked.length < 2) return undefined;
  const avg = picked.reduce((n, i) => n + (zones[i] ?? 0), 0) / picked.length;
  return picked.some(i => Math.abs((zones[i] ?? 0) - avg) > 0.05) ? zones.map((v, i) => picked.includes(i) ? avg : v) : undefined;
 };
 const centerSpaceJoint = (space: MergedSpace) => {
  const cols = [...new Set(space.tiles.map(t => t.zoneCol ?? t.column))];
  const rows = [...new Set(space.tiles.map(t => t.zoneRow ?? t.row))];
  const splits = { ...(frame.settings.jointSplits || {}) };
  for (const c of cols) delete splits[`x:${c}`];
  for (const r of rows) delete splits[`y:${r}`];
  const nextX = averaged(rz.zonesX, cols), nextY = averaged(rz.zonesY, rows);
  editLayerGrid(activeLevel, { jointSplits: Object.keys(splits).length ? splits : undefined, ...(nextX ? { zoneWidths: nextX } : {}), ...(nextY ? { zoneLengths: nextY } : {}) });
  notify('Joint seam centered.');
 };
 const evenlyDivideSelection = () => {
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
  let applied = 0;
  for (const sp of selectedGroups.spaces) {
   const nx = spaceDividerCount(sp, 'x'), ny = spaceDividerCount(sp, 'y');
   const p1 = divideMergedSpace(sp, 'x', nx, activeSettings, openJoint, nextMap, printer);
   const p2 = p1 && divideMergedSpace(sp, 'y', ny, activeSettings, openJoint, p1, printer);
   if (p2) { Object.assign(nextMap, p2); applied++; }
  }
  for (const t of selectedGroups.standalone) {
   const next = withDivisions(withDivisions(t.layout, 'x', t.layout.columns), 'y', t.layout.rows);
   if (layoutFits({ ...t, layout: next }, activeSettings)) { nextMap[t.id] = next; applied++; }
  }
  if (applied) setLevelLayoutsAll(activeLevel, nextMap);
  // If multiple selected tiles span uneven columns/rows outside a single merged space, also equalize those selected zones
  if (multiSelect && !activeSpace) {
   const nextX = averaged(rz.zonesX, [...new Set(selectedTiles.map(t => t.zoneCol ?? t.column))]), nextY = averaged(rz.zonesY, [...new Set(selectedTiles.map(t => t.zoneRow ?? t.row))]);
   if (nextX || nextY) editLayerGrid(activeLevel, { ...(nextX ? { zoneWidths: nextX } : {}), ...(nextY ? { zoneLengths: nextY } : {}) });
  }
  notify(activeSpace ? 'Dividers evenly spaced across merged cell.' : multiSelect ? `Evenly divided ${selectedUnitCount} cells.` : 'Dividers evenly spaced.');
 };
 const resetEvenGrid = () => {
  evenLayerGrid(activeLevel);
  notify('Grid and joint seams evenly spaced.');
 };
 const selectionInternalSeams = useMemo(() => {
  if (!multiSelect) return { closed: [] as string[], open: [] as string[] };
  const closed: string[] = [], open: string[] = [];
  for (const t of selectedTiles) {
   if (t.edges?.right && selectedSet.has(`${t.row}-${t.column + 1}`) && !t.autoOpenEdges?.right) {
    const k = seamKey('x', t.row, t.column);
    if (t.openEdges?.right) open.push(k); else closed.push(k);
   }
   if (t.edges?.back && selectedSet.has(`${t.row + 1}-${t.column}`) && !t.autoOpenEdges?.back) {
    const k = seamKey('y', t.row, t.column);
    if (t.openEdges?.back) open.push(k); else closed.push(k);
   }
  }
  return { closed, open };
 }, [multiSelect, selectedTiles, selectedSet]);
 const setSelectionSeams = (keys: string[], openState: boolean) => {
  if (!keys.length) return;
  if (openState && (settings.flare ?? 0) > 0) {
   setSettings(s => ({ ...s, flare: 0 }));
  }
  const updateList = (list: string[]) => {
   const set = new Set(list);
   for (const k of keys) if (openState) set.add(k); else set.delete(k);
   return [...set].sort();
  };
  if (activeLevel === 0) setOpenSeams(updateList);
  else updateUpperLevel(activeLevel, { openSeams: updateList(activeLv?.openSeams || []) });
 };

 const toggleSeam = (seam: string) => {
  const opening = !activeLv?.openSeams.includes(seam);
  if (opening && (settings.flare ?? 0) > 0) {
   setSettings(s => ({ ...s, flare: 0 }));
   notify('Wall flare turned off for merged seam.');
  }
  toggleLevelSeam(activeLevel, seam);
 };

 const divisionOptions = (key: 'columns' | 'rows') => {
  const axis = key === 'columns' ? 'x' : 'y';
  if (!selectedTiles.length) return [1];
  const dims = [
   ...selectedGroups.spaces.map(sp => axis === 'x' ? sp.width : sp.length),
   ...selectedGroups.standalone.map(t => axis === 'x' ? t.width : t.length),
  ];
  const curVals = [
   ...selectedGroups.spaces.map(sp => spaceDividerCount(sp, axis)),
   ...selectedGroups.standalone.map(t => t.layout[key] - 1),
  ];
  const maxDiv = Math.min(12, Math.max(...curVals, Math.floor(Math.max(...dims) / (2 * settings.wall + 2))));
  const opts: number[] = [];
  const activeCur = activeSpace ? spaceDividerCount(activeSpace, axis) : (current?.layout[key] ?? 1) - 1;
  for (let d = 0; d <= maxDiv; d++) {
   const fits = d === activeCur
    || selectedGroups.spaces.some(sp => !!divideMergedSpace(sp, axis, d, activeSettings, openJoint, activeLv?.layouts, printer, connection))
    || selectedGroups.standalone.some(t => layoutFits({ ...t, layout: withDivisions(t.layout, axis, d + 1) }, activeSettings));
   if (fits) opts.push(d + 1);
  }
  return opts.length ? opts : [1];
 };
 const isCustomLayout = (t: Tile) => t.layout.xs !== undefined || t.layout.ys !== undefined || t.layout.split !== undefined && t.layout.split !== 50 && t.layout.columns === 2;
 const isSpaceCustom = (sp: MergedSpace) => {
  const nx = spaceDividerCount(sp, 'x'), ny = spaceDividerCount(sp, 'y');
  if (!nx && !ny) return false;
  const p1 = divideMergedSpace(sp, 'x', nx, activeSettings, openJoint, activeLv?.layouts, printer);
  const exp = p1 && divideMergedSpace(sp, 'y', ny, activeSettings, openJoint, p1, printer);
  if (!exp) return true;
  return sp.tiles.some(t => {
   const target = exp[t.id];
   if (!target) return false;
   const eTile: Tile = { ...t, layout: target };
   for (const axis of ['x', 'y'] as const) {
    const a = dividerPositions(t, axis), b = dividerPositions(eTile, axis);
    if (a.length !== b.length || a.some((v, i) => Math.abs(v - b[i]) > 0.15)) return true;
   }
   return false;
  });
 };
 const customDividers = useMemo(
  () => selectedGroups.spaces.some(isSpaceCustom) || selectedGroups.standalone.some(isCustomLayout),
  [selectedGroups, activeSettings, openJoint, activeLv, printer],
 );
 const hasUnevenGrid = isUneven(rz);
 const hasSelectionDividers = activeSpace
  ? spaceDividerCount(activeSpace, 'x') > 0 || spaceDividerCount(activeSpace, 'y') > 0
  : selectedTiles.some(t => t.layout.columns > 1 || t.layout.rows > 1);
 const activeSpaceJoints = useMemo(() => {
  if (!activeSpace) return [];
  const cols = new Set(activeSpace.tiles.map(t => t.zoneCol ?? t.column));
  const rows = new Set(activeSpace.tiles.map(t => t.zoneRow ?? t.row));
  return rz.jointSeams.filter(js => js.axis === 'x' ? cols.has(js.zoneIndex) : rows.has(js.zoneIndex));
 }, [activeSpace, rz.jointSeams]);
 const flare = settings.flare ?? 0;

 const countOptions = useMemo(() => {
  if (connection.type === 'none' || !tiles.length) return [connection.count];
  const ok: number[] = [];
  for (let n = 1; n <= 200 && !connectionErrors(settings, { ...connection, count: n }, baseTiles, printer).length; n++) ok.push(n);
  return ok.includes(connection.count) ? ok : [...ok, connection.count].sort((a, b) => a - b);
 }, [settings, connection, tiles, baseTiles, printer]);

 const resizeModule = (axis: 'width' | 'length', value: number) => {
  if (!current) return;
  const zones = axis === 'width' ? rz.zonesX : rz.zonesY;
  const idx = axis === 'width' ? (current.zoneCol ?? current.column) : (current.zoneRow ?? current.row);
  if (zones.length < 2) return;
  const total = zones.reduce((n, v) => n + v, 0);
  const sizes = zones.map((_, i) => i === idx ? value : (total - value) / (zones.length - 1));
  if (sizes.some(n => !Number.isFinite(n) || n < 20 - 0.001)) return;
  editLayerGrid(activeLevel, { [axis === 'width' ? 'zoneWidths' : 'zoneLengths']: sizes });
 };
 const sizeRange = (axis: 'width' | 'length') => {
  const zones = axis === 'width' ? rz.zonesX : rz.zonesY;
  const idx = axis === 'width' ? (current?.zoneCol ?? 0) : (current?.zoneRow ?? 0);
  const total = zones.reduce((n, v) => n + v, 0), count = zones.length;
  const curVal = zones[idx] ?? (current?.[axis] ?? 20);
  const pieces = (axis === 'width' ? rz.piecesX[idx] : rz.piecesY[idx]) ?? 1;
  return { min: 20, max: Math.max(20, Math.floor((total - (count - 1) * 20) * 10) / 10), count, value: curVal, pieces };
 };

 const saveProject = () => { download(JSON.stringify(project, null, 2), fileName(projectName), 'application/json'); notify('Project saved.'); };
 const importProject = async (file: File) => { try { loadProject(parseProject(JSON.parse(await file.text())), { drawerId: newDrawerId(), name: file.name.replace(/(\.slotly)?\.json$/i, '').slice(0, 40) || 'Untitled' }); setSelectedIds(['0-0']); setSelectedElement(null); setSaveOpen(false); notify('Project opened.'); } catch { notify('Could not open this file. Choose a valid Slotly project.', 'error'); } };
 const startFresh = () => {
  setDrawerId(newDrawerId()); setRevisionId(undefined); setProjectName(PUBLIC ? designs.nextName() : 'Untitled');
  setSettings(printerErrors(printer).length ? defaults : { ...defaults, maxTile: tileLimit });
  setLayouts({}); setConnection(defaultConnection);
  setOpenSeams([]); setExcluded([]); setGroups([]); setOpenJoint(defaultOpenJoint);
  setUpperLevels([]); setRodConfig(defaultRodConfig);
  setActiveLevel(0); setSelectedIds(['0-0']); setSelectedElement(null);
  notify(PUBLIC && designs.has(drawerId) ? `New design. “${projectName}” is in My designs.` : 'Reset to defaults.');
 };
 const exportFiles = () => {
  if (allErrors.length || !current) return;
  const lvTag = levels.length > 1 ? `L${activeLevel + 1}-` : '';
  const name = (t: Tile) => `${lvTag}module-${pad(t.index + 1)}_${mm(t.width)}x${mm(t.length)}x${t.height ?? settings.height}mm.stl`;
  if (exportScope === 'selected') download(binarySTL(current, settings, connection, openJoint), name(current), 'model/stl');
  else download(printPack(plates, tiles, settings, connection, project, printer, openJoint, rods, rodConfig), printPackName(printer), 'application/zip');
  setExportOpen(false); notify(exportScope === 'all' ? `${plates.length} print ${plates.length === 1 ? 'plate' : 'plates'} downloaded.` : 'Module STL downloaded.');
 };

 const joints = jointCount(tiles, connection), totalOpenSeams = openSeamCount(tiles);
 const stackH = totalStackHeight(levels);
 const round1 = (n: number) => Math.round(n * 10) / 10, fullWidth = settings.width - 2 * settings.clearance, fullLength = settings.length - 2 * settings.clearance;
 /** Same number of columns and rows as Layer 1, so cell ids mean the same cells. */
 const sameGrid = useMemo(() => { const b = layerGrid({ settings, connection, printer, openJoint, openSeams, upperLevels }, 0).rz; return b.widths.length === rz.widths.length && b.lengths.length === rz.lengths.length; }, [settings, connection, printer, openJoint, openSeams, upperLevels, rz]);
 const heightMax = Number.isFinite(settings.drawerHeight) ? Math.min(settings.drawerHeight - 1, printer.height) : printer.height;
 const corner = resolveFinish(settings).corner, iconRadius = (w: number, l: number) => corner > 0 ? Math.min(7, Math.max(1.5, corner / Math.min(w, l) * 20)) : 0;
 const activeFinish = finishName(settings, previewState.current.tiles, connection);
 const roundedOn = activeFinish !== 'sharp';
 const jointsOn = connection.type !== 'none';
 const flareOn = flare > 0;
 const canFlare = levels.length === 1 && !anyOpenSeams;
 const bottomlessOn = !!settings.bottomless;
 const baseHasOpenSeams = openSeams.length > 0 || baseSplit;
 const toggleBottomless = (on: boolean) => {
  setSettings(s => {
   const next: Settings = { ...s, bottomless: on || undefined };
   const prev = finishable(s) ? s : { ...finishRef.current, finish: s.finish };
   const followed = followFinish(prev, next, previewState.current.tiles, connection);
   return { ...next, finish: followed ? clampFinish(followed, next) : followed };
  });
 };

 const rodSummaryLine = useMemo(() => {
  if (!rods.length) return '';
  return [...new Set(rods.map(r => r.levelBelow))].map(lv => {
   const rs = rods.filter(x => x.levelBelow === lv);
   return `${rs.length} × Ø${fmt(rs[0].diameter)} × ${fmt(rs[0].length)} mm`;
  }).join(' · ');
 }, [rods]);

 // ── Selection: group → module → part ──
 const applyPick = (level: number, next: Pick3D<ElementSelection>) => { setSelectedIds(next.ids); setSelectedElement(next.part); setPicked(level); };
 const pickOn = (level: number, click: Click<ElementSelection>) => {
  const cur = level === activeLevel ? { ids: isPicked ? selectedTiles.map(t => t.id) : [], part: liveSelectedElement } : { ids: [], part: null };
  if (level !== activeLevel) setActiveLevel(level);
  applyPick(level, clickSelection(cur, click, spaces[level] || [], levels[level]?.groups));
 };
 const handlePick3D = (click: PickClick | null) => { if (click) pickOn(click.level, click); else { setSelectedElement(null); setPicked(null); } };
 /** A drag started on this module. */
 const handleSelect3D = (id: string, level = activeLevel) => { if (level !== activeLevel) setActiveLevel(level); setSelectedIds(moduleIds(id, spaces[level] || [])); setSelectedElement(null); };
 const activeGroups = activeLv?.groups || [], selectedList = selectedTiles.map(t => t.id);
 const wholeGroup = selectedList.length > 1 && sameSet(groupIds(selectedList[0], activeSpaces, activeGroups), selectedList) && activeGroups.some(g => selectedSet.has(g[0]));
 const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
 const groupSelection = () => {
  if (selectedUnitCount < 2) { notify('Select two or more modules to group them (Shift-click adds one).'); return; }
  if (wholeGroup) { notify('These modules are already one group.'); return; }
  setLevelGroups(activeLevel, g => withGroup(g, selectedList)); setSelectedElement(null); setPicked(activeLevel);
  notify(`${plural(selectedUnitCount, 'module')} grouped.`);
 };
 const ungroupSelection = () => {
  if (!activeGroups.some(g => g.some(id => selectedSet.has(id)))) { notify('The selection is not in a group.'); return; }
  setLevelGroups(activeLevel, g => withoutGroups(g, selectedList)); notify('Ungrouped.');
 };
 const deleteSelection = () => {
  const count = selectedUnitCount, res = deleteModules(activeLevel, selectedList);
  if (res.error) { notify(res.error, 'error'); return; }
  setSelectedElement(null); setPicked(null);
  const whole = selectedList.length === activeTiles.length && activeLevel > 0, others = res.layers - (whole ? 1 : 0);
  const lost = others > 0 ? plural(others, 'layer') : res.modules ? plural(res.modules, 'module') : '';
  notify(`${whole ? `Layer ${activeLevel + 1}` : plural(count, 'module')} deleted${lost ? `, plus ${lost} above with nothing left to stand on` : ''}.`);
 };
 selectionKeys.current = {
  remove: () => { if (liveSelectedElement) deleteElement(liveSelectedElement); else if (isPicked) deleteSelection(); else notify('Click a module first, or double-click for one wall, divider or floor.'); },
  up: () => { const next = isPicked ? selectionUp({ ids: selectedList, part: liveSelectedElement }, activeSpaces, activeGroups) : undefined; if (next) applyPick(activeLevel, next); else setPicked(null); return !!next; },
  group: groupSelection, ungroup: ungroupSelection,
 };

 const setUpperCoverage = (mode: 'full' | 'back' | 'left') => {
  if (activeLevel <= 0) return;
  const excl: string[] = [];
  for (let r = 0; r < rowsCount; r++) for (let c = 0; c < colsCount; c++) {
   const id = `${r}-${c}`;
   if (!supported.has(id)) { excl.push(id); continue; }
   if (mode === 'back' && r < Math.floor(rowsCount / 2)) excl.push(id);
   if (mode === 'left' && c >= Math.ceil(colsCount / 2)) excl.push(id);
  }
  updateUpperLevel(activeLevel, { excluded: excl.length ? excl : undefined });
 };

 const activeTileByRC = useMemo(() => new Map(activeTiles.map(t => [`${t.row}-${t.column}`, t])), [activeTiles]);
 const supported = useMemo(() => supportedCells(frame, rz, activeLevel > 0 ? levelTiles[activeLevel - 1] || [] : undefined), [frame, rz, activeLevel, levelTiles]);
 // The grid is a plan of the layer to scale, unless that would make a tray too small to click.
 const plan = useMemo(() => {
  const size = (n: number, axis: 'column' | 'row', side: 'width' | 'length') => Array.from({ length: n }, (_, i) => activeTiles.find(t => t[axis] === i)?.[side] ?? frame[side] / n);
  const columns = size(colsCount, 'column', 'width'), rows = size(rowsCount, 'row', 'length'), scale = Math.min(270 / frame.width, 300 / frame.length) || 1;
  const width = Math.min(270, Math.max(frame.width * scale, colsCount * 52)), height = Math.max(frame.length * scale, rowsCount * 38), sum = (a: number[]) => a.reduce((x, y) => x + y, 0) || 1;
  const w = (width - PLAN_GAP * (colsCount - 1)) / sum(columns), h = (height - PLAN_GAP * (rowsCount - 1)) / sum(rows);
  return { columns, rows, width, height, w: (c: number) => columns[c] * w, h: (r: number) => rows[r] * h };
 }, [activeTiles, frame, colsCount, rowsCount]);
 const avgFill = plateFill.length ? Math.round((plateFill.reduce((a, b) => a + b, 0) / plateFill.length) * 100) : 0;

 return <>
  <TopbarSlot>
   <nav className="topbar-actions" aria-label="Design actions">
    <button className="btn ghost" title="Quick guide" onClick={() => setHelpOpen(true)}>Guide</button>
    {PUBLIC ? <button className="btn secondary" title="Your saved designs" onClick={() => setSaveOpen(true)}>My designs</button> : <button className="btn ghost" title="Open project" onClick={() => input.current?.click()}>Open</button>}
    <input type="file" ref={input} hidden accept=".json" onChange={e => { const f = e.target.files?.[0]; if (f) void importProject(f); e.target.value = ''; }} />
    {!PUBLIC && <button className="btn secondary" title="Save project" onClick={() => setSaveOpen(true)} disabled={invalid}>Save</button>}
    <button className="btn secondary" title="Print compact tolerance test coupons for your joints" onClick={() => setJointTestOpen(true)}>Test joints</button>
    <button className="btn primary" onClick={() => setExportOpen(true)} disabled={invalid}>Export</button>
   </nav>
  </TopbarSlot>

  {/* ── Left panel: Essential dimensions + toggle-driven options (collapsed by default) ── */}
  <aside className="inspector" aria-label="Design settings">
   <div className="panel-scroll">
    <Group title="Drawer">
     <DimField label="Width" value={settings.width} min={20} max={2000} grow onChange={n => update('width', n)} />
     <DimField label="Length" value={settings.length} min={20} max={2000} grow onChange={n => update('length', n)} />
     <DimField label="Depth" value={settings.drawerHeight} min={6} max={500} grow onChange={n => update('drawerHeight', n)} />
     {PUBLIC ? <PrinterRow hint /> : <div className="field">
      <label className="field-label static" htmlFor="printer-select">Printer</label>
      <select id="printer-select" className="select wide" value={printer.id} onChange={e => {
       const id = e.target.value;
       if (id === 'custom') choosePrinter(customPrinter(printer.width, printer.length, printer.height));
       else { const p = PRINTERS.find(x => x.id === id); if (p) choosePrinter(p); }
      }}>
       {PRINTERS.map(p => <option key={p.id} value={p.id}>{p.name} ({p.width}×{p.length})</option>)}
       <option value="custom">Custom…</option>
      </select>
     </div>}
     {printer.id === 'custom' && (!PUBLIC || !printer.model || isGeneric(printer.model)) && <div className="sub-box">
      {(['width', 'length', 'height'] as const).map(k => <NumField key={k} label={`Bed ${k}`} value={printer[k]} min={50} onChange={n => choosePrinter({ ...printer, [k]: n })} />)}
     </div>}
    </Group>

    <Group title={levels.length > 1 ? 'Layers' : 'Height'} aside={<span className="group-aside mono">{fmt(stackH)} / {fmt(settings.drawerHeight - 1)} mm</span>}>
     {levels.length === 1 ? (
      <DimField label="Tray height" value={settings.height} min={5} max={heightMax} step={1} onChange={n => update('height', n)} />
     ) : (
      <div className="level-stack-list">
       {levels.map((lv, i) => <div key={lv.id} className={`level-card${activeLevel === i ? ' active' : ''}`}>
        <div className="level-card-head">
         <button type="button" className="level-pick" onClick={() => setActiveLevel(i)}>
          <span className="mono level-badge">L{i + 1}</span>
          <span>{i === 0 ? 'Base' : `Layer ${i + 1}`}</span>
          <span className="mono dim">{lv.grid && (lv.grid.width !== undefined || lv.grid.length !== undefined) ? (f => `${fmt(f.width)}×${fmt(f.length)}×`)(levelFrame(settings, lv.grid)) : ''}{fmt(lv.height)} mm</span>
         </button>
         {i > 0 && <button type="button" className="icon-btn small" title={`Delete Layer ${i + 1}`} aria-label={`Delete Layer ${i + 1}`} onClick={() => { removeLevel(i); notify(`Layer ${i + 1} removed.`); }}>×</button>}
        </div>
        {activeLevel === i && <div className="level-card-body">
         {i === 0
          ? <DimField label="Tray height" value={settings.height} min={5} max={heightMax} step={1} onChange={n => update('height', n)} />
          : <>
           <DimField label="Tray height" value={lv.height} min={5} max={printer.height} step={1} onChange={n => updateUpperLevel(i, { height: n })} />
           <DimField label="Rod gap" value={lv.lift} min={0} max={Math.max(100, settings.drawerHeight)} step={1} onChange={n => updateUpperLevel(i, { lift: n })} />
           <DimField label="Width" value={round1(frame.width)} min={20} max={round1(fullWidth)} step={1} onChange={n => editLayerGrid(i, { width: n >= round1(fullWidth) ? undefined : n })} />
           <DimField label="Length" value={round1(frame.length)} min={20} max={round1(fullLength)} step={1} onChange={n => editLayerGrid(i, { length: n >= round1(fullLength) ? undefined : n })} />
           {frame.width < fullWidth - 0.05 && <DimField label="From left" value={round1(frame.dx)} min={0} max={round1(fullWidth - frame.width)} step={1} onChange={n => editLayerGrid(i, { x: n || undefined })} />}
           {frame.length < fullLength - 0.05 && <DimField label="From front" value={round1(frame.dy)} min={0} max={round1(fullLength - frame.length)} step={1} onChange={n => editLayerGrid(i, { y: n || undefined })} />}
           {lv.grid && <button type="button" className="btn secondary small" title="Use Layer 1's size, columns and rows" onClick={() => { updateUpperLevel(i, { grid: undefined, ...(sameGrid ? {} : { openSeams: [], excluded: undefined, groups: undefined }) }); notify(`Layer ${i + 1} matches Layer 1.`); }}>Match Layer 1</button>}
          </>}
        </div>}
       </div>)}
      </div>
     )}
     {levels.length > 1 && <Strength report={structure} rods={rods.length} fix={moreRods} onFix={() => { updateRod({ placement: moreRods!.placement }); notify(`Rods added: ${rods.length} → ${moreRods!.rods}.`); }} />}
     <button type="button" className="btn secondary block" onClick={addLevel}>+ Add stacked layer</button>

     {levels.length > 1 && <details className="mini-details">
      <summary><span>Support rods</span><span className="mono dim">{rodSummaryLine}</span></summary>
      <div className="mini-details-body">
       <div className="field">
        <span className="field-label static">Placement</span>
        <div className="seg-control" role="group" aria-label="Rod placement">
         {ROD_PLACEMENTS.map(p => <button key={p.id} type="button" aria-pressed={rodConfig.placement === p.id} onClick={() => updateRod({ placement: p.id })}>{p.label}</button>)}
        </div>
       </div>
       <NumField label="Diameter" value={rodConfig.diameter} min={ROD_LIMITS.diameter.min} step={0.5} onChange={n => updateRod({ diameter: n })} />
       <NumField label="Socket depth" value={rodConfig.socketDepth} min={ROD_LIMITS.socketDepth.min} step={1} onChange={n => updateRod({ socketDepth: n })} />
       <NumField label="Clearance" value={rodConfig.tolerance} min={ROD_LIMITS.tolerance.min} step={0.05} onChange={n => updateRod({ tolerance: n })} />
       <label className="check-row">
        <input type="checkbox" checked={rodConfig.printRods} onChange={e => updateRod({ printRods: e.target.checked })} />
        <span>Print rods on plates</span>
       </label>
       <button type="button" className="btn secondary small jt-inline-btn" onClick={() => setJointTestOpen(true)}>Test rod fit…</button>
      </div>
     </details>}
    </Group>

    <Group title="Options">
     <ToggleOption
      label="Connect trays"
      meta={jointsOn ? connection.type : undefined}
      checked={jointsOn}
      onChange={on => updateConnection({ ...defaultConnection, type: on ? 'dovetail' : 'none' })}
     >
      <div className="seg-control full" role="group" aria-label="Joint style">
       <button type="button" aria-pressed={connection.type === 'dovetail'} onClick={() => updateConnection({ type: 'dovetail' })}>Dovetail</button>
       <button type="button" aria-pressed={connection.type === 'tongue'} onClick={() => updateConnection({ type: 'tongue' })}>Tongue</button>
      </div>
      <details className="mini-details">
       <summary><span>Joint dimensions</span><span className="mono dim">{connection.width}×{connection.depth} mm</span></summary>
       <div className="mini-details-body">
        <NumField label="Width" value={connection.width} min={JOINT_LIMITS.width.min} step={0.5} onChange={n => updateConnection({ width: n })} />
        <NumField label="Depth" value={connection.depth} min={JOINT_LIMITS.depth.min} step={0.2} onChange={n => updateConnection({ depth: n })} />
        <div className="field"><label className="field-label static" htmlFor="joint-count">Per edge</label><select id="joint-count" className="select" value={connection.count} onChange={e => updateConnection({ count: +e.target.value })}>{countOptions.map(n => <option key={n} value={n}>{n}</option>)}</select></div>
        <NumField label="Clearance" value={connection.tolerance} min={JOINT_LIMITS.tolerance.min} step={0.05} onChange={n => updateConnection({ tolerance: n })} />
        <button type="button" className="btn secondary small jt-inline-btn" onClick={() => setJointTestOpen(true)}>Test joint fit…</button>
       </div>
      </details>
     </ToggleOption>

     <ToggleOption
      label="Rounded edges"
      meta={roundedOn ? activeFinish : undefined}
      checked={roundedOn}
      onChange={on => setSettings(s => ({ ...s, finish: fittedPreset(on ? 'standard' : 'sharp', s, previewState.current.tiles, connection) }))}
     >
      <div className="seg-control full" role="group" aria-label="Edge finish preset">
       {ROUNDED_PRESETS.map(f => <button key={f.id} type="button" aria-pressed={activeFinish === f.id} onClick={() => setSettings(s => ({ ...s, finish: fittedPreset(f.id, s, previewState.current.tiles, connection) }))}>{f.label}</button>)}
      </div>
      <details className="mini-details">
       <summary><span>Custom radii</span></summary>
       <div className="mini-details-body">
        <FinishPanel settings={settings} setSettings={setSettings} tiles={previewState.current.tiles} connection={connection} onLimit={setFlash} />
       </div>
      </details>
     </ToggleOption>

     <ToggleOption
      label="Bottomless"
      meta={bottomlessOn ? (levels.length > 1 ? 'L1 open' : 'no floor') : undefined}
      checked={bottomlessOn}
      onChange={toggleBottomless}
     >
      <p className="readout-note">{levels.length > 1
       ? 'Removes the floor on Layer 1 so it rests directly on the drawer bottom (upper stacked layers keep their floors).'
       : baseHasOpenSeams
        ? 'Prints open-bottom walls and dividers; merged seams join at the walls with full-height stepped half-lap locks.'
        : 'Prints only the walls, dividers, and joints with no floor — saves ~35–45% filament and print time.'}</p>
     </ToggleOption>

     <ToggleOption
      label="Wall flare"
      meta={flareOn ? `${fmt(flare)}°` : !canFlare ? '1 layer only' : undefined}
      checked={flareOn}
      disabled={!canFlare && !flareOn}
      onChange={on => update('flare', on ? 10 : 0)}
     >
      <DimField label="Angle" value={flare} min={0} max={MAX_FLARE} step={0.5} unit="°" onChange={n => update('flare', n)} />
     </ToggleOption>

     {anyOpenSeams && <details className="mini-details">
      <summary><span>Merged seam joints</span><span className="mono dim">{totalOpenSeams} open</span></summary>
      <div className="mini-details-body">
       <NumField label="Tooth width" value={openJoint.floorWidth} min={OPEN_JOINT_LIMITS.floorWidth.min} step={1} onChange={n => updateOpenJoint({ floorWidth: n })} />
       <NumField label="Tooth depth" value={openJoint.floorDepth} min={OPEN_JOINT_LIMITS.floorDepth.min} step={0.5} onChange={n => updateOpenJoint({ floorDepth: n })} />
       <div className="field"><label className="field-label static" htmlFor="open-joint-count">Teeth</label><select id="open-joint-count" className="select" value={openJoint.floorCount} onChange={e => updateOpenJoint({ floorCount: +e.target.value })}>{[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}</select></div>
       <NumField label="Clearance" value={openJoint.tolerance} min={OPEN_JOINT_LIMITS.tolerance.min} step={0.05} onChange={n => updateOpenJoint({ tolerance: n })} />
       <label className="check-row"><input type="checkbox" checked={openJoint.wallLock} onChange={e => updateOpenJoint({ wallLock: e.target.checked })} /><span>Wall lap joint</span></label>
       <button type="button" className="btn secondary small jt-inline-btn" onClick={() => setJointTestOpen(true)}>Test seam fit…</button>
      </div>
     </details>}
    </Group>

    <details className="adv-details">
     <summary><span>Advanced</span><span className="mono dim">walls · fit · color</span></summary>
     <div className="adv-body">
      <div className="adv-sub">
       <div className="field">
        <span className="field-label static">Preview</span>
        <div className="swatch-dots" role="group" aria-label="Preview color">
         {COLORS.map(c => <button key={c.hex} type="button" title={c.name} aria-label={c.name} aria-pressed={color === c.hex} style={{ '--swatch': c.hex } as React.CSSProperties} onClick={() => setColor(c.hex)} />)}
        </div>
       </div>
       <NumField label="Wall" value={settings.wall} min={0.8} step={0.2} onChange={n => update('wall', n)} />
       <NumField label={bottomlessOn && levels.length > 1 ? 'Upper base' : 'Base'} value={settings.base} min={0.6} step={0.2} hint={bottomlessOn && levels.length === 1 ? 'Off while bottomless' : undefined} onChange={n => update('base', n)} />
       <NumField label="Edge clearance" value={settings.clearance} min={0} step={0.2} onChange={n => update('clearance', n)} />
       <NumField label="Module gap" value={settings.gap} min={0} step={0.1} onChange={n => update('gap', n)} />
       <DimField label="Max tile" value={settings.maxTile} min={20} max={tileLimit} step={1} onChange={n => update('maxTile', n)} />
      </div>
     </div>
    </details>
   </div>
   <footer className="inspector-foot">
    <button className="btn ghost small" onClick={startFresh}>Reset</button>
    <span className="foot-sig">Mengxi He</span>
   </footer>
  </aside>

  {/* ── Center 3D Stage ── */}
  <main className="stage">
   <Viewport settings={previewState.current.settings} tiles={previewState.current.tiles} selected={current?.id || '0-0'} selectedIds={selectedTiles.map(t => t.id)} selectedElement={liveSelectedElement} onSelect={handleSelect3D} onPick={handlePick3D} color={color} connection={previewState.current.connection} openJoint={previewState.current.openJoint} rods={previewState.current.rods} levels={previewState.current.levels} activeLevel={activeLevel} weak={weakKeys} theme={theme} printer={printer} editable={!invalid} onLimit={setFlash} />
   {invalid && <div className="issue" role="alert"><span className="tag">Issue</span><div><strong>{allErrors[0]}</strong>{allErrors.length > 1 && <span className="mono"> +{allErrors.length - 1} more</span>}</div></div>}
  </main>

  {/* ── Right panel: Visual Space Grid (click seams to merge!) & Selected Tile(s) ── */}
  <aside className="modules" aria-label="Spaces and tiles">
   <div className="level-strip" role="group" aria-label="Levels">
    {levels.map((lv, i) => i === 0
     ? <button key={lv.id} type="button" className="level-pill mono" aria-pressed={activeLevel === 0} onClick={() => setActiveLevel(0)}>L1</button>
     : <span key={lv.id} className="level-pill-group" data-active={activeLevel === i || undefined}>
      <button type="button" className="level-pill mono" aria-pressed={activeLevel === i} onClick={() => setActiveLevel(i)}>L{i + 1}</button>
      <button type="button" className="level-del mono" title={`Delete Level ${i + 1}`} aria-label={`Delete Level ${i + 1}`} onClick={() => { removeLevel(i); notify(`Layer ${i + 1} removed.`); }}>×</button>
     </span>)}
    <button type="button" className="level-pill add mono" title="Add another stacked layer with rods" onClick={addLevel}>+ L{levels.length + 1}</button>
   </div>

   <div className="panel-scroll">
    <Group title="Grid" aside={<div className="cov-actions">
     {hasUnevenGrid && <button type="button" className="text-btn accent" title="Reset all columns and rows to equal widths" onClick={resetEvenGrid}>Equal grid</button>}
     {activeLevel === 0 && excluded.length > 0 && <button type="button" className="text-btn accent" title="Restore all deleted modules on Layer 1" onClick={() => { setExcluded([]); notify('All modules restored.'); }}>Restore all</button>}
     {totalUnitCount > 1 && (multiSelect
      ? <button type="button" className="text-btn" onClick={() => applyPick(activeLevel, { ids: current ? unitIdsFor(current.id) : ['0-0'], part: null })}>1 cell</button>
      : <button type="button" className="text-btn" title="Select all cells on this layer" onClick={() => applyPick(activeLevel, { ids: activeTiles.map(t => t.id), part: null })}>Select all</button>)}
     {activeLevel > 0 && <>
      <button type="button" className="text-btn" onClick={() => setUpperCoverage('full')}>Full</button>
      {rowsCount > 1 && <button type="button" className="text-btn" onClick={() => setUpperCoverage('back')}>Back</button>}
      {colsCount > 1 && <button type="button" className="text-btn" onClick={() => setUpperCoverage('left')}>Left</button>}
     </>}
    </div>}>
     <div className="divider-steppers">
      {(['x', 'y'] as const).map(axis => {
       const label = axis === 'x' ? 'Columns' : 'Rows', zones = axis === 'x' ? rz.zonesX : rz.zonesY;
       return <div className="field" key={axis}><span className="field-label static">{levels.length > 1 ? `L${activeLevel + 1} ${label.toLowerCase()}` : label}</span><Stepper label={label} value={zones.length} options={Array.from({ length: maxDivisions(frame, axis) }, (_, i) => i + 1)} onChange={n => { setLayerCount(activeLevel, axis, n); setSelectedElement(null); setPicked(null); }} /></div>;
      })}
     </div>
     {rowsCount > 0 && colsCount > 0 && <div className="space-grid" style={{ width: plan.width, height: plan.height, gridTemplateColumns: plan.columns.map(n => `minmax(0, ${n}fr)`).join(` ${PLAN_GAP}px `), gridTemplateRows: [...plan.rows].reverse().map(n => `minmax(0, ${n}fr)`).join(` ${PLAN_GAP}px `) }}>
      {Array.from({ length: rowsCount * 2 - 1 }, (_, gi) => {
       const isSeamRow = gi % 2 === 1;
       const r = rowsCount - 1 - Math.floor(gi / 2);
       // Gaps are keyed by screen position and cells by row-column id: the prefix keeps the two from ever matching.
       return Array.from({ length: colsCount * 2 - 1 }, (_, gj) => {
        const isSeamCol = gj % 2 === 1;
        const c = Math.floor(gj / 2);
        if (isSeamRow && isSeamCol) return <span key={`gap:${gi}:${gj}`} className="sg-corner" />;
        if (!isSeamRow && !isSeamCol) {
         const id = `${r}-${c}`, t = activeTileByRC.get(id);
         if (!t) {
          return <button key={id} type="button" className="sg-cell empty" disabled={!supported.has(id)} title={supported.has(id) ? 'Add this module back' : 'Nothing below to hold it up'} onClick={() => restoreModule(activeLevel, id)}>+</button>;
         }
         const isSel = selectedSet.has(t.id);
         const pIdx = tilePlateIndex[`${t.level ?? 0}:${t.id}`], gIdx = activeGroups.findIndex(g => g.includes(t.id));
         return <button key={id} type="button" className="sg-cell" aria-pressed={isSel} data-weak={weakKeys.includes(trayKey(t)) || undefined} data-open-r={t.openEdges?.right || undefined} data-open-l={t.openEdges?.left || undefined} data-open-t={t.openEdges?.back || undefined} data-open-b={t.openEdges?.front || undefined} title={`${fmt(t.width)} × ${fmt(t.length)} mm · ${pIdx !== undefined ? `Plate ${pad(pIdx + 1)} · ` : ''}${gIdx >= 0 ? `Group ${gIdx + 1} · double-click for this module only · ` : ''}Shift-click to select more`} onClick={e => pickOn(activeLevel, { id: t.id, part: null, additive: e.shiftKey || e.metaKey || e.ctrlKey, deeper: e.detail === 2 })}>
          {gIdx >= 0 && <span className="mono sg-group">G{gIdx + 1}</span>}
          {pIdx !== undefined && plan.w(c) >= 30 && plan.h(r) >= 24 && <span className="mono sg-plate">P{pad(pIdx + 1)}</span>}
          <MiniTile layout={t.layout} selected={isSel} radius={iconRadius(t.width, t.length)} />
          {plan.w(c) >= (plan.h(r) < 50 ? 82 : 52) && plan.h(r) >= 24 && <span className="mono sg-dim" data-tight={plan.h(r) < 50 || undefined}>{Math.round(t.width)}×{Math.round(t.length)}</span>}
         </button>;
        }
        if (!isSeamRow && isSeamCol) {
         const leftT = activeTileByRC.get(`${r}-${c}`), rightT = activeTileByRC.get(`${r}-${c + 1}`);
         if (!leftT || !rightT) return <span key={`gap:${gi}:${gj}`} className="sg-seam disabled" />;
         const k = seamKey('x', r, c), isAuto = !!leftT.autoOpenEdges?.right, isOpen = isAuto || activeLv?.openSeams.includes(k);
         return <button key={k} type="button" className={`sg-seam v${isAuto ? ' auto' : ''}`} data-picked={selectedSet.has(leftT.id) && selectedSet.has(rightT.id) || undefined} aria-pressed={isOpen} disabled={isAuto} title={isAuto ? 'Auto-tiled with floor dovetails to fit your printer bed' : isOpen ? 'Close wall' : 'Merge into bigger space'} onClick={() => toggleSeam(k)}><i /></button>;
        }
        const topT = activeTileByRC.get(`${r}-${c}`), botT = activeTileByRC.get(`${r - 1}-${c}`);
        if (!topT || !botT) return <span key={`gap:${gi}:${gj}`} className="sg-seam disabled" />;
        const k = seamKey('y', r - 1, c), isAuto = !!botT.autoOpenEdges?.back, isOpen = isAuto || activeLv?.openSeams.includes(k);
        return <button key={k} type="button" className={`sg-seam h${isAuto ? ' auto' : ''}`} data-picked={selectedSet.has(topT.id) && selectedSet.has(botT.id) || undefined} aria-pressed={isOpen} disabled={isAuto} title={isAuto ? 'Auto-tiled with floor dovetails to fit your printer bed' : isOpen ? 'Close wall' : 'Merge into bigger space'} onClick={() => toggleSeam(k)}><i /></button>;
       });
      })}
     </div>}
     <p className="hint-line">Click selects a group or module. Double-click goes deeper: group → module → wall, divider or floor. Esc goes back up. Delete removes what is selected.</p>
     {currentSpace && <div className="space-callout">
      <span className="tag">{rz.hasAutoSplit ? 'Tiled' : 'Merged'}</span>
      <span className="mono">{fmt(currentSpace.width)} × {fmt(currentSpace.length)} mm · {currentSpace.tiles.length} pcs</span>
      <button type="button" className="text-btn accent" disabled={!spaceHasOffCenterJoint(currentSpace)} title={spaceHasOffCenterJoint(currentSpace) ? 'Snap joint seam back to the middle' : 'Joint seam is centered'} onClick={() => centerSpaceJoint(currentSpace)}>Auto</button>
     </div>}
    </Group>

    {current && <Group
     title={activeSpace
      ? `${levels.length > 1 ? `L${activeLevel + 1} · ` : ''}Merged cell (${activeSpace.tiles.length} pcs)`
      : multiSelect
       ? `${selectedUnitCount} cells selected`
       : `${levels.length > 1 ? `L${activeLevel + 1} · ` : ''}Cell ${pad(current.index + 1)}`}
     aside={multiSelect
      ? (selectionInternalSeams.closed.length
       ? <button type="button" className="text-btn accent" onClick={() => setSelectionSeams(selectionInternalSeams.closed, true)}>Merge selected</button>
       : selectionInternalSeams.open.length
        ? <button type="button" className="text-btn" onClick={() => setSelectionSeams(selectionInternalSeams.open, false)}>Split selected</button>
        : undefined)
      : (() => {
        const cellPlates = [...new Set((activeSpace ? activeSpace.tiles : [current]).map(t => tilePlateIndex[`${t.level ?? 0}:${t.id}`]).filter((n): n is number => n !== undefined))].sort((a, b) => a - b);
        return <span className="cell-head-aside">
         {cellPlates.length > 0 && <button type="button" className="plate-jump mono" title="Open this plate in 02 Slice" onClick={() => jumpToPlate(cellPlates[0])}>{cellPlates.length === 1 ? `Plate ${pad(cellPlates[0] + 1)}` : cellPlates.map(n => `P${pad(n + 1)}`).join(',')} →</button>}
         <span className="group-aside mono">{mm(activeSpace ? activeSpace.width : current.width)}×{mm(activeSpace ? activeSpace.length : current.length)}</span>
        </span>;
       })()}
    >
     {(w => w && !multiSelect && <p className="weak-note">{w.state === 'falls' ? 'No rods under this tray: it would drop.' : `${w.rods === 1 ? 'Its only rod does' : `Its ${w.rods} rods do`} not surround its weight: it would tip over.`}</p>)(structure.weak.find(t => t.level === activeLevel && t.id === current.id))}
     <div className="select-actions" role="group" aria-label="Selection">
      {selectedUnitCount > 1 && !wholeGroup && <button type="button" className="btn secondary small" title="Group: select and delete together (Ctrl/⌘ G)" onClick={groupSelection}>Group</button>}
      {activeGroups.some(g => g.some(id => selectedSet.has(id))) && <button type="button" className="btn secondary small" title="Ungroup (Ctrl/⌘ Shift G)" onClick={ungroupSelection}>Ungroup</button>}
      <button type="button" className="btn danger-ghost small" title="Delete the selected module (Del / Backspace)" onClick={deleteSelection}>{wholeGroup ? 'Delete group' : selectedUnitCount > 1 ? `Delete ${selectedUnitCount} modules` : 'Delete module'}</button>
     </div>
     {liveSelectedElement && <div className="space-callout">
      <span className="tag">{liveSelectedElement.kind === 'floor' ? 'Floor' : liveSelectedElement.kind === 'divider' || liveSelectedElement.kind === 'space-divider' ? 'Divider' : 'Wall'}</span>
      <span className="mono">{liveSelectedElement.kind === 'floor'
       ? 'Bottom selected'
       : liveSelectedElement.kind === 'divider' || liveSelectedElement.kind === 'space-divider'
        ? `${liveSelectedElement.axis.toUpperCase()}${liveSelectedElement.index + 1} selected`
        : liveSelectedElement.kind === 'seam-wall'
         ? 'Shared wall'
         : `${sideLabel(liveSelectedElement.side)} wall`}</span>
      <button type="button" className="text-btn danger" title="Delete selected element (Del / Backspace)" onClick={() => deleteElement(liveSelectedElement)}>Delete</button>
      <button type="button" className="icon-btn small" title="Deselect (Esc)" aria-label="Deselect element" onClick={() => setSelectedElement(null)}>×</button>
     </div>}
     {!multiSelect && (() => {
      const cellTiles = activeSpace ? activeSpace.tiles : [current];
      const hasRemovedOuter = cellTiles.some(t => t.layout.openWalls && t.layout.openWalls.length > 0);
      const hasRemovedFloor = cellTiles.some(t => t.layout.bottomless === true || (t.layout.bottomless === undefined && activeLevel === 0 && !!settings.bottomless));
      if (!hasRemovedOuter && !(hasRemovedFloor && !settings.bottomless)) return null;
      return <div className="space-callout">
       <span className="tag">Edited</span>
       <span className="mono">{hasRemovedOuter && hasRemovedFloor ? 'Open walls · no floor' : hasRemovedOuter ? 'Open outer wall' : 'No floor'}</span>
       {hasRemovedOuter && <button type="button" className="text-btn accent" onClick={() => restoreCellElements('walls')}>Restore walls</button>}
       {hasRemovedFloor && !settings.bottomless && <button type="button" className="text-btn accent" onClick={() => restoreCellElements('floor')}>Restore floor</button>}
      </div>;
     })()}
     {!multiSelect && (() => {
      // Show wall connections around the ENTIRE wall-bounded cell (merging/splitting with adjacent cells)
      const cellTiles = activeSpace ? activeSpace.tiles : [current];
      const cellSet = new Set(cellTiles.map(t => t.id));
      const sideSeams = (side: 'left' | 'right' | 'front' | 'back') => {
       const keys: string[] = [];
       for (const t of cellTiles) {
        if (!t.edges?.[side]) continue;
        const nbId = side === 'left' ? `${t.row}-${t.column - 1}` : side === 'right' ? `${t.row}-${t.column + 1}` : side === 'front' ? `${t.row - 1}-${t.column}` : `${t.row + 1}-${t.column}`;
        if (cellSet.has(nbId)) continue;
        const k = side === 'left' ? seamKey('x', t.row, t.column - 1) : side === 'right' ? seamKey('x', t.row, t.column) : side === 'front' ? seamKey('y', t.row - 1, t.column) : seamKey('y', t.row, t.column);
        if (!keys.includes(k)) keys.push(k);
       }
       return keys;
      };
      const manualInternal = activeSpace
       ? activeSpace.tiles.flatMap(t => [
        ...(t.openEdges?.right && !t.autoOpenEdges?.right && cellSet.has(`${t.row}-${t.column + 1}`) ? [seamKey('x', t.row, t.column)] : []),
        ...(t.openEdges?.back && !t.autoOpenEdges?.back && cellSet.has(`${t.row + 1}-${t.column}`) ? [seamKey('y', t.row, t.column)] : []),
       ])
       : [];
      const sides = ([['left', '← Left'], ['right', 'Right →'], ['front', '↓ Front'], ['back', 'Back ↑']] as const)
       .map(([side, label]) => ({ side, label, keys: sideSeams(side) }))
       .filter(x => x.keys.length > 0);
      if (!sides.length && !manualInternal.length) return null;
      return <div className="merge-bar">
       <span className="micro">Connect to neighbor (bigger cell)</span>
       <div className="seam-toggles" role="group" aria-label="Merge neighboring cells">
        {sides.map(({ side, label, keys }) => (
         <button key={side} type="button" className="seam-btn" title="Remove wall between cells & add floor dovetails" onClick={() => setSelectionSeams(keys, true)}>{label}</button>
        ))}
        {manualInternal.length > 0 && (
         <button type="button" className="seam-btn" aria-pressed="true" title="Restore walls inside this merged cell" onClick={() => setSelectionSeams(manualInternal, false)}>Split cell</button>
        )}
       </div>
      </div>;
     })()}

     <div className="layout-presets">{PRESETS.map((l, i) => {
      const fits = selectedGroups.spaces.some(sp => {
       const p1 = divideMergedSpace(sp, 'x', l.columns - 1, activeSettings, openJoint, activeLv?.layouts, printer);
       return !!(p1 && divideMergedSpace(sp, 'y', l.rows - 1, activeSettings, openJoint, p1, printer));
      }) || selectedGroups.standalone.some(t => layoutFits({ ...t, layout: l }, activeSettings));
      const allMatch = selectedGroups.spaces.every(sp => spaceDividerCount(sp, 'x') === l.columns - 1 && spaceDividerCount(sp, 'y') === l.rows - 1)
       && selectedGroups.standalone.every(t => t.layout.columns === l.columns && t.layout.rows === l.rows);
      return <button key={i} aria-label={l.title} title={l.title} aria-pressed={allMatch} disabled={!fits} onClick={() => applyPresetToSelection(l.columns, l.rows, l.split)}><MiniTile layout={l} radius={iconRadius(activeSpace ? activeSpace.width : current.width, activeSpace ? activeSpace.length : current.length)} /></button>;
     })}</div>
     <div className="divider-steppers">
      <div className="field">
       <span className="field-label static">Vertical dividers</span>
       <Stepper label="Vertical dividers" value={activeSpace ? spaceDividerCount(activeSpace, 'x') : current.layout.columns - 1} options={divisionOptions('columns').map(n => n - 1)} onChange={n => applyDividersToSelection('x', n)} />
      </div>
      <div className="field">
       <span className="field-label static">Horizontal dividers</span>
       <Stepper label="Horizontal dividers" value={activeSpace ? spaceDividerCount(activeSpace, 'y') : current.layout.rows - 1} options={divisionOptions('rows').map(n => n - 1)} onChange={n => applyDividersToSelection('y', n)} />
      </div>
     </div>

     {(hasSelectionDividers || multiSelect || hasUnevenGrid) && <div className="even-actions">
      {(hasSelectionDividers || multiSelect) && <button type="button" className="btn secondary small" disabled={!customDividers && !multiSelect} title={activeSpace ? 'Space dividers evenly across the entire merged cell' : 'Space dividers (and selected cell sizes) evenly'} onClick={evenlyDivideSelection}>Evenly divide{multiSelect ? ` (${selectedUnitCount})` : ''}</button>}
      {hasUnevenGrid && !multiSelect && <button type="button" className="btn ghost small" title="Reset all columns, rows and joint seams to equal sizes" onClick={resetEvenGrid}>Equal grid</button>}
     </div>}

     {!multiSelect && (rz.zonesX.length > 1 || rz.zonesY.length > 1 || activeSpaceJoints.length > 0 || (activeSpace ? spaceDividerCount(activeSpace, 'x') + spaceDividerCount(activeSpace, 'y') > 0 : dividerPositions(current, 'x').length > 0 || dividerPositions(current, 'y').length > 0)) && <details className="mini-details">
      <summary><span>Resize & dividers</span>{(customDividers || rz.hasAutoSplit || rz.hasCustomJointSplits) && <span className="dot-accent" />}</summary>
      <div className="mini-details-body">
       {(['width', 'length'] as const).map(axis => {
        const range = sizeRange(axis);
        if (range.count <= 1) return null;
        return <div className="slider-row" key={axis}>
         <div className="kv"><span>{axis === 'width' ? 'Space width' : 'Space length'}</span><span className="mono">{mm(range.value)}<i className="u">mm</i>{range.pieces > 1 ? ` · ${range.pieces} pcs` : ''}</span></div>
         <Range label={axis === 'width' ? 'Space column width' : 'Space row length'} min={range.min} max={range.max} value={range.value} onChange={n => resizeModule(axis, n)} />
        </div>;
       })}
       {activeSpaceJoints.map(js => {
        const a = js.pieces[js.splitIndex], b = js.pieces[js.splitIndex + 1];
        const minPlan = planJointSeam(editCtx, js.axis, js.zoneIndex, js.splitIndex, js.pieces, -1e4);
        const maxPlan = planJointSeam(editCtx, js.axis, js.zoneIndex, js.splitIndex, js.pieces, 1e4);
        const minA = Math.min(a, minPlan.sizes[js.splitIndex]), maxA = Math.max(a, maxPlan.sizes[js.splitIndex]);
        return <div className="slider-row" key={`js-${js.axis}-${js.zoneIndex}-${js.splitIndex}`}>
         <div className="kv">
          <span>Joint seam ({js.axis.toUpperCase()})</span>
          <span className="mono">{mm(a)} + {mm(b)}<i className="u">mm</i></span>
         </div>
         <Range label={`Joint seam ${js.axis.toUpperCase()}`} min={Number(minA.toFixed(1))} max={Number(maxA.toFixed(1))} step={0.5} value={Number(a.toFixed(1))} onChange={v => {
          const plan = planJointSeam(editCtx, js.axis, js.zoneIndex, js.splitIndex, js.pieces, v - a);
          editLayerGrid(activeLevel, { jointSplits: { ...(frame.settings.jointSplits || {}), [`${js.axis}:${js.zoneIndex}`]: plan.fractions } });
          if (plan.limit) setFlash(plan.limit.message);
         }} />
        </div>;
       })}
       {activeSpace ? (['x', 'y'] as const).map(axis => {
        const isX = axis === 'x';
        const u0 = Math.min(...activeSpace.tiles.map(t => isX ? t.x : t.y));
        const coords = spaceDividerCoords(activeSpace, axis);
        return coords.length ? <div className="divider-list" key={axis}>
         {coords.map((c, i) => <SpaceDividerField key={`${activeLevel}-${activeSpace.id}-${axis}-${i}`} label={`${isX ? 'X' : 'Y'}${i + 1}`} value={c - u0} origin={u0} plan={pos => planSpaceDivider(editCtx, activeSpace, axis, i, pos)} onCommit={patch => setLevelLayoutsAll(activeLevel, { ...(activeLv?.layouts || {}), ...patch })} onLimit={setFlash} />)}
        </div> : null;
       }) : (['x', 'y'] as const).map(axis => {
        const pos = dividerPositions(current, axis), size = axis === 'x' ? current.width : current.length;
        return pos.length ? <div className="divider-list" key={axis}>
         {pos.map((p, i) => <DividerField key={`${activeLevel}-${current.id}-${i}`} label={`${axis === 'x' ? 'X' : 'Y'}${i + 1}`} value={p} size={size} plan={n => planDivider(editCtx, current, axis, i, n / size)} onCommit={setLayout} onLimit={setFlash} />)}
        </div> : null;
       })}
      </div>
     </details>}

     {!multiSelect && <button className="btn ghost small block" onClick={applyToAllCells}>Apply layout to all cells</button>}
    </Group>}
   </div>

   <div className="title-block docked mono" role="group" aria-label="Drawing title block">
    <ProjectCell span={2} />
    <div className="tb-cell" data-span="2" title="Drawing number: changes with the design"><span>Dwg No.</span><b>{drawingNo}</b></div>
    <div className="tb-cell" data-span="2" data-first><span>Size, mm</span><b>{fmt(settings.width)} × {fmt(settings.length)} × {fmt(stackH)}</b></div>
    <div className="tb-cell"><span>Layers</span><b>{levels.length}</b></div>
    <div className="tb-cell"><span>Rods</span><b>{rods.length || '—'}</b></div>
    <div className="tb-cell" data-first><span>Trays</span><b>{tiles.length}</b></div>
    <div className="tb-cell"><span>Plates</span><b>{plates.length || '—'}</b></div>
    <div className="tb-cell" title="Average share of the bed covered by parts"><span>Bed used</span><b>{plates.length ? `${avgFill}%` : '—'}</b></div>
    <div className="tb-cell"><span>Plastic, cm³</span><b>{fmt(Math.round(volume))}</b></div>
   </div>
  </aside>

  <StatusbarSlot>
   {flash
    ? <span className="status-main status-flash" role="alert">{flash}</span>
    : <span className="status-main"><i className={`status-dot${invalid ? ' warn' : structure.weak.length ? ' error' : ''}`} />{invalid ? allErrors[0] : structure.weak.length ? `${structure.weak.length} upper ${structure.weak.length === 1 ? 'tray' : 'trays'} would not stay up` : 'Ready to print'}</span>}
   {PUBLIC && <KeptNote />}
   <span className="seg mono">{printer.name}</span>
  </StatusbarSlot>

  {saveOpen && (PUBLIC ? <MyDesigns onClose={() => setSaveOpen(false)} onNew={() => { startFresh(); setSaveOpen(false); }} onFile={() => input.current?.click()}
   download={(text, name) => { download(text, name, 'application/json'); notify('File downloaded.'); }}
   onOpen={d => { loadProject(d.project, { drawerId: d.id, name: d.name }); setSelectedIds(['0-0']); setSelectedElement(null); setSaveOpen(false); notify(`“${d.name}” opened.`); }} />
   : <SaveDialog close={() => setSaveOpen(false)} download={saveProject} />)}
  {exportOpen && <div className="modal-backdrop" onClick={() => setExportOpen(false)}><section className="modal export-modal" role="dialog" aria-modal="true" aria-labelledby="export-title" onClick={e => e.stopPropagation()}>
   <header className="modal-head"><div><span className="micro">{printer.name}</span><h2 id="export-title">Export for printing</h2></div><button className="icon-btn" aria-label="Close export" onClick={() => setExportOpen(false)}>×</button></header>
   <div className="modal-body">
    <div className="radio-list" role="radiogroup" aria-label="Export scope">
     <button role="radio" aria-checked={exportScope === 'all'} className="radio-row" onClick={() => setExportScope('all')}><span className="radio" /><span><strong>Whole organizer</strong><small className="mono">{plates.length} {plates.length === 1 ? 'plate' : 'plates'}{levels.length > 1 ? ` · ${levels.length} layers` : ''}{rods.length && rodConfig.printRods ? ` · ${rods.length} rods` : ''} · 3MF + STL</small></span><span className="row-tag">ZIP</span></button>
     <button role="radio" aria-checked={exportScope === 'selected'} className="radio-row" onClick={() => setExportScope('selected')}><span className="radio" /><span><strong>{levels.length > 1 ? `L${activeLevel + 1} · ` : ''}Tile {pad((current?.index || 0) + 1)}</strong><small className="mono">Single tray</small></span><span className="row-tag">STL</span></button>
     <button type="button" className="radio-row" onClick={() => { setExportOpen(false); setJointTestOpen(true); }}><span className="radio" /><span><strong>Joint fit test plate</strong><small className="mono">Fast tolerance gauge coupons before full print</small></span><span className="row-tag">TEST →</span></button>
    </div>
    {exportScope === 'all' && <div className="plate-section"><div className="readout-head"><span className="micro">Print plates</span><span className="mono">{printer.width} × {printer.length} mm bed</span></div>
     <div className="plate-grid">{plates.map((plate, i) => <figure className="plate" key={plate.index}><img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(plateSVG(plate, settings, connection, false, printer, undefined, false, openJoint))}`} alt={`Plate ${plate.index + 1}: ${plate.parts.length} parts`} /><figcaption className="mono"><span>P{pad(plate.index + 1)}</span><span>{plate.parts.length} {plate.parts.length === 1 ? 'part' : 'parts'} · {Math.round(plateFill[i] * 100)}%</span></figcaption></figure>)}</div>
     <p className="hint-line mono">{BED_MARGIN} mm margin · {PART_GAP} mm gap{connection.type !== 'none' ? ` · ${joints} joints` : ''}{totalOpenSeams > 0 ? ` · ${totalOpenSeams} merged seams` : ''}{rods.length ? ` · ${rods.length} ${rodConfig.printRods ? 'printed rods' : 'dowel sockets'}` : ''}</p></div>}
   </div>
   {structure.weak.length > 0 && <p className="weak-note">{structure.weak.length === 1 ? '1 tray' : `${structure.weak.length} trays`} would not stay up once assembled. See Layers in the left panel before printing.</p>}
   <footer className="modal-foot"><small>Ready for PrusaSlicer, OrcaSlicer & Bambu Studio</small><button className="btn primary" onClick={exportFiles}>Download {exportScope === 'all' ? 'ZIP' : 'STL'}</button></footer>
  </section></div>}

  {helpOpen && <div className="modal-backdrop" onClick={() => setHelpOpen(false)}><section className="modal help-modal" role="dialog" aria-modal="true" aria-labelledby="help-title" onClick={e => e.stopPropagation()}>
   <header className="modal-head"><div><span className="micro">Slotly · Mengxi He</span><h2 id="help-title">Quick guide</h2></div><button className="icon-btn" aria-label="Close help" onClick={() => setHelpOpen(false)}>×</button></header>
   <ol className="modal-body steps">{[
    { title: 'Set drawer & printer', text: 'Enter inside width, length and depth. Tiles automatically fit your printer bed.' },
    { title: 'Merge tiles for bigger spaces', text: 'Click any seam bar in the right grid to remove the wall between tiles. Pieces lock together with flat floor dovetails and stepped wall lap joints.' },
    { title: 'Add stacked layers', text: 'Click + L2 to add an upper layer held up by rods. Each layer has its own width, length, columns and rows: drag its walls or outer edges in 3D. Trays shown in red would not stay up: press Add rods.' },
    { title: 'Select, group & delete', text: 'Click a module, or double-click for one wall, divider or floor, then press Delete. Shift-click adds modules; Ctrl/⌘ G groups them so they select and delete together.' },
    PUBLIC ? { title: 'Slice or export', text: 'Slice makes the G-code for your printer, right here in the browser. Export downloads the arranged plates as 3MF and STL for your own slicer.' }
     : { title: 'Export & print', text: 'Download arranged 3MF/STL plates (with flat-printed rods if enabled) or switch to Slice & Print.' },
    ...(PUBLIC ? [{ title: 'Come back later', text: 'My designs keeps every drawer you make in this browser, without an account. Download one as a file to keep it for good.' }] : []),
   ].map((s, i) => <li key={i}><span className="mono step-n">{pad(i + 1)}</span><div><strong>{s.title}</strong><p>{s.text}</p></div></li>)}</ol>
   <footer className="modal-foot"><small>{PUBLIC ? <a className="link-inline" href="https://github.com/breadowners/slotly" target="_blank" rel="noreferrer">Open source on GitHub</a> : 'Drag walls in 3D to resize'}</small><button className="btn primary" onClick={() => setHelpOpen(false)}>Done</button></footer>
  </section></div>}
 </>;
}
