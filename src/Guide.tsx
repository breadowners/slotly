/** Help: the whole of Slotly in a few steps. */
import React from 'react';
import { Modal } from './manufacturing/dialogs';
import { PUBLIC } from './site';

const STEPS: { title: string; text: string }[] = [
 { title: 'Measure your drawer or shelf', text: 'Say where the trays go and type in the size. Choose your printer, so that every tray fits on its bed.' },
 { title: 'Split it into trays', text: 'Set how many columns and rows you want. To join two trays into a bigger one, click the bar between them. In a drawer they need no bottom; on a shelf they have one. You can change that.' },
 { title: 'Divide a tray', text: 'Click a tray and choose its compartments. Drag any wall in the drawing to move it.' },
 { title: 'Print', text: PUBLIC ? 'Slotly makes the files for your printer, right here in the browser. Print the small fit test first: it shows if the trays click together.' : 'Slice the plates and send them to the printer. Print the small fit test first: it shows if the trays click together.' },
 PUBLIC ? { title: 'Come back any time', text: 'Slotly saves every change by itself, without an account. Your drawers are in My designs.' } : { title: 'Save it', text: 'Save keeps a version of the drawer in the Library.' },
];
const KEYS: [string, string][] = [['Click', 'Select a tray'], ['Shift-click', 'Select more trays'], ['Double-click', 'Select one wall, divider or bottom'], ['Delete', 'Remove what is selected'], ['Ctrl or ⌘ Z', 'Undo'], ['Ctrl or ⌘ G', 'Group trays, so they select together']];
export default function Guide({ onClose }: { onClose: () => void }) {
 return <Modal labelledBy="help-title" onClose={onClose} className="help-modal">
  <header className="modal-head"><h2 id="help-title">How it works</h2><button className="icon-btn" aria-label="Close" onClick={onClose}>×</button></header>
  <div className="modal-body">
   <ol className="steps">{STEPS.map((s, i) => <li key={s.title}><span className="step-no">{i + 1}</span><div><strong>{s.title}</strong><p>{s.text}</p></div></li>)}</ol>
   <details className="mini-details"><summary><span>Mouse and keys</span></summary><dl className="keys">{KEYS.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></details>
  </div>
  <footer className="modal-foot"><button className="btn primary" data-autofocus onClick={onClose}>Got it</button></footer>
 </Modal>;
}
