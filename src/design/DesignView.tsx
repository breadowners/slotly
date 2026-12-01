/** Design workspace: drawer, modules, joints and printer. Edits the shared design in appState. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import Viewport from '../Viewport';
import { defaults, makeTiles, layoutFits, binarySTL, tileVolume, withDivisions, dividerPositions, MAX_FLARE, type Settings, type Layout, type Tile } from '../geometry';
import { axisLimits, defaultConnection, jointCount, connectionErrors, moduleGrid, JOINT_LIMITS, type Connection } from '../connections';
import { printPack, plateSVG, printPackName } from '../printing';
import { PRINTERS, BED_MARGIN, PART_GAP, bedLimits, customPrinter, maxTileFor, printerErrors, printerLabel } from '../printers';
import { parseProject } from '../project';
import { planDivider, type DividerPlan } from '../drag';
import { BuildVolume, DimField, DrawingDefs, Footprint, HeightBudget, MiniTile, NumField, PlateBars, Range, Stepper, TitleBlock, fmt, mm, pad } from '../ui';
import { COLORS, useAppState } from '../appState';
import { FlareSection } from '../drawings';
import FinishPanel from './FinishPanel';
import { finishName, finishable, followFinish, resolveFinish } from '../finish';
import { StatusbarSlot, TopbarSlot, useViewActive } from '../shell';

const JOINTS = [{ type: 'none', title: 'None', description: 'Freestanding trays. Drop in, rearrange freely.' }, { type: 'dovetail', title: 'Slide-fit dovetail', description: 'Flared tabs lock sideways. Join from above.' }, { type: 'tongue', title: 'Tongue & slot', description: 'Straight tabs align trays. Pull apart sideways.' }] as const;
const plural = (n: number, word: string) => `${fmt(n)} ${word}${n === 1 ? '' : 's'}`;
const PRESETS: Layout[] = [{ columns: 1, rows: 1, split: 50 }, { columns: 1, rows: 2, split: 50 }, { columns: 2, rows: 2, split: 50 }, { columns: 1, rows: 3, split: 50 }, { columns: 2, rows: 3, split: 50 }];
export const INSPIRATION = 'https://www.printables.com/model/376225-catch-all-trays-desk-organizer';
export function download(data: Uint8Array | string, name: string, type: string) { const blob = new Blob([typeof data === 'string' ? data : new Uint8Array(data)], { type }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
/**
 * Divider position field. A value inside the physical range commits as you type; while typing past it the draft is
 * kept, and on blur / Enter the closest valid position is committed (the same limit as a drag, reported the same way).
 */
function DividerField({ label, value, size, plan, onCommit, onLimit }: { label: string; value: number; size: number; plan: (mm: number) => DividerPlan; onCommit: (l: Layout) => void; onLimit: (message: string) => void }) {
 const [draft, setDraft] = useState<number | null>(null), box = useRef<HTMLDivElement>(null);
 const commit = (n: number) => { const p = plan(n); onCommit(p.layout); if (p.limit) onLimit(p.limit.message); setDraft(null); };
 const change = (n: number) => {
  if (!Number.isFinite(n)) { setDraft(n); return; }
  const p = plan(n);
  if (!p.limit && Math.abs(p.fraction * size - n) < 1e-6) { onCommit(p.layout); setDraft(null); }
  else if (box.current?.contains(document.activeElement)) setDraft(n); // still typing
  else commit(n); // label scrub: clamp now
 };
 return <div ref={box} onBlur={() => { if (draft !== null && Number.isFinite(draft)) commit(draft); else setDraft(null); }} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLElement).blur?.(); }}>
  <NumField label={label} value={draft ?? Number(value.toFixed(2))} min={0} step={0.5} hint="Divider center from the module's outer face; drag it in the 3D view too" onChange={change} />
 </div>;
}
const Section = ({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) => <section className="section"><header className="section-head"><h3 className="micro">{title}</h3>{aside}</header>{children}</section>;

export default function DesignView() {
 const { printer, settings, layouts, connection, color, setSettings, setLayouts, setConnection, setColor, choosePrinter, loadProject, tiles, errors: allErrors, invalid, plates, plateFill, project, theme, notify, undo, redo, projectName } = useAppState();
 const active = useViewActive(), [flash, setFlash] = useState(''), [scale, setScale] = useState('NTS');
 const [selected, setSelected] = useState('0-0'), [tab, setTab] = useState<'geometry' | 'joints' | 'printer'>('geometry');
 const [exportOpen, setExportOpen] = useState(false), [helpOpen, setHelpOpen] = useState(false), [exportScope, setExportScope] = useState('all');
 const input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
 const tileLimit = maxTileFor(printer);
 const current = tiles.find(t => t.id === selected) || tiles[0];
 const previewState = useRef({ settings: defaults, tiles: makeTiles(defaults), connection: defaultConnection });
 if (!invalid) previewState.current = { settings, tiles, connection };
 const compartments = tiles.reduce((n, t) => n + t.layout.rows * t.layout.columns, 0), volume = useMemo(() => invalid ? 0 : tiles.reduce((n, t) => n + tileVolume(t, settings, connection), 0) / 1000, [tiles, settings, connection, invalid]);
 useEffect(() => { if (!exportOpen && !helpOpen) return; const listener = (e: KeyboardEvent) => { if (e.key === 'Escape') { setExportOpen(false); setHelpOpen(false); } }; window.addEventListener('keydown', listener); return () => window.removeEventListener('keydown', listener); }, [exportOpen, helpOpen]);
 // A drag released past a limit shows its reason in the status bar for a few seconds (the toast says it too).
 useEffect(() => { if (!flash) return; const timer = setTimeout(() => setFlash(''), 6000); return () => clearTimeout(timer); }, [flash]);
 // ⌘Z / Ctrl+Z undo, ⇧⌘Z / Ctrl+Y redo, while Design is the visible workspace. Text fields keep their own undo.
 useEffect(() => {
  if (!active || exportOpen || helpOpen) return;
  const onKey = (e: KeyboardEvent) => {
   if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
   const k = e.key.toLowerCase(), isRedo = k === 'z' && e.shiftKey || k === 'y' && e.ctrlKey && !e.metaKey;
   if (k !== 'z' && !isRedo || (e.target as HTMLElement | null)?.closest?.('input[type="text"], input[type="search"], textarea, [contenteditable="true"]')) return;
   e.preventDefault(); if (isRedo) redo(); else undo();
  };
  window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
 }, [active, exportOpen, helpOpen, undo, redo]);
 // Keep the selected row visible when a tray is picked in the 3D view (desktop panels scroll independently).
 // Scroll the list itself (scrollIntoView would also move the browser's sequential-focus start point to the row,
 // so the first Tab after load would skip the top bar and inspector).
 useEffect(() => {
  const box = list.current, row = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
  if (!box || !row || box.scrollHeight <= box.clientHeight) return;
  const top = row.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop, bottom = top + row.offsetHeight;
  if (top < box.scrollTop) box.scrollTop = top; else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
 }, [current?.id]);
 // A preset finish (or a full-round top) follows wall, base and height edits; the last finishable design is the
 // reference while a field is mid-edit (empty or out of range).
 const finishRef = useRef(settings); if (finishable(settings)) finishRef.current = settings;
 const update = (key: keyof Settings, value: number) => setSettings(s => {
  const next = { ...s, [key]: value, ...(['width', 'length', 'maxTile', 'gap', 'clearance'].includes(key) ? { columnWidths: undefined, rowLengths: undefined } : {}) };
  return key === 'wall' || key === 'base' || key === 'height' ? { ...next, finish: followFinish(finishable(s) ? s : { ...finishRef.current, finish: s.finish }, next, tiles, connection) } : next;
 });
 const updateConnection = (value: Partial<Connection>) => { setConnection(c => ({ ...c, ...value })); if (value.type !== undefined || value.depth !== undefined) setSettings(s => ({ ...s, columnWidths: undefined, rowLengths: undefined })); };
 const grid = moduleGrid(settings, connection, printer), limits = axisLimits(settings, printer, connection), bed = bedLimits(printer);
 const bodyLimit = (axis: 'width' | 'length') => axis === 'width' ? grid.maxWidth : grid.maxLength;
 const setLayout = (next: Layout) => { if (current) setLayouts(l => ({ ...l, [current.id]: next })); };
 /** Every count whose compartments keep the minimum opening; the bound is physical, not a fixed cap. */
 const divisionOptions = (key: 'columns' | 'rows') => current ? Array.from({ length: Math.max(current.layout[key], Math.floor((key === 'columns' ? current.width : current.length) / (2 * settings.wall + 2)) + 1) }, (_, i) => i + 1).filter(n => n === current.layout[key] || layoutFits({ ...current, layout: withDivisions(current.layout, key === 'columns' ? 'x' : 'y', n) }, settings)) : [1];
 const customDividers = !!current && (current.layout.xs !== undefined || current.layout.ys !== undefined || current.layout.split !== undefined && current.layout.split !== 50 && current.layout.columns === 2);
 const flare = settings.flare ?? 0, flareInset = settings.height * Math.tan(Math.min(MAX_FLARE, Math.max(0, flare)) * Math.PI / 180);
 /** Joints per edge: every count that passes the edge-room and corner checks for the current modules. */
 const countOptions = useMemo(() => {
  if (connection.type === 'none' || !tiles.length) return [connection.count];
  const ok: number[] = [];
  for (let n = 1; n <= 200 && !connectionErrors(settings, { ...connection, count: n }, tiles, printer).length; n++) ok.push(n);
  return ok.includes(connection.count) ? ok : [...ok, connection.count].sort((a, b) => a - b);
 }, [settings, connection, tiles, printer]);
 const resizeModule = (axis: 'width' | 'length', value: number) => {
  if (!current) return;
  const group = axis === 'width' ? tiles.filter(t => t.row === 0) : tiles.filter(t => t.column === 0);
  const idx = axis === 'width' ? current.column : current.row;
  const total = group.reduce((n, t) => n + t[axis], 0);
  const sizes = group.map((_, i) => i === idx ? value : (total - value) / (group.length - 1));
  if (sizes.some(n => !Number.isFinite(n) || n < 20 - 0.001 || n > bodyLimit(axis) + 0.001)) return;
  setSettings(s => ({ ...s, [axis === 'width' ? 'columnWidths' : 'rowLengths']: sizes }));
 };
 const sizeRange = (axis: 'width' | 'length') => {
  const group = axis === 'width' ? tiles.filter(t => t.row === 0) : tiles.filter(t => t.column === 0);
  const total = group.reduce((n, t) => n + t[axis], 0), count = group.length;
  return { min: Math.ceil(Math.max(20, total - (count - 1) * bodyLimit(axis)) * 10) / 10, max: Math.floor(Math.min(bodyLimit(axis), total - (count - 1) * 20) * 10) / 10, count };
 };
 const saveProject = () => { download(JSON.stringify(project, null, 2), `${projectName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'my-drawer'}.slotly.json`, 'application/json'); notify('Project saved.'); };
 const importProject = async (file: File) => { try { loadProject(parseProject(JSON.parse(await file.text()))); setSelected('0-0'); notify('Project opened.'); } catch { notify('Could not open this file. Choose a valid Slotly project.', 'error'); } };
 const startFresh = () => { setSettings(printerErrors(printer).length ? defaults : { ...defaults, maxTile: tileLimit }); setLayouts({}); setConnection(defaultConnection); setSelected('0-0'); notify('Default dimensions restored.'); };
 const exportFiles = () => {
  if (allErrors.length || !current) return;
  const name = (t: Tile) => `module-${pad(t.index + 1)}_${mm(t.width)}x${mm(t.length)}x${settings.height}mm.stl`;
  if (exportScope === 'selected') download(binarySTL(current, settings, connection), name(current), 'model/stl');
  else download(printPack(plates, tiles, settings, connection, project, printer), printPackName(printer), 'application/zip');
  setExportOpen(false); notify(exportScope === 'all' ? `${plates.length} print ${plates.length === 1 ? 'plate' : 'plates'} downloaded.` : 'Module STL downloaded.');
 };
 const columns = tiles.filter(t => t.row === 0).length, joints = jointCount(tiles, connection);
 const heightMax = Number.isFinite(settings.drawerHeight) ? Math.min(settings.drawerHeight - 1, printer.height) : printer.height;
 /** Icon corner radius: the finish's corner to the icon's scale, at least 1.5 px so a rounded module reads as rounded. */
 const corner = resolveFinish(settings).corner, iconRadius = (w: number, l: number) => corner > 0 ? Math.min(8, Math.max(1.5, corner / Math.min(w, l) * 20)) : 0;
 const tallest = tiles.length ? tiles.reduce((a, t) => t.width * t.length > a.width * a.length ? t : a) : { width: limits.x, length: limits.y };

 const geometryTab = <>
  <Section title="Drawer" aside={<span className="section-aside mono">inside</span>}>
   <DimField label="Width" value={settings.width} min={20} max={2000} grow onChange={n => update('width', n)} />
   <DimField label="Length" value={settings.length} min={20} max={2000} grow onChange={n => update('length', n)} />
   <DimField label="Internal height" value={settings.drawerHeight} min={6} max={500} grow onChange={n => update('drawerHeight', n)} />
  </Section>
  <Section title="Organizer">
   <DimField label="Organizer height" value={settings.height} min={5} max={heightMax} onChange={n => update('height', n)}><HeightBudget height={settings.height} drawer={settings.drawerHeight} printer={printer} /></DimField>
   <NumField label="Wall thickness" value={settings.wall} min={0.8} step={0.2} onChange={n => update('wall', n)} />
   <NumField label="Base thickness" value={settings.base} min={0.6} step={0.2} onChange={n => update('base', n)} />
  </Section>
  <Section title="Perimeter" aside={<span className="section-aside mono">{flare ? `${fmt(flare)}° flare` : 'vertical'}</span>}>
   <DimField label="Flare angle" value={flare} min={0} max={MAX_FLARE} step={0.5} unit="°" onChange={n => update('flare', n)} />
   <FlareSection settings={settings} />
   <p className="readout-note">Every drawer-facing wall leans out by this angle. The top keeps its footprint; the base steps in {fmt(Number.isFinite(flareInset) ? flareInset : 0)} mm. Over {MAX_FLARE}° the overhang needs supports.</p>
  </Section>
  <Section title="Finish" aside={<span className="section-aside mono">{finishName(settings, previewState.current.tiles, connection)}</span>}>
   <FinishPanel settings={settings} setSettings={setSettings} tiles={previewState.current.tiles} connection={connection} onLimit={setFlash} />
  </Section>
  <Section title="Fit">
   <NumField label="Edge clearance" value={settings.clearance} min={0} step={0.2} onChange={n => update('clearance', n)} hint="Gap to the drawer wall on each side" />
   <NumField label="Module gap" value={settings.gap} min={0} step={0.1} onChange={n => update('gap', n)} hint="Space between neighboring trays" />
   <DimField label="Maximum tile size" value={settings.maxTile} min={20} max={tileLimit} step={1} onChange={n => update('maxTile', n)} />
   <Footprint settings={settings} tiles={tiles} limits={limits} bed={bed} printer={printer} />
  </Section>
  <Section title="Material" aside={<span className="section-aside">{COLORS.find(c => c.hex === color)?.name}</span>}>
   <div className="swatches" role="group" aria-label="Preview material">{COLORS.map(c => <button key={c.hex} title={`${c.name} · ${c.hex}`} aria-label={c.name} aria-pressed={color === c.hex} style={{ '--swatch': c.hex } as React.CSSProperties} onClick={() => setColor(c.hex)}><i /><span>{c.name}</span></button>)}</div>
   <p className="readout-note">Display only. Select the real filament in the slicer.</p>
  </Section>
 </>;
 const jointsTab = <>
  <Section title="Connection" aside={connection.type !== 'none' ? <span className="section-aside mono">{joints} joints</span> : undefined}>
   <div className="radio-list" role="radiogroup" aria-label="Connection type">{JOINTS.map(c => <button key={c.type} role="radio" aria-checked={connection.type === c.type} className="radio-row" onClick={() => updateConnection({ ...defaultConnection, type: c.type })}><span className="radio" /><span><strong>{c.title}</strong><small>{c.description}</small></span></button>)}</div>
  </Section>
  {connection.type !== 'none' ? <Section title="Joint">
   <div className="joint-sketch"><svg viewBox="0 0 220 96" aria-label={connection.type === 'dovetail' ? 'Dovetail tab and matching recessed socket' : 'Straight tongue and matching slot'}><DrawingDefs id="joint" /><path className="js-socket" d={connection.type === 'dovetail' ? 'M110 18H190V78H110V62L134 70V26L110 34Z' : 'M110 18H190V78H110V64H134V32H110Z'} /><path className="js-tab" fill="url(#joint-hatch)" d={connection.type === 'dovetail' ? 'M30 18H100V36H110L130 30V66L110 60H100V78H30Z' : 'M30 18H100V36H130V60H100V78H30Z'} /><text x="64" y="91" textAnchor="middle">tab</text><text x="160" y="91" textAnchor="middle">socket</text></svg></div>
   <NumField label="Joint width" value={connection.width} min={JOINT_LIMITS.width.min} step={0.5} onChange={n => updateConnection({ width: n })} />
   <NumField label="Joint depth" value={connection.depth} min={JOINT_LIMITS.depth.min} step={0.2} onChange={n => updateConnection({ depth: n })} />
   <div className="field"><label className="field-label static" htmlFor="joint-count">Joints per edge</label><select id="joint-count" className="select" aria-label="Joints per shared edge" value={connection.count} onChange={e => updateConnection({ count: +e.target.value })}>{countOptions.map(n => <option key={n} value={n}>{n}</option>)}</select></div>
   <NumField label="Fit clearance" value={connection.tolerance} min={JOINT_LIMITS.tolerance.min} step={0.05} onChange={n => updateConnection({ tolerance: n })} hint="Gap between tab and socket" />
   <ol className="notes"><li>Tabs and sockets print as part of each tray. Lower a neighbor vertically to join.</li><li>More clearance, looser fit. Print two modules first to check.</li><li>Original Slotly joints. Catch-All compatibility is not assumed.</li></ol>
  </Section> : <p className="empty-note">Every module prints as one closed tray. Joints are optional.</p>}
 </>;
 const printerTab = <>
  <Section title="Printer" aside={<span className="section-aside mono">{printerLabel(printer)}</span>}>
   <div className="printer-list" role="radiogroup" aria-label="Printer">
    {PRINTERS.map(p => <button key={p.id} role="radio" aria-checked={printer.id === p.id} className="printer-row" onClick={() => choosePrinter(p)}><span className="radio" /><span className="printer-name">{p.name}</span><span className="mono">{p.width}×{p.length}×{p.height}</span></button>)}
    <button role="radio" aria-checked={printer.id === 'custom'} className="printer-row" onClick={() => printer.id !== 'custom' && choosePrinter(customPrinter(printer.width, printer.length, printer.height))}><span className="radio" /><span className="printer-name">Custom printer…</span><span className="mono">{printer.id === 'custom' ? `${fmt(printer.width)}×${fmt(printer.length)}×${fmt(printer.height)}` : 'W×L×H'}</span></button>
   </div>
   {printer.id === 'custom' && <div className="printer-custom">{(['width', 'length', 'height'] as const).map(k => <NumField key={k} label={`Build ${k}`} value={printer[k]} min={50} onChange={n => choosePrinter({ ...printer, [k]: n })} />)}</div>}
  </Section>
  <Section title="Build volume">
   <BuildVolume printer={printer} height={settings.height} tile={tallest} />
   <div className="kv"><span>Largest tile</span><span className="mono">{fmt(bed.short)} × {fmt(bed.long)}<i className="u">mm</i></span></div>
   <div className="kv"><span>Organizer height</span><span className="mono">{fmt(settings.height)} / {fmt(printer.height)}<i className="u">mm Z</i></span></div>
   <p className="readout-note">The printer is the only size limit. Any drawer is divided into modules that fit this bed.</p>
  </Section>
 </>;

 return <>
  <TopbarSlot>
   <span className="crumb mono" title={`Drawer inside dimensions: ${fmt(settings.width)} × ${fmt(settings.length)} × ${fmt(settings.drawerHeight)} mm`}><span>Drawer</span><i>/</i><b>{fmt(settings.width)} × {fmt(settings.length)} × {fmt(settings.drawerHeight)}<i className="u">mm</i></b></span>
   <nav className="topbar-actions" aria-label="Design actions">
    <button className="btn ghost hide-sm" onClick={() => setHelpOpen(true)}>Guide</button>
    <span className="divider" />
    <button className="btn ghost" title="Open a saved project" onClick={() => input.current?.click()}>Open</button>
    <input type="file" ref={input} hidden accept=".json" onChange={e => { const f = e.target.files?.[0]; if (f) void importProject(f); e.target.value = ''; }} />
    <button className="btn secondary" title="Save project" onClick={saveProject} disabled={invalid}>Save</button>
    <button className="btn primary" onClick={() => setExportOpen(true)} disabled={invalid}>Export <span className="arrow">→</span></button>
   </nav>
  </TopbarSlot>

  <aside className="inspector" aria-label="Design settings">
   <div className="tabs" role="tablist" aria-label="Settings">{([['geometry', 'Geometry'], ['joints', 'Joints'], ['printer', 'Printer']] as const).map(([id, name]) => <button key={id} role="tab" aria-selected={tab === id} className="tab" onClick={() => setTab(id)}>{name}{id === 'joints' && connection.type !== 'none' && <i className="tab-dot" />}</button>)}</div>
   <div className="panel-scroll" role="tabpanel">{tab === 'geometry' ? geometryTab : tab === 'joints' ? jointsTab : printerTab}</div>
   <footer className="inspector-foot"><button className="btn ghost small" onClick={startFresh}>Start fresh</button><a className="link-muted" href={INSPIRATION} target="_blank" rel="noreferrer">Inspiration ↗</a><button className="btn ghost small show-sm" onClick={() => setHelpOpen(true)}>Guide</button></footer>
  </aside>

  <main className="stage">
   <Viewport settings={previewState.current.settings} tiles={previewState.current.tiles} selected={current?.id || selected} onSelect={setSelected} color={color} connection={previewState.current.connection} theme={theme} printer={printer} editable={!invalid} onLimit={setFlash} onScale={setScale}>
    <TitleBlock sheet={1} cells={[{ label: 'Scale', value: scale, title: scale === 'NTS' ? 'Not to scale (perspective). Top view shows the true scale.' : 'Scale at the drawing plane, 96 px per inch' }, { label: 'Units', value: 'mm', hide: 'sm' }]} footer={{ label: 'Printer', value: printer.name, hide: 'sm' }} />
   </Viewport>
   {invalid && <div className="issue" role="alert"><span className="tag">Err</span><div><strong>{allErrors[0]}</strong>{allErrors.length > 1 && <span className="mono"> +{allErrors.length - 1} more</span>}<small>Preview shows the last valid design.</small></div></div>}
  </main>

  <aside className="modules" aria-label="Modules">
   <header className="panel-head"><h2>Modules</h2><span className="mono count">{tiles.length}</span></header>
   <div className="plates-strip">
    <PlateBars fills={plateFill} />
    <div className="plates-meta"><span className="micro">Print plates · bed fill</span><span className="mono">{plates.length ? <>{plates.length} <i>{plates.length === 1 ? 'plate' : 'plates'}</i> · {Math.round(plateFill.reduce((a, b) => a + b, 0) / plateFill.length * 100)}% <i>avg</i></> : '—'}</span></div>
   </div>
   <div className="module-list" ref={list}>{tiles.map(t => <button key={t.id} aria-pressed={current?.id === t.id} className="module-row" onClick={() => setSelected(t.id)}><span className="mono idx">{pad(t.index + 1)}</span><MiniTile layout={t.layout} selected={current?.id === t.id} radius={iconRadius(t.width, t.length)} /><span className="mono dims">{mm(t.width)} × {mm(t.length)}</span><span className="mono cells" title="Compartments">{t.layout.columns * t.layout.rows}</span></button>)}{!tiles.length && <p className="empty-note">No modules. Resolve the issue to continue.</p>}</div>
   {current && <div className="editor">
    <header className="section-head"><h3 className="micro">Module {pad(current.index + 1)}</h3><span className="section-aside mono">{mm(current.width)} × {mm(current.length)} × {fmt(settings.height)}</span></header>
    {(['width', 'length'] as const).map(axis => { const range = sizeRange(axis), label = axis === 'width' ? 'Column width' : 'Row length'; return <div className="slider-row" key={axis}><div className="kv"><span>{label}</span><span className="mono">{mm(current[axis])}<i className="u">mm</i></span></div>{range.count > 1 ? <Range label={axis === 'width' ? 'Module column width' : 'Module row length'} min={range.min} max={range.max} value={current[axis]} onChange={n => resizeModule(axis, n)} /> : <small className="dim">Fills the drawer {axis}</small>}</div>; })}
    {columns > 1 || tiles.length > 1 ? <p className="readout-note">Neighbors resize to keep the fit.</p> : null}
    <div className="sub-head micro">Compartments</div>
    <div className="layout-presets">{PRESETS.map((l, i) => { const fits = layoutFits({ ...current, layout: l }, settings); return <button key={i} aria-label={`${l.columns} columns, ${l.rows} rows`} title={`${l.columns * l.rows} compartment${l.columns * l.rows > 1 ? 's' : ''}`} aria-pressed={current.layout.columns === l.columns && current.layout.rows === l.rows} disabled={!fits} onClick={() => setLayout({ ...l })}><MiniTile layout={l} radius={iconRadius(current.width, current.length)} /></button>; })}</div>
    <div className="steppers"><div><span>Columns</span><Stepper label="Compartment columns" value={current.layout.columns} options={divisionOptions('columns')} onChange={n => current && setLayout(withDivisions(current.layout, 'x', n))} /></div><div><span>Rows</span><Stepper label="Compartment rows" value={current.layout.rows} options={divisionOptions('rows')} onChange={n => current && setLayout(withDivisions(current.layout, 'y', n))} /></div></div>
    {(['x', 'y'] as const).map(axis => { const pos = dividerPositions(current, axis), size = axis === 'x' ? current.width : current.length; return pos.length ? <div className="divider-list" key={axis}>
     <div className="kv"><span>{axis === 'x' ? 'Column dividers' : 'Row dividers'}</span><span className="mono dim">from {axis === 'x' ? 'left' : 'front'} edge</span></div>
     {pos.map((p, i) => <DividerField key={`${current.id}-${i}`} label={`${axis === 'x' ? 'X' : 'Y'}${i + 1}`} value={p} size={size} plan={n => planDivider({ settings, layouts, connection, printer }, current, axis, i, n / size)} onCommit={setLayout} onLimit={setFlash} />)}
    </div> : null; })}
    {current.layout.columns * current.layout.rows > 1 && <button className="btn secondary block" disabled={!customDividers} onClick={() => setLayout(withDivisions(withDivisions(current.layout, 'x', current.layout.columns), 'y', current.layout.rows))}>Even spacing</button>}
    <button className="btn secondary block" onClick={() => { setLayouts(Object.fromEntries(tiles.map(t => [t.id, { ...current.layout }]))); notify('Layout applied to every module.'); }}>Apply to all modules</button>
   </div>}
  </aside>

  <StatusbarSlot>
   {flash ? <span className="status-main status-flash" role="alert" title={flash}><i className="status-dot error" />{flash}</span> : <span className="status-main" title={allErrors[0]}><i className={`status-dot${invalid ? ' warn' : ''}`} />{invalid ? allErrors[0] : `Fits drawer · Fits ${printer.name}`}</span>}
   <span className="seg" title={plural(tiles.length, 'module')}>Mod <b>{tiles.length}</b></span><span className="seg" title={plural(compartments, 'compartment')}>Cmp <b>{compartments}</b></span><span className="seg" title="Material volume">Vol <b>{fmt(Math.round(volume))} cm³</b></span><span className="seg" title={plural(plates.length, 'print plate')}>Plt <b>{plates.length}</b></span>
   <button className="seg seg-btn" onClick={() => setTab('printer')} title="Printer settings">{printer.name} <b>{printerLabel(printer)}</b></button>
  </StatusbarSlot>

  {exportOpen && <div className="modal-backdrop" onClick={() => setExportOpen(false)}><section className="modal export-modal" role="dialog" aria-modal="true" aria-labelledby="export-title" onClick={e => e.stopPropagation()}>
   <header className="modal-head"><div><span className="micro">Export · {printer.name}</span><h2 id="export-title">Export for printing</h2></div><button className="icon-btn" aria-label="Close export" onClick={() => setExportOpen(false)}>×</button></header>
   <div className="modal-body">
    <div className="radio-list" role="radiogroup" aria-label="Export scope">
     <button role="radio" aria-checked={exportScope === 'all'} className="radio-row" onClick={() => setExportScope('all')}><span className="radio" /><span><strong>Whole drawer</strong><small className="mono">{plates.length} {plates.length === 1 ? 'plate' : 'plates'} · 3MF + STL</small></span><span className="row-tag">ZIP</span></button>
     <button role="radio" aria-checked={exportScope === 'selected'} className="radio-row" onClick={() => setExportScope('selected')}><span className="radio" /><span><strong>Module {pad((current?.index || 0) + 1)}</strong><small className="mono">One tray</small></span><span className="row-tag">STL</span></button>
    </div>
    {exportScope === 'all' && <div className="plate-section"><div className="readout-head"><span className="micro">Plates · top view</span><span className="mono">{printer.width} × {printer.length} mm bed</span></div>
     <div className="plate-grid">{plates.map((plate, i) => <figure className="plate" key={plate.index}><img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(plateSVG(plate, settings, connection, false, printer))}`} alt={`Plate ${plate.index + 1}: actual walls and compartments of ${plate.parts.filter(p => p.kind === 'module').length} modules, including their integrated joints`} /><figcaption className="mono"><span>P{pad(plate.index + 1)}</span><span>{plate.parts.length} {plate.parts.length === 1 ? 'part' : 'parts'} · {Math.round(plateFill[i] * 100)}%</span></figcaption></figure>)}</div>
     <p className="readout-note mono">{BED_MARGIN} mm bed margin · {PART_GAP} mm part spacing{connection.type !== 'none' ? ` · ${joints} integrated joints` : ''} · {finishName(settings, tiles, connection).toUpperCase()} finish</p></div>}
    <div className="info-line"><span className="tag">Note</span><span>{exportScope === 'all' ? <>Open each 3MF on its own in your slicer. Parts are already arranged. Select your {printer.name} profile and filament, then slice.</> : <>Open the STL in your slicer. The tray is already base-down. Use your {printer.name} profile.</>}</span></div>
   </div>
   <footer className="modal-foot"><small>Material is display only</small><button className="btn primary" onClick={exportFiles}>Download {exportScope === 'all' ? 'print pack' : 'STL'} <span className="arrow">↓</span></button></footer>
  </section></div>}
  {helpOpen && <div className="modal-backdrop" onClick={() => setHelpOpen(false)}><section className="modal help-modal" role="dialog" aria-modal="true" aria-labelledby="help-title" onClick={e => e.stopPropagation()}>
   <header className="modal-head"><div><span className="micro">Guide</span><h2 id="help-title">How Slotly works</h2></div><button className="icon-btn" aria-label="Close help" onClick={() => setHelpOpen(false)}>×</button></header>
   <ol className="modal-body steps">{[{ title: 'Measure the drawer', text: 'Enter its inside width, length and height. Set organizer height, walls and edge clearance.' }, { title: 'Pick your printer', text: 'Its bed and build height are the only size limits. Slotly divides any drawer into modules that fit.' }, { title: 'Divide, export, print', text: 'Select a module to set its compartments, add optional joints, then export arranged 3MF plates and slice.' }].map((s, i) => <li key={i}><span className="mono step-n">{pad(i + 1)}</span><div><strong>{s.title}</strong><p>{s.text}</p></div></li>)}</ol>
   <footer className="modal-foot"><a className="link-muted" href={INSPIRATION} target="_blank" rel="noreferrer">Inspiration ↗</a><button className="btn primary" onClick={() => setHelpOpen(false)}>Close</button></footer>
  </section></div>}
 </>;
}
