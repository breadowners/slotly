import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { type Layout, type Settings, type Tile } from './geometry';
import { type Connection } from './connections';
import { type Printer } from './printers';
import { followFinish, finishable } from './finish';
import { totalStackHeight, type LevelData, type OpenSeamJoint, type RodPart } from './levels';
import { fmt } from './ui';
import { useAppState } from './appState';
import { ViewportEngine, type ElementSelection, type EngineHooks, type PickClick, type Theme, type View } from './viewportEngine';

export type { Theme, ElementSelection, PickClick };
type Props = {
 settings: Settings; tiles: Tile[]; selected: string; selectedIds?: string[]; selectedElement?: ElementSelection | null;
 /** A drag began on this module. */ onSelect: (id: string, level?: number) => void;
 /** Click on a tray (null: on empty space). */ onPick?: (click: PickClick | null) => void;
 color: string; connection: Connection; openJoint?: OpenSeamJoint; rods?: RodPart[]; levels?: LevelData[]; activeLevel?: number; /** Trays that would not stay up. */ weak?: string[];
 theme: Theme; printer: Printer;
 editable?: boolean; readOnly?: boolean;
 onLimit?: (message: string) => void;
 onScale?: (text: string) => void;
 children?: ReactNode;
};
type Label = HTMLDivElement | null;
declare global { interface Window { __slotlyViewport?: { handles: () => ReturnType<ViewportEngine['handleScreens']>; state: () => ReturnType<ViewportEngine['testState']>; project: ViewportEngine['project']; look: ViewportEngine['look'] } } }

/** Click-to-edit floating dimension label anchored on a 3D dimension line. */
function EditableDimChip({ aside, chipRef, value, name, title, ariaLabel, onCommit }: {
 /** Stands left of its line, clear of the trays. */ aside?: boolean;
 chipRef: (el: HTMLDivElement | null) => void;
 value: number; /** Said before the figure when two sizes could be mixed up. */ name?: string; title: string; ariaLabel: string;
 onCommit: (next: number) => void;
}) {
 const [editing, setEditing] = useState(false);
 const [draft, setDraft] = useState('');
 const inputRef = useRef<HTMLInputElement>(null);

 useEffect(() => {
  if (editing) {
   inputRef.current?.focus();
   inputRef.current?.select();
  }
 }, [editing]);

 const start = () => {
  setDraft(Number.isFinite(value) ? String(Number(value.toFixed(1))) : '');
  setEditing(true);
 };
 const commit = () => {
  setEditing(false);
  const n = Number(draft.trim());
  if (Number.isFinite(n) && n > 0 && Math.abs(n - value) > 1e-6) onCommit(n);
 };
 const cancel = () => setEditing(false);

 return <div
  ref={chipRef}
  className={`dim-chip dim-label mono editable${editing ? ' editing' : ''}${aside ? ' aside' : ''}`}
  title={`${title} — click to edit`}
  onPointerDown={e => e.stopPropagation()}
  onClick={e => { e.stopPropagation(); if (!editing) start(); }}
 >
  {editing ? (
   <input
    ref={inputRef}
    className="dim-input mono"
    type="number"
    inputMode="decimal"
    step="1"
    aria-label={ariaLabel}
    value={draft}
    onChange={e => setDraft(e.target.value)}
    onBlur={commit}
    onKeyDown={e => {
     e.stopPropagation();
     if (e.key === 'Enter') commit();
     else if (e.key === 'Escape') cancel();
    }}
   />
  ) : (
   <button type="button" className="dim-btn mono" aria-label={`Edit ${ariaLabel}: ${fmt(value)} mm`} onClick={e => { e.stopPropagation(); start(); }}>
    {name && <small>{name}</small>}{fmt(value)}
   </button>
  )}
 </div>;
}

export default function Viewport({ settings, tiles, selected, selectedIds, selectedElement, onSelect, onPick, color, connection, openJoint, rods = [], levels = [], activeLevel = 0, weak, theme, printer, editable = false, readOnly = false, onLimit, onScale, children }: Props) {
 const app = useAppState();
 const mount = useRef<HTMLDivElement>(null), callouts = useRef<HTMLDivElement>(null), rulers = useRef<HTMLCanvasElement>(null), scaleText = useRef<HTMLSpanElement>(null), engine = useRef<ViewportEngine | null>(null);
 const labels = useRef<{ width: Label; length: Label; height: Label; drawer: Label; bed: Label }>({ width: null, length: null, height: null, drawer: null, bed: null }), axes = useRef<SVGSVGElement>(null);
 const [view, setView] = useState<View>('3d'), [exploded, setExploded] = useState(false), [dimensions, setDimensions] = useState(!readOnly), [bed, setBed] = useState(false), [showDrawer, setShowDrawer] = useState(!readOnly), [showPlates, setShowPlates] = useState(false), [more, setMore] = useState(false), [isolateLevel, setIsolateLevel] = useState(false), [failed, setFailed] = useState(false);
 const platePartCounts = useMemo(() => {
  const counts: Record<number, number> = {};
  for (const plate of app.plates) counts[plate.index] = plate.parts.filter(p => p.kind === 'module').length;
  return counts;
 }, [app.plates]);
 const bedValid = [printer.width, printer.length, printer.height].every(n => Number.isFinite(n) && n > 0), showBed = bed && bedValid;
 const multiLevel = levels.length > 1, shelf = settings.place === 'shelf', place = shelf ? 'Shelf' : 'Drawer';
 const displayHeight = multiLevel ? totalStackHeight(levels) : settings.height;
 useEffect(() => { if (!multiLevel && isolateLevel) setIsolateLevel(false); }, [multiLevel, isolateLevel]);
 const live = useRef({ app, onSelect, onPick, onLimit, onScale }); live.current = { app, onSelect, onPick, onLimit, onScale };
 useEffect(() => {
  const host = mount.current; if (!host) return;
  const hooks: EngineHooks = {
   select: (id, level) => live.current.onSelect(id, level),
   pick: click => live.current.onPick?.(click),
   context: () => {
    const a = live.current.app, lv = a.levels[a.activeLevel];
    return {
     settings: lv && a.activeLevel > 0 ? { ...a.settings, height: lv.height } : a.settings,
     layouts: lv ? lv.layouts : a.layouts,
     connection: a.connection,
     printer: a.printer,
     openJoint: a.openJoint,
     openSeams: a.openSeams,
     upperLevels: a.upperLevels,
     rodConfig: a.rodConfig,
     excluded: a.excluded,
     level: a.activeLevel,
     base: { settings: a.settings, layouts: a.layouts },
    };
   },
   begin: () => live.current.app.beginGesture(), end: commit => live.current.app.endGesture(commit),
   setSizes: (axis, sizes) => { const a = live.current.app; a.editLayerGrid(a.activeLevel, { [axis === 'x' ? 'zoneWidths' : 'zoneLengths']: sizes }); },
   setFootprint: grid => { const a = live.current.app; a.editLayerGrid(a.activeLevel, grid); },
   setJointSplit: (key, fractions) => {
    const a = live.current.app, own = a.levels[a.activeLevel]?.grid;
    a.editLayerGrid(a.activeLevel, { jointSplits: { ...((own ? own.jointSplits : a.settings.jointSplits) || {}), [key]: fractions } });
   },
   setSpaceLayouts: (patch, level) => {
    const a = live.current.app, lvIdx = level ?? a.activeLevel;
    a.setLevelLayoutsAll(lvIdx, { ...(a.levels[lvIdx]?.layouts || {}), ...patch });
   },
   setLayout: (id, layout, level) => {
    const a = live.current.app, lvIdx = level ?? a.activeLevel;
    const lvTiles = a.levelTiles[lvIdx] || [];
    const tile = lvTiles.find(t => t.id === id);
    const space = tile && (a.spaces[lvIdx] || []).find(sp => sp.tileIds.includes(id));
    if (!tile || !space) { a.setLevelLayout(lvIdx, id, layout); return; }
    // Sync moved divider across aligned tiles in the same merged space so continuous dividers move together!
    const nextMap: Record<string, Layout> = { ...(a.levels[lvIdx]?.layouts || {}), [id]: layout };
    const xChanged = JSON.stringify(layout.xs) !== JSON.stringify(tile.layout.xs);
    const yChanged = JSON.stringify(layout.ys) !== JSON.stringify(tile.layout.ys);
    for (const other of space.tiles) {
     if (other.id === id) continue;
     if (yChanged && Math.abs(other.y - tile.y) < 1e-4 && Math.abs(other.length - tile.length) < 1e-4 && other.layout.rows === layout.rows && layout.ys) {
      nextMap[other.id] = { ...other.layout, ys: [...layout.ys] };
     }
     if (xChanged && Math.abs(other.x - tile.x) < 1e-4 && Math.abs(other.width - tile.width) < 1e-4 && other.layout.columns === layout.columns && layout.xs) {
      nextMap[other.id] = { ...other.layout, xs: [...layout.xs] };
     }
    }
    a.setLevelLayoutsAll(lvIdx, nextMap);
   },
   limited: message => live.current.onLimit?.(message),
   labels: () => labels.current, axes: () => axes.current, callouts: () => callouts.current,
   rulers: () => rulers.current,
   scale: text => { if (scaleText.current) scaleText.current.textContent = text === 'NTS' ? '' : `Scale ${text}`; live.current.onScale?.(text); },
  };
  const e = ViewportEngine.create(host, hooks);
  if (!e) { setFailed(true); return; }
  engine.current = e;
  if (!readOnly && import.meta.env.DEV) window.__slotlyViewport = { handles: () => e.handleScreens(), state: () => e.testState(), project: (x, y, z) => e.project(x, y, z), look: (eye, at) => e.look(eye, at) };
  return () => { e.dispose(); engine.current = null; if (!readOnly && import.meta.env.DEV) delete window.__slotlyViewport; };
 }, []);
 useEffect(() => {
  engine.current?.update({ settings, tiles, selected, selectedIds, selectedElement, color, connection, openJoint, rods, levels, activeLevel, isolateLevel, weak, theme, printer, showBed, showDrawer, exploded, view, editable, dimensions, showPlates, tilePlateIndex: app.tilePlateIndex, platePartCounts });
 }, [settings, tiles, selected, selectedIds, selectedElement, color, connection, openJoint, rods, levels, activeLevel, isolateLevel, weak, theme, printer, showBed, showDrawer, exploded, view, editable, dimensions, showPlates, app.tilePlateIndex, platePartCounts, failed]);
 const chip = (name: keyof typeof labels.current) => (el: HTMLDivElement | null) => { labels.current[name] = el; };
 const pick = (v: View) => { setView(v); if (v === 'top') engine.current?.top(); else engine.current?.reset(); };
 const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';

 const commitDim = (dim: 'width' | 'length' | 'height' | 'drawer', next: number) => {
  if (dim === 'drawer') { app.setSettings(s => ({ ...s, drawerHeight: next })); return; }
  if (dim === 'width') {
   app.setSettings(s => ({ ...s, width: next, columnWidths: undefined, zoneWidths: undefined, jointSplits: undefined }));
  } else if (dim === 'length') {
   app.setSettings(s => ({ ...s, length: next, rowLengths: undefined, zoneLengths: undefined, jointSplits: undefined }));
  } else if (!multiLevel) {
   app.setSettings(s => {
    const updated = { ...s, height: next };
    return { ...updated, finish: followFinish(finishable(s) ? s : updated, updated, app.tiles, app.connection) };
   });
  } else {
   // Multi-level: adjust the active level's height so total stacked height equals `next`
   const delta = next - displayHeight;
   const targetLv = levels[activeLevel] || levels[levels.length - 1];
   const newH = Math.max(5, Number((targetLv.height + delta).toFixed(1)));
   if (targetLv.index === 0) {
    app.setSettings(s => {
     const updated = { ...s, height: newH };
     return { ...updated, finish: followFinish(finishable(s) ? s : updated, updated, app.tiles, app.connection) };
    });
   } else {
    app.updateUpperLevel(targetLv.index, { height: newH });
   }
  }
 };

 return <div className="viewport" data-view={view}>
  <div ref={mount} className="three-mount" aria-label="Interactive 3D drawer organizer preview" />
  {failed && <div className="webgl-error"><strong>3D preview unavailable</strong><span>This browser has no WebGL. Configuration and exports still work.</span></div>}
  {dimensions && <>
   <EditableDimChip chipRef={chip('width')} value={settings.width} title={shelf ? 'Width of the space (mm)' : 'Drawer inside width (mm)'} ariaLabel={`${place} width`} onCommit={n => commitDim('width', n)} />
   <EditableDimChip chipRef={chip('length')} value={settings.length} title={shelf ? 'Length of the space (mm)' : 'Drawer inside length (mm)'} ariaLabel={`${place} length`} onCommit={n => commitDim('length', n)} />
   <EditableDimChip chipRef={chip('height')} value={displayHeight} name={showDrawer && !shelf ? 'Trays' : undefined} title={multiLevel ? 'Total stacked height (mm)' : 'Tray height (mm)'} ariaLabel="Tray height" onCommit={n => commitDim('height', n)} />
   {showDrawer && !shelf && <EditableDimChip aside chipRef={chip('drawer')} value={settings.drawerHeight} name="Drawer" title="Drawer inside height (mm)" ariaLabel="Drawer height" onCommit={n => commitDim('drawer', n)} />}
  </>}
  {showBed && <div ref={chip('bed')} className="dim-chip mono bed-chip">{printer.name} · {fmt(printer.width)} × {fmt(printer.length)} × {fmt(printer.height)}</div>}
  <div ref={callouts} className="vp-callouts" aria-live="polite" />
  <canvas ref={rulers} className="vp-rulers" hidden aria-hidden="true" />
  <div className="vp-toolbar">
   <div className="vp-group" role="group" aria-label="Camera view"><button aria-label="3D view" aria-pressed={view === '3d'} onClick={() => pick('3d')}>3D</button><button aria-label="Top view" aria-pressed={view === 'top'} onClick={() => pick('top')}>Top</button></div>
   <div className="vp-group" role="group" aria-label="What to show">
    <button className="vp-show" aria-expanded={more} onClick={() => setMore(!more)} title="Choose what the drawing shows">Show {more ? '−' : '+'}</button>
    {more && <>
     <button aria-pressed={showDrawer} onClick={() => setShowDrawer(!showDrawer)}>{place}</button>
     {!readOnly && <><button aria-pressed={dimensions} onClick={() => setDimensions(!dimensions)}>Sizes</button>
     <button aria-pressed={showPlates} onClick={() => setShowPlates(!showPlates)} title="The print plate each tray is on">Plate numbers</button></>}
     <button aria-pressed={showBed} disabled={!bedValid} onClick={() => setBed(!bed)} title="How much your printer can print at once">Printer bed</button>
     <button aria-pressed={exploded} onClick={() => setExploded(!exploded)} title="Move the trays apart">Pull apart</button>
     {multiLevel && <button aria-pressed={isolateLevel} onClick={() => setIsolateLevel(!isolateLevel)} title="Show only the chosen layer">Only L{activeLevel + 1}</button>}
    </>}
   </div>
   {!readOnly && <div className="vp-group" role="group" aria-label="History"><button aria-label="Undo" title={`Undo (${mod}Z)`} disabled={!app.canUndo} onClick={app.undo}>Undo</button><button aria-label="Redo" title={`Redo (${mod === '⌘' ? '⇧⌘Z' : 'Ctrl+Y'})`} disabled={!app.canRedo} onClick={app.redo}>Redo</button></div>}
  </div>
  <div className="vp-strip">
   <div className="vp-hint">{editable && !exploded ? <><span>Click a tray to change it</span><span>Drag a wall to move it</span><span>Drag beside it to turn the view</span></> : <><span>Drag to turn the view</span><span>Scroll to zoom</span></>}</div>
   <div className="vp-readout mono">{readOnly && <span>{fmt(settings.width)} × {fmt(settings.length)} × {fmt(displayHeight)}<i>mm</i></span>}<span ref={scaleText} /></div>
   <div className="vp-zoom"><button title="Zoom in" aria-label="Zoom in" onClick={() => engine.current?.zoom(0.85)}>+</button><button title="Zoom out" aria-label="Zoom out" onClick={() => engine.current?.zoom(1.15)}>−</button><button className="fit" title="Fit to view" aria-label="Fit to view" onClick={() => pick(view)}>Fit</button></div>
  </div>
  <div className="vp-foot">
   <svg ref={axes} className="vp-axes" width="56" height="56" aria-hidden="true">{(['x', 'y', 'z'] as const).map(a => <g key={a} className={`axis-${a}`}><line className={`ax-${a}`} x1="28" y1="28" x2="28" y2="28" /><text className={`at-${a}`} textAnchor="middle">{a.toUpperCase()}</text></g>)}<circle cx="28" cy="28" r="1.5" /></svg>
  </div>
  {children}
 </div>;
}
