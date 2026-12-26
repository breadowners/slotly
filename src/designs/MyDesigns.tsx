/** My designs (public site): the visitor's drawers, to open, name, copy, download or delete. See store.ts. */
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { newDrawerId, useAppState } from '../appState';
import { buildLevels, dividerPositions } from '../geometry';
import { Modal } from '../manufacturing/dialogs';
import type { Project } from '../project';
import { cleanName, designs, fileName, type SavedDesign } from './store';
import './designs.css';

const useDesigns = () => useSyncExternalStore(designs.subscribe, designs.version);
/** Writes the open design on every valid change. Mounted once, by the public site. */
export function KeepDesign() {
 const { project, projectName, drawerId, invalid } = useAppState();
 useEffect(() => { if (!invalid) designs.keep(drawerId, projectName, project); }, [project, projectName, drawerId, invalid]);
 return null;
}
/** Status bar: whether the open design is safe. */
export function KeptNote() {
 const { drawerId } = useAppState(); useDesigns();
 return designs.failed() ? <span className="seg" role="alert">Not saved. Download it as a file</span> : designs.has(drawerId) ? <span className="seg md-kept">Saved in this browser</span> : null;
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

export default function MyDesigns({ onClose, onOpen, onNew, onFile, download }: {
 onClose: () => void; onOpen: (d: SavedDesign & { project: Project }) => void; onNew: () => void; onFile: () => void; download: (text: string, name: string) => void;
}) {
 const { drawerId, projectName, setProjectName, project, invalid, notify } = useAppState(), version = useDesigns();
 const [naming, setNaming] = useState<{ id: string; text: string } | null>(null), [deleting, setDeleting] = useState<string | null>(null);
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
 return <Modal labelledBy="md-title" onClose={onClose} className="md-modal">
  <header className="modal-head"><div><h2 id="md-title">My designs</h2><p className="pp-intro">Slotly saves every change in this browser. Download a file to keep a design for good, or to move it to another computer.{forgets() ? ' Safari can clear saved designs after a week without a visit.' : ''}</p></div><button className="icon-btn" aria-label="Close" onClick={onClose}>×</button></header>
  {designs.failed() && <p className="md-alert" role="alert">This browser does not let Slotly save designs. Download yours as a file before you leave.</p>}
  <ul className="md-list">{rows.map(d => {
   const current = d.id === drawerId, stored = designs.has(d.id), s = d.project?.settings, layers = 1 + (d.project?.upperLevels?.length ?? 0);
   const facts = <><b>{d.name}</b><small>{s ? [`${s.width} × ${s.length} mm`, layers > 1 && `${layers} layers`, d.updated ? day(d.updated) : designs.failed() ? 'Not saved' : 'Not changed yet'].filter(Boolean).join(' · ') : 'Made with another version of Slotly'}</small></>;
   return <li key={d.id} className="md-row" aria-current={current || undefined}>
    <Plan project={d.project} />
    {naming?.id === d.id
     ? <form className="md-name" onSubmit={e => { e.preventDefault(); rename(); }}><input className="text-input" aria-label="Design name" autoFocus maxLength={40} value={naming.text} onFocus={e => e.target.select()} onChange={e => setNaming({ id: d.id, text: e.target.value })} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setNaming(null); } }} /><button className="btn primary small" type="submit">Rename</button><button className="btn ghost small" type="button" onClick={() => setNaming(null)}>Cancel</button></form>
     : deleting === d.id
      ? <div className="md-name" role="alertdialog" aria-label={`Delete ${d.name}?`}><span>Delete “{d.name}”? This cannot be undone.</span><button className="btn secondary small" autoFocus onClick={() => setDeleting(null)}>Keep</button><button className="btn danger small" onClick={() => { setDeleting(null); designs.remove(d.id); if (current) onNew(); notify(`“${d.name}” deleted.`); }}>Delete</button></div>
      : <div className="md-main">
       <span className="md-facts">{facts}</span>
       <span className="pr-actions">
        {current ? <span className="pr-chip">Open now</span> : <button className="pr-act" disabled={!d.project} aria-label={`Open ${d.name}`} onClick={() => onOpen(d as SavedDesign & { project: Project })}>Open</button>}
        <button className="pr-act" disabled={!d.project} aria-label={`Rename ${d.name}`} onClick={() => { setDeleting(null); setNaming({ id: d.id, text: d.name }); }}>Rename</button>
        {stored && <button className="pr-act" aria-label={`Copy ${d.name}`} onClick={() => { if (!designs.copy(d.id, newDrawerId())) notify('There is no room for a copy in this browser.', 'error'); }}>Copy</button>}
        <button className="pr-act" disabled={current && invalid && !stored} aria-label={`Download ${d.name} as a file`} onClick={() => download(d.text, fileName(d.name))}>File ↓</button>
        {stored && <button className="pr-act" aria-label={`Delete ${d.name}`} onClick={() => { setNaming(null); setDeleting(d.id); }}>Delete</button>}
       </span>
      </div>}
   </li>;
  })}</ul>
  <footer className="modal-foot"><button type="button" className="btn secondary" onClick={onFile}>Open a file</button><button type="button" className="btn primary" onClick={onNew}>New design</button></footer>
 </Modal>;
}
