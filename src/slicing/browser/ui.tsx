/** Public site only: choosing your printer and its presets, downloading the G-code, and how to print it. */
import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useAppState } from '../../appState';
import { gotFiles } from '../../Coffee';
import { jobsStore, type SliceConfig } from '../../jobs';
import { Modal } from '../../manufacturing/dialogs';
import { printerErrors, type Printer } from '../../printers';
import { plate3MF, type PrintPlate } from '../../printing';
import { fetchGcodeBlob, type PlateDesign } from '../api';
import { SLICER_NAMES, handOff, hasPrusaSlicer, type SlicerApp } from './handoff';
import { FILAMENT_GROUPS, POPULAR, brandOf, filamentGroup, loadCatalog, loadSetup, modelOf, presetLabel, printerFor, printerKey, profileId, type Brand, type Catalog, type Model, type Setup } from './catalog';
import { PLATES, first } from './presets';

// ---------- Which printer the visitor said is theirs ----------
// A design file, or Slotly's default, names a printer too. G-code for the wrong one can crash it, so it is asked once.
const KEY = 'slotly-my-printer', listeners = new Set<() => void>();
let mine: string | null = null; try { mine = localStorage.getItem(KEY); } catch { /* asked again next time */ }
const confirmPrinter = (p: Printer) => { mine = printerKey(p); try { localStorage.setItem(KEY, mine); } catch { /* this visit only */ } listeners.forEach(l => l()); };
const useMine = () => useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => mine);
export const useConfirmed = (p: Printer) => useMine() === printerKey(p) && !!modelOf(p);

export type PublicSetup = { setup: Setup | null; loading: boolean; error: string | null; confirmed: boolean };
/** The presets behind the current printer and choices; the last ones stay while new ones load. */
export function usePublicSetup(printer: Printer, cfg: SliceConfig): PublicSetup {
 const [state, set] = useState<Omit<PublicSetup, 'confirmed'>>({ setup: null, loading: true, error: null }), confirmed = useConfirmed(printer), id = printerKey(printer);
 useEffect(() => {
  let live = true; set(s => ({ ...s, loading: true }));
  loadSetup(printer, cfg).then(setup => { if (live) set({ setup, loading: false, error: null }); }, e => { if (live) set({ setup: null, loading: false, error: (e as Error).message }); });
  return () => { live = false; };
 }, [id, cfg.profileId, cfg.filamentId, cfg.plate]);
 return { ...state, confirmed };
}

// ---------- Choosing a printer ----------
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Finds "ender 3 v2", "ender3v2" and "bambu p1s" alike. */
function search(cat: Catalog, query: string): { brand: Brand; model: Model }[] {
 const q = words(query), tight = q.replace(/ /g, ''), parts = q.split(' ');
 return cat.vendors.flatMap(brand => brand.models.map(model => ({ brand, model, text: words(`${brand.name} ${model.name}`) })))
  .map(x => ({ ...x, score: x.text.replace(/ /g, '').endsWith(tight) ? 0 : x.text.replace(/ /g, '').includes(tight) ? 1 : parts.every(p => x.text.includes(p)) ? 2 : 9 }))
  .filter(x => x.score < 9 && x.brand.id !== 'Custom').sort((a, b) => a.score - b.score || a.model.name.length - b.model.name.length);
}
export function PrinterPicker({ onClose }: { onClose: () => void }) {
 const { choosePrinter, printer } = useAppState(), [cat, setCat] = useState<Catalog | null>(null), [error, setError] = useState('');
 const [query, setQuery] = useState(''), [other, setOther] = useState(false), [firmware, setFirmware] = useState('Generic Marlin Printer'), [size, setSize] = useState({ width: printer.width, length: printer.length, height: printer.height });
 useEffect(() => { let live = true; loadCatalog().then(c => { if (live) setCat(c); }, e => { if (live) setError((e as Error).message); }); return () => { live = false; }; }, []);
 const found = useMemo(() => cat && query.trim() ? search(cat, query) : null, [cat, query]);
 const popular = useMemo(() => cat ? POPULAR.map(k => brandOf(cat, k)).filter(x => x !== null) : [], [cat]), generic = cat?.vendors.find(v => v.id === 'Custom');
 const use = (brand: Brand, model: Model, dims?: typeof size) => {
  const next = printerFor(brand, model, dims);
  if (modelOf(next) !== modelOf(printer)) jobsStore.setConfig({ profileId: null, filamentId: null, plate: undefined, overrides: {}, advanced: [] });
  if (printerKey(next) !== printerKey(printer)) choosePrinter(next);
  confirmPrinter(next); onClose();
 };
 const row = ({ brand, model }: { brand: Brand; model: Model }) => { const p = printerFor(brand, model); return <li key={`${brand.id}/${model.name}`}><button type="button" className="pp-row" onClick={() => use(brand, model)}><span>{model.name}</span><span className="mono">{p.width} × {p.length}</span></button></li>; };
 const wrong = printerErrors({ id: 'custom', name: '', ...size })[0];
 return <Modal labelledBy="pp-title" onClose={onClose} className="pp-modal">
  <header className="modal-head"><div><h2 id="pp-title">Which printer do you have?</h2></div><button className="icon-btn" aria-label="Close" onClick={onClose}>×</button></header>
  {other ? <form className="modal-body" onSubmit={e => { e.preventDefault(); const model = generic?.models.find(m => m.name === firmware); if (generic && model && !wrong) use(generic, model, size); }}>
   <p className="pp-note">Compare the start code and speeds with your own slicer before the first print.</p>
   <div className="field"><label className="field-label static" htmlFor="pp-fw">Firmware</label><select id="pp-fw" className="select" data-autofocus value={firmware} onChange={e => setFirmware(e.target.value)}>{generic?.models.filter(m => !/tool/i.test(m.name)).map(m => <option key={m.name} value={m.name}>{m.name.replace(/^Generic | Printer$/g, '')}</option>)}</select></div>
   {(['width', 'length', 'height'] as const).map(k => <div className="field" key={k}><label className="field-label static" htmlFor={`pp-${k}`}>{k === 'height' ? 'Print height' : `Bed ${k}`}</label><span className="pp-size"><input id={`pp-${k}`} className="text-input mono" type="number" min={50} max={1000} value={Number.isFinite(size[k]) ? size[k] : ''} onChange={e => setSize(s => ({ ...s, [k]: e.target.valueAsNumber }))} /><i className="u">mm</i></span></div>)}
   {wrong && <p className="adv-error" role="alert">{wrong}</p>}
   <div className="pp-actions"><button type="button" className="btn ghost" onClick={() => setOther(false)}><span className="arrow">←</span> All printers</button><button className="btn primary" type="submit" disabled={!!wrong || !generic}>Use this printer</button></div>
  </form> : <>
   <div className="pp-search"><input className="text-input" type="search" data-autofocus aria-label="Search printers" placeholder="Search, for example Ender 3 V2" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && found?.length) { e.preventDefault(); use(found[0].brand, found[0].model); } }} /></div>
   <div className="modal-body pp-list" tabIndex={-1}>
    {error ? <p className="adv-error" role="alert">{error}</p> : !cat ? <p className="pp-note">Loading printers…</p> : found ? found.length ? <ul>{found.slice(0, 80).map(row)}</ul> : <p className="pp-note" role="status">No printer called “{query.trim()}”. Check the spelling, or use its firmware and bed size.</p>
     : <><h3 className="micro">Common</h3><ul>{popular.map(row)}</ul>{cat.vendors.filter(v => v.id !== 'Custom').sort((a, b) => a.name.localeCompare(b.name)).map(brand => <React.Fragment key={brand.id}><h3 className="micro">{brand.name}</h3><ul>{brand.models.map(model => row({ brand, model }))}</ul></React.Fragment>)}</>}
   </div>
   <footer className="modal-foot"><button type="button" className="link-inline" onClick={() => setOther(true)} disabled={!generic}>My printer is not listed</button></footer>
  </>}
 </Modal>;
}
/** The printer as a row in a settings panel: its name, and the way to change it. */
export function PrinterRow() {
 const { printer } = useAppState(), [open, setOpen] = useState(false), ok = useConfirmed(printer);
 return <><div className="field pp-field"><span className="field-label static">Printer</span><button type="button" className="select pp-button" onClick={() => setOpen(true)} title="Choose your printer">{ok ? printer.name : 'Choose yours'}</button></div>
  {open && <PrinterPicker onClose={() => setOpen(false)} />}</>;
}
/** On the empty stage of the Slice page, instead of the Slice button, until the printer is known. */
export function PrinterPrompt() {
 const { printer } = useAppState(), [open, setOpen] = useState(false), known = !!modelOf(printer);
 return <><span className="sc-tag">Printer</span><strong>{known ? `Is this your printer: ${printer.name}?` : 'Which printer do you have?'}</strong>
  <span className="pp-actions">{known && <button className="btn primary small" onClick={() => confirmPrinter(printer)}>Yes, slice for it</button>}<button className={`btn ${known ? 'secondary' : 'primary'} small`} onClick={() => setOpen(true)}>Choose {known ? 'another' : 'your printer'}</button></span>
  {open && <PrinterPicker onClose={() => setOpen(false)} />}</>;
}

// ---------- Nozzle, quality, filament, plate ----------
const labels = (names: string[]) => { const all = names.map(presetLabel); return names.map((n, i) => all.indexOf(all[i]) === all.lastIndexOf(all[i]) ? all[i] : n); };
const Pick = ({ id, label, value, onChange, disabled, children }: { id: string; label: string; value: string; onChange: (v: string) => void; disabled?: boolean; children: React.ReactNode }) => <div className="field"><label className="field-label static" htmlFor={id}>{label}</label><select id={id} className="select" value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>{children}</select></div>;
export function PresetFields({ pub }: { pub: PublicSetup }) {
 const s = pub.setup, set = (patch: Partial<SliceConfig>) => jobsStore.setConfig(patch);
 const groups = useMemo(() => { if (!s) return []; const text = labels(s.filaments); return FILAMENT_GROUPS.map(g => ({ g, items: s.filaments.map((n, i) => ({ n, text: text[i] })).filter(f => filamentGroup(f.n) === g).sort((a, b) => Number(/^Generic/.test(b.n)) - Number(/^Generic/.test(a.n)) || a.text.localeCompare(b.text)) })).filter(x => x.items.length); }, [s?.filaments]);
 return <>
  <PrinterRow />
  {pub.error && <div className="info-line error" role="alert"><span className="tag">Err</span><span>{pub.error}</span></div>}
  {s && <>
   {s.model.nozzles.length > 1 && <Pick id="pub-nozzle" label="Nozzle" value={s.nozzle.machine} onChange={m => set({ profileId: m === s.nozzle.machine ? s.profile.id : `${m}|`, overrides: {} })}>{s.model.nozzles.map(n => <option key={n.machine} value={n.machine}>{n.n} mm</option>)}</Pick>}
   <Pick id="pub-quality" label="Quality" value={s.process} onChange={p => { const { layer_height: _a, first_layer_height: _b, ...overrides } = jobsStore.getState().config.overrides; set({ profileId: profileId(s.nozzle.machine, p), overrides }); }}>{s.processes.map((p, i) => <option key={p} value={p}>{labels(s.processes)[i]}</option>)}</Pick>
   <Pick id="pub-filament" label="Filament" value={s.filament} onChange={f => { const { temperature: _t, first_layer_temperature: _f, bed_temperature: _b, first_layer_bed_temperature: _g, ...overrides } = jobsStore.getState().config.overrides; set({ filamentId: f, overrides }); }}>{groups.map(({ g, items }) => <optgroup key={g} label={g}>{items.map(f => <option key={f.n} value={f.n}>{f.text}</option>)}</optgroup>)}</Pick>
   {s.plates && <Pick id="pub-plate" label="Build plate" value={s.plate} onChange={plate => { const { bed_temperature: _b, first_layer_bed_temperature: _g, ...overrides } = jobsStore.getState().config.overrides; set({ plate, overrides }); }}>{PLATES.filter(p => p.id === s.plate || Number(first(s.configs.filament[p.key])) > 0).map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</Pick>}
   {Number(s.profile.defaults.bed_temperature) === 0 && <div className="info-line warn"><span className="tag">Warn</span><span>{s.plates ? `${presetLabel(s.filament)} is not meant for this build plate. Choose another plate, or set the bed temperature below.` : 'This preset leaves the bed cold. If your printer has a heated bed, set its temperature below.'}</span></div>}
  </>}
 </>;
}
export const EngineNote = () => {
 const [cat, setCat] = useState<Catalog | null>(null);
 useEffect(() => { loadCatalog().then(setCat, () => undefined); }, []);
 const at = `engine/${cat?.engine ?? ''}/`;
 return <p className="readout-note engine-note">Slicer: Muon3D Slicer Engine {cat?.engine} with OrcaSlicer’s engine and presets, AGPL-3.0. {cat && <><a href={`${at}LICENSE`} target="_blank" rel="noreferrer">Licence</a>, <a href={`${at}SOURCE.md`} target="_blank" rel="noreferrer">source</a>, <a href={`${at}NOTICE`} target="_blank" rel="noreferrer">authors</a></>}</p>;
};

// ---------- Into the visitor's own slicer ----------
/** The two apps' own signs, as Prusa gives them out for these buttons; the dark half takes the text colour, so it also shows on the dark sheet. */
const SIGNS: Record<SlicerApp, React.ReactNode> = {
 prusaslicer: <svg viewBox="0 0 800 800" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="m680.144 102.363c-131.722-131.722-345.227-131.722-476.949 0-131.722 131.722-131.722 345.226 0 476.948z" /><path fill="#ed6b21" d="m123.798 699.531c131.722 131.722 345.226 131.722 476.948 0 131.722-131.722 131.722-345.227 0-476.949" /></svg>,
 easyprint: <svg viewBox="0 0 72.66 83.99" width="14" height="16" aria-hidden="true"><g fill="#fd5000"><path d="M72.66 16.8 43.59.01 14.52 16.8v33.56l29.07-16.78z" /><path d="m0 67.2 29.08 16.78L58.15 67.2V33.63L29.08 50.41z" /></g></svg>,
};
const APPS: SlicerApp[] = typeof navigator !== 'undefined' && !hasPrusaSlicer(navigator) ? ['easyprint'] : ['prusaslicer', 'easyprint'];
/** Opens the plate on show in PrusaSlicer or EasyPrint, its parts already in place. */
export function OpenIn({ plate, label, design, disabled }: { plate: PrintPlate; label: string; design: PlateDesign; disabled?: boolean }) {
 const { notify } = useAppState(), [busy, setBusy] = useState<SlicerApp | null>(null), [blocked, setBlocked] = useState<string | null>(null), id = `${label.toLowerCase().replace(/\W+/g, '-')}`;
 useEffect(() => setBlocked(null), [plate]);
 const open = async (app: SlicerApp) => {
  setBusy(app); setBlocked(null);
  try {
   const link = await handOff(plate3MF(plate, design.settings, design.connection, design.printer, design.openJoint), `slotly-${id}.3mf`, app, AbortSignal.timeout(60_000));
   if (app === 'prusaslicer') { const a = document.createElement('a'); a.href = link; a.click(); notify('Sent to PrusaSlicer. If it does not open, download the 3MF instead.'); }
   // A slow connection can outlast the click, and then the browser stops the new tab: the button becomes the link.
   else if (!window.open(link, '_blank')) setBlocked(link);
   gotFiles();
  } catch (e) { notify((e as Error).message, 'error'); } finally { setBusy(null); }
 };
 return <div className="open-in" role="group" aria-label={`Open ${label} in a slicer`}>
  <span className="oi-label">Open {label.startsWith('Plate') ? label.replace(/ 0+/, ' ').toLowerCase() : `the ${label.toLowerCase()}`} in</span>
  <div className="oi-btns" data-one={APPS.length === 1 || undefined}>{APPS.map(app => app === 'easyprint' && blocked
   ? <a key={app} className="btn secondary" href={blocked} target="_blank" rel="noreferrer" onClick={() => setTimeout(() => setBlocked(null))}>{SIGNS[app]}<span>Open now ↗</span></a>
   : <button key={app} className="btn secondary" disabled={disabled || !!busy} onClick={() => void open(app)}>{busy === app ? <i className="busy" /> : SIGNS[app]}<span>{SLICER_NAMES[app]}</span></button>)}</div>
  <small>Goes through Prusa’s server.</small>
 </div>;
}

// ---------- G-code out ----------
export async function saveGcode(jobId: string, filename: string) {
 const url = URL.createObjectURL(await fetchGcodeBlob(jobId)), a = document.createElement('a');
 a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000); gotFiles();
}
/** What to do with the file, for this printer. */
export function guideSteps(s: Setup): { title: string; text: string }[] {
 const start = first(s.configs.machine.machine_start_gcode), macro = start.match(/^\s*(PRINT_START|START_PRINT)\b/m)?.[1], flavor = s.profile.gcodeFlavor ?? '';
 const last = { title: 'Watch the first layer', text: 'It should stick everywhere and look closed. If it does not, stop the print and set the nozzle height on the printer.' };
 if (s.brand.id === 'BBL') return [
  { title: 'Open the plates in Bambu Studio', text: 'Bambu printers work best with files sent from Bambu Studio. Press “Other slicers” on this page and open a plate’s 3MF there; the parts are already in place.' },
  { title: 'Choose the filament and send it', text: 'Pick your printer, plate and AMS slot, then print.' },
  { title: 'Or try the G-code', text: 'Some owners print a G-code file straight from the memory card, without choosing an AMS slot. Slotly has not tested this on a Bambu printer.' }, last];
 if (flavor === 'klipper') return [
  { title: 'Open your printer’s page', text: 'Mainsail or Fluidd: type the printer’s address in your browser.' },
  { title: 'Upload the G-code', text: 'Drop the file on the page, then press print.' },
  ...(macro ? [{ title: `Your printer needs ${macro}`, text: `This preset starts the print with a macro called ${macro}. Most ${s.brand.name} setups have it. If yours does not, the printer stops with “Unknown command”.` }] : []), last];
 if (s.brand.id === 'Prusa') return [
  { title: 'Copy the G-code to the USB stick or card', text: 'Or upload it with PrusaLink or Prusa Connect.' }, { title: 'Start it on the printer', text: 'Choose the file on the screen. The printer checks the nozzle and bed first.' }, last];
 return [{ title: 'Copy the G-code to the memory card', text: 'Or upload it with OctoPrint or the maker’s app, if you use one.' }, { title: 'Load the filament and start', text: `Load ${presetLabel(s.filament)} and choose the file on the printer’s screen.` }, last];
}
export function PrintGuide({ setup, onClose }: { setup: Setup; onClose: () => void }) {
 return <Modal labelledBy="pg-title" onClose={onClose} className="help-modal">
  <header className="modal-head"><h2 id="pg-title">Print on your {setup.model.name}</h2><button className="icon-btn" aria-label="Close" onClick={onClose}>×</button></header>
  <ol className="modal-body steps">{guideSteps(setup).map((s, i) => <li key={s.title}><span className="step-no">{i + 1}</span><div><strong>{s.title}</strong><p>{s.text}</p></div></li>)}</ol>
  <footer className="modal-foot"><small>{setup.nozzle.n} mm nozzle, {presetLabel(setup.filament)}</small><button className="btn primary" onClick={onClose}>Done</button></footer>
 </Modal>;
}
