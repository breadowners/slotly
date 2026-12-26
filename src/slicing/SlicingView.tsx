/**
 * Slicing workspace: PrusaSlicer (through the local bridge) with Slotly's plate nesting.
 *  - Inspector: profile, filament and the validated quick overrides; changed values carry a signal mark.
 *  - Stage: G-code toolpath preview of the selected plate (or its part footprints before slicing).
 *  - Plates: per-plate status, slice / preview / download, Slice all, totals, Send to Manufacturing.
 */
import { isOwner } from '../session';
import { PUBLIC } from '../site';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAppState } from '../appState';
import { StatusbarSlot, TopbarSlot, statusDotClass, useShell, useViewActive } from '../shell';
import { configHash, effectiveStatus, jobsStore, slicingSummary, useJobs, type PlateJob, type SliceStatus } from '../jobs';
import type { PrintPlate } from '../printing';
import { plateThumb } from '../manufacturing/thumbs';
import { NumField, Range, Stepper, TitleBlock, pad } from '../ui';
import { finishName } from '../finish';
import { plateOffset } from '../../server/profiles';
import { BridgeError, FILL_PATTERNS, OVERRIDES, SEAM_POSITIONS, gcodeExists, gcodeUrl, openInPrusaSlicer, profileMismatch, profileTooSmall, slicerStatus, type SlicerStatus } from './api';
import { freshJobs, sliceRunner, useSliceRunner } from './runner';
import { cachedModel, loadGcodeModel } from './loader';
import GcodePreview, { type Ghost } from './GcodePreview';
import type { GcodeModel } from './gcode';
import { FILL_LABELS, LAYER_PRESETS, SEAM_LABELS, baseValues, changedKeys, checkAdvanced, clampOverride, effectiveValue, formatCost, formatDuration, formatGrams, formatMeters, formatMm, normalizeOverride, type BaseValues, type Overrides } from './settings';
import { ORCA_PATTERNS, ORCA_SEAMS } from './browser/presets';
import { EngineNote, PresetFields, PrintGuide, PrinterPrompt, saveGcode, usePublicSetup } from './browser/ui';
import './slicing.css';

const Section = ({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) => <section className="section"><header className="section-head"><h3 className="micro">{title}</h3>{aside}</header>{children}</section>;
/** Instrument readout: "8h 22m" → 8 H 22 M, numbers in the readout size, units in small faint caps. */
const Readout = ({ text }: { text: string }) => <>{text.split(/(\d[\d.,]*)/).filter(t => t.trim()).map((t, i) => /\d/.test(t) ? <React.Fragment key={i}>{t}</React.Fragment> : <i key={i} className="u">{t.trim()}</i>)}</>;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const plateName = (i: number) => `Plate ${pad(i + 1)}`;
const EXPIRED = `This result is no longer ${PUBLIC ? 'in this browser' : 'on this computer'}. Slice the plate again.`;
const SLICER = PUBLIC ? 'OrcaSlicer engine' : 'PrusaSlicer';
/** A sliced plate's G-code: a link to the server's copy, or the file kept in this browser. */
function GcodeLink({ job, label, children, onError }: { job: PlateJob; label: string; children: React.ReactNode; onError: (message: string) => void }) {
 if (!PUBLIC) return <a className="pr-act" title={`Download ${job.filename}`} aria-label={label} href={gcodeUrl(job.jobId!)} download={job.filename}>{children}</a>;
 return <button className="pr-act" title={`Download ${job.filename}`} aria-label={label} onClick={() => { saveGcode(job.jobId!, job.filename!).catch(e => onError((e as Error).message)); }}>{children}</button>;
}

// ---------- Override controls ----------
type Ctx = { overrides: Overrides; base: BaseValues; disabled: boolean };
const commit = (key: string, value: number | string | boolean | undefined, base: BaseValues) => jobsStore.setOverride(key, normalizeOverride(key, value, base));

/** Signal mark + reset when a value differs from the profile; an empty slot otherwise (keeps rows aligned). */
function Mark({ k, ctx, label }: { k: string; ctx: Ctx; label: string }) {
 const changed = changedKeys(ctx.overrides, ctx.base).includes(k);
 if (!changed) return <span className="ovr-mark" aria-hidden="true" />;
 const raw = ctx.base[k];
 return <button type="button" className="ovr-mark" data-changed onClick={() => jobsStore.setOverride(k, undefined)} title={`Changed from profile${raw !== undefined ? ` (${raw})` : ''} · Reset`} aria-label={`Reset ${label} to the profile value${raw !== undefined ? ` ${raw}` : ''}`}><i /><b aria-hidden="true">↺</b></button>;
}
function Row({ k, ctx, label, children }: { k: string; ctx: Ctx; label: string; children: React.ReactNode }) {
 return <div className="ovr" data-changed={changedKeys(ctx.overrides, ctx.base).includes(k) || undefined}>{children}<Mark k={k} ctx={ctx} label={label} /></div>;
}
/** Numeric override: typing keeps a draft; valid values commit live, out-of-range input is clamped on blur. */
function OvrNum({ k, ctx, label, unit, step = 1, hint }: { k: string; ctx: Ctx; label: string; unit: string; step?: number; hint?: string }) {
 const spec = OVERRIDES[k] as { min: number; max: number }, eff = effectiveValue(k, ctx.overrides, ctx.base);
 const [draft, setDraft] = useState<number | null>(null);
 const ok = (n: number) => Number.isFinite(n) && n >= spec.min && n <= spec.max;
 return <Row k={k} ctx={ctx} label={label}><div className="ovr-num" onBlur={() => { if (draft !== null && Number.isFinite(draft)) commit(k, clampOverride(k, draft), ctx.base); setDraft(null); }}>
  <NumField label={label} value={draft ?? (typeof eff === 'number' ? eff : NaN)} min={spec.min} max={spec.max} step={step} unit={unit} hint={hint} onChange={n => { setDraft(n); if (ok(n)) commit(k, n, ctx.base); }} />
 </div></Row>;
}
function OvrStepper({ k, ctx, label, options }: { k: string; ctx: Ctx; label: string; options: number[] }) {
 const v = Number(effectiveValue(k, ctx.overrides, ctx.base) ?? options[0]);
 return <Row k={k} ctx={ctx} label={label}><div className="field"><span className="field-label static">{label}</span><Stepper label={label} value={v} options={options.includes(v) ? options : [...options, v].sort((a, b) => a - b)} onChange={n => commit(k, n, ctx.base)} /></div></Row>;
}
function OvrSelect({ k, ctx, label, options }: { k: string; ctx: Ctx; label: string; options: [string, string][] }) {
 const v = String(effectiveValue(k, ctx.overrides, ctx.base) ?? '');
 const id = `ovr-${k}`;
 return <Row k={k} ctx={ctx} label={label}><div className="field"><label className="field-label static" htmlFor={id}>{label}</label><select id={id} className="select ovr-select" value={v} onChange={e => commit(k, e.target.value, ctx.base)}>{!options.some(([o]) => o === v) && <option value={v}>{v}</option>}{options.map(([o, name]) => <option key={o} value={o}>{name}</option>)}</select></div></Row>;
}

// ---------- Plate status ----------
function chip(status: SliceStatus, job?: PlateJob): { text: string; tone: string } {
 switch (status) {
  case 'done': return { text: `${formatDuration(job?.stats?.printTimeSeconds)} · ${formatGrams(job?.stats?.filamentGrams)}`, tone: 'ok' };
  case 'slicing': return { text: 'Slicing…', tone: 'busy' };
  case 'queued': return { text: 'Queued', tone: 'idle' };
  case 'stale': return { text: 'Stale', tone: 'warn' };
  case 'error': return { text: 'Error', tone: 'error' };
  default: return { text: 'Not sliced', tone: 'idle' };
 }
}

export default function SlicingView() {
 const { plates, plateHashes: hashes, plateFill, printer, invalid, errors, design, project, projectName, drawerId, revisionId, settings, connection, theme, notify, bed: slotlyBed, tiles, jointTest, setJointTestOpen, sliceTarget, setSliceTarget } = useAppState();
 const finish = useMemo(() => finishName(settings, tiles, connection).toLowerCase(), [settings, tiles, connection]);
 const jobs = useJobs(), run = useSliceRunner(), active = useViewActive(), { setTab } = useShell();
 const [status, setStatus] = useState<SlicerStatus | null>(null), [bridgeError, setBridgeError] = useState<BridgeError | null>(null), [checking, setChecking] = useState(false);
 const [selected, setSelected] = useState<number | 'test'>(0), [customLayer, setCustomLayer] = useState(false), [opening, setOpening] = useState(false);
 const stage = useRef<HTMLElement>(null);

 const check = () => { setChecking(true); slicerStatus().then(s => { setStatus(s); setBridgeError(null); }, e => { setBridgeError(e instanceof BridgeError ? e : new BridgeError(String(e), 0)); }).finally(() => setChecking(false)); };
 useEffect(() => { if (active) check(); }, [active]);
 useEffect(() => { if (!invalid && plates.length) jobsStore.prune(plates.length); }, [plates.length, invalid]);
 useEffect(() => {
  if (selected === 'test') { if (!jointTest.plate) setSelected(0); }
  else if (selected >= plates.length && plates.length) setSelected(0);
 }, [plates.length, selected, jointTest.plate]);
 useEffect(() => {
  if (sliceTarget === null) return;
  if (sliceTarget === 'test') { if (jointTest.plate) setSelected('test'); }
  else if (sliceTarget >= 0 && sliceTarget < plates.length) setSelected(sliceTarget);
  setSliceTarget(null);
 }, [sliceTarget, jointTest.plate, plates.length, setSliceTarget]);

 const cfg = jobs.config, cfgHash = configHash(cfg);
 const pub = PUBLIC ? usePublicSetup(printer, cfg) : null, setup = pub?.setup ?? null, [guide, setGuide] = useState(false);
 const profile = PUBLIC ? setup?.profile : status?.profiles.find(p => p.id === (cfg.profileId ?? status.defaultProfile)) ?? status?.profiles[0];
 const filament = status?.filaments.find(f => f.id === cfg.filamentId) ?? null;
 const base = useMemo(() => baseValues(profile, filament), [profile, filament]);
 const ctx: Ctx = { overrides: cfg.overrides, base, disabled: false };
 const changed = changedKeys(cfg.overrides, base), advErrors = checkAdvanced(cfg.advanced, profile?.settings), advBlocked = advErrors.some(Boolean);
 const mismatch = profileMismatch(printer, profile), tooSmall = profileTooSmall(printer, profile);
 const statuses = plates.map((_, i) => effectiveStatus(jobs.jobs[i], hashes[i], cfgHash));
 const testJob = jobs.testJob;
 const testStatus: SliceStatus = jointTest.plate ? effectiveStatus(testJob, jointTest.hash, cfgHash) : 'idle';
 const sum = slicingSummary(jobs, hashes, cfgHash);
 const ready = status?.available === true, unavailable = !!bridgeError?.unavailable || (status !== null && !status.available);
 // A Design bed larger than the profile bed is blocking: PrusaSlicer would silently leave parts out.
 const askPrinter = PUBLIC && ready && !pub!.loading && !pub!.error && !(setup && pub!.confirmed), hasProfile = !PUBLIC || (!!setup && pub!.confirmed);
 const canSlice = ready && hasProfile && !invalid && !advBlocked && !tooSmall;
 const canSliceTest = ready && hasProfile && !advBlocked && !tooSmall && !!jointTest.plate && jointTest.errors.length === 0;
 const archiveDesign = { ...design, snapshot: { drawerId, revisionId, name: projectName, project } };
 const sliceItems = (idx: number[]) => sliceRunner.start(idx.map(i => ({ plate: plates[i], designHash: hashes[i] })), archiveDesign, cfg);
 const sliceTestPlate = () => { if (jointTest.plate) sliceRunner.startTest({ plate: jointTest.plate, designHash: jointTest.hash }, invalid ? design : archiveDesign, cfg); };
 const todo = statuses.map((s, i) => [s, i] as const).filter(([s]) => s === 'idle' || s === 'stale' || s === 'error').map(([, i]) => i);
 const allDone = !todo.length && plates.length > 0 && statuses.every(s => s === 'done');

 // Results from earlier sessions: check they still exist on this computer (the bridge keeps the newest 48).
 const checked = useRef(new Set<string>());
 useEffect(() => {
  if (!ready || !active) return;
  Object.values(jobs.jobs).forEach(job => {
   if (job.status !== 'done' || !job.jobId || checked.current.has(job.jobId) || freshJobs.has(job.jobId)) return;
   checked.current.add(job.jobId);
   void gcodeExists(job.jobId).then(ok => { if (!ok && jobsStore.getState().jobs[job.plateIndex]?.jobId === job.jobId) jobsStore.setJob(job.plateIndex, { status: 'error', error: EXPIRED, jobId: undefined }); });
  });
  if (testJob?.status === 'done' && testJob.jobId && !checked.current.has(testJob.jobId) && !freshJobs.has(testJob.jobId)) {
   const id = testJob.jobId;
   checked.current.add(id);
   void gcodeExists(id).then(ok => { if (!ok && jobsStore.getState().testJob?.jobId === id) jobsStore.setTestJob({ status: 'error', error: EXPIRED, jobId: undefined }); });
  }
 }, [ready, active, jobs.jobs, testJob]);

 // Preview model for the selected plate (or the Joint Fit Test plate).
 const isTestSelected = selected === 'test' && !!jointTest.plate;
 const plate: PrintPlate | undefined = isTestSelected ? jointTest.plate! : plates[Math.min(typeof selected === 'number' ? selected : 0, Math.max(0, plates.length - 1))];
 const selectedLabel = isTestSelected ? 'Fit test' : plate ? plateName(plate.index) : '';
 const job = isTestSelected ? testJob : plate ? jobs.jobs[plate.index] : undefined;
 const st: SliceStatus = isTestSelected ? testStatus : plate ? statuses[plate.index] : 'idle';
 const previewId = job?.jobId && (st === 'done' || st === 'stale') ? job.jobId : null;
 const [model, setModel] = useState<{ id: string; model: GcodeModel } | null>(null), [modelError, setModelError] = useState<string | null>(null), [loadingModel, setLoadingModel] = useState(false);
 useEffect(() => {
  setModelError(null);
  if (!previewId || !active) return;
  const hit = cachedModel(previewId); if (hit) { setModel({ id: previewId, model: hit }); return; }
  let live = true; setLoadingModel(true);
  loadGcodeModel(previewId).then(m => { if (live) setModel({ id: previewId, model: m }); }, (e: BridgeError) => {
   if (!live) return; setModelError(e.message);
   if (e.status === 404 && plate) {
    if (isTestSelected) jobsStore.setTestJob({ status: 'error', error: EXPIRED, jobId: undefined });
    else jobsStore.setJob(plate.index, { status: 'error', error: EXPIRED, jobId: undefined });
   }
  }).finally(() => { if (live) setLoadingModel(false); });
  return () => { live = false; };
 }, [previewId, active]);
 const shown = model && model.id === previewId ? model.model : null;

 const thumbs = useMemo(() => plates.map((p, i) => plateThumb(p, hashes[i], design, theme)), [plates, hashes, design, theme]);
 const testThumb = useMemo(() => jointTest.plate ? plateThumb(jointTest.plate, jointTest.hash, design, theme) : null, [jointTest.plate, jointTest.hash, design, theme]);
 const offset = plateOffset(profile?.bed, slotlyBed);
 const ghosts: Ghost[] = plate ? plate.parts.map(p => ({ x: p.x + offset.x, y: p.y + offset.y, width: p.placedWidth, length: p.placedLength, label: p.label })) : [];

 const layer = Number(effectiveValue('layer_height', cfg.overrides, base) ?? NaN);
 const layerIsPreset = LAYER_PRESETS.some(p => Math.abs(p - layer) < 1e-9);
 const infill = Number(effectiveValue('fill_density', cfg.overrides, base) ?? 0);
 const supports = effectiveValue('support_material', cfg.overrides, base) === true;
 const engine = PUBLIC ? (unavailable ? 'Slicing unavailable' : 'OrcaSlicer engine') : status ? (status.binary ? `PrusaSlicer ${status.version ?? ''}`.trim() : 'PrusaSlicer not found') : bridgeError ? 'Bridge unavailable' : 'Checking engine…';
 const engineTone = checking && !status ? 'busy' : ready ? 'ok' : 'error';

 const openDesktop = async () => {
  if (!plate) return;
  setOpening(true);
  try { await openInPrusaSlicer(plate, design, profile?.id); notify(`${selectedLabel} opened in PrusaSlicer.`); } catch (e) { notify((e as Error).message); } finally { setOpening(false); }
 };
 const resetAll = () => { jobsStore.setConfig({ overrides: {}, advanced: [] }); setCustomLayer(false); notify('Settings reset to the profile.'); };
 const setAdvanced = (rows: [string, string][]) => jobsStore.setConfig({ advanced: rows });
 const sendToManufacturing = () => {
  setTab('manufacturing');
  notify(sum.done ? `${sum.done} sliced ${sum.done === 1 ? 'plate' : 'plates'} ready to print.` : 'Fit test ready to print.');
 };
 /** One file per plate; a short pause between them, or browsers keep only the last. */
 const downloadAll = async () => {
  try { for (const [i, s] of statuses.entries()) if (s === 'done') { const j = jobs.jobs[i]; await saveGcode(j.jobId!, j.filename!); await new Promise(r => setTimeout(r, 400)); } }
  catch (e) { notify((e as Error).message, 'error'); }
 };
 const preview = (target: number | 'test') => { setSelected(target); if (!matchMedia('(min-width: 1024px)').matches) stage.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };

 const statusbar = <StatusbarSlot>
  <span className="status-main" title={status?.binary ?? bridgeError?.message}><i className={statusDotClass(engineTone === 'ok' ? (run.running ? 'busy' : 'ok') : engineTone === 'busy' ? 'busy' : 'error')} />{engine}{profile ? ` · ${profile.name}` : ''}</span>
  {ready && <span className="seg">Layer <b>{formatMm(layer)}<i className="u">mm</i></b></span>}
  {ready && <span className="seg">Infill <b>{Math.round(infill)}%</b></span>}
  <span className="seg">Sliced <b>{sum.done}/{sum.total}</b>{sum.stale ? ` · ${sum.stale} stale` : ''}</span>
  {sum.done > 0 && <span className="seg">Est <b>{formatDuration(sum.printTimeSeconds)} · {formatGrams(sum.filamentGrams)}</b></span>}
  {!PUBLIC && <button className="seg seg-btn" onClick={() => setTab('manufacturing')} title="Open Manufacturing">03 Make →</button>}
 </StatusbarSlot>;

 if (PUBLIC && unavailable) return <>
  <div className="ws-empty slicing-empty sheet"><section className="ws-card crop" aria-labelledby="slicing-title">
   <h2 id="slicing-title">This browser cannot slice</h2><p>{status?.error} You can still export the plates and slice them in your own slicer.</p>
   <footer className="ws-card-foot"><button className="btn secondary" onClick={() => setTab('design')}><span className="arrow">←</span> Back to Design</button></footer>
  </section></div>
  {statusbar}
 </>;
 if (unavailable) return <>
  <div className="ws-empty slicing-empty sheet">
   <section className="ws-card crop" aria-labelledby="slicing-title">
    <div><span className="micro">Sheet 02 · Slicing · PrusaSlicer engine</span><h2 id="slicing-title">{bridgeError?.unavailable ? 'Slicing runs on your computer' : status?.binary ? 'The slicing engine is not ready' : 'PrusaSlicer was not found'}</h2></div>
    {bridgeError?.unavailable ? <>
     <p>This copy of Slotly has no slicer bridge. Run Slotly locally and it slices with PrusaSlicer on your machine, keeping the plate nesting from Design.</p>
     <ol className="slicing-steps">
      <li><span className="mono">01</span><span>Install <a href="https://www.prusa3d.com/page/prusaslicer_424/" target="_blank" rel="noreferrer">PrusaSlicer</a> 2.7 or newer.</span></li>
      <li><span className="mono">02</span><span>In the Slotly folder run <code>npm install</code>, then <code>npm run dev</code> (or <code>npm start</code>).</span></li>
      <li><span className="mono">03</span><span>Open the printed <code>http://localhost</code> address on this computer.</span></li>
     </ol>
    </> : <>
     <p>{status?.error ?? 'The slicer bridge answered, but slicing is unavailable.'}</p>
     <ol className="slicing-steps">
      <li><span className="mono">01</span><span>Install PrusaSlicer, or point Slotly at it: <code>PRUSASLICER_PATH="/Applications/PrusaSlicer.app" npm run dev</code></span></li>
      <li><span className="mono">02</span><span>Restart the dev server, then recheck.</span></li>
     </ol>
    </>}
    {bridgeError && !bridgeError.unavailable && <div className="info-line warn"><span className="tag">Warn</span><span>{bridgeError.message}</span></div>}
    <footer className="ws-card-foot">
     <button className="btn ghost" onClick={() => setTab('design')}><span className="arrow">←</span> Back to Design</button>
     <button className="btn secondary" onClick={check} disabled={checking}>{checking && <i className="busy" />}Recheck</button>
    </footer>
   </section>
  </div>
  {statusbar}
 </>;

 const cost = formatCost(sum.filamentCost);
 return <>
  <TopbarSlot>
   <span className="crumb mono" title={status?.binary ?? undefined}><span>{status?.version ? `PrusaSlicer ${status.version}` : SLICER}</span><i>/</i><b>{profile?.name ?? '…'}</b><i>/</i><b>{Number.isFinite(layer) ? `${formatMm(layer)} mm` : '—'}</b></span>
   <nav className="topbar-actions" aria-label="Slicing actions">
    <span className="engine-pill hide-sm" title={status?.binary ?? bridgeError?.message}><i className="dot" data-tone={run.running ? 'busy' : engineTone} />{ready ? (run.running ? 'Engine busy' : 'Engine ready') : engine}</span>
   </nav>
  </TopbarSlot>

  <aside className="inspector slicing-inspector" aria-label="Slicing settings">
   <div className="panel-scroll">
    <Section title={PUBLIC ? 'Printer' : 'Profile'} aside={changed.length ? <button className="section-aside reset-link" onClick={resetAll}>{changed.length} changed · Reset</button> : <span className="section-aside">As profile</span>}>
     {PUBLIC ? <PresetFields pub={pub!} /> : <><div className="sl-stack"><label className="field-label static" htmlFor="slicer-profile">Printer profile</label>
      <select id="slicer-profile" className="select wide" value={profile?.id ?? ''} disabled={!status} onChange={e => jobsStore.setConfig({ profileId: e.target.value === status?.defaultProfile ? null : e.target.value })}>{status?.profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>) ?? <option>Loading…</option>}</select>
     </div>
     <div className="sl-stack"><label className="field-label static" htmlFor="slicer-filament">Filament</label>
      <select id="slicer-filament" className="select wide" value={cfg.filamentId ?? ''} disabled={!status} onChange={e => jobsStore.setConfig({ filamentId: e.target.value || null })}>
       <option value="">{profile?.filament ? `${profile.filament} · profile` : 'Profile filament'}</option>
       {status?.filaments.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
      </select>
     </div></>}
     {profile && !PUBLIC && <dl className="profile-kv">
      <div><dt>Bed</dt><dd className="mono">{profile.bed ? `${formatMm(profile.bed.width)} × ${formatMm(profile.bed.length)}` : '—'}<i className="u">mm</i></dd></div>
      <div><dt>Height</dt><dd className="mono">{profile.maxHeight || '—'}<i className="u">mm</i></dd></div>
      <div><dt>Nozzle</dt><dd className="mono">{profile.nozzle ?? '—'}<i className="u">mm</i></dd></div>
      <div><dt>Firmware</dt><dd className="mono">{profile.gcodeFlavor ?? '—'}</dd></div>
     </dl>}
     {mismatch && <div className={`info-line ${tooSmall ? 'error' : 'warn'}`} role={tooSmall ? 'alert' : undefined}><span className="tag">{tooSmall ? 'Err' : 'Warn'}</span><span>{mismatch}{tooSmall ? ' Slicing is blocked: PrusaSlicer would leave out parts that fall off this bed.' : ''} <button className="link-inline" onClick={() => setTab('design')}>Change printer in Design</button></span></div>}
     {!status && <p className="readout-note">{checking ? 'Checking the slicing engine…' : 'Engine status unknown.'}</p>}
    </Section>

    <Section title="Quality">
     {PUBLIC ? <OvrNum k="layer_height" ctx={ctx} label="Layer height" unit="mm" step={0.02} /> : <><Row k="layer_height" ctx={ctx} label="Layer height"><div className="sl-stack">
      <span className="field-label static">Layer height</span>
      <div className="sl-seg" role="group" aria-label="Layer height">
       {LAYER_PRESETS.map(p => <button key={p} aria-pressed={!customLayer && Math.abs(p - layer) < 1e-9} onClick={() => { setCustomLayer(false); commit('layer_height', p, base); }} className="mono">{p.toFixed(2)}</button>)}
       <button aria-pressed={customLayer || (!layerIsPreset && Number.isFinite(layer))} onClick={() => setCustomLayer(true)}>Custom</button>
      </div>
     </div></Row>
     {(customLayer || (!layerIsPreset && Number.isFinite(layer))) && <OvrNum k="layer_height" ctx={ctx} label="Custom layer" unit="mm" step={0.01} />}</>}
     <OvrNum k="first_layer_height" ctx={ctx} label="First layer" unit="mm" step={0.02} />
    </Section>

    <Section title="Strength">
     <OvrStepper k="perimeters" ctx={ctx} label="Walls" options={range(1, 12)} />
     <OvrStepper k="top_solid_layers" ctx={ctx} label="Top layers" options={range(0, 20)} />
     <OvrStepper k="bottom_solid_layers" ctx={ctx} label="Bottom layers" options={range(0, 20)} />
     <Row k="fill_density" ctx={ctx} label="Infill"><div className="slider-row">
      <div className="kv"><span>Infill</span><span className="mono">{Math.round(infill)}%</span></div>
      <Range label="Infill density" valueText={`${Math.round(infill)} percent`} min={0} max={100} step={1} value={infill} onChange={n => commit('fill_density', n, base)} />
     </div></Row>
     <OvrSelect k="fill_pattern" ctx={ctx} label="Pattern" options={(PUBLIC ? ORCA_PATTERNS : FILL_PATTERNS).map((p): [string, string] => [p, FILL_LABELS[p] ?? p])} />
    </Section>

    <Section title="Adhesion">
     <OvrNum k="brim_width" ctx={ctx} label="Brim width" unit="mm" step={0.5} hint="0 = no brim" />
     <OvrStepper k="skirts" ctx={ctx} label="Skirt loops" options={range(0, 5)} />
    </Section>

    <Section title="Temperature">
     <OvrNum k="temperature" ctx={ctx} label="Nozzle" unit="°C" step={5} />
     <OvrNum k="first_layer_temperature" ctx={ctx} label="Nozzle · first layer" unit="°C" step={5} />
     <OvrNum k="bed_temperature" ctx={ctx} label="Bed" unit="°C" step={5} />
     <OvrNum k="first_layer_bed_temperature" ctx={ctx} label="Bed · first layer" unit="°C" step={5} />
    </Section>

    <Section title="Advanced">
     <OvrSelect k="seam_position" ctx={ctx} label="Seam" options={(PUBLIC ? ORCA_SEAMS : SEAM_POSITIONS).map((p): [string, string] => [p, SEAM_LABELS[p] ?? p])} />
     <Row k="support_material" ctx={ctx} label="Supports"><div className="field">
      <span className="field-label static" id="supports-label">Supports</span>
      <button role="switch" aria-checked={supports} aria-labelledby="supports-label" className="sl-switch" onClick={() => commit('support_material', !supports, base)}><span aria-hidden="true">Off</span><span aria-hidden="true">On</span></button>
     </div></Row>
     {supports && <p className="readout-note">Trays print without overhangs; supports only add time if the slicer finds any.</p>}
     {!PUBLIC && <div className="adv">
      <div className="readout-head"><span className="field-label static">Profile overrides</span><span className="mono">key = value</span></div>
      {cfg.advanced.map(([k, v], i) => <div className="adv-row" key={i} data-error={advErrors[i] ? true : undefined}>
       <input className="text-input" aria-label={`Setting ${i + 1} name`} list="slicer-settings" placeholder="infill_speed" value={k} spellCheck={false} onChange={e => setAdvanced(cfg.advanced.map((r, j) => j === i ? [e.target.value, r[1]] : r))} />
       <span className="adv-eq mono">=</span>
       <input className="text-input" aria-label={`Setting ${i + 1} value`} placeholder={profile?.settings[k.trim()] ?? 'value'} value={v} spellCheck={false} onChange={e => setAdvanced(cfg.advanced.map((r, j) => j === i ? [r[0], e.target.value] : r))} />
       <button className="icon-btn small" aria-label={`Remove setting ${i + 1}`} title="Remove" onClick={() => setAdvanced(cfg.advanced.filter((_, j) => j !== i))}>×</button>
       {advErrors[i] && <small className="adv-error">{advErrors[i]}</small>}
      </div>)}
      <datalist id="slicer-settings">{Object.keys(profile?.settings ?? {}).map(k => <option key={k} value={k} />)}</datalist>
      <button className="btn secondary small adv-add" onClick={() => setAdvanced([...cfg.advanced, ['', '']])}>+ Add override</button>
      <p className="readout-note">Tuning settings only: speeds, accelerations, cooling, infill, walls and seams, supports, ironing and retraction. G-code, motion encoding, offsets and bed geometry stay locked; the bridge checks every value.</p>
     </div>}
    </Section>
    {PUBLIC && <EngineNote />}
   </div>
   <footer className="inspector-foot">
    <button className="btn ghost small" onClick={resetAll} disabled={!changed.length && !cfg.advanced.length && (PUBLIC || !cfg.filamentId)}>Reset to profile</button>
    {!PUBLIC && isOwner() && <button className="btn ghost small" onClick={openDesktop} disabled={!ready || !plate || opening} title={plate ? `Open ${selectedLabel} in the PrusaSlicer desktop app` : undefined}>{opening && <i className="busy" />}Open in PrusaSlicer ↗</button>}
   </footer>
  </aside>

  <main className="stage" ref={stage}>
   <GcodePreview model={shown} bed={profile?.bed ?? shown?.bed} ghosts={ghosts} theme={theme}
    caption={plate ? <>{selectedLabel}{job?.version ? ` · v${job.version}` : ''}{shown ? null : <> · {plate.parts.length} {plate.parts.length === 1 ? 'part' : 'parts'}{isTestSelected ? ' · calibration gauge' : ` · ${finish} finish`} · not sliced</>}</> : null}
    titleBlock={figure => <TitleBlock sheet={2} caption={figure} cells={[{ label: 'Layer', value: Number.isFinite(layer) ? <>{formatMm(layer)} <i className="u">mm</i></> : '—' }, { label: 'Plate', value: isTestSelected ? 'TEST' : plates.length ? `${pad((plate?.index ?? 0) + 1)}/${pad(plates.length)}` : '—', hide: 'sm' }]} footer={{ label: 'Profile', value: profile?.name ?? (ready ? '—' : engine), hide: 'sm' }} />}>
    {plate && !shown && <div className="sl-stage-card" role="status" data-tone={(!isTestSelected && invalid) || st === 'error' ? 'error' : undefined}>
     {!isTestSelected && invalid ? <><span className="sc-tag">Err</span><strong>Resolve the design issue first</strong><small>{errors[0]}</small><button className="btn secondary small" onClick={() => setTab('design')}><span className="arrow">←</span> Back to Design</button></>
      : st === 'slicing' ? <><span className="sc-tag busy-tag"><i className="busy" />Slicing</span><strong>Slicing {selectedLabel}…</strong>{PUBLIC ? <><small>{run.progress?.text ?? 'Getting ready'}{run.progress?.percent !== undefined ? `, ${Math.round(run.progress.percent)}%` : ''}</small><i className="gauge"><i style={{ width: `${run.progress?.percent ?? 0}%` }} /></i></> : <small>PrusaSlicer is generating toolpaths.</small>}</>
      : st === 'queued' ? <><span className="sc-tag">Queued</span><strong>{selectedLabel} is queued</strong><small>It slices after the plates before it.</small></>
      : loadingModel || (previewId && !modelError) ? <><span className="sc-tag busy-tag"><i className="busy" />Reading</span><strong>Reading toolpaths…</strong></>
      : st === 'error' ? <><span className="sc-tag">Err</span><strong>{selectedLabel} did not slice</strong><small>{job?.error ?? modelError}</small><button className="btn secondary small" disabled={isTestSelected ? !canSliceTest : !canSlice} onClick={() => isTestSelected ? sliceTestPlate() : sliceItems([plate.index])}>Try again</button></>
      : askPrinter ? <PrinterPrompt />
      : <><span className="sc-tag">Not sliced</span><strong>{selectedLabel} is not sliced yet</strong><small>{plate.parts.length} {plate.parts.length === 1 ? 'part' : 'parts'}{isTestSelected ? ', tolerance coupons ready to calibrate fit.' : ', placed as in Design. Dashed outlines show where they print.'}</small><button className="btn primary small" disabled={isTestSelected ? !canSliceTest : !canSlice} onClick={() => isTestSelected ? sliceTestPlate() : sliceItems([plate.index])}>Slice {selectedLabel.toLowerCase()}</button></>}
    </div>}
    {plate && shown && st === 'stale' && <div className="issue stage-issue" role="alert" data-tone="warn"><span className="tag">Stale</span><div><strong>Out of date</strong><small>{job?.designHash !== (isTestSelected ? jointTest.hash : hashes[plate.index]) ? 'The design changed since this plate was sliced.' : 'Slicing settings changed since this plate was sliced.'}</small></div><button className="btn secondary small" disabled={isTestSelected ? !canSliceTest : !canSlice} onClick={() => isTestSelected ? sliceTestPlate() : sliceItems([plate.index])}>Re-slice</button></div>}
    {plate && shown && st === 'done' && job?.warnings?.length ? <div className="issue stage-issue" role="note" data-tone="warn"><span className="tag">Warn</span><div><strong>{job.warnings.length === 1 ? 'Slicer warning' : `${job.warnings.length} slicer warnings`}</strong><small>{job.warnings[0]}</small></div></div> : null}
    {!plate && <div className="sl-stage-card"><span className="sc-tag">Empty</span><strong>No plates</strong><small>{invalid ? errors[0] : 'Design some trays first.'}</small><button className="btn secondary small" onClick={() => setTab('design')}><span className="arrow">←</span> Back to Design</button></div>}
   </GcodePreview>
  </main>

  <aside className="modules slicing-plates" aria-label="Plates">
   <header className="panel-head"><h2>Plates</h2><span className="mono count">{plates.length}</span></header>
   <div className="slice-summary">
    <div><span className="micro">Print time</span><b>{sum.done ? <Readout text={formatDuration(sum.printTimeSeconds)} /> : '—'}</b></div>
    <div><span className="micro">Filament</span><b>{sum.done ? <Readout text={formatGrams(sum.filamentGrams)} /> : '—'}</b><small>{sum.done ? formatMeters(sum.filamentMm) : ''}</small>{sum.done && cost ? <small title="Estimated filament cost: the profile's filament_cost (price per kg) × weight. No currency is set in the profile.">est. cost {cost}</small> : null}</div>
    <div><span className="micro">Sliced</span><b>{sum.done}<i>/{sum.total}</i></b></div>
    {run.running && <div className="slice-progress" role="progressbar" aria-label="Slicing progress" aria-valuemin={0} aria-valuemax={run.total} aria-valuenow={run.finished + run.failed}>
     <div className="sp-head"><span>{run.currentIsTest ? 'Slicing fit test' : run.current !== null ? `Slicing ${plateName(run.current).toLowerCase()}` : 'Finishing…'}</span><span className="dim">{run.finished + run.failed + 1 > run.total ? run.total : run.finished + run.failed + 1} of {run.total}</span></div>
     <i className="gauge"><i style={{ width: `${(run.finished + run.failed) / Math.max(1, run.total) * 100}%` }} /></i>
    </div>}
   </div>
   <ul className="sl-plate-list">
    {jointTest.plate && testThumb ? (() => {
     const c = chip(testStatus, testJob);
     const meta = testStatus === 'done'
      ? `${testJob?.stats?.layers ?? '—'} layers · ${formatMeters(testJob?.stats?.filamentMm)}`
      : testStatus === 'stale' ? (testJob?.designHash !== jointTest.hash ? 'Test changed' : 'Settings changed')
      : testStatus === 'error' ? testJob?.error ?? 'Failed'
      : `${jointTest.plate.parts.length} coupons · ${jointTest.volumeCm3.toFixed(1)} cm³`;
     const downloadable = (testStatus === 'done' || testStatus === 'stale') && testJob?.jobId;
     return <li className="sl-plate fit-test-card" aria-current={isTestSelected || undefined}>
      <button className="pr-main" onClick={() => setSelected('test')} aria-label={`Joint fit test, ${c.text}`}>
       <img className="pr-thumb" src={testThumb} alt="" />
       <span className="pr-title"><span className="pr-head"><b>Fit test <span className="test-tag">Test</span>{testJob?.version ? <span className="ver-tag">v{testJob.version}</span> : null}</b><span className="pr-chip" data-tone={c.tone}>{testStatus === 'slicing' && <i className="busy" />}{c.text}</span></span><small title={meta}>{meta}</small></span>
      </button>
      <div className="pr-actions">
       {testStatus === 'queued'
        ? <button className="pr-act" title="Remove from queue" onClick={() => sliceRunner.dequeueTest()}>Dequeue</button>
        : <button className="pr-act" disabled={!canSliceTest || testStatus === 'slicing'} onClick={sliceTestPlate}>{testStatus === 'done' || testStatus === 'stale' ? 'Re-slice' : 'Slice'}</button>}
       <button className="pr-act" aria-pressed={isTestSelected} onClick={() => preview('test')}>View</button>
       <button className="pr-act" onClick={() => setJointTestOpen(true)}>Setup</button>
       {downloadable && <GcodeLink job={testJob!} label="Download fit test G-code" onError={m => notify(m)}>{PUBLIC ? 'G-code ↓' : '↓'}</GcodeLink>}
      </div>
     </li>;
    })() : <li className="fit-test-banner">
     <div><strong>Joint fit test</strong><small>Print quick tolerance coupons first</small></div>
     <button className="btn secondary small" onClick={() => setJointTestOpen(true)}>Setup</button>
    </li>}
    {plates.map((p, i) => {
     const s = statuses[i], j = jobs.jobs[i], c = chip(s, j);
     const partNames = p.parts.map(x => x.label.replace(/^Module /, '#')).join(', ');
     const meta = s === 'done' ? `${partNames} · ${j?.stats?.layers ?? '—'} layers` : s === 'stale' ? (j?.designHash !== hashes[i] ? 'Design changed' : 'Settings changed') : s === 'error' ? j?.error ?? 'Failed' : `${partNames} · ${Math.round((plateFill[i] ?? 0) * 100)}%`;
     const downloadable = (s === 'done' || s === 'stale') && j?.jobId;
     return <li key={i} className="sl-plate" aria-current={i === selected || undefined}>
      <button className="pr-main" onClick={() => setSelected(i)} aria-label={`${plateName(i)}, ${c.text}`}>
       <img className="pr-thumb" src={thumbs[i]} alt="" />
       <span className="pr-title"><span className="pr-head"><b>{plateName(i)}{j?.version ? <span className="ver-tag">v{j.version}</span> : null}</b><span className="pr-chip" data-tone={c.tone}>{s === 'slicing' && <i className="busy" />}{c.text}</span></span><small title={meta}>{meta}</small></span>
      </button>
      <div className="pr-actions">
       {s === 'queued' ? <button className="pr-act" title="Remove from queue" aria-label={`Remove ${plateName(i)} from the queue`} onClick={() => sliceRunner.dequeue(i)}>Dequeue</button>
        : <button className="pr-act" title={s === 'done' ? 'Slice again' : 'Slice'} aria-label={`${s === 'done' ? 'Re-slice' : 'Slice'} ${plateName(i)}`} disabled={!canSlice || s === 'slicing'} onClick={() => sliceItems([i])}>{s === 'done' || s === 'stale' ? 'Re-slice' : 'Slice'}</button>}
       <button className="pr-act" title="Preview" aria-label={`Preview ${plateName(i)}`} aria-pressed={i === selected} onClick={() => preview(i)}>View</button>
       {downloadable ? <GcodeLink job={j!} label={`Download ${plateName(i)} G-code`} onError={m => notify(m)}>G-code ↓</GcodeLink> : <button className="pr-act" disabled aria-label={`Download ${plateName(i)} G-code (not sliced)`}>G-code ↓</button>}
      </div>
     </li>;
    })}
    {!plates.length && <li className="empty-note">{invalid ? 'Resolve the design issue to plan plates.' : 'No plates yet.'}</li>}
   </ul>
   <footer className="plates-foot">
    {advBlocked && <p className="adv-error block">Fix the profile overrides in Advanced before slicing.</p>}
    {tooSmall && <p className="adv-error block">Pick a Design printer that fits this profile's bed before slicing.</p>}
    {/* Once every plate is sliced, the next step (Manufacturing) becomes the primary action. */}
    {run.running
     ? <button className="btn secondary block" onClick={() => sliceRunner.cancel()}>■ Cancel slicing</button>
     : <button className={`btn ${allDone ? 'secondary' : 'primary'} block`} disabled={!canSlice || !plates.length} onClick={() => sliceItems(todo.length ? todo : plates.map((_, i) => i))}>{allDone ? 'Re-slice all' : todo.length === plates.length ? `Slice all ${plates.length} ${plates.length === 1 ? 'plate' : 'plates'}` : `Slice ${todo.length} remaining`}</button>}
    {PUBLIC ? <><button className={`btn ${allDone && !run.running ? 'primary' : 'secondary'} block`} disabled={!sum.done || run.running} onClick={downloadAll}>Download G-code{sum.done > 1 ? `, ${sum.done} files` : ''}</button>
     {setup && (sum.done > 0 || testStatus === 'done') && <button className="btn ghost block" onClick={() => setGuide(true)}>How to print it</button>}</>
     : <button className={`btn ${(allDone || testStatus === 'done') && !run.running ? 'primary' : 'secondary'} block`} disabled={!sum.done && testStatus !== 'done'} onClick={sendToManufacturing}>Send to 03 Make <span className="arrow">→</span></button>}
   </footer>
  </aside>
  {guide && setup && <PrintGuide setup={setup} onClose={() => setGuide(false)} />}
  {statusbar}
 </>;
}
