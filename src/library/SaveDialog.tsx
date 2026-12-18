import { useEffect, useState } from 'react';
import { newDrawerId, useAppState } from '../appState';
import { useShell } from '../shell';
import { Modal } from '../manufacturing/dialogs';
import { catalog, latestDrawers, save } from './api';
import type { Revision } from '../../server/library';

export default function SaveDialog({ close, download }: { close: () => void; download: () => void }) {
 const app = useAppState(), { setLibraryTarget } = useShell();
 const [name, setName] = useState(app.projectName), [note, setNote] = useState('');
 const [drawers, setDrawers] = useState<Revision[]>(), [target, setTarget] = useState('');
 const [saving, setSaving] = useState(false), [error, setError] = useState('');
 useEffect(() => {
  let live = true;
  catalog().then(data => {
   if (!live) return;
   const options = latestDrawers(data.designs);
   setDrawers(options);
   if (options.some(d => d.drawerId === app.drawerId)) setTarget(app.drawerId);
  }, e => { if (live) setError(e.message); });
  return () => { live = false; };
 }, [app.drawerId]);
 const existing = drawers?.find(d => d.drawerId === target);
 const submit = async () => {
  if (!drawers || saving || !name.trim()) return;
  setSaving(true);
  try {
   const drawerId = target || (drawers.some(d => d.drawerId === app.drawerId) ? newDrawerId() : app.drawerId);
   const { id } = await save({ drawerId, name, project: app.project, note });
   setLibraryTarget({ filter: 'Designs', id });
   app.setDrawerId(drawerId);
   app.setRevisionId(id);
   app.setProjectName(name.trim());
   app.notify(existing ? 'Version saved to Library.' : 'New drawer saved to Library.');
   close();
  } catch (e) { setError((e as Error).message); setSaving(false); }
 };
 return <Modal labelledBy="save-version" onClose={close} busy={saving} className="lib-save">
  <header className="modal-head"><div><span className="micro">Library</span><h2 id="save-version">Save design</h2></div><button className="icon-btn" disabled={saving} aria-label="Close" onClick={close}>×</button></header>
  <form onSubmit={e => { e.preventDefault(); void submit(); }}>
   <div className="modal-body">
    <label>Save to<select className="select" disabled={!drawers || saving} value={target} onChange={e => {
     const next = e.target.value;
     setTarget(next); setName(drawers?.find(d => d.drawerId === next)?.name || app.projectName);
    }}>
     <option value="">{drawers ? 'New drawer' : 'Loading drawers…'}</option>
     {drawers?.map(d => <option key={d.drawerId} value={d.drawerId}>{d.name} · {d.project.settings.width} × {d.project.settings.length} mm · v{d.revision}</option>)}
    </select></label>
    {drawers && <p>{existing ? 'Add a version to this drawer’s history.' : 'Start a separate history, even if another drawer has the same name.'}</p>}
    <label>Drawer name<input className="text-input" data-autofocus value={name} onChange={e => setName(e.target.value)} maxLength={80} required /></label>
    <label>Version note <span className="dim">· Optional</span><input className="text-input" value={note} onChange={e => setNote(e.target.value)} placeholder="What changed?" maxLength={240} /></label>
    {error && <p role="alert">{error}</p>}
   </div>
   <footer className="modal-foot"><button type="button" className="btn ghost" onClick={() => { download(); close(); }} disabled={saving}>Download JSON</button>
    <button className="btn primary" type="submit" disabled={!drawers || !name.trim() || saving}>{saving ? 'Saving…' : existing ? 'Save version' : 'Save new drawer'}</button></footer>
  </form>
 </Modal>;
}
