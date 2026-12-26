/**
 * Filament in the Print workspace: the spool on the printer and what is left on it, the list of spools,
 * a guided filament change, and the check in every print dialog (is it enough, and if not, where to pause).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { NumField, Range } from '../ui';
import { pausePrint, resumePrint } from './actions';
import { Modal, useConfirm } from './dialogs';
import { useFeeds } from './feeds';
import { HUB, LOAD_TEMP, MATERIALS, WOUND, byEye, changeBefore, changeLayer, fits, gramsLeft, gramsOf, layerUse, materialOf, mmOf, sincePrint, spareOf, thicknessOf, type LayerUse, type Material, type Spool } from './filament';
import { basename, clockAt, duration, isActive } from './format';
import type { HistoryJob } from './moonraker';
import { usePrinter } from './printer';
import { liveUse, onPrinter, spools, useSpools } from './spools';

const errText = (e: unknown) => (e as Error)?.message || String(e);
const g = (n: number) => `${Math.round(n)} g`;
const Swatch = ({ color }: { color: string }) => <i className="spool-swatch" style={{ background: color }} aria-hidden="true" />;
/** Minutes a pause may last before the printer gives the print up; null = as long as needed. */
function usePauseLimit(): number | null {
 const s = useSpools(), p = usePrinter();
 return !s.can || s.can.macros ? null : Math.round((p.status.idle_timeout?.idle_timeout ?? 600) / 60);
}

/** Left panel: the spool on the printer. */
export function FilamentSection() {
 const p = usePrinter(), s = useSpools(), f = useFeeds();
 const connected = p.conn === 'connected', ps = p.status.print_stats, active = isActive(ps?.state), on = onPrinter(s, liveUse());
 const meta = ps?.filename ? f.meta[ps.filename] : undefined;
 // What the running print still pulls off.
 const toGo = active && on && meta?.filament_total ? Math.max(0, gramsOf(meta.filament_total - (ps?.filament_used ?? 0), on.spool.material)) : 0;
 const fit = on && toGo ? fits(toGo, on.left, spareOf(on.spool)) : 'ok';
 // A planned change is still to come as long as no spool was put on during this print.
 const stop = active && !s.book?.loaded?.job ? changeLayer(ps?.filename) : null;
 return <section className="section mfg-filament" aria-label="Filament">
  <div className="section-head"><span className="micro">Filament</span>{on && <span className="section-aside mono">{on.spool.material}</span>}</div>
  {on ? <>
   <div className="heater-row"><span className="spool-name"><Swatch color={on.spool.color} /><span className="ellipsis" title={on.spool.name}>{on.spool.name}</span></span><span className="heater-temp"><b>{on.spool.rough ? '~' : ''}{Math.round(on.left)}</b><i className="unit">g left</i></span></div>
   <span className="gauge ink spool-gauge" role="img" aria-label={`${g(on.left)} of ${g(on.spool.full)}`}>
    <i style={{ width: `${Math.min(100, on.left / on.spool.full * 100)}%` }} />
    {toGo > 0 && <i className="to-go" style={{ width: `${Math.min(on.left, toGo) / on.spool.full * 100}%`, left: `${Math.max(0, Math.min(100, (on.left - toGo) / on.spool.full * 100))}%` }} />}
   </span>
   {stop ? <p className="readout-note">The print pauses before layer {stop} for a new spool.</p>
    : toGo > 0 ? <p className="readout-note" data-tone={fit}>{fit === 'short' ? <><b>{g(toGo - on.left)} short.</b> This print needs {g(toGo)} more. Pause and change the spool before it runs out.</>
    : `This print needs ${g(toGo)} more. ${fit === 'tight' ? 'That is close.' : `${g(on.left - toGo)} stay.`}`}</p>
    : <p className="readout-note">{(mmOf(on.left, on.spool.material) / 1000).toFixed(0)} m long. {g(on.spool.full)} when full.</p>}
  </> : <p className="readout-note">{!connected ? 'Connect to see the spool.' : s.error ? s.error : !s.book ? 'Loading…' : 'Set the spool on the printer, and every print is checked against what is left on it.'}</p>}
  <div className="mfg-presets">
   <button className="btn secondary small" disabled={!connected || !s.book} onClick={() => spools.open('spools')}>{on ? 'Spools' : 'Set spool'}</button>
   {on && <button className="btn ghost small" disabled={!connected || p.klippy !== 'ready'} onClick={() => spools.open('change')}>Change…</button>}
  </div>
 </section>;
}

/** Above the workspace while a print is paused: how long it can wait. */
export function PauseNotice() {
 const p = usePrinter(), s = useSpools(), limit = usePauseLimit();
 if (p.conn !== 'connected' || p.klippy !== 'ready' || p.status.print_stats?.state !== 'paused' || !s.can) return null;
 const idle = p.status.idle_timeout?.state === 'Idle';
 if (limit === null) return <div className="mfg-alert" data-tone="warn" role="status"><span className="tag">Paused</span><span>{idle ? 'The nozzle is off and the bed stays warm. Resume heats it up and goes on.' : 'The print can wait as long as needed.'}</span></div>;
 if (idle) return <div className="mfg-alert" data-tone="error" role="alert"><span className="tag">Err</span><span><b>The pause took longer than {limit} min.</b> Heaters and motors are off and the printer lost its position. This print cannot go on.</span></div>;
 return <div className="mfg-alert" data-tone="warn" role="status"><span className="tag">Paused</span><span><b>Resume {s.pausedAt ? `before ${clockAt(s.pausedAt + limit * 60_000)}` : `within ${limit} min of the pause`}.</b> After {limit} min this printer turns heaters and motors off, and the print is lost.</span></div>;
}

const COLORS = ['#202020', '#f2f2ee', '#8c8c87', '#c8102e', '#e35a1e', '#e8b400', '#3a7d44', '#2f5d8a', '#6b4a8a', '#b08a4d'];
const blank = (): Spool => ({ id: crypto.randomUUID(), name: '', material: 'PLA', color: COLORS[0], full: 1000, grams: 1000 });
const day = (s: number) => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: new Date(s * 1000).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
/** The spool from the side, with the filament as thick as chosen. */
const SpoolSide = ({ thickness }: { thickness: number }) => <svg className="spool-side" viewBox="-102 -102 204 204" aria-hidden="true"><circle className="flange" r="100" /><circle className="flange" r={WOUND} strokeDasharray="6 5" /><circle className="wound" r={HUB + thickness * (WOUND - HUB)} /><circle className="hub" r={HUB} /><circle className="flange" r="26" /></svg>;
/** How much is on it, asked in ways that need no scale. `onPrinter`: it is the spool on the printer, so the print history knows. */
function Amount({ spool, set, isNew, onPrinter, onOpen }: { spool: Spool; set: (v: Partial<Spool>) => void; isNew: boolean; onPrinter: boolean; onOpen: (open: boolean) => void }) {
 const [how, setHow] = useState<'new' | 'print' | 'eye' | null>(isNew ? 'new' : null), [thick, setThick] = useState(() => isNew ? 50 : Math.round(thicknessOf(spool.grams, spool.full) * 20) * 5), [jobs, setJobs] = useState<HistoryJob[] | null>(null), [error, setError] = useState(''), [first, setFirst] = useState(''), id = useId();
 useEffect(() => { if (how !== 'print' || jobs) return; let live = true; spools.history().then(j => { if (live) setJobs(j); }, e => { if (live) setError(errText(e)); }); return () => { live = false; }; }, [how, jobs]);
 const options = jobs ? sincePrint(jobs, spool.full, spool.material, liveUse()) : [], picked = options.find(o => o.id === first);
 // The choice sets the grams, also when size or material change afterwards.
 const grams = how === 'new' ? spool.full : how === 'eye' ? byEye(thick / 100, spool.full) : how === 'print' ? picked?.left : undefined;
 useEffect(() => { if (grams !== undefined && Number.isFinite(grams)) set({ grams, rough: how === 'eye' || undefined }); }, [grams, how]); // eslint-disable-line react-hooks/exhaustive-deps
 const open = how === 'print' && !picked;
 useEffect(() => onOpen(open), [open]); // eslint-disable-line react-hooks/exhaustive-deps
 const ways = [['new', 'New'], ...(onPrinter ? [['print', 'Since a print']] : []), ['eye', 'By eye']] as ['new' | 'print' | 'eye', string][];
 return <>
  <div className="field"><span className="field-label static">How full</span><div className="seg-control" role="group" aria-label="How full">{ways.map(([k, label]) => <button type="button" key={k} aria-pressed={how === k} onClick={() => setHow(k)}>{label}</button>)}</div></div>
  {how === 'print' && <>
   <div className="field"><label className="field-label static" htmlFor={id}>First print</label><select id={id} className="select spool-first" value={first} disabled={!jobs} onChange={e => setFirst(e.target.value)}>
    <option value="">{jobs ? 'Choose the first print…' : error || 'Loading…'}</option>{options.map(o => <option key={o.id} value={o.id}>{day(o.at)} · {g(o.left)} left · {basename(o.name).replace(/\.gcode$/i, '').slice(0, 34)}</option>)}
   </select></div>
   {!!options.length && <p className="field-note">The first print you made with this spool. It cannot be older than {day(options[options.length - 1].at)}: a {g(spool.full)} spool would be empty by now.</p>}
   {jobs && !options.length && <p className="field-note">The printer remembers no prints that fit this spool.</p>}
  </>}
  {how === 'eye' && <div className="spool-eye"><SpoolSide thickness={thick / 100} /><div><Range label="How thick the filament sits" value={thick} min={0} max={100} step={5} onChange={setThick} valueText={`${thick} %, about ${byEye(thick / 100, spool.full)} g`} /><p className="field-note">Look at the spool from the side and slide until the picture looks the same.</p></div></div>}
  <NumField label="Left on it" unit="g" min={0} step={10} value={open ? NaN : spool.grams} onChange={grams => { setHow(null); set({ grams, rough: undefined }); }} />
 </>;
}
function SpoolForm({ value, onSave, onCancel, save, isNew = true, onPrinter = false }: { value: Spool; onSave: (s: Spool) => Promise<void>; onCancel: () => void; save: string; isNew?: boolean; onPrinter?: boolean }) {
 const id = useId(), name = useRef<HTMLInputElement>(null), [s, setS] = useState(value), [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
 useEffect(() => { name.current?.focus(); }, []);
 const patch = (v: Partial<Spool>) => { setS(x => ({ ...x, ...v })); setError(''); };
 const submit = async () => {
  const label = s.name.trim();
  if (!label) return setError('Give the spool a name.');
  if (open) return setError('Choose the first print you made with it, or pick another way.');
  if (!(s.full > 0) || !(s.grams >= 0)) return setError('Fill in the size and what is left, in grams.');
  if (s.grams > s.full) return setError('There cannot be more on it than when it was full.');
  setBusy(true); setError('');
  try { await onSave({ ...s, name: label }); } catch (e) { setError(errText(e)); setBusy(false); }
 };
 return <form className="spool-form" noValidate onSubmit={e => { e.preventDefault(); void submit(); }}>
  <div className="field"><label className="field-label static" htmlFor={id}>Name</label><input ref={name} id={id} className="text-input" value={s.name} maxLength={40} placeholder="Black PLA" onChange={e => patch({ name: e.target.value })} /></div>
  <div className="field"><span className="field-label static">Material</span><div className="seg-control" role="group" aria-label="Material">{MATERIALS.map(m => <button type="button" key={m} aria-pressed={s.material === m} onClick={() => patch({ material: m as Material })}>{m}</button>)}</div></div>
  <div className="field"><span className="field-label static">Colour</span><div className="swatch-dots" role="group" aria-label="Colour">
   {COLORS.map(c => <button type="button" key={c} aria-label={c} aria-pressed={s.color === c} style={{ '--swatch': c } as React.CSSProperties} onClick={() => patch({ color: c })} />)}
   <input type="color" className="spool-color" aria-label="Another colour" value={s.color} onChange={e => patch({ color: e.target.value })} />
  </div></div>
  <NumField label="Size when new" unit="g" min={1} step={50} value={s.full} onChange={full => patch({ full })} />
  <Amount spool={s} set={patch} isNew={isNew} onPrinter={onPrinter} onOpen={setOpen} />
  {error && <div className="info-line error" role="alert"><span className="tag">Err</span><span>{error}</span></div>}
  <div className="spool-form-foot"><button type="button" className="btn ghost small" onClick={onCancel} disabled={busy}>Cancel</button><button className="btn primary small" disabled={busy}>{busy && <i className="busy" />}{save}</button></div>
 </form>;
}

function SpoolRow({ spool, children, tag }: { spool: Spool; children?: React.ReactNode; tag?: string }) {
 const s = useSpools(), left = s.book ? gramsLeft(s.book, spool, s.jobs, liveUse()) : spool.grams;
 return <><Swatch color={spool.color} /><span className="file-text"><span className="file-name">{spool.name}{tag && <span className="badge" data-tone="ok">{tag}</span>}</span><span className="file-sub">{spool.material} · {spool.rough ? 'about ' : ''}{g(left)} of {g(spool.full)}</span></span>{children}</>;
}

/** All spools, and which one is on the printer. Nothing moves here. */
function SpoolsDialog() {
 const s = useSpools(), { notify } = useConfirm(), id = useId(), limit = usePauseLimit(), p = usePrinter();
 const [form, setForm] = useState<Spool | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [remove, setRemove] = useState<string | null>(null);
 const book = s.book, list = book?.spools ?? [], isNew = !!form && !list.some(x => x.id === form.id);
 const act = async (fn: () => Promise<void>, done: string) => { setBusy(true); setError(''); try { await fn(); notify(done); } catch (e) { setError(errText(e)); } finally { setBusy(false); setRemove(null); } };
 const sensor = s.can?.sensor, sees = sensor ? (p.status[sensor] as { filament_detected?: boolean } | undefined)?.filament_detected : undefined;
 return <Modal labelledBy={`${id}-t`} onClose={() => spools.open(null)} busy={busy} className="mfg-confirm">
  <header className="modal-head"><div><span className="micro">Filament</span><h2 id={`${id}-t`}>Spools</h2></div><button className="icon-btn" aria-label="Close" onClick={() => spools.open(null)}>×</button></header>
  <div className="modal-body">
   {!!list.length && <ul className="file-list spool-list">{list.map(x => form?.id === x.id ? null : <li key={x.id} className="file-row">
    <SpoolRow spool={x} tag={book!.loaded?.id === x.id ? 'On printer' : undefined}>
     <span className="row-actions">
      {remove === x.id ? <><button className="btn ghost small" onClick={() => setRemove(null)}>Keep</button><button className="btn danger small" disabled={busy} onClick={() => void act(() => spools.remove(x.id), `${x.name} removed`)}>Remove</button></> : <>
       {book!.loaded?.id !== x.id && <button className="btn secondary small" disabled={busy} title="Tell Slotly this spool is on the printer. Nothing moves." onClick={() => void act(() => spools.putOn(x.id), `${x.name} is on the printer`)}>Is on printer</button>}
       <button className="btn ghost small" disabled={busy} onClick={() => setForm({ ...x, grams: Math.round(gramsLeft(book!, x, s.jobs, liveUse())) })}>Edit</button>
       <button className="icon-btn sm danger" disabled={busy} aria-label={`Remove ${x.name}`} title="Remove from the list" onClick={() => setRemove(x.id)}>×</button></>}
     </span>
    </SpoolRow>
   </li>)}</ul>}
   {form ? <SpoolForm key={form.id} value={form} isNew={isNew} onPrinter={isNew ? !book?.loaded : book?.loaded?.id === form.id} save={isNew ? 'Add spool' : 'Save'} onCancel={() => setForm(null)} onSave={async v => { await spools.save(v); if (isNew && !book?.loaded) await spools.putOn(v.id); setForm(null); notify(isNew ? `${v.name} added` : 'Saved'); }} />
    : <button className="btn secondary small spool-add" disabled={!book} onClick={() => setForm(blank())}>+ Add spool</button>}
   {error && <div className="info-line error" role="alert"><span className="tag">Err</span><span>{error}</span></div>}
   {s.can && <dl className="ws-kv">
    <div><dt>When a spool runs out</dt><dd>{sensor ? `Print pauses${sees === false ? ' · sensor sees no filament' : ''}` : 'Not noticed: no sensor'}</dd></div>
    <div><dt>A pause can last</dt><dd>{limit === null ? 'As long as needed' : `${limit} min, then the print is lost`}</dd></div>
    <div><dt>Load and unload</dt><dd>{s.can.macros ? 'With buttons' : 'By hand'}</dd></div>
   </dl>}
  </div>
  <footer className="modal-foot"><small>What is left follows from the printer's own history, also for prints started elsewhere.</small><button className="btn primary" onClick={() => spools.open(null)}>Done</button></footer>
 </Modal>;
}

/** Out with the old, in with the new, go on. Works with the macros (buttons) and without (by hand). */
function ChangeDialog() {
 const s = useSpools(), p = usePrinter(), id = useId(), { notify } = useConfirm(), limit = usePauseLimit();
 const state = p.status.print_stats?.state, paused = state === 'paused', printing = state === 'printing', on = onPrinter(s, liveUse());
 const others = (s.book?.spools ?? []).filter(x => x.id !== on?.spool.id);
 const [next, setNext] = useState<string | null>(null), [adding, setAdding] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false), [clean, setClean] = useState(false);
 const chosen = s.book?.spools.find(x => x.id === next) ?? null, macros = !!s.can?.macros, wait = busy || !!s.working;
 const hot = (p.status.extruder?.temperature ?? 0) >= 170, target = p.status.extruder?.target ?? 0;
 const act = async (fn: () => Promise<unknown>) => { setBusy(true); setError(''); try { await fn(); return true; } catch (e) { setError(errText(e)); return false; } finally { setBusy(false); } };
 // While paused the print's own temperature counts, so no temperature is sent.
 const run = (what: 'unload' | 'load' | 'purge') => void act(() => spools.run(what, paused ? undefined : LOAD_TEMP[(what === 'unload' ? on?.spool.material : chosen?.material) ?? 'PLA']));
 const finish = async () => { if (!chosen) return; if (await act(async () => { await spools.putOn(chosen.id); if (paused) await resumePrint(); })) { spools.open(null); notify(paused ? `Printing on with ${chosen.name}` : `${chosen.name} is on the printer`); } };
 const step = (n: number, title: string, body: React.ReactNode) => <li className="change-step"><span className="change-no">{n}</span><div><strong>{title}</strong>{body}</div></li>;
 const button = (what: 'unload' | 'load' | 'purge', label: string, doing: string, kind = 'secondary') => <button className={`btn ${kind} small`} disabled={wait} onClick={() => run(what)}>{s.working === what && <i className="busy" />}{s.working === what ? doing : label}</button>;
 return <Modal labelledBy={`${id}-t`} onClose={() => spools.open(null)} className="mfg-confirm">
  <header className="modal-head"><div><span className="micro">Filament · physical action</span><h2 id={`${id}-t`}>Change filament</h2></div><button className="icon-btn" aria-label="Close" onClick={() => spools.open(null)}>×</button></header>
  <div className="modal-body">
   {printing ? <div className="info-line"><span className="tag">Note</span><span>The print is running. Pause it first: the head moves aside and the print waits{limit !== null && <>, for <b>{limit} min at most</b></>}.</span></div>
    : paused && limit !== null && <div className="info-line warn"><span className="tag">Warn</span><span>Resume {s.pausedAt ? <>before <b>{clockAt(s.pausedAt + limit * 60_000)}</b></> : <>within <b>{limit} min</b> of the pause</>}. After that this printer turns heaters and motors off, and the print is lost.</span></div>}
   <ol className="change-steps" data-off={printing || undefined}>
    {step(1, on ? `Take ${on.spool.name} out` : 'Take the old filament out', macros
     ? <div className="change-row">{button('unload', 'Unload', 'Unloading…')}<span className="readout-note">Heats up and pulls it out of the tube, about a minute.</span></div>
     : <p className="readout-note">{hot ? '' : target ? 'Wait until the nozzle is hot. ' : 'Heat the nozzle first (PLA or PETG button under Temperatures). '}Press the lever on the extruder, push the filament in a little, then pull it out in one go.</p>)}
    {step(2, 'Choose the new spool', <>
     {!!others.length && <div className="spool-choice" role="radiogroup" aria-label="New spool">{others.map(x => <label key={x.id} className="mfg-check"><input type="radio" name={`${id}-s`} checked={next === x.id} onChange={() => setNext(x.id)} /><SpoolRow spool={x} /></label>)}</div>}
     {adding ? <SpoolForm value={blank()} save="Add spool" onCancel={() => setAdding(false)} onSave={async v => { await spools.save(v); setNext(v.id); setAdding(false); }} />
      : <button className="btn ghost small" disabled={wait} onClick={() => setAdding(true)}>+ New spool</button>}
     {paused && chosen && on && chosen.material !== on.spool.material && <div className="info-line warn"><span className="tag">Warn</span><span>This print is set up for {on.spool.material}. {chosen.material} will not stick to it well.</span></div>}
    </>)}
    {step(3, 'Put the new filament in', macros
     ? <div className="change-row">{button('load', 'Load', 'Loading…')}{button('purge', 'Press more through', 'Pressing…', 'ghost')}<span className="readout-note">Push the tip into the extruder until the wheel grips it, then Load. Go on until the colour is clean.</span></div>
     : <p className="readout-note">Press the lever and push the filament through the tube until clean plastic comes out of the nozzle.</p>)}
   </ol>
   {paused && <label className="mfg-check"><input type="checkbox" checked={clean} onChange={e => setClean(e.target.checked)} /><span className="mfg-checkbox" aria-hidden="true" />The nozzle is wiped and nothing is in the way</label>}
   {error && <div className="info-line error" role="alert"><span className="tag">Err</span><span>{error}</span></div>}
  </div>
  <footer className="modal-foot">
   <button className="btn ghost" onClick={() => spools.open(null)}>Close</button>
   {printing ? <button className="btn primary" disabled={wait} onClick={() => void act(pausePrint)}>{busy && <i className="busy" />}Pause the print</button>
    : <button className="btn primary" disabled={wait || !chosen || (paused && !clean)} title={!chosen ? 'Choose the new spool first' : undefined} onClick={() => void finish()}>{busy && !s.working && <i className="busy" />}{paused ? 'Resume print' : 'Done'} <span className="arrow">→</span></button>}
  </footer>
 </Modal>;
}

export function FilamentDialogs() {
 const { dialog } = useSpools();
 return dialog === 'spools' ? <SpoolsDialog /> : dialog === 'change' ? <ChangeDialog /> : null;
}

/** A pause to put in the file; `problem` stops the print from starting. */
export type ChangePlan = { layer: number | null; problem?: string };
/**
 * In a print dialog: is there enough on the spool, and where to pause if not. `plan` is filled in for the caller's `run`.
 * `blob` gives the G-code, read only when a pause is wanted.
 */
export function FilamentNeed({ mm, type, seconds, blob, plan, file }: { mm?: number; type?: string; seconds?: number; blob: () => Promise<Blob>; plan: ChangePlan; /** Name of a file already on the printer. */ file?: string }) {
 const s = useSpools(), limit = usePauseLimit(), on = onPrinter(s, undefined);
 const need = on && mm ? gramsOf(mm, on.spool.material) : 0, fit = need ? fits(need, on!.left, spareOf(on!.spool)) : 'ok';
 const [use, setUse] = useState<LayerUse | null>(null), [failed, setFailed] = useState(''), [pause, setPause] = useState(false), [layer, setLayer] = useState(NaN);
 const has = changeLayer(file);
 const scan = !has && (fit === 'short' || pause) && !use && !failed, left = on ? Math.max(0, mmOf(on.left - spareOf(on.spool), on.spool.material)) : 0;
 useEffect(() => {
  if (!scan) return;
  let live = true;
  blob().then(b => b.text()).then(text => {
   const u = layerUse(text); if (!live) return;
   if (u.at.length < 2) return setFailed('This file has no layer marks, so Slotly cannot put a pause in it.');
   setUse(u);
   const at = fit === 'short' ? changeBefore(u, left) : Math.ceil(u.at.length / 2);
   if (at) { setLayer(at); setPause(true); } else setPause(false);
  }).catch(e => { if (live) setFailed(`Could not read the G-code: ${errText(e)}`); });
  return () => { live = false; };
 }, [scan]); // eslint-disable-line react-hooks/exhaustive-deps
 const total = use?.at.length ?? 0, valid = Number.isInteger(layer) && layer >= 2 && layer <= total;
 plan.layer = pause && valid ? layer : null;
 plan.problem = pause && !valid ? (use ? `Choose a layer from 2 to ${total}.` : failed || 'Still reading the file. Try again in a moment.') : undefined;
 const wantType = materialOf(type), out = use && fit === 'short' ? changeBefore(use, mmOf(on!.left, on!.spool.material)) : null;
 const when = use && valid && seconds && mm ? use.mm[layer - 2] / use.mm[total - 1] * seconds : null;
 return <>
  {on && need > 0 && (fit === 'short'
   ? <div className="info-line warn"><span className="tag">Warn</span><span><b>Not enough filament.</b> This print needs {g(need)}, {on.spool.name} has {g(on.left)}.{out ? ` It runs out around layer ${out} of ${total}.` : use && !changeBefore(use, left) ? ' Put on another spool first.' : ''}</span></div>
   : fit === 'tight' ? <div className="info-line warn"><span className="tag">Warn</span><span><b>Close.</b> This print needs {g(need)}, {on.spool.name} has {g(on.left)}.</span></div>
   : <p className="readout-note">{on.spool.name} has {g(on.left)}. {g(on.left - need)} stay after this print.</p>)}
  {!on && s.book && <p className="readout-note">No spool is set, so Slotly cannot check if there is enough filament.</p>}
  {on && wantType && wantType !== on.spool.material && <div className="info-line warn"><span className="tag">Warn</span><span>Sliced for <b>{wantType}</b>, but {on.spool.name} is <b>{on.spool.material}</b>.</span></div>}
  {has ? <p className="readout-note">This copy pauses before layer {has} to change the filament.</p> : <div className="need-pause">
   <label className="mfg-check"><input type="checkbox" checked={pause} onChange={e => setPause(e.target.checked)} /><span className="mfg-checkbox" aria-hidden="true" />Pause to change the filament{scan && <i className="busy" />}</label>
   {pause && use && <><NumField label="Before layer" unit={`/ ${total}`} min={2} max={total} step={1} value={layer} onChange={setLayer} />
    <p className="field-note">{valid ? <>{when ? <>After about {duration(when)}. </> : null}{limit === null ? 'The printer beeps and waits as long as needed.' : <><b>Be there: this printer waits {limit} min at most, then the print is lost.</b></>}</> : `Choose a layer from 2 to ${total}.`}</p></>}
   {failed && <p className="field-note">{failed}</p>}
  </div>}
 </>;
}
/** For the queue: does the spool last for all of it? `mm` per job, in order. */
export function QueueNeed({ jobs }: { jobs: { label: string; mm: number }[] }) {
 const s = useSpools(), on = onPrinter(s, undefined); if (!on) return null;
 let left = on.left; const at = jobs.findIndex(j => (left -= gramsOf(j.mm, on.spool.material)) < 0);
 return at < 0 ? <p className="readout-note">{on.spool.name} has {g(on.left)}, enough for all of them.</p>
  : <div className="info-line warn"><span className="tag">Warn</span><span><b>Not enough filament for all of them.</b> {on.spool.name} has {g(on.left)} and runs out during {jobs[at].label}.</span></div>;
}
