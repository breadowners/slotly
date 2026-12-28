/** Top bar: the name of the open drawer, and whether it is saved. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pencil } from 'lucide-react';
import { useAppState } from './appState';
import { useDesignActions } from './design/actions';
import { designs } from './designs/store';
import SaveDialog from './library/SaveDialog';
import { PUBLIC } from './site';

/** The name, always shown as something you can type in. */
function DocName() {
 const { projectName, setProjectName } = useAppState(), [draft, setDraft] = useState<string | null>(null), text = draft ?? projectName;
 return <label className="doc-name" title="Rename"><span data-value={text || ' '}>
  <input aria-label="Name of this drawer" value={text} maxLength={40} size={1} spellCheck={false} onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)}
   onBlur={() => { if (draft !== null) setProjectName(draft.trim() || 'Untitled'); setDraft(null); }}
   onKeyDown={e => { const el = e.currentTarget; if (e.key === 'Enter') el.blur(); if (e.key === 'Escape') { e.stopPropagation(); setDraft(null); requestAnimationFrame(() => el.blur()); } }} /></span>
  <Pencil size={13} strokeWidth={1.75} aria-hidden="true" /></label>;
}

/** Public site: there is no save button, so say that it happens by itself. */
function Saved() {
 const { drawerId, projectName, notify } = useAppState(), { saveFile } = useDesignActions(); useSyncExternalStore(designs.subscribe, designs.version);
 const saved = designs.has(drawerId), failed = designs.failed();
 useSaveKey(() => failed ? saveFile() : notify(saved ? `“${projectName}” is saved in My designs.` : 'Nothing to save yet. Slotly saves every change by itself.'));
 if (failed) return <button type="button" className="doc-state" data-tone="error" onClick={saveFile} title="This browser does not let Slotly save designs">Not saved. Download it</button>;
 return <span className="doc-state" role="status" data-saved={saved || undefined} title="Slotly saves every change in this browser. Your drawers are in My designs.">{saved ? 'Saved' : 'Saves by itself'}</span>;
}
/** Private version: saving makes a version in the Library. */
function Save() {
 const { invalid } = useAppState(), { openFile, saveFile } = useDesignActions(), [open, setOpen] = useState(false), input = useRef<HTMLInputElement>(null);
 useSaveKey(() => { if (!invalid) setOpen(true); });
 return <>
  <button type="button" className="btn secondary" title="Save a version in the Library" onClick={() => setOpen(true)} disabled={invalid}>Save</button>
  <button type="button" className="btn ghost hide-sm" title="Open a design file" onClick={() => input.current?.click()}>Open file</button>
  <input type="file" ref={input} hidden accept=".json" onChange={e => { const f = e.target.files?.[0]; if (f) void openFile(f); e.target.value = ''; }} />
  {open && <SaveDialog close={() => setOpen(false)} download={saveFile} />}
 </>;
}
/** Ctrl/⌘ S, unless a dialog is open. */
function useSaveKey(run: () => void) {
 const live = useRef(run); live.current = run;
 useEffect(() => {
  const onKey = (e: KeyboardEvent) => { if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's') return; e.preventDefault(); if (!document.querySelector('[aria-modal="true"]')) live.current(); };
  window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
 }, []);
}
export default function DocBar() { return <div className="doc"><DocName />{PUBLIC ? <Saved /> : <Save />}</div>; }
