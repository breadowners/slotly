/** Design workspace: calm defaults with toggle-driven progressive disclosure. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Viewport, { type ElementSelection, type PickClick } from '../Viewport';
import { clickSelection, groupIds, isUneven, layerGrid, LOW_GAP, maxDivisions, moduleIds, selectionUp, supportedCells, withGroup, withoutGroups, type Click, type Pick3D } from '../stack';
import { defaults, drawerSides, hasWall, openSidesOf, sidesOpen, trayHeightLimit, makeTiles, layoutFits, binarySTL, tileHasSolid, tileSettings, withDivisions, withoutDivider, dividerPositions, levelFrame, resolveZones, MAX_FLARE, type Settings, type Layout, type Side, type Tile } from '../geometry';
import { startConnection, openSeamCount, connectionErrors, moduleGrid, JOINT_LIMITS, type Connection } from '../connections';
import { PRINTERS, customPrinter, maxTileFor } from '../printers';
import { planDivider, planJointSeam, planSpaceDivider, type DividerPlan, type SpaceDividerPlan } from '../drag';
import { DimField, MiniTile, NumField, Range, Stepper, fmt, mm, pad } from '../ui';
import { COLORS, useAppState } from '../appState';
import { download } from '../download';
import { useDesignActions } from './actions';
import { PUBLIC } from '../site';
import { isGeneric } from '../slicing/browser/catalog';
import { PrinterRow } from '../slicing/browser/ui';
import FinishPanel from './FinishPanel';
import { clampFinish, finishName, finishable, fittedPreset, followFinish, resolveFinish, type FinishPreset } from '../finish';
import { defaultOpenJoint, divideMergedSpace, withoutTwins, placeSpaceDividers, OPEN_JOINT_LIMITS, ROD_LIMITS, seamKey, spaceDividerCoords, spaceDividerCount, totalStackHeight, type MergedSpace, type OpenSeamJoint, type RodConfig, type RodPlacement } from '../levels';
import { analyzeStructure, rodFix, trayKey, type StructureReport } from '../structure';
import { useShell, useViewActive } from '../shell';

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

const MORE_KEY = 'slotly-more-options';
/** Keys belong to the dialog while one is open. */
const dialogOpen = () => !!document.querySelector('[aria-modal="true"]');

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
const Group = ({ title, step, aside, children }: { title: string; /** Its place in the order of work. */ step?: number; aside?: React.ReactNode; children: React.ReactNode }) => (
 <section className="panel-group">
  <header className="group-head"><h3>{step && <span className="step-no">{step}</span>}{title}</h3>{aside}</header>
  {children}
 </section>
);

/** Two ways to do it, each with a small section drawing. */
function Choice({ label, value, options, onChange }: { label: string; /** Undefined: some trays one way, some the other. */ value?: boolean; options: { value: boolean; text: string; title?: string; section: string }[]; onChange: (next: boolean) => void }) {
 return <div className="seg-control full choice" role="group" aria-label={label}>
  {options.map(o => <button key={o.text} type="button" title={o.title} aria-pressed={value === o.value} onClick={() => { if (value !== o.value) onChange(o.value); }}><svg width="22" height="14" viewBox="0 0 22 14" aria-hidden="true"><path d={o.section} /></svg>{o.text}</button>)}
 </div>;
}
const PLACES = [{ value: false, text: 'In a drawer', section: 'M1 1V13H21V1M6 5V13M11 5V13M16 5V13' }, { value: true, text: 'On a shelf', section: 'M0 12.5H22M4 3V9.5H18V3M11 3V9.5' }];
const BOTTOMS = [{ value: true, text: 'No bottom', title: 'Prints faster, with less plastic', section: 'M4 2V12M11 2V12M18 2V12' }, { value: false, text: 'With bottom', title: 'Lift a tray out with everything in it', section: 'M4 2V12H18V2M11 2V12' }];
/** Trays from above. */
const SIDES = [{ value: true, text: 'No outer walls', title: 'The sides of the drawer are the outer walls', section: 'M8 1V13M14 1V13M1 7H21' }, { value: false, text: 'With outer walls', title: 'Every tray is closed all round', section: 'M1 1H21V13H1ZM8 1V13M14 1V13M1 7H21' }];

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
  <p>Holds about {holds.kg.slice(1).map((kg, i) => `${kilos(kg)} kg on L${i + 2}`).join(', ')}, spread evenly. {holds.by === 'rods' ? 'The rods are the limit: thicker or shorter ones hold more.' : 'The tray bottoms are the limit: dividers or a thicker bottom hold more.'}</p>
 </div> : null;
 return <div className="strength weak" role="status">
  <strong>{weak.length} of {trays.length} upper trays would not stay up</strong>
  <p>{[falls && `${falls} ${falls === 1 ? 'has' : 'have'} no rods and would drop`, tips && `${tips} would tip over`].filter(Boolean).join(', ')}. Joints only stop trays sliding apart, so each tray needs its own rods.</p>
  {fix && <button type="button" className="btn primary small" onClick={onFix}>Add rods ({rods} → {fix.rods})</button>}
  {(!fix || fix.left > 0) && <p>{fix ? `${fix.left} would still not stay up. ` : ''}Rods cannot go inside a joined tray or past the edge of the layer below: split the tray, or resize or move the layer.</p>}
 </div>;
}

export default function DesignView() {
 const {
  printer, settings, layouts, connection, color, openSeams, excluded, groups, openJoint, upperLevels, rodConfig, activeLevel, setActiveLevel,
  setSettings, setConnection, setOpenSeams, setExcluded, setOpenJoint, setRodConfig, setColor,
  setLevelLayout, setLevelLayoutsAll, toggleLevelSeam, addLevel, removeLevel, updateUpperLevel, restoreModule, deleteModules, editLayerGrid, resize, setLayerCount, evenLayerGrid, setLevelGroups,
  choosePrinter, drawerId, tiles, levelTiles, levels, rods, spaces, errors: allErrors, invalid, plates, tilePlateIndex, theme, notify, undo, redo, setJointTestOpen,
} = useAppState();
 const { setTab } = useShell(), { startFresh } = useDesignActions();
 const active = useViewActive();
 const [selectedIds, setSelectedIds] = useState<string[]>(['0-0']);
 const [selectedElement, setSelectedElement] = useState<ElementSelection | null>(null);
 /** Layer the user last clicked a module on. Null while the selection is only the default one, which Delete must not act on. */
 const [picked, setPicked] = useState<number | null>(null);
 const [moreOpen, setMoreOpen] = useState(() => { try { return localStorage.getItem(MORE_KEY) === '1'; } catch { return false; } });
 useEffect(() => { try { localStorage.setItem(MORE_KEY, moreOpen ? '1' : '0'); } catch { /* this visit only */ } }, [moreOpen]);
 // Another drawer was opened (My designs, a file, Start over): begin at its first tray.
 useEffect(() => { setSelectedIds(['0-0']); setSelectedElement(null); setPicked(null); }, [drawerId]);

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
 const previewState = useRef({ settings: defaults, tiles: makeTiles(defaults), connection: startConnection, openJoint: defaultOpenJoint, rods, levels });
 if (!invalid) previewState.current = { settings, tiles, connection, openJoint, rods, levels };


 /** Why a drag or a typed value stopped where it did. */
 const limited = (message: string) => notify(message, 'error');
 useEffect(() => {
  if (!active) return;
  const onKey = (e: KeyboardEvent) => {
   if (!(e.metaKey || e.ctrlKey) || e.altKey || dialogOpen()) return;
   const k = e.key.toLowerCase();
   const isZ = k === 'z' || e.code === 'KeyZ';
   const isY = k === 'y' || e.code === 'KeyY';
   const isRedo = (isZ && e.shiftKey) || (isY && e.ctrlKey && !e.metaKey);
   if (!isZ && !isRedo) return;
   if ((e.target as HTMLElement | null)?.closest?.('input[type="text"], input[type="search"], textarea, [contenteditable="true"]')) return;
   e.preventDefault();
   if (isRedo) redo(); else undo();
  };
  window.addEventListener('keydown', onKey, { capture: true });
  return () => window.removeEventListener('keydown', onKey, { capture: true });
 }, [active, undo, redo]);

 const finishRef = useRef(settings); if (finishable(settings)) finishRef.current = settings;
 const update = (key: keyof Settings, value: number) => {
  setSettings(s => {
   const next = { ...s, [key]: value, ...(['maxTile', 'gap', 'clearance'].includes(key) ? { columnWidths: undefined, rowLengths: undefined, zoneWidths: undefined, zoneLengths: undefined, jointSplits: undefined } : {}) };
   if (key === 'maxTile' && excluded.length) {
    const nextRz = resolveZones(next, connection, printer, openJoint, anyManualOpen);
    const total = nextRz.widths.length * nextRz.lengths.length;
    const valid = excluded.filter(id => { const [r, c] = id.split('-').map(Number); return r >= 0 && r < nextRz.lengths.length && c >= 0 && c < nextRz.widths.length; });
    if (valid.length >= total) setExcluded([]);
    else if (valid.length !== excluded.length) setExcluded(valid);
   }
   return key === 'wall' || key === 'base' || key === 'height' ? { ...next, finish: followFinish(finishable(s) ? s : { ...finishRef.current, finish: s.finish }, next, tiles, connection) } : next;
  });
 };
 /** Trays that would stick out of a lower drawer get lower with it, and come back up while its size is still being typed. */
 const wanted = useRef({ height: settings.height, set: NaN });
 const updateDrawerHeight = (n: number) => {
  if (settings.height !== wanted.current.set) wanted.current.height = settings.height;
  const height = levels.length === 1 && n >= 6 ? Math.min(wanted.current.height, n - 1) : settings.height;
  update('drawerHeight', n);
  if (height !== settings.height) { wanted.current.set = height; update('height', height); }
 };
 const updateConnection = (value: Partial<Connection>) => { setConnection(c => ({ ...c, ...value })); if (value.type !== undefined || value.depth !== undefined) setSettings(s => ({ ...s, columnWidths: undefined, rowLengths: undefined })); };
 const updateOpenJoint = (value: Partial<OpenSeamJoint>) => { setOpenJoint(j => ({ ...j, ...value })); if (value.floorDepth !== undefined) setSettings(s => ({ ...s, columnWidths: undefined, rowLengths: undefined })); };
 const updateRod = (value: Partial<RodConfig>) => setRodConfig(r => ({ ...r, ...value }));

 const anyManualOpen = openSeams.length > 0 || upperLevels.some(u => u.openSeams.length > 0);
 // The active layer's own footprint and columns/rows.
 const { frame, rz } = useMemo(() => layerGrid({ settings, connection, printer, openJoint, openSeams, upperLevels }, activeLevel), [settings, connection, printer, openJoint, openSeams, upperLevels, activeLevel]);
 const anyOpenSeams = anyManualOpen || tiles.some(t => t.autoOpenEdges);
 const grid = moduleGrid(settings, connection, printer, anyOpenSeams ? openJoint.floorDepth : 0);
 const baseTiles = levelTiles[0] || [];
 /** The drawer's sides are the outer walls. */
 const noSides = sidesOpen(settings, levels.length);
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
   return !t.edges?.[selectedElement.side] && hasWall(t, selectedElement.side) ? selectedElement : null;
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
  settings: activeSettings, layouts: activeLv?.layouts || layouts, connection, printer, openJoint, openSeams, upperLevels, rodConfig, excluded, groups,
  level: activeLevel, base: { settings, layouts },
 }), [activeSettings, activeLv, activeLevel, settings, layouts, connection, printer, openJoint, openSeams, upperLevels, rodConfig, excluded, groups]);
 const sideLabel = (side: Side) => side === 'front' ? 'Front' : side === 'back' ? 'Back' : side === 'left' ? 'Left' : 'Right';
 const deleteElement = (el: ElementSelection) => {
  if (el.kind === 'divider') {
   const t = activeTiles.find(x => x.id === el.tileId);
   if (!t) return;
   setLevelLayout(activeLevel, t.id, withoutDivider(t.layout, el.axis, el.index));
   setSelectedElement(null);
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
   }
   return;
  }
  if (el.kind === 'seam-wall') {
   toggleSeam(el.seam);
   setSelectedElement(null);
   return;
  }
  if (el.kind === 'outer-wall') {
   const t = activeTiles.find(x => x.id === el.tileId);
   if (!t) return;
   const nextWalls = [...new Set([...openSidesOf(t), el.side])].sort() as Side[];
   const nextLayout: Layout = { ...t.layout, openWalls: nextWalls };
   if (!tileHasSolid({ ...t, layout: nextLayout }, activeSettings)) {
    notify('Cannot remove the last remaining part of this tray.', 'error');
    return;
   }
   if ((settings.flare ?? 0) > 0) setSettings(s => ({ ...s, flare: 0 }));
   setLevelLayout(activeLevel, t.id, nextLayout);
   setSelectedElement(null);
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
     notify('This tray has no walls left, so it needs its bottom.', 'error');
     return;
    }
    nextMap[mt.id] = nl;
   }
   if (sp) setLevelLayoutsAll(activeLevel, nextMap);
   else setLevelLayout(activeLevel, t.id, nextMap[t.id]);
   setSelectedElement(null);
  }
 };
 const restoreCellElements = (kind: 'walls' | 'sides' | 'floor') => {
  if (!current) return;
  const targets = activeSpace ? activeSpace.tiles : [current];
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
  for (const t of targets) {
   const nl: Layout = { ...t.layout };
   if (kind === 'sides') delete nl.openWalls;
   else if (kind === 'walls') { if (activeLevel === 0 && noSides) nl.openWalls = []; else delete nl.openWalls; }
   else {
    if (activeLevel === 0 && settings.bottomless) nl.bottomless = false;
    else delete nl.bottomless;
   }
   nextMap[t.id] = nl;
  }
  if (activeSpace) setLevelLayoutsAll(activeLevel, nextMap);
  else setLevelLayout(activeLevel, current.id, nextMap[current.id]);
 };
 /** Keyboard actions on the selection (set below, once everything they need exists). */
 const selectionKeys = useRef<{ remove: () => void; up: () => boolean; group: () => void; ungroup: () => void }>({ remove: () => {}, up: () => false, group: () => {}, ungroup: () => {} });
 useEffect(() => {
  if (!active) return;
  const onKey = (e: KeyboardEvent) => {
   const el = e.target as HTMLElement | null;
   if (el?.closest?.('input:not([type="range"]):not([type="checkbox"]), textarea, select, [contenteditable="true"]') || e.altKey || dialogOpen()) return;
   if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'g') { e.preventDefault(); if (e.shiftKey) selectionKeys.current.ungroup(); else selectionKeys.current.group(); return; }
   if (e.metaKey || e.ctrlKey) return;
   if (e.key === 'Escape') { if (selectionKeys.current.up()) e.preventDefault(); return; }
   if (e.key !== 'Delete' && e.key !== 'Backspace') return;
   e.preventDefault();
   selectionKeys.current.remove();
  };
  window.addEventListener('keydown', onKey);
  return () => window.removeEventListener('keydown', onKey);
 }, [active]);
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
 /** Dividers across a tray made of several parts bring back the wall between them. Say why it is there. */
 const tellWalls = (next: Record<string, Layout>) => {
  if (selectedGroups.spaces.some(sp => sp.tiles.some(t => ([['right', 0, 1, 'rows'], ['back', 1, 0, 'columns']] as const).some(([side, dr, dc, across]) => {
   const n = t.openEdges?.[side] ? sp.tiles.find(o => o.row === t.row + dr && o.column === t.column + dc) : undefined;
   return !!n && [t, n].some(o => { const layout = next[o.id] ?? o.layout; return layout[across] > 1 && tileSettings({ ...o, layout }, activeSettings).bottomless; });
  })))) notify('These dividers need a wall to hold them, so there is one where the two parts meet.');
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
   if (p2) Object.assign(nextMap, withoutTwins(sp, p2, activeSettings, openJoint));
  }
  for (const t of activeTiles) {
   if (mergedIds.has(t.id)) continue;
   const next = withDivisions(withDivisions(t.layout, 'x', nx + 1), 'y', ny + 1);
   if (layoutFits({ ...t, layout: next }, activeSettings)) nextMap[t.id] = next;
  }
  setLevelLayoutsAll(activeLevel, nextMap);
 };
 const applyDividersToSelection = (axis: 'x' | 'y', count: number) => {
  if (!selectedTiles.length) return;
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
  let applied = 0;
  for (const sp of selectedGroups.spaces) {
   const patch = divideMergedSpace(sp, axis, count, activeSettings, openJoint, nextMap, printer);
   if (patch) { Object.assign(nextMap, withoutTwins(sp, patch, activeSettings, openJoint)); applied++; }
  }
  for (const t of selectedGroups.standalone) {
   const next = withDivisions(t.layout, axis, count + 1);
   if (layoutFits({ ...t, layout: next }, activeSettings)) { nextMap[t.id] = next; applied++; }
  }
  if (applied) { setLevelLayoutsAll(activeLevel, nextMap); tellWalls(nextMap); }
 };
 const applyPresetToSelection = (columns: number, rows: number, split: number) => {
  if (!selectedTiles.length) return;
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
  let applied = 0;
  for (const sp of selectedGroups.spaces) {
   const p1 = divideMergedSpace(sp, 'x', columns - 1, activeSettings, openJoint, nextMap, printer);
   const p2 = p1 && divideMergedSpace(sp, 'y', rows - 1, activeSettings, openJoint, p1, printer);
   if (p2) { Object.assign(nextMap, withoutTwins(sp, p2, activeSettings, openJoint)); applied++; }
  }
  for (const t of selectedGroups.standalone) {
   const next: Layout = { columns, rows, split, ...(t.layout.bottomless !== undefined ? { bottomless: t.layout.bottomless } : {}), ...(t.layout.openWalls ? { openWalls: t.layout.openWalls } : {}) };
   if (layoutFits({ ...t, layout: next }, activeSettings)) { nextMap[t.id] = next; applied++; }
  }
  if (applied) { setLevelLayoutsAll(activeLevel, nextMap); tellWalls(nextMap); }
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
 };
 const evenlyDivideSelection = () => {
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
  let applied = 0;
  for (const sp of selectedGroups.spaces) {
   const nx = spaceDividerCount(sp, 'x'), ny = spaceDividerCount(sp, 'y');
   const p1 = divideMergedSpace(sp, 'x', nx, activeSettings, openJoint, nextMap, printer);
   const p2 = p1 && divideMergedSpace(sp, 'y', ny, activeSettings, openJoint, p1, printer);
   if (p2) { Object.assign(nextMap, withoutTwins(sp, p2, activeSettings, openJoint)); applied++; }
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
 };
 const resetEvenGrid = () => {
  evenLayerGrid(activeLevel);
 };
 const selectionInternalSeams = useMemo(() => {
  if (!multiSelect) return { closed: [] as string[], open: [] as string[] };
  const closed: string[] = [], open: string[] = [];
  for (const t of selectedTiles) {
   if (t.edges?.right && selectedSet.has(`${t.row}-${t.column + 1}`) && (!t.autoOpenEdges?.right || t.heldEdges?.right)) {
    const k = seamKey('x', t.row, t.column);
    if (t.openEdges?.right) open.push(k); else closed.push(k);
   }
   if (t.edges?.back && selectedSet.has(`${t.row + 1}-${t.column}`) && (!t.autoOpenEdges?.back || t.heldEdges?.back)) {
    const k = seamKey('y', t.row, t.column);
    if (t.openEdges?.back) open.push(k); else closed.push(k);
   }
  }
  return { closed, open };
 }, [multiSelect, selectedTiles, selectedSet]);
 /** The two trays at a wall, and the direction of the dividers that end on it. */
 const atSeam = (key: string) => {
  const [axis, cell] = key.split(':') as ['x' | 'y', string], [r, c] = cell.split('-').map(Number);
  const a = activeTiles.find(t => t.row === r && t.column === c), b = activeTiles.find(t => axis === 'x' ? t.row === r && t.column === c + 1 : t.row === r + 1 && t.column === c), side = axis === 'x' ? 'right' as const : 'back' as const;
  return { trays: [a, b].filter((t): t is Tile => !!t), across: axis === 'x' ? 'y' as const : 'x' as const, auto: !!a?.autoOpenEdges?.[side], open: !!a?.openEdges?.[side] };
 };
 /** Take away the dividers that end on these walls, before the walls go: nothing would hold them. */
 const clearWalls = (keys: string[]) => {
  const nextMap: Record<string, Layout> = { ...(activeLv?.layouts || {}) };
  let cleared = false;
  for (const { trays, across } of keys.map(atSeam)) for (const t of trays) {
   const layout = nextMap[t.id] ?? t.layout;
   if (layout[across === 'x' ? 'columns' : 'rows'] < 2 || !tileSettings({ ...t, layout }, activeSettings).bottomless) continue;
   nextMap[t.id] = withDivisions(layout, across, 1); cleared = true;
  }
  if (!cleared) return;
  setLevelLayoutsAll(activeLevel, nextMap);
  notify('The dividers that ended on this wall went with it.');
 };
 const setSelectionSeams = (keys: string[], openState: boolean) => {
  if (!keys.length) return;
  if (openState) { clearWalls(keys); keys = keys.filter(k => !atSeam(k).auto); }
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
  const { auto, open } = atSeam(seam), opening = !open;
  if (opening) clearWalls([seam]);
  if (opening && (settings.flare ?? 0) > 0) {
   setSettings(s => ({ ...s, flare: 0 }));
   notify('Wall flare turned off for merged seam.');
  }
  if (!auto && !!activeLv?.openSeams.includes(seam) !== opening) toggleLevelSeam(activeLevel, seam);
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

 const totalOpenSeams = openSeamCount(tiles);
 const stackH = totalStackHeight(levels);
 const round1 = (n: number) => Math.round(n * 10) / 10, fullWidth = settings.width - 2 * settings.clearance, fullLength = settings.length - 2 * settings.clearance;
 /** Same number of columns and rows as Layer 1, so cell ids mean the same cells. */
 const sameGrid = useMemo(() => { const b = layerGrid({ settings, connection, printer, openJoint, openSeams, upperLevels }, 0).rz; return b.widths.length === rz.widths.length && b.lengths.length === rz.lengths.length; }, [settings, connection, printer, openJoint, openSeams, upperLevels, rz]);
 const heightMax = trayHeightLimit(settings, printer), shelf = settings.place === 'shelf';
 const corner = resolveFinish(settings).corner, iconRadius = (w: number, l: number) => corner > 0 ? Math.min(7, Math.max(1.5, corner / Math.min(w, l) * 20)) : 0;
 const activeFinish = finishName(settings, previewState.current.tiles, connection);
 const roundedOn = activeFinish !== 'sharp';
 const jointsOn = connection.type !== 'none';
 const flareOn = flare > 0;
 const canFlare = levels.length === 1 && !anyOpenSeams;
 const bottomlessOn = !!settings.bottomless;
 /** Said for all trays at once, so it also undoes what was chosen for single ones. */
 const setTrays = ({ bottomless, openSides, onShelf = shelf }: { bottomless?: boolean; openSides?: boolean; onShelf?: boolean }) => {
  setSettings(s => {
   const next: Settings = { ...s, place: onShelf ? 'shelf' : undefined };
   if (bottomless !== undefined) next.bottomless = bottomless || undefined;
   if (openSides !== undefined) { next.openSides = openSides || undefined; if (openSides) next.flare = 0; }
   if (!onShelf) {
    // Back into a drawer: its height counts again.
    if (!(next.drawerHeight >= 6)) next.drawerHeight = defaults.drawerHeight;
    if (levels.length === 1) next.height = Math.min(next.height, trayHeightLimit(next, printer));
   }
   const prev = finishable(s) ? s : { ...finishRef.current, finish: s.finish };
   const followed = followFinish(prev, next, previewState.current.tiles, connection);
   return { ...next, finish: followed ? clampFinish(followed, next) : followed };
  });
  const own = (l: Layout) => bottomless !== undefined && l.bottomless !== undefined || openSides !== undefined && l.openWalls !== undefined;
  if (Object.values(layouts).some(own)) setLevelLayoutsAll(0, Object.fromEntries(Object.entries(layouts).map(([id, l]) => { const n = { ...l }; if (bottomless !== undefined) delete n.bottomless; if (openSides !== undefined) delete n.openWalls; return [id, n]; })));
  setSelectedElement(null);
 };
 /** A drawer is the bottom and the outer walls of its trays. From a shelf a tray is lifted with everything in it, so there it has its own. */
 const setPlace = (onShelf: boolean) => setTrays({ bottomless: !onShelf, openSides: !onShelf, onShelf });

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
  if (selectedUnitCount < 2) { notify('Select two or more trays to group them (Shift-click adds one).'); return; }
  if (wholeGroup) { notify('These trays are already one group.'); return; }
  setLevelGroups(activeLevel, g => withGroup(g, selectedList)); setSelectedElement(null); setPicked(activeLevel);
  notify(`${plural(selectedUnitCount, 'tray')} grouped.`);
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
  const lost = others > 0 ? plural(others, 'layer') : res.modules ? plural(res.modules, 'tray') : '';
  if (lost) notify(`${lost} above went too, with nothing left to stand on.`);
 };
 selectionKeys.current = {
  remove: () => { if (liveSelectedElement) deleteElement(liveSelectedElement); else if (isPicked) deleteSelection(); else notify('Click a tray first, or double-click for one wall, divider or bottom.'); },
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

 /** One tray as an STL file. */
 const saveTray = () => {
  if (allErrors.length || !current) return;
  const lvTag = levels.length > 1 ? `L${activeLevel + 1}-` : '';
  download(binarySTL(current, settings, connection, openJoint), `${lvTag}tray-${pad(current.index + 1)}_${mm(current.width)}x${mm(current.length)}x${current.height ?? settings.height}mm.stl`, 'model/stl');
 };
 const hasBottom = !!current && !(activeSpace ? activeSpace.tiles : [current]).some(t => tileSettings(t, settings).bottomless);
 const inGroup = activeGroups.some(g => g.some(id => selectedSet.has(id)));
 /** What the trays of the lowest layer really have, also when it was chosen for each one. */
 const open = baseTiles.filter(t => tileSettings(t, settings).bottomless).length, noBottom = !baseTiles.length ? bottomlessOn : open === baseTiles.length ? true : open ? undefined : false;
 /** The same for the walls along the drawer, also when they were deleted one by one. */
 const along = baseTiles.map(t => ({ t, sides: drawerSides(t, rz.widths.length, rz.lengths.length) })).filter(x => x.sides.length), bare = along.filter(({ t, sides }) => noSides && !t.layout.openWalls || !sides.some(side => hasWall(t, side))).length;
 const noOuter = !along.length ? noSides : bare === along.length ? true : bare ? undefined : false, kept = noSides && along.some(({ t, sides }) => !t.layout.openWalls && sides.some(side => hasWall(t, side)));
 /** Always in sight: under the height, or above the list of layers. */
 const bottom = <>
  <Choice label="Bottom of the trays" value={noBottom} options={BOTTOMS} onChange={on => setTrays({ bottomless: on })} />
  {!shelf && levels.length === 1 && <Choice label="Walls along the drawer" value={noOuter} options={SIDES} onChange={on => setTrays({ openSides: on })} />}
  {kept && <p className="readout-note">Some outer walls stay, or a tray would fall apart.</p>}
  {(noBottom === undefined || levels.length > 1 && (open > 0 || settings.openSides && !shelf)) && <p className="readout-note">{noBottom === undefined ? `${open} of ${baseTiles.length} trays have no bottom. ` : ''}{levels.length > 1 ? [open > 0 && 'Upper layers keep their bottom.', settings.openSides && !shelf && 'Outer walls stay: they hold the rods.'].filter(Boolean).join(' ') : ''}</p>}
 </>;
 /** Back to the start and the way on, under the last thing to do: below the left panel on a wide screen, at the very end on a narrow one. */
 const next = <footer className="next-foot">
  {structure.weak.length > 0 && <p className="weak-note">{structure.weak.length === 1 ? '1 tray' : `${structure.weak.length} trays`} would not stay up. See Trays before you print.</p>}
  <div className="next-row">
   <button type="button" className="btn secondary" title="Go back to Slotly’s starting drawer" onClick={() => startFresh(true)}>Reset</button>
   <button type="button" className="btn primary" disabled={invalid} onClick={() => setTab('slicing')}>Next: {PUBLIC ? 'print' : 'slice'} <span className="arrow">→</span></button>
  </div>
 </footer>;

 return <>
  {/* ── Left: the drawer as a whole, step by step ── */}
  <aside className="inspector" aria-label={shelf ? 'Your shelf' : 'Your drawer'}>
   <div className="panel-scroll">
    <Group step={1} title={shelf ? 'Your shelf' : 'Your drawer'} aside={shelf ? undefined : <span className="group-aside">inside size</span>}>
     <Choice label="Where the trays go" value={shelf} options={PLACES} onChange={setPlace} />
     <DimField label="Width" value={settings.width} min={20} max={2000} grow span={800} step={1} snap={1} onChange={n => resize('width', n)} />
     <DimField label="Length" value={settings.length} min={20} max={2000} grow span={800} step={1} snap={1} onChange={n => resize('length', n)} />
     {!shelf && <DimField label="Height" value={settings.drawerHeight} min={6} max={500} grow span={200} step={1} snap={1} onChange={updateDrawerHeight} />}
     {PUBLIC ? <PrinterRow /> : <div className="field">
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

    <Group step={2} title="Trays" aside={levels.length > 1 ? <span className="group-aside mono">{fmt(stackH)}{shelf ? '' : ` / ${fmt(settings.drawerHeight - 1)}`} mm</span> : undefined}>
     {(['x', 'y'] as const).map(axis => {
      const label = axis === 'x' ? 'Columns' : 'Rows', zones = axis === 'x' ? rz.zonesX : rz.zonesY;
      return <div className="field" key={axis}><span className="field-label static">{levels.length > 1 ? `L${activeLevel + 1} ${label.toLowerCase()}` : label}</span><Stepper label={label} value={zones.length} options={Array.from({ length: maxDivisions(frame, axis) }, (_, i) => i + 1)} onChange={n => { setLayerCount(activeLevel, axis, n); setSelectedElement(null); setPicked(null); }} /></div>;
     })}
     {levels.length > 1 && bottom}
     {levels.length === 1 ? (
      <DimField label="Tray height" note={heightMax >= 5 ? `up to ${fmt(heightMax)}` : undefined} value={settings.height} min={5} max={heightMax} step={1} onChange={n => update('height', n)} />
     ) : (
      <div className="level-stack-list">
       {levels.map((lv, i) => <div key={lv.id} className={`level-card${activeLevel === i ? ' active' : ''}`}>
        <div className="level-card-head">
         <button type="button" className="level-pick" onClick={() => setActiveLevel(i)}>
          <span className="mono level-badge">L{i + 1}</span>
          <span>{i === 0 ? 'Base' : `Layer ${i + 1}`}</span>
          <span className="mono dim">{lv.grid && (lv.grid.width !== undefined || lv.grid.length !== undefined) ? (f => `${fmt(f.width)}×${fmt(f.length)}×`)(levelFrame(settings, lv.grid)) : ''}{fmt(lv.height)} mm</span>
         </button>
         {i > 0 && <button type="button" className="icon-btn small" title={`Delete Layer ${i + 1}`} aria-label={`Delete Layer ${i + 1}`} onClick={() => { removeLevel(i); }}>×</button>}
        </div>
        {activeLevel === i && <div className="level-card-body">
         {i === 0
          ? <DimField label="Tray height" value={settings.height} min={5} max={heightMax} step={1} onChange={n => update('height', n)} />
          : <>
           <DimField label="Tray height" value={lv.height} min={5} max={printer.height} step={1} onChange={n => updateUpperLevel(i, { height: n })} />
           <DimField label="Rod gap" value={lv.lift} min={0} max={Math.max(100, shelf ? 0 : settings.drawerHeight)} step={1} onChange={n => updateUpperLevel(i, { lift: n })} />
           {lv.lift < LOW_GAP && <p className="readout-note">Too low for a hand. Lift the trays out to reach the layer below.</p>}
           <DimField label="Width" value={round1(frame.width)} min={20} max={round1(fullWidth)} step={1} onChange={n => editLayerGrid(i, { width: n >= round1(fullWidth) ? undefined : n })} />
           <DimField label="Length" value={round1(frame.length)} min={20} max={round1(fullLength)} step={1} onChange={n => editLayerGrid(i, { length: n >= round1(fullLength) ? undefined : n })} />
           {frame.width < fullWidth - 0.05 && <DimField label="From left" value={round1(frame.dx)} min={0} max={round1(fullWidth - frame.width)} step={1} onChange={n => editLayerGrid(i, { x: n || undefined })} />}
           {frame.length < fullLength - 0.05 && <DimField label="From front" value={round1(frame.dy)} min={0} max={round1(fullLength - frame.length)} step={1} onChange={n => editLayerGrid(i, { y: n || undefined })} />}
           {lv.grid && <button type="button" className="btn secondary small" title="Use Layer 1's size, columns and rows" onClick={() => { updateUpperLevel(i, { grid: undefined, ...(sameGrid ? {} : { openSeams: [], excluded: undefined, groups: undefined }) }); }}>Match Layer 1</button>}
          </>}
        </div>}
       </div>)}
      </div>
     )}
     {levels.length === 1 && bottom}
     {levels.length > 1 && <Strength report={structure} rods={rods.length} fix={moreRods} onFix={() => { updateRod({ placement: moreRods!.placement }); }} />}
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
     {levels.length > 1 && <button type="button" className="btn secondary block" onClick={addLevel}>+ Add another layer</button>}
    </Group>

    <details className="adv-details" open={moreOpen} onToggle={e => setMoreOpen(e.currentTarget.open)}>
     <summary><span>More options</span><span className="dim">Layers, joints, edges</span></summary>
     <div className="more-body">
      {levels.length === 1 && <button type="button" className="btn secondary block" title="A second layer of trays, held up by rods" onClick={addLevel}>+ Add a layer on top</button>}
     <ToggleOption
      label="Connect trays"
      meta={jointsOn ? connection.type : undefined}
      checked={jointsOn}
      onChange={on => updateConnection({ ...startConnection, type: on ? 'dovetail' : 'none' })}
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
       </div>
      </details>
      <button type="button" className="btn secondary small jt-inline-btn" title="A small print that shows if the trays click together" onClick={() => setJointTestOpen(true)}>Print a fit test…</button>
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
        <FinishPanel settings={settings} setSettings={setSettings} tiles={previewState.current.tiles} connection={connection} onLimit={limited} />
       </div>
      </details>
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

     <details className="mini-details">
      <summary><span>Walls, gaps and colour</span></summary>
      <div className="mini-details-body">
      <div className="adv-sub">
       <div className="field">
        <span className="field-label static">Preview</span>
        <div className="swatch-dots" role="group" aria-label="Preview color">
         {COLORS.map(c => <button key={c.hex} type="button" title={c.name} aria-label={c.name} aria-pressed={color === c.hex} style={{ '--swatch': c.hex } as React.CSSProperties} onClick={() => setColor(c.hex)} />)}
        </div>
       </div>
       <NumField label="Wall" value={settings.wall} min={0.8} step={0.2} onChange={n => update('wall', n)} />
       <NumField label={bottomlessOn && levels.length > 1 ? 'Upper bottom' : 'Bottom'} value={settings.base} min={0.6} step={0.2} hint={bottomlessOn && levels.length === 1 ? 'Trays have no bottom' : undefined} onChange={n => update('base', n)} />
       <NumField label="Edge clearance" value={settings.clearance} min={0} step={0.2} onChange={n => update('clearance', n)} />
       <NumField label="Module gap" value={settings.gap} min={0} step={0.1} onChange={n => update('gap', n)} />
       <DimField label="Max tile" value={settings.maxTile} min={20} max={tileLimit} step={1} onChange={n => update('maxTile', n)} />
      </div>
      </div>
     </details>
     </div>
    </details>
   </div>
   {next}
  </aside>

  {/* ── Center 3D Stage ── */}
  <main className="stage">
   <Viewport settings={previewState.current.settings} tiles={previewState.current.tiles} selected={current?.id || '0-0'} selectedIds={selectedTiles.map(t => t.id)} selectedElement={liveSelectedElement} onSelect={handleSelect3D} onPick={handlePick3D} color={color} connection={previewState.current.connection} openJoint={previewState.current.openJoint} rods={previewState.current.rods} levels={previewState.current.levels} activeLevel={activeLevel} weak={weakKeys} theme={theme} printer={printer} editable={!invalid} onLimit={limited} />
   {invalid && <div className="issue" role="alert"><span className="tag">Issue</span><div><strong>{allErrors[0]}</strong>{allErrors.length > 1 && <span className="mono"> +{allErrors.length - 1} more</span>}</div></div>}
  </main>

  {/* ── Right: one tray. Pick it in the plan (or the drawing), then divide it ── */}
  <aside className="modules" aria-label="Inside a tray">
   {levels.length > 1 && <div className="level-strip" role="group" aria-label="Levels">
    {levels.map((lv, i) => i === 0
     ? <button key={lv.id} type="button" className="level-pill mono" aria-pressed={activeLevel === 0} onClick={() => setActiveLevel(0)}>L1</button>
     : <span key={lv.id} className="level-pill-group" data-active={activeLevel === i || undefined}>
      <button type="button" className="level-pill mono" aria-pressed={activeLevel === i} onClick={() => setActiveLevel(i)}>L{i + 1}</button>
      <button type="button" className="level-del mono" title={`Delete Level ${i + 1}`} aria-label={`Delete Level ${i + 1}`} onClick={() => { removeLevel(i); }}>×</button>
     </span>)}
    <button type="button" className="level-pill add mono" title="Add another stacked layer with rods" onClick={addLevel}>+ L{levels.length + 1}</button>
   </div>}

   <div className="panel-scroll">
    <Group step={3} title="Inside a tray" aside={<div className="cov-actions">
     {hasUnevenGrid && <button type="button" className="text-btn" title="Make all columns and rows equally wide" onClick={resetEvenGrid}>Even sizes</button>}
     {activeLevel === 0 && excluded.length > 0 && <button type="button" className="text-btn" title="Put all deleted trays on Layer 1 back" onClick={() => { setExcluded([]); }}>Restore all</button>}
     {activeLevel > 0 && <>
      <span className="dim">Cover</span>
      <button type="button" className="text-btn" onClick={() => setUpperCoverage('full')}>Full</button>
      {rowsCount > 1 && <button type="button" className="text-btn" onClick={() => setUpperCoverage('back')}>Back</button>}
      {colsCount > 1 && <button type="button" className="text-btn" onClick={() => setUpperCoverage('left')}>Left</button>}
     </>}
    </div>}>
     {invalid && <p className="readout-note">Correct the sizes first.</p>}
     {!invalid && rowsCount > 0 && colsCount > 0 && <div className="space-grid" data-drawer={!shelf && levels.length === 1 && noOuter !== false || undefined} style={{ width: plan.width, height: plan.height, gridTemplateColumns: plan.columns.map(n => `minmax(0, ${n}fr)`).join(` ${PLAN_GAP}px `), gridTemplateRows: [...plan.rows].reverse().map(n => `minmax(0, ${n}fr)`).join(` ${PLAN_GAP}px `) }}>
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
          return <button key={id} type="button" className="sg-cell empty" disabled={!supported.has(id)} title={supported.has(id) ? 'Add this tray back' : 'Nothing below to hold it up'} onClick={() => restoreModule(activeLevel, id)}>+</button>;
         }
         const isSel = selectedSet.has(t.id);
         const pIdx = tilePlateIndex[`${t.level ?? 0}:${t.id}`], gIdx = activeGroups.findIndex(g => g.includes(t.id));
         return <button key={id} type="button" className="sg-cell" aria-pressed={isSel} data-weak={weakKeys.includes(trayKey(t)) || undefined} data-open-r={t.openEdges?.right || undefined} data-open-l={t.openEdges?.left || undefined} data-open-t={t.openEdges?.back || undefined} data-open-b={t.openEdges?.front || undefined} data-bare={openSidesOf(t).filter(side => !t.edges?.[side]).join(' ') || undefined} title={`${fmt(t.width)} × ${fmt(t.length)} mm · ${pIdx !== undefined ? `Plate ${pad(pIdx + 1)} · ` : ''}${gIdx >= 0 ? `Group ${gIdx + 1} · double-click for this tray only · ` : ''}Shift-click to select more`} onClick={e => pickOn(activeLevel, { id: t.id, part: null, additive: e.shiftKey || e.metaKey || e.ctrlKey, deeper: e.detail === 2 })}>
          {gIdx >= 0 && <span className="mono sg-group">G{gIdx + 1}</span>}
          {plan.w(c) >= 30 && plan.h(r) >= 24 && <span className="mono sg-plate">{t.index + 1}</span>}
          <MiniTile layout={t.layout} selected={isSel} radius={iconRadius(t.width, t.length)} />
          {plan.w(c) >= (plan.h(r) < 50 ? 82 : 52) && plan.h(r) >= 24 && <span className="mono sg-dim" data-tight={plan.h(r) < 50 || undefined}>{Math.round(t.width)}×{Math.round(t.length)}</span>}
         </button>;
        }
        if (!isSeamRow && isSeamCol) {
         const leftT = activeTileByRC.get(`${r}-${c}`), rightT = activeTileByRC.get(`${r}-${c + 1}`);
         if (!leftT || !rightT) return <span key={`gap:${gi}:${gj}`} className="sg-seam disabled" />;
         const k = seamKey('x', r, c), isAuto = !!leftT.autoOpenEdges?.right, isOpen = !!leftT.openEdges?.right;
         return <button key={k} type="button" className={`sg-seam v${isAuto && isOpen ? ' auto' : ''}`} data-picked={selectedSet.has(leftT.id) && selectedSet.has(rightT.id) || undefined} aria-pressed={isOpen} disabled={isAuto && isOpen} title={isAuto && isOpen ? 'Too big for your printer bed, so it prints in pieces that click together' : isOpen ? 'Split again' : 'Join these two trays'} onClick={() => toggleSeam(k)}><i /></button>;
        }
        const topT = activeTileByRC.get(`${r}-${c}`), botT = activeTileByRC.get(`${r - 1}-${c}`);
        if (!topT || !botT) return <span key={`gap:${gi}:${gj}`} className="sg-seam disabled" />;
        const k = seamKey('y', r - 1, c), isAuto = !!botT.autoOpenEdges?.back, isOpen = !!botT.openEdges?.back;
        return <button key={k} type="button" className={`sg-seam h${isAuto && isOpen ? ' auto' : ''}`} data-picked={selectedSet.has(topT.id) && selectedSet.has(botT.id) || undefined} aria-pressed={isOpen} disabled={isAuto && isOpen} title={isAuto && isOpen ? 'Too big for your printer bed, so it prints in pieces that click together' : isOpen ? 'Split again' : 'Join these two trays'} onClick={() => toggleSeam(k)}><i /></button>;
       });
      })}
     </div>}
     {currentSpace && <div className="space-callout">
      <span>Printed in {currentSpace.tiles.length} pieces that click together.</span>
      {spaceHasOffCenterJoint(currentSpace) && <button type="button" className="text-btn accent" title="Put the joint back in the middle" onClick={() => centerSpaceJoint(currentSpace)}>Centre the joint</button>}
     </div>}
    </Group>

    {current && <Group
     title={(levels.length > 1 ? `L${activeLevel + 1} · ` : '') + (activeSpace ? 'Joined tray' : multiSelect ? `${selectedUnitCount} trays` : `Tray ${current.index + 1}`)}
     aside={multiSelect
      ? (selectionInternalSeams.closed.length
       ? <button type="button" className="text-btn accent" onClick={() => setSelectionSeams(selectionInternalSeams.closed, true)}>Join them</button>
       : selectionInternalSeams.open.length
        ? <button type="button" className="text-btn" onClick={() => setSelectionSeams(selectionInternalSeams.open, false)}>Split them</button>
        : undefined)
      : <span className="group-aside mono">{mm(activeSpace ? activeSpace.width : current.width)} × {mm(activeSpace ? activeSpace.length : current.length)} mm</span>}
    >
     {(w => w && !multiSelect && <p className="weak-note">{w.state === 'falls' ? 'No rods under this tray: it would drop.' : `${w.rods === 1 ? 'Its only rod does' : `Its ${w.rods} rods do`} not surround its weight: it would tip over.`}</p>)(structure.weak.find(t => t.level === activeLevel && t.id === current.id))}
     {liveSelectedElement && <div className="space-callout">
      <span>{liveSelectedElement.kind === 'floor' ? 'Bottom' : liveSelectedElement.kind === 'divider' || liveSelectedElement.kind === 'space-divider' ? 'Divider' : liveSelectedElement.kind === 'seam-wall' ? 'Wall between two trays' : `${sideLabel(liveSelectedElement.side)} wall`} selected</span>
      <button type="button" className="text-btn danger" title="Delete selected element (Del / Backspace)" onClick={() => deleteElement(liveSelectedElement)}>Delete</button>
      <button type="button" className="icon-btn small" title="Deselect (Esc)" aria-label="Deselect element" onClick={() => setSelectedElement(null)}>×</button>
     </div>}
     {!multiSelect && (() => {
      const cellTiles = activeSpace ? activeSpace.tiles : [current];
      const hasRemovedOuter = cellTiles.some(t => t.layout.openWalls && t.layout.openWalls.length > 0);
      const hasRemovedFloor = cellTiles.some(t => t.layout.bottomless === true || (t.layout.bottomless === undefined && activeLevel === 0 && !!settings.bottomless));
      if (!hasRemovedOuter && !(hasRemovedFloor && !settings.bottomless)) return null;
      return <div className="space-callout">
       <span>{hasRemovedOuter && hasRemovedFloor && !settings.bottomless ? 'Walls and bottom removed' : hasRemovedOuter ? 'Wall removed' : 'Bottom removed'}</span>
       {hasRemovedOuter && <button type="button" className="text-btn accent" onClick={() => restoreCellElements('walls')}>Put walls back</button>}
       {hasRemovedFloor && !settings.bottomless && <button type="button" className="text-btn accent" onClick={() => restoreCellElements('floor')}>Put bottom back</button>}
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
      const sides = ([['left', '← Left'], ['right', 'Right →'], ['front', '↓ In front'], ['back', 'Behind ↑']] as const)
       .map(([side, label]) => ({ side, label, keys: sideSeams(side) }))
       .filter(x => x.keys.length > 0);
      if (!sides.length && !manualInternal.length) return null;
      return <div className="merge-bar">
       <span className="micro">Join with the tray</span>
       <div className="seam-toggles" role="group" aria-label="Join with a neighbour">
        {sides.map(({ side, label, keys }) => (
         <button key={side} type="button" className="seam-btn" title="Take out the wall between them" onClick={() => setSelectionSeams(keys, true)}>{label}</button>
        ))}
        {manualInternal.length > 0 && (
         <button type="button" className="seam-btn" title="Put the walls back" onClick={() => setSelectionSeams(manualInternal, false)}>Split again</button>
        )}
       </div>
      </div>;
     })()}

     {(selectedUnitCount > 1 || inGroup) && <div className="select-actions" role="group" aria-label="Selection">
      {selectedUnitCount > 1 && !wholeGroup && <button type="button" className="btn secondary small" title="Select and delete them together (Ctrl/⌘ G)" onClick={groupSelection}>Group</button>}
      {inGroup && <button type="button" className="btn secondary small" title="Ungroup (Ctrl/⌘ Shift G)" onClick={ungroupSelection}>Ungroup</button>}
     </div>}
     <div className="folds">
     {!multiSelect && (rz.zonesX.length > 1 || rz.zonesY.length > 1 || activeSpaceJoints.length > 0 || (activeSpace ? spaceDividerCount(activeSpace, 'x') + spaceDividerCount(activeSpace, 'y') > 0 : dividerPositions(current, 'x').length > 0 || dividerPositions(current, 'y').length > 0)) && <details className="mini-details">
      <summary><span>Exact sizes</span>{(customDividers || rz.hasAutoSplit || rz.hasCustomJointSplits) && <span className="dot-accent" />}</summary>
      <div className="mini-details-body">
       {(['width', 'length'] as const).map(axis => {
        const range = sizeRange(axis);
        if (range.count <= 1) return null;
        return <div className="slider-row" key={axis}>
         <div className="kv"><span>{axis === 'width' ? 'Tray width' : 'Tray length'}</span><span className="mono">{mm(range.value)}<i className="u">mm</i>{range.pieces > 1 ? ` · ${range.pieces} pcs` : ''}</span></div>
         <Range label={axis === 'width' ? 'Tray width' : 'Tray length'} min={range.min} max={range.max} value={range.value} onChange={n => resizeModule(axis, n)} />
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
          if (plan.limit) limited(plan.limit.message);
         }} />
        </div>;
       })}
       {activeSpace ? (['x', 'y'] as const).map(axis => {
        const isX = axis === 'x';
        const u0 = Math.min(...activeSpace.tiles.map(t => isX ? t.x : t.y));
        const coords = spaceDividerCoords(activeSpace, axis);
        return coords.length ? <div className="divider-list" key={axis}>
         {coords.map((c, i) => <SpaceDividerField key={`${activeLevel}-${activeSpace.id}-${axis}-${i}`} label={`${isX ? 'Vertical' : 'Horizontal'} ${i + 1}`} value={c - u0} origin={u0} plan={pos => planSpaceDivider(editCtx, activeSpace, axis, i, pos)} onCommit={patch => setLevelLayoutsAll(activeLevel, { ...(activeLv?.layouts || {}), ...patch })} onLimit={limited} />)}
        </div> : null;
       }) : (['x', 'y'] as const).map(axis => {
        const pos = dividerPositions(current, axis), size = axis === 'x' ? current.width : current.length;
        return pos.length ? <div className="divider-list" key={axis}>
         {pos.map((p, i) => <DividerField key={`${activeLevel}-${current.id}-${i}`} label={`${axis === 'x' ? 'Vertical' : 'Horizontal'} ${i + 1}`} value={p} size={size} plan={n => planDivider(editCtx, current, axis, i, n / size)} onCommit={setLayout} onLimit={limited} />)}
        </div> : null;
       })}
      </div>
     </details>}

     <details className="mini-details">
      <summary><span>More for {multiSelect ? 'these trays' : 'this tray'}</span></summary>
      <div className="mini-details-body acts">
       {!multiSelect && totalUnitCount > 1 && <button type="button" className="text-btn" onClick={applyToAllCells}>Divide all trays like this one</button>}
       {(hasSelectionDividers || multiSelect) && (customDividers || multiSelect) && <button type="button" className="text-btn" onClick={evenlyDivideSelection}>Space the dividers evenly</button>}
       {totalUnitCount > 1 && <button type="button" className="text-btn" onClick={() => applyPick(activeLevel, multiSelect ? { ids: unitIdsFor(current.id), part: null } : { ids: activeTiles.map(t => t.id), part: null })}>{multiSelect ? 'Select only one tray' : 'Select all trays'}</button>}
       {!multiSelect && activeLevel === 0 && (hasBottom
        ? <button type="button" className="text-btn" onClick={() => deleteElement({ kind: 'floor', tileId: current.id, level: activeLevel })}>Print this tray without a bottom</button>
        : <button type="button" className="text-btn" onClick={() => restoreCellElements('floor')}>Give this tray a bottom</button>)}
       {!multiSelect && activeLevel === 0 && noSides && (activeSpace ? activeSpace.tiles : [current]).some(t => !t.layout.openWalls && t.openSides?.length) && <button type="button" className="text-btn" onClick={() => restoreCellElements('walls')}>Give this tray its outer walls</button>}
       {!multiSelect && activeLevel === 0 && noSides && (activeSpace ? activeSpace.tiles : [current]).some(t => t.layout.openWalls) && <button type="button" className="text-btn" onClick={() => restoreCellElements('sides')}>Print this tray without outer walls</button>}
       {!multiSelect && <button type="button" className="text-btn" disabled={invalid} onClick={saveTray}>Download as STL</button>}
       <button type="button" className="text-btn danger" title="Del / Backspace" onClick={deleteSelection}>{wholeGroup ? 'Delete the group' : selectedUnitCount > 1 ? `Delete ${selectedUnitCount} trays` : 'Delete this tray'}</button>
      </div>
     </details>
     </div>
    </Group>}
   </div>

   <div className="title-block docked mono" role="group" aria-label="Drawing title block">
    <div className="tb-cell" data-span="2" data-first><span>Size, mm</span><b>{fmt(settings.width)} × {fmt(settings.length)} × {fmt(stackH)}</b></div>
    <div className="tb-cell"><span>Trays</span><b>{tiles.length}</b></div>
    <div className="tb-cell" title="How many times you print"><span>Prints</span><b>{plates.length || '—'}</b></div>
    {levels.length > 1 && <><div className="tb-cell" data-span="2" data-first><span>Layers</span><b>{levels.length}</b></div>
    <div className="tb-cell" data-span="2"><span>Rods</span><b>{rods.length || '—'}</b></div></>}
   </div>
   {next}
  </aside>
 </>;
}
