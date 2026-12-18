import { useEffect, useMemo, useRef, useState } from 'react';
import { Box, ChevronDown, ChevronRight, Download, FileBox, History, Layers3, Printer, Search, Upload } from 'lucide-react';
import { strFromU8, unzipSync } from 'fflate';
import type { Artifact, Catalog, PrintRecord, Revision } from '../../server/library';
import { useAppState } from '../appState';
import { buildLevels } from '../geometry';
import { parseProject } from '../project';
import { StatusbarSlot, TopbarSlot, useShell, useViewActive } from '../shell';
import { download } from '../design/DesignView';
import Viewport from '../Viewport';
import GcodePreview from '../slicing/GcodePreview';
import { loadGcodeModel } from '../slicing/loader';
import type { GcodeModel } from '../slicing/gcode';
import { useSliceRunner } from '../slicing/runner';
import { ConfirmProvider, useConfirm } from '../manufacturing/dialogs';
import { describePlate, liveClient, reprintArchive } from '../manufacturing/actions';
import { printerStore, usePrinterValue } from '../manufacturing/printer';
import { basename, bytes, duration, filament, isActive } from '../manufacturing/format';
import { catalog, fileUrl, importGcode, save, saveHistory, verifiedBlob } from './api';
import { browse, count, date, dimensions, filters, organize, type Entry, type Filter, type Row } from './groups';
import './library.css';

const empty: Catalog = { designs: [], slices: [], prints: [] };

function DesignModel({ design }: { design: Revision }) {
 const { theme } = useAppState(), p = design.project;
 const model = useMemo(() => buildLevels(p.settings, p.layouts, p.connection, p.printer, p.openSeams, p.openJoint, p.upperLevels, p.rodConfig, p.excluded), [p]);
 return <Viewport {...p} readOnly theme={theme} selected="" onSelect={() => {}} color={p.color || '#f0efeb'} levels={model.levels} tiles={model.allTiles} rods={model.rods} />;
}

function Toolpaths({ id }: { id: string }) {
 const { theme } = useAppState();
 const [model, setModel] = useState<GcodeModel>(), [error, setError] = useState('');
 useEffect(() => {
  let live = true;
  loadGcodeModel('archive:' + id, fileUrl(id)).then(m => {
   if (live) { if (m.extrusions) setModel(m); else setError('No toolpaths found in this file.'); }
  }, e => { if (live) setError(e.message); });
  return () => { live = false; };
 }, [id]);
 return model ? <GcodePreview compact theme={theme} model={model} bed={model.bed} /> : <p className="lib-center">{error || 'Reading toolpaths…'}</p>;
}

function Reprint({ file }: { file: Artifact }) {
 const { confirm } = useConfirm(), { setTab } = useShell(), { notify } = useAppState();
 const ready = usePrinterValue(p => p.conn === 'connected' && p.klippy === 'ready' && !isActive(p.status.print_stats?.state));
 const [busy, setBusy] = useState(false);
 const prepare = async () => {
  setBusy(true);
  try {
   const client = liveClient();
   const { blob, temps, filament: material } = await describePlate(await verifiedBlob(file));
   confirm({
    kicker: 'Library · Original G-code', title: 'Reprint this file?', confirm: 'Upload & print',
    details: [['File', file.filename], ['Printer', client.printerInfo?.hostname || client.baseUrl], ['Profile', file.profile || 'Unknown'],
     ['Filament', material || filament(file.stats.filamentGrams, file.stats.filamentMm)], ['Nozzle / bed', [temps.extruder, temps.bed].map(t => t ? t + '°' : '—').join(' / ')], ['Estimated time', duration(file.stats.printTimeSeconds)]],
    body: <><p>This starts the saved G-code immediately without slicing again. Current design and slicer settings have no effect.</p>
     {file.warnings?.map(w => <p key={w}>{w}</p>)}</>,
    checklist: ['I trust this file and it matches this printer and material', 'Bed is clear and ready'],
    run: async () => { await reprintArchive(client, file.id, blob); setTab('manufacturing'); }, done: 'Reprint started',
   });
  } catch (e) { notify((e as Error).message, 'error'); } finally { setBusy(false); }
 };
 return <>
  <button className="btn primary" disabled={!ready || busy} onClick={prepare}><Printer size={15} />{busy ? 'Verifying…' : 'Reprint'}</button>
  {!ready && <button className="lib-link" onClick={() => setTab('manufacturing')}>Check printer connection and readiness →</button>}
 </>;
}

function Browser() {
 const app = useAppState(), { setTab, libraryTarget, setLibraryTarget } = useShell(), active = useViewActive(), { confirm } = useConfirm(), run = useSliceRunner();
 const [data, setData] = useState(empty), [filter, setFilter] = useState<Filter>('Designs'), [selected, setSelected] = useState(''), [query, setQuery] = useState('');
 const [loading, setLoading] = useState(true), [error, setError] = useState(''), [syncError, setSyncError] = useState(''), [importing, setImporting] = useState(false);
 const input = useRef<HTMLInputElement>(null), request = useRef(0), first = useRef(true);
 const connected = usePrinterValue(p => p.conn === 'connected'), hostname = usePrinterValue(p => p.printer?.hostname);
 const refresh = async (target?: { id: string; filter: Filter }) => {
  const token = ++request.current;
  setLoading(true); setError('');
  try {
   const next = await catalog();
   if (token !== request.current) return;
   setData(next);
   if (target) { setFilter(target.filter); setSelected(target.id); setQuery(''); }
   else if (first.current) {
    // Restore the open version even if another save has identical geometry.
    const working = next.designs.find(d => d.drawerId === app.drawerId && d.id === app.revisionId);
    if (working) setSelected(working.id);
    else if (!next.designs.length && next.slices.length) setFilter('Slices');
   }
   first.current = false;
  } catch (e) { if (token === request.current) setError((e as Error).message); }
  finally { if (token === request.current) setLoading(false); }
 };
 const sync = async () => {
  const client = printerStore.client();
  if (!client || !hostname || !connected) return;
  setSyncError('');
  try {
   const limit = 100;
   for (let start = 0; ; start += limit) {
    const { jobs, count } = await client.history({ limit, start, order: 'desc' });
    if (client !== printerStore.client() || !jobs.length) break;
    await saveHistory(hostname, jobs);
    if (start + jobs.length >= count || jobs.length < limit) break;
   }
   await refresh();
  } catch (e) { setSyncError('History sync failed. ' + (e as Error).message); }
 };
 useEffect(() => { if (active) void refresh(); }, [active, run.finished]);
 useEffect(() => {
  if (!active || !connected || !hostname) return;
  void sync();
  return printerStore.client()?.on('history_changed', () => void sync());
 }, [active, connected, hostname]);

 const show = (filter: Filter, id = '') => { setFilter(filter); setSelected(id); setQuery(''); };
 useEffect(() => {
  if (active && libraryTarget) {
   first.current = false;
   show(libraryTarget.filter, libraryTarget.id);
   setLibraryTarget();
  }
 }, [active, libraryTarget]);
 const library = useMemo(() => organize(data), [data]);
 const { groupsByDrawer, active: section, row } = useMemo(() => browse(library.views[filter], selected, query), [library, filter, selected, query]);
 const current = row?.item, print = current?.print, file = current?.file;
 const design = filter === 'Designs' ? current?.design : undefined, parent = file && current?.design;
 const plates = design ? library.views.Slices.find(g => g.key === design.id)?.rows || [] : [];
 const prints = file ? library.runs.get(file.id) || [] : [];
 const [collapsed, setCollapsed] = useState('');
 const details = useRef<HTMLElement>(null), scroll = useRef<HTMLDivElement>(null);
 useEffect(() => {
  details.current?.scrollTo(0, 0);
  setCollapsed('');
  const list = scroll.current, target = list?.querySelector<HTMLElement>('.lib-row[aria-pressed=true]');
  if (list && target) {
   const rect = target.getBoundingClientRect(), bounds = list.getBoundingClientRect();
   if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
    const header = target.closest('.lib-group')?.querySelector('.lib-group-head');
    const offset = header && !target.previousElementSibling?.classList.contains('lib-row') ? header.getBoundingClientRect().top : rect.top;
    list.scrollTop += offset - bounds.top;
   }
  }
 }, [filter, current?.id, section?.key]);
 const switchView = (next: Filter) => {
  if (next === filter) return;
  const revision = current?.design || section?.design;
  const target = next === 'Designs' ? revision?.id : next === 'Slices' ? file?.id :
   prints[0]?.id || (revision && current?.plate && library.views.Prints.find(g => g.key === revision.id)?.rows.find(r => r.key === current.plate)?.entries[0].id);
  show(next, target || revision?.id || '');
 };
 const renderRow = ({ item, entries }: Row & { item: Entry }) => {
  const d = item.design, p = item.print, s = item.file;
  const done = s && library.runs.get(s.id)?.some(r => r.print?.status === 'completed');
  const badge = p ? p.status.replaceAll('_', ' ') : s ? (done ? 'Printed' : '') : 'v' + d!.revision;
  const total = entries.length;
  const info = !s && !p ? dimensions(d!) : [
   item.version && 'Slice ' + item.version,
   total > 1 && count(total, p ? 'run' : d ? 'slice' : 'file'),
   p ? duration(p.seconds) : s && duration(s.stats.printTimeSeconds),
  ].filter(Boolean).join(' · ');
  return <button key={item.id} className="lib-row" onClick={() => setSelected(item.id)} aria-pressed={item.id === current?.id}>
   <span><b title={item.title}>{item.title}</b>{badge && <em data-ok={badge === 'completed' || badge === 'Printed'}>{badge}</em>}</span>
   <small>{info}</small>
   {(!d || filter === 'Designs') && <span><time>{date(item.time)}</time>{filter === 'Designs' ? count(total, 'version') : p?.printer}</span>}
  </button>;
 };
 const open = (d: Revision) => confirm({
  title: 'Open this version in Design?', kicker: d.name + ' · v' + d.revision, confirm: 'Open version',
  body: <p>This replaces your current working design. Saved versions stay in the library. You can undo the change in Design.</p>,
  run: () => { app.loadProject(parseProject(d.project), d); setTab('design'); },
 });
 const importFile = async (file: File) => {
  setImporting(true);
  try {
   if (/\.gcode$/i.test(file.name)) await refresh({ ...await importGcode(file.name, file), filter: 'Slices' });
   else {
    let source: string;
    if (/\.zip$/i.test(file.name)) {
     const project = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: f => f.name === 'project.slotly.json' && f.originalSize <= 5000000 })['project.slotly.json'];
     if (!project) throw new Error('Choose a Slotly print pack containing project.slotly.json.');
     source = strFromU8(project);
    } else source = await file.text();
    const name = file.name.replace(/(\.slotly( \(\d+\))?)?\.(json|zip)$/i, '').slice(0, 40);
    await refresh({ ...await save({ name, project: parseProject(JSON.parse(source)), note: 'Imported from ' + file.name.slice(0, 200) }), filter: 'Designs' });
   }
  } catch (e) { app.notify('Import failed. ' + (e as Error).message, 'error'); } finally { setImporting(false); }
 };
 const recover = async (p: PrintRecord) => {
  setImporting(true);
  try {
   const client = liveClient();
   if (client.printerInfo?.hostname !== p.printer || p.path.split('/').some(s => !s || s === '.' || s === '..')) throw new Error('Check the printer and file path.');
   const meta = await client.fileMetadata(p.path);
   if ((p.size && p.size !== meta.size) || (meta.modified && meta.modified > p.started + 1) || (p.modified && (!meta.modified || Math.abs(meta.modified - p.modified) > 0.5))) throw new Error('The printer copy has changed since this print.');
   const res = await fetch(client.fileUrl(p.path), { cache: 'no-store' });
   if (!res.ok) throw new Error('The printer no longer has this file.');
   await refresh({ ...await importGcode(basename(p.path), await res.blob(), p.size ? p : undefined), filter: 'Slices' });
  } catch (e) { app.notify((e as Error).message, 'error'); } finally { setImporting(false); }
 };

 return <>
  <TopbarSlot><div className="topbar-actions">
   <button className="btn secondary" onClick={() => input.current?.click()} disabled={importing}><Upload size={14} />{importing ? 'Importing…' : 'Import file'}</button>
   <input type="file" ref={input} hidden accept=".json,.zip,.gcode" onChange={e => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }} />
  </div></TopbarSlot>
  <aside className="lib-list">
   <div className="lib-head"><h2>Library</h2><span>{filter === 'Designs' ? count(section?.rows.length || 0, 'drawer') : count(groupsByDrawer.filter(g => g.group.design).length, 'drawer')}</span></div>
   <div className="lib-filter">{filters.map(t => <button key={t} aria-pressed={t === filter} onClick={() => switchView(t)}>{t}</button>)}</div>
   <label className="lib-search"><Search size={15} /><input type="search" value={query} onChange={e => { setSelected(''); setCollapsed(''); setQuery(e.target.value); }} placeholder={'Search ' + filter.toLowerCase()} aria-label="Search library" /></label>
   <div className="lib-scroll" ref={scroll}>
    {groupsByDrawer.map(({ group, versions }) => {
     if (filter === 'Designs') return group.rows.map(renderRow);
     const expanded = group === section && collapsed !== group.key;
     const d = group.design;
     return <div key={d?.drawerId || group.key} className="lib-group">
      <button className="lib-group-head" aria-expanded={expanded} onClick={() => {
       setCollapsed(expanded ? group.key : '');
       if (group !== section) setSelected(group.key);
      }}>
       {expanded ? <ChevronDown /> : <ChevronRight />}
       <span><b>{group.name}</b><small>{d ? 'Design v' + d.revision + ' · ' + dimensions(d) : 'No linked design'}</small></span>
       <small>{d ? count(group.rows.length, 'plate') : count(group.rows.reduce((n, r) => n + r.entries.length, 0), filter === 'Prints' ? 'run' : 'file')}</small>
      </button>
      {expanded && <>
       {versions.length > 1 && <select className="select lib-revision" aria-label="Design version" value={group.key} onChange={e => setSelected(e.target.value)}>
        {versions.map(g => <option value={g.key} key={g.key}>Design v{g.design!.revision} · {count(g.rows.length, 'plate')} · {date(g.design!.created)}</option>)}
       </select>}
       {group.rows.map(renderRow)}
       {!group.rows.length && <p className="lib-note">No {filter.toLowerCase()} for this version.</p>}
      </>}
     </div>;
    })}
    {!groupsByDrawer.length && <p className="lib-note">{loading ? 'Loading…' : query ? 'No matching results.' : filter === 'Prints' ? 'Connect a printer in Print to sync its history.' : filter === 'Slices' ? 'Slice a plate or import a G-code file.' : 'Save your first version in Design.'}</p>}
   </div>
   <div className="lib-note">Import Slotly JSON, print pack ZIP or G-code.</div>
  </aside>
  <main className="lib-stage">
   {current ? <>
    <div className="lib-caption">
     <span>{design ? 'Design' : print ? 'Print' : 'Toolpaths'}</span>
     <b>{[parent && parent.name + ' · Design v' + parent.revision, current.title, design && 'v' + design.revision, current.version && 'Slice ' + current.version].filter(Boolean).join(' / ')}</b>
    </div>
    <div className="lib-model">{active && (design ? <DesignModel key={design.id} design={design} /> : file ? <Toolpaths key={file.id} id={file.id} /> : <p className="lib-center">No matching G-code in the library.</p>)}</div>
   </> : <div className="lib-empty"><FileBox size={38} strokeWidth={1.4} /><h2>{loading ? 'Opening library…' : query ? 'No results' : selected && !section ? 'Record unavailable' : 'No ' + filter.toLowerCase() + ' yet'}</h2>
    {section?.design && <p>{section.name} · Design v{section.design.revision}</p>}
    {!loading && !query && !selected && <><p>{filter === 'Designs' ? 'Save a version in Design or import a previous project.' : filter === 'Prints' ? 'View jobs from your connected printer here.' : 'Every new slice is stored with its original G-code.'}</p>
     <button className="btn secondary" onClick={() => setTab(filter === 'Designs' ? 'design' : filter === 'Prints' ? 'manufacturing' : 'slicing')}>Go to {filter === 'Designs' ? 'Design' : filter === 'Prints' ? 'Print' : 'Slice'}</button></>}
   </div>}
  </main>
  <aside className="lib-details" ref={details}>
   {error && <p role="alert">{error}</p>}{syncError && <p role="alert">{syncError}</p>}
   {current && <><h3>{design ? <Box /> : print ? <History /> : <Layers3 />}{design ? 'Design' : print ? 'Print record' : 'Saved slice'}</h3>
    {parent && <button className="lib-source" onClick={() => show('Designs', parent.id)}>{parent.name} · Design v{parent.revision} ↗</button>}
    <h2>{current.title}</h2>
    {row.entries.length > 1 ? <label className="lib-picker">{design ? 'Design version' : print ? 'Print run' : parent ? 'Slice version' : 'Saved file'}
     <select className="select" value={current.id} onChange={e => show(filter, e.target.value)}>
      {row.entries.map((entry, i) => <option key={entry.id} value={entry.id}>
       {design ? 'v' + entry.design!.revision : print ? 'Run ' + (row.entries.length - i) + (entry.version ? ' · Slice ' + entry.version : '') : (parent && entry.version) || 'File ' + (row.entries.length - i)} · {date(entry.time)}{i === 0 ? ' (latest)' : ''}
      </option>)}
     </select>
    </label> : <p>{design ? 'Design v' + design.revision + ' · ' : ''}{date(current.time)}</p>}
    {file && <div className="lib-file-info">
     {current.version && (print || !parent || row?.entries.length === 1) && <strong>Slice {current.version}</strong>}
     <span className="lib-filename">{file.filename}</span>
     {print && <button className="lib-link" onClick={() => show('Slices', file.id)}>View saved slice →</button>}
    </div>}
    {print && !file && <p className="lib-filename">{print.path}</p>}
   </>}
   {design && <>
    {design.note && (/^Recovered from /.test(design.note)
     ? <details className="lib-origin"><summary>Original project file</summary>{design.note.slice(15)}</details>
     : <blockquote>{design.note}</blockquote>)}
    <dl className="ws-kv"><div><dt>Size</dt><dd>{dimensions(design)}</dd></div><div><dt>Printer</dt><dd>{design.project.printer.name}</dd></div><div><dt>Layers</dt><dd>{1 + (design.project.upperLevels?.length || 0)}</dd></div></dl>
    <button className="btn primary" onClick={() => open(design)}>Open in Design</button>
    <button className="btn secondary" onClick={() => download(JSON.stringify(design.project, null, 2), design.name + '-v' + design.revision + '.slotly.json', 'application/json')}><Download size={14} />Project JSON</button>
    <h3>Saved plates · {plates.length}</h3>
    {plates.map(({ entries }) => {
     const latest = entries[0];
     return <button className="lib-related lib-plate" key={latest.id} onClick={() => show('Slices', latest.id)}>
      <b>{latest.title}</b><span>{duration(latest.file!.stats.printTimeSeconds)} →</span>
      <small>{latest.version ? 'Slice ' + latest.version : 'Saved G-code'}{entries.length > 1 && ' · ' + (entries.length - 1) + ' older'}</small>
     </button>;
    })}
    {!plates.length && <p>Open this version in Design to slice it.</p>}
   </>}
   {print && <><dl className="ws-kv"><div><dt>Printer</dt><dd>{print.printer}</dd></div><div><dt>Result</dt><dd>{print.status.replaceAll('_', ' ')}</dd></div><div><dt>Print time</dt><dd>{duration(print.seconds)}</dd></div></dl>
    {!file && <><p>This print has no unique archived match. If the file is still on the printer, you can import it.</p><button className="btn secondary" disabled={importing || !connected || hostname !== print.printer} onClick={() => recover(print)}>Save printer file</button></>}
   </>}
   {file && <>
    {print && !print.sliceId && <p>Matched by filename{print.size ? ' and file size' : ''}. Check the preview before reprinting.</p>}
    <dl className="ws-kv">
     <div><dt>Source</dt><dd>{{ cache: 'Slicer cache', slice: 'Slotly', import: 'Imported G-code', printer: 'Printer' }[file.source]}</dd></div>
     <div><dt>Estimated</dt><dd>{duration(file.stats.printTimeSeconds)}</dd></div>
     <div><dt>Filament</dt><dd>{filament(file.stats.filamentGrams, file.stats.filamentMm)}</dd></div>
     <div><dt>Layers</dt><dd>{file.stats.layers || '—'}</dd></div>
     <div><dt>G-code</dt><dd>{bytes(file.size)}</dd></div>
    </dl>
    <Reprint key={file.id} file={file} />
    <a className="btn secondary" download href={fileUrl(file.id)}><Download size={14} />G-code</a>
    {file.reconstructed && <p>The rebuilt model produced matching toolpaths. Reprint uses the original G-code.</p>}
    {file.hasModel && <a className="btn secondary" download href={fileUrl(file.id, '3mf')}><Download size={14} />{file.reconstructed ? 'Rebuilt plate 3MF' : 'Plate 3MF'}</a>}
    {!parent && <p>No linked design. Import the original project to edit it.</p>}
    {!print && <>
     <h3>Print history · {prints.length}</h3>
     {prints[0] ? <button className="lib-related" onClick={() => show('Prints', prints[0].id)}>
      {prints.length > 1 ? 'View runs' : 'View print'}<span>{date(prints[0].time)} →</span>
     </button> : <p>No matching print records.</p>}
    </>}
   </>}
  </aside>
  <StatusbarSlot><span className="status-main"><i className={'status-dot' + (error ? ' error' : '')} />{error ? 'Library unavailable' : loading ? 'Refreshing…' : 'Server library'}</span><span className="seg">{data.designs.length} versions</span><span className="seg">{data.slices.length} slices</span><span className="seg">{data.prints.length} prints</span></StatusbarSlot>
 </>;
}

export default function LibraryView() {
 const { notify } = useAppState();
 return <ConfirmProvider notify={notify}><Browser /></ConfirmProvider>;
}
