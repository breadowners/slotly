/** My designs (public site): the visitor's drawers, to open, name, copy, download or delete. See store.ts. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Ellipsis } from 'lucide-react';
import { newDrawerId, useAppState } from '../appState';
import { useDesignActions } from '../design/actions';
import { download } from '../download';
import { buildLevels, dividerPositions } from '../geometry';
import type { Project } from '../project';
import { useShell } from '../shell';
import { cleanName, designs, fileName, type SavedDesign } from './store';
import './designs.css';

const useDesigns = () => useSyncExternalStore(designs.subscribe, designs.version);
/** Writes the open design on every valid change. Mounted once, by the public site. */
export function KeepDesign() {
 const { project, projectName, drawerId, invalid, notify } = useAppState();
 useEffect(() => {
  if (invalid) return; const first = !designs.any();
  // Said once, at the very first change: there is no save button to look for.
  if (designs.keep(drawerId, projectName, project) && first && designs.has(drawerId)) notify('Slotly saves every change. You find this drawer in My designs.');
 }, [project, projectName, drawerId, invalid]);
 return null;
}

/** Bottom layer from above: walls and dividers, front edge down. */
function Plan({ project }: { project: Project | null }) {
 const lines = useMemo(() => {
  if (!project) return null;
  const { settings: s } = project, tiles = buildLevels(s, project.layouts, project.connection, project.printer, project.openSeams, project.openJoint, project.upperLevels, project.rodConfig, project.excluded).levelTiles[0] ?? [];
  let d = '';
  const line = (x1: number, y1: number, x2: number, y2: number) => { d += `M${x1.toFixed(1)} ${(s.length - y1).toFixed(1)}L${x2.toFixed(1)} ${(s.length - y2).toFixed(1)}`; };
  for (const t of tiles) {
   const x = t.x, y = t.y, r = x + t.width, b = y + t.length, o = t.openEdges;
   if (!o?.left) line(x, y, x, b); if (!o?.right) line(r, y, r, b); if (!o?.front) line(x, y, r, y); if (!o?.back) line(x, b, r, b);
   dividerPositions(t, 'x').forEach(p => line(x + p, y, x + p, b)); dividerPositions(t, 'y').forEach(p => line(x, y + p, r, y + p));
  }
  return { d, w: s.width, l: s.length };
 }, [project]);
 return <span className="md-plan" aria-hidden="true">{lines && <svg viewBox={`0 0 ${lines.w} ${lines.l}`}><path d={lines.d} /></svg>}</span>;
}
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
/** Safari (and every browser on an iPhone) clears what a site stored after a week of use without a visit. */
const forgets = () => typeof navigator !== 'undefined' && /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|Android/.test(navigator.userAgent);

export default function MyDesigns() {
 const { drawerId, projectName, setProjectName, project, invalid, notify, loadProject } = useAppState(), version = useDesigns(), { startFresh, openFile } = useDesignActions(), { setTab } = useShell();
 const [naming, setNaming] = useState<{ id: string; text: string } | null>(null), [deleting, setDeleting] = useState<string | null>(null), [menu, setMenu] = useState<string | null>(null), input = useRef<HTMLInputElement>(null);
 const rows = useMemo(() => {
  const all = designs.list(), open = all.find(d => d.id === drawerId);
  // The open design comes first, as it is now. An untouched starting drawer is not stored yet, and has nothing to copy or delete.
  const now: SavedDesign = { id: drawerId, name: projectName, updated: open?.updated ?? 0, project: invalid ? open?.project ?? project : project, text: JSON.stringify(invalid && open?.project ? open.project : project, null, 2) };
  return [now, ...all.filter(d => d !== open)];
 }, [version, drawerId, projectName, project, invalid]);
 const rename = () => {
  if (!naming) return; const name = cleanName(naming.text); setNaming(null);
  if (naming.id === drawerId) setProjectName(name); else designs.rename(naming.id, name);
 };
 const open = (d: SavedDesign) => { if (d.id !== drawerId && d.project) loadProject(d.project, { drawerId: d.id, name: d.name }); setTab('design'); };
 const act = (run: () => void) => () => { setMenu(null); setDeleting(null); setNaming(null); run(); };
 return <main className="md-page"><div className="md-sheet">
  <header className="md-head"><div><h1>My designs</h1><p>Slotly saves every change in this browser, without an account. To keep a drawer for good, or to take it to another computer, download it.{forgets() ? ' Safari can clear saved designs after a week without a visit.' : ''}</p></div>
   <div className="md-do"><button type="button" className="btn secondary" onClick={() => input.current?.click()}>Open a file</button><button type="button" className="btn primary" onClick={() => { startFresh(); setTab('design'); }}>New design</button></div>
   <input type="file" ref={input} hidden accept=".json" onChange={e => { const f = e.target.files?.[0]; if (f) void openFile(f).then(ok => { if (ok) setTab('design'); }); e.target.value = ''; }} />
  </header>
  {designs.failed() && <p className="md-alert" role="alert">This browser does not let Slotly save designs. Download yours before you leave.</p>}
  <ul className="md-grid">{rows.map(d => {
   const current = d.id === drawerId, stored = designs.has(d.id), s = d.project?.settings, layers = 1 + (d.project?.upperLevels?.length ?? 0);
   const facts = s ? [`${s.width} × ${s.length} mm`, layers > 1 && `${layers} layers`, d.updated ? day(d.updated) : designs.failed() ? 'not saved' : 'new'].filter(Boolean).join(' · ') : 'Made with another version of Slotly';
   return <li key={d.id} className="md-item" aria-current={current || undefined}>
    <button type="button" className="md-open" disabled={!d.project} aria-label={`Open ${d.name}`} onClick={() => open(d)}><Plan project={d.project} />{current && <span className="md-now">Open now</span>}</button>
    {naming?.id === d.id
     ? <form className="md-name" onSubmit={e => { e.preventDefault(); rename(); }}><input className="text-input" aria-label="Design name" autoFocus maxLength={40} value={naming.text} onFocus={e => e.target.select()} onChange={e => setNaming({ id: d.id, text: e.target.value })} onKeyDown={e => { if (e.key === 'Escape') setNaming(null); }} /><button className="btn primary small" type="submit">Rename</button></form>
     : deleting === d.id
      ? <div className="md-name" role="alertdialog" aria-label={`Delete ${d.name}?`}><span>Delete “{d.name}”? This cannot be undone.</span><button className="btn secondary small" autoFocus onClick={() => setDeleting(null)}>Keep it</button><button className="btn danger small" onClick={act(() => { designs.remove(d.id); if (current) startFresh(); notify(`“${d.name}” deleted.`); })}>Delete</button></div>
      : <div className="md-line"><b>{d.name}</b><button type="button" className="icon-btn small" aria-expanded={menu === d.id} aria-label={`Rename, copy, download or delete ${d.name}`} title="Rename, copy, download or delete" onClick={() => setMenu(m => m === d.id ? null : d.id)}><Ellipsis size={16} aria-hidden="true" /></button></div>}
    <small>{facts}</small>
    {menu === d.id && <div className="md-acts">
     <button className="text-btn" disabled={!d.project} onClick={act(() => setNaming({ id: d.id, text: d.name }))}>Rename</button>
     {stored && <button className="text-btn" onClick={act(() => { if (!designs.copy(d.id, newDrawerId())) notify('There is no room for a copy in this browser.', 'error'); })}>Copy</button>}
     <button className="text-btn" disabled={current && invalid && !stored} onClick={act(() => { download(d.text, fileName(d.name), 'application/json'); notify('File downloaded.'); })}>Download</button>
     {stored && <button className="text-btn danger" onClick={act(() => setDeleting(d.id))}>Delete</button>}
    </div>}
   </li>;
  })}</ul>
 </div></main>;
}
