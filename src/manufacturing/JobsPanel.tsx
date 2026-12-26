/**
 * Right panel: sliced plates from the Slicing workspace (upload / upload & print / queue all),
 * the Moonraker job queue, G-code files on the printer and recent print history.
 */
import { storageKey } from '../session';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAppState } from '../appState';
import { printKey } from '../library/api';
import { useShell } from '../shell';
import { configHash, effectiveStatus, useJobs, type PlateJob, type SliceStatus } from '../jobs';
import { pad } from '../ui';
import { printerStore, usePrinter } from './printer';
import { feeds, useFeeds } from './feeds';
import { ago, basename, bytes, duration, filament, fileVersion, isActive, reorderQueue, temp } from './format';
import { useConfirm } from './dialogs';
import { FilamentNeed, QueueNeed, type ChangePlan } from './FilamentPanel';
import { changeLayer } from './filament';
import { deleteFile, pauseQueue, preparePlate, printWithChange, queueFiles, removeQueued, setQueueOrder, startPrint, startQueue, uploadAndPrint, uploadPlate } from './actions';
import { thumbnailUrl } from './Stage';
import { plateThumb } from './thumbs';
import { SLOTLY_DIR, type FileMetadata, type HistoryJob } from './moonraker';

type Tab = 'plates' | 'queue' | 'files' | 'history';
const TAB_KEY = storageKey('slotly-mfg-jobs-tab');
const BED_CHECK = 'Bed is clear and ready';
const errText = (e: unknown) => (e as Error)?.message || String(e);

export default function JobsPanel() {
 const f = useFeeds(), p = usePrinter();
 const [tab, setTabState] = useState<Tab>(() => { try { const t = localStorage.getItem(TAB_KEY); return t === 'queue' || t === 'files' || t === 'history' ? t : 'plates'; } catch { return 'plates'; } });
 const setTab = (t: Tab) => { setTabState(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* session only */ } };
 const app = useAppState(), jobs = useJobs(), cfg = configHash(jobs.config);
 const ready = app.plateHashes.filter((h, i) => effectiveStatus(jobs.jobs[i], h, cfg) === 'done').length;
 const [scope, setScope] = useState<FileScope>('slotly');
 const slotlyFiles = (f.files ?? []).filter(x => x.path.startsWith(`${SLOTLY_DIR}/`)).length;
 // The Files count follows the folder the pane shows (slotly/ or all files).
 const counts: Record<Tab, string> = { plates: app.plates.length ? `${ready}/${app.plates.length}` : '0', queue: String(f.queue?.queued_jobs.length ?? '–'), files: f.files ? String(scope === 'all' ? f.files.length : slotlyFiles) : '–', history: f.history ? String(f.history.length) : '–' };
 const labels: Record<Tab, string> = { plates: 'Plates', queue: 'Queue', files: 'Files', history: 'History' };
 const order: Tab[] = ['plates', 'queue', 'files', 'history'];
 const onKey = (e: React.KeyboardEvent) => { const i = order.indexOf(tab), n = e.key === 'ArrowRight' ? order[(i + 1) % 4] : e.key === 'ArrowLeft' ? order[(i + 3) % 4] : null; if (n) { e.preventDefault(); setTab(n); document.getElementById(`mfg-tab-${n}`)?.focus(); } };
 const connected = p.conn === 'connected';
 return <aside className="modules mfg-jobs" aria-label="Jobs">
  <div className="panel-head"><h2>Jobs</h2>
   <button className="btn ghost small" onClick={() => feeds.refresh()} disabled={!connected} aria-label="Refresh files, queue and history" title="Refresh">{f.refreshing && <i className="busy" />}Refresh</button>
  </div>
  <div className="tabs" role="tablist" aria-label="Jobs" onKeyDown={onKey}>
   {order.map(t => <button key={t} id={`mfg-tab-${t}`} role="tab" className="tab" aria-selected={tab === t} aria-controls={`mfg-pane-${t}`} tabIndex={tab === t ? 0 : -1} onClick={() => setTab(t)}>{labels[t]}<span className="tab-count">{counts[t]}</span></button>)}
  </div>
  <div className="panel-scroll" id={`mfg-pane-${tab}`} role="tabpanel" aria-labelledby={`mfg-tab-${tab}`}>
   {tab === 'plates' && <PlatesPane />}
   {tab === 'queue' && <QueuePane />}
   {tab === 'files' && <FilesPane scope={scope} setScope={setScope} />}
   {tab === 'history' && <HistoryPane />}
  </div>
 </aside>;
}

const STATUS_LABEL: Record<SliceStatus, string> = { idle: 'Not sliced', queued: 'Queued', slicing: 'Slicing', done: 'Sliced', error: 'Failed', stale: 'Stale' };
type FileScope = 'slotly' | 'all';
type QueueState = { queue_state: string } | null | undefined;
/** Moonraker loads queued jobs by itself unless the queue is paused (automatic transition after each print, or right away when idle). */
const queueAutoStarts = (q: QueueState) => q?.queue_state !== 'paused';
/** What queueing means in the current queue state; when jobs can start by themselves the bed check is required. */
function queueTerms(q: QueueState, printing: boolean): { body: React.ReactNode; checklist?: string[] } {
 if (!queueAutoStarts(q)) return { body: <p className="readout-note">The queue is paused, so nothing prints until you start it from the Queue tab.</p> };
 return {
  body: <div className="info-line warn"><span className="tag">Warn</span><span>The job queue is <b>{q?.queue_state ?? 'not paused'}</b>: Moonraker can load and start queued jobs by itself {printing ? 'when the current print finishes' : 'once the printer is free'}, without asking again. Pause the queue first if the bed will not be clear.</span></div>,
  checklist: [BED_CHECK],
 };
}
/** Warnings PrusaSlicer reported for a sliced plate, shown before it goes to the printer. */
const SliceWarnings = ({ job }: { job: PlateJob }) => job.warnings?.length ? <div className="info-line warn"><span className="tag">Warn</span><span><b>{job.warnings.length === 1 ? 'Slicer warning' : `${job.warnings.length} slicer warnings`}:</b> {job.warnings.join(' ')}</span></div> : null;

function PlatesPane() {
 const app = useAppState(), jobs = useJobs(), p = usePrinter(), f = useFeeds(), { confirm, notify } = useConfirm(), { setTab } = useShell();
 const cfg = configHash(jobs.config), [busy, setBusy] = useState<Record<string, number | 'prep'>>({}), [error, setError] = useState<Record<string, string>>({});
 const connected = p.conn === 'connected', ready = connected && p.klippy === 'ready', printing = isActive(p.status.print_stats?.state);
 const onPrinter = (job?: PlateJob) => !!job?.uploaded && job.uploaded.printerUrl === p.url && !!f.files?.some(x => x.path === job.uploaded!.path);
 // Moonraker refuses to replace the file of a running or paused print (403), so that plate cannot be uploaded until it ends.
 const loadedPath = printing ? p.status.print_stats?.filename : undefined;
 const targetLoaded = (job?: PlateJob) => !!job?.filename && loadedPath === `${SLOTLY_DIR}/${job.filename}`;
 const thumb = (i: number) => plateThumb(app.plates[i], app.plateHashes[i], app.design, app.theme);
 const testPlate = app.jointTest.plate;
 const testJob = jobs.testJob;
 const testStatus: SliceStatus = testPlate ? effectiveStatus(testJob, app.jointTest.hash, cfg) : 'idle';
 const testDone = testStatus === 'done' && !!testJob?.jobId;
 const testThumb = testPlate ? plateThumb(testPlate, app.jointTest.hash, app.design, app.theme) : null;
 const rows = app.plates.map((plate, i) => { const job = jobs.jobs[i], status = effectiveStatus(job, app.plateHashes[i], cfg); return { plate, i, job, status, done: status === 'done' && !!job?.jobId }; });
 const done = rows.filter(r => r.done);
 const progress = (k: string | number) => (fr: number) => setBusy(b => ({ ...b, [String(k)]: fr }));
 const settle = (k: string | number) => setBusy(b => { const n = { ...b }; delete n[String(k)]; return n; });
 const run = async <T,>(k: string | number, fn: () => Promise<T>): Promise<T> => { const key = String(k); setBusy(b => ({ ...b, [key]: 0 })); setError(e => ({ ...e, [key]: '' })); try { return await fn(); } catch (e) { setError(x => ({ ...x, [key]: errText(e) })); throw e; } finally { settle(key); } };

 const printDetails = (job: PlateJob, temps: { extruder?: number; bed?: number }, filamentName?: string): [string, React.ReactNode][] => {
  const ver = job.version ? `v${job.version}` : fileVersion(job.filename);
  return [
   ['File', <span className="ellipsis" title={job.filename}>{job.filename}</span>],
   ...(ver ? [['Version', <span className="mono">{ver}</span>] as [string, React.ReactNode]] : []),
   ['Estimated time', job.stats ? job.stats.printTimeText || duration(job.stats.printTimeSeconds) : '—'],
   ['Filament', job.stats ? `${filament(job.stats.filamentGrams)} · ${filament(null, job.stats.filamentMm)}${filamentName ? ` · ${filamentName}` : ''}` : '—'],
   ['Layers · height', job.stats ? `${job.stats.layers} · ${job.stats.maxZ.toFixed(2)} mm` : '—'],
   ['Nozzle · bed', `${temps.extruder ? `${temps.extruder}°` : '—'} · ${temps.bed ? `${temps.bed}°` : '—'}`],
   ['Printer', p.printer?.hostname ?? p.url],
  ];
 };
 const askUploadPrint = async (r: typeof rows[number]) => {
  const job = r.job!;
  setBusy(b => ({ ...b, [String(r.i)]: 'prep' })); setError(e => ({ ...e, [String(r.i)]: '' }));
  let prepared;
  try { prepared = await preparePlate(job); } catch (e) { setError(x => ({ ...x, [String(r.i)]: errText(e) })); settle(r.i); return; }
  settle(r.i);
  const plan: ChangePlan = { layer: null };
  confirm({
   kicker: `Plate ${pad(r.i + 1)} · start print`, title: 'Upload and start printing?', confirm: 'Upload & print',
   thumb: thumb(r.i), details: printDetails(job, prepared.temps, prepared.filament), checklist: [BED_CHECK],
   body: <><SliceWarnings job={job} /><FilamentNeed mm={job.stats?.filamentMm} seconds={job.stats?.printTimeSeconds} type={prepared.type} blob={async () => prepared.blob} plan={plan} /><p className="readout-note">Uploads to <code>gcodes/{SLOTLY_DIR}/</code>, then the printer heats up and starts right away.</p></>,
   run: () => run(r.i, () => go(plan, () => uploadAndPrint(job, prepared, progress(r.i)), layer => printWithChange(prepared.blob, job.filename!, layer, progress(r.i)))), done: `Printing plate ${pad(r.i + 1)}`,
  });
 };
 const askPrintUploaded = (r: typeof rows[number]) => {
  const job = r.job!, path = job.uploaded!.path, meta = f.meta[path];
  feeds.ensureMeta(path);
  const plan: ChangePlan = { layer: null };
  confirm({
   kicker: `Plate ${pad(r.i + 1)} · start print`, title: 'Start printing?', confirm: 'Start print',
   thumb: thumb(r.i), details: printDetails(job, { extruder: meta?.first_layer_extr_temp, bed: meta?.first_layer_bed_temp }, meta?.filament_name), checklist: [BED_CHECK],
   body: <><SliceWarnings job={job} /><FilamentNeed mm={job.stats?.filamentMm} seconds={job.stats?.printTimeSeconds} type={meta?.filament_type} blob={async () => (await preparePlate(job)).blob} plan={plan} /><p className="readout-note">Already on the printer as <code>{path}</code>.</p></>,
   run: () => run(r.i, async () => { await go<unknown>(plan, () => startPrint(path), async layer => printWithChange((await preparePlate(job)).blob, path, layer, progress(r.i))); }), done: `Printing plate ${pad(r.i + 1)}`,
  });
 };
 const askUploadPrintTest = async () => {
  if (!testJob || !testThumb) return;
  setBusy(b => ({ ...b, test: 'prep' })); setError(e => ({ ...e, test: '' }));
  let prepared;
  try { prepared = await preparePlate(testJob); } catch (e) { setError(x => ({ ...x, test: errText(e) })); settle('test'); return; }
  settle('test');
  confirm({
   kicker: 'Joint fit test · start print', title: 'Upload and print fit test?', confirm: 'Upload & print',
   thumb: testThumb, details: printDetails(testJob, prepared.temps, prepared.filament), checklist: [BED_CHECK],
   body: <><SliceWarnings job={testJob} /><p className="readout-note">Uploads compact tolerance coupons to <code>gcodes/{SLOTLY_DIR}/</code> and starts printing right away.</p></>,
   run: () => run('test', () => uploadAndPrint(testJob, prepared, progress('test'), true)), done: 'Printing joint fit test',
  });
 };
 const askPrintUploadedTest = () => {
  if (!testJob?.uploaded || !testThumb) return;
  const path = testJob.uploaded.path, meta = f.meta[path];
  feeds.ensureMeta(path);
  confirm({
   kicker: 'Joint fit test · start print', title: 'Print joint fit test?', confirm: 'Start print',
   thumb: testThumb, details: printDetails(testJob, { extruder: meta?.first_layer_extr_temp, bed: meta?.first_layer_bed_temp }, meta?.filament_name), checklist: [BED_CHECK],
   body: <><SliceWarnings job={testJob} /><p className="readout-note">Already on the printer as <code>{path}</code>.</p></>,
   run: () => run('test', () => startPrint(path)), done: 'Printing joint fit test',
  });
 };
 const uploadTest = () => { if (testJob) void run('test', () => uploadPlate(testJob, undefined, progress('test'), true)).then(() => notify(`Fit test uploaded to ${SLOTLY_DIR}/`), () => undefined); };
 const upload = (r: typeof rows[number]) => void run(r.i, () => uploadPlate(r.job!, undefined, progress(r.i))).then(() => notify(`Plate ${pad(r.i + 1)} uploaded to ${SLOTLY_DIR}/`), () => undefined);
 // A plate whose new G-code would replace the file being printed is left out (Moonraker would refuse the upload).
 const skipped = done.filter(r => !onPrinter(r.job) && targetLoaded(r.job)), queueable = done.filter(r => !skipped.includes(r));
 const pending = queueable.filter(r => !onPrinter(r.job));
 const totalTime = queueable.reduce((n, r) => n + (r.job?.stats?.printTimeSeconds ?? 0), 0);
 const askQueueAll = () => { const terms = queueTerms(f.queue, printing); confirm({
  kicker: 'Job queue', title: `Queue ${queueable.length} plate${queueable.length === 1 ? '' : 's'}?`, confirm: pending.length ? 'Upload & queue' : 'Queue',
  details: [['Plates', queueable.map(r => pad(r.i + 1)).join(', ')], ['To upload', String(pending.length)], ...(skipped.length ? [['Left out', `${skipped.map(r => pad(r.i + 1)).join(', ')} · printing now`] as [string, string]] : []), ['Total time', duration(totalTime)], ['Queue', f.queue ? `${f.queue.queued_jobs.length} queued · ${f.queue.queue_state}` : '—']],
  body: <><QueueNeed jobs={queueable.map(r => ({ label: `plate ${pad(r.i + 1)}`, mm: r.job?.stats?.filamentMm ?? 0 }))} />{terms.body}{skipped.length ? <p className="readout-note">Plate {skipped.map(r => pad(r.i + 1)).join(', ')} is printing right now; its new G-code cannot replace the loaded file until that print ends.</p> : null}<p className="readout-note">Adds the plates to Moonraker's job queue in plate order.</p></>,
  checklist: terms.checklist,
  run: async () => {
   const paths: string[] = [];
   for (const r of queueable) paths.push(onPrinter(r.job) ? r.job!.uploaded!.path : await run(r.i, () => uploadPlate(r.job!, undefined, progress(r.i))));
   await queueFiles(paths);
  },
  done: `${queueable.length} plate${queueable.length === 1 ? '' : 's'} added to the queue`,
 }); };

 if (app.invalid) return <div className="empty-note"><span className="tag">Err</span> Resolve the design issue in Design first.</div>;
 return <>
  <div className="pane-head">
   <span className="readout-note">{done.length}/{rows.length} sliced{done.length ? ` · ${duration(totalTime)}` : ''}</span>
   <button className="btn secondary small" disabled={!queueable.length || !connected} onClick={askQueueAll} title={!connected ? 'Connect to the printer first' : 'Upload sliced plates and add them to the job queue'}>+ Queue all</button>
  </div>
  {!done.length && !testDone && <div className="pane-empty"><p>No sliced plates yet. Slice a joint fit test or your plates in the Slicing workspace and they appear here, ready to upload.</p><button className="btn secondary small" onClick={() => setTab('slicing')}><span className="arrow">←</span> 02 Slice</button></div>}
  <ul className="plate-list">
   {testPlate && testThumb ? (() => {
    const b = busy.test, up = onPrinter(testJob), ver = testJob?.version ? `v${testJob.version}` : fileVersion(testJob?.filename);
    return <li className="plate-row fit-test-row" data-status={testStatus}>
     <img className="plate-thumb" src={testThumb} alt="" />
     <div className="plate-text">
      <div className="plate-title"><b>Fit test <span className="test-tag">Test</span>{ver && <span className="ver-tag">{ver}</span>}</b><span className="badge" data-tone={up ? 'ok' : testStatus}>{up ? 'On printer' : STATUS_LABEL[testStatus]}</span></div>
      <span className="plate-sub">{testJob?.stats && (testDone || testStatus === 'stale') ? `${testJob.stats.printTimeText || duration(testJob.stats.printTimeSeconds)} · ${filament(testJob.stats.filamentGrams)} · ${testJob.stats.layers} layers` : `${testPlate.parts.length} coupons · ${app.jointTest.volumeCm3.toFixed(1)} cm³`}</span>
      {error.test && <span className="plate-error">{error.test}</span>}
      {typeof b === 'number' && <span className="upload-bar gauge" role="progressbar" aria-label="Uploading joint fit test" aria-valuenow={Math.round(b * 100)}><i style={{ width: `${Math.max(4, b * 100)}%` }} /></span>}
     </div>
     <div className="plate-actions">
      {testDone ? <>
       <button className="btn ghost small" disabled={!connected || b !== undefined || targetLoaded(testJob)} onClick={uploadTest} title={targetLoaded(testJob) ? 'This file is printing; it can be replaced when the print ends' : up ? 'Upload again' : `Upload to gcodes/${SLOTLY_DIR}/`}>{b !== undefined ? <i className="busy" /> : '↑'} {up ? 'Re-upload' : 'Upload'}</button>
       <button className="btn secondary small" disabled={!ready || printing || b !== undefined} title={!ready ? 'Connect to a ready printer first' : printing ? 'The printer is busy' : up ? 'Print the uploaded fit test' : 'Upload, then print fit test'} onClick={() => up ? askPrintUploadedTest() : void askUploadPrintTest()}>{up ? 'Print' : 'Upload & print'}</button>
      </> : testStatus === 'slicing' || testStatus === 'queued' ? <i className="busy dim" /> : <button className="btn ghost small" onClick={() => app.setJointTestOpen(true)}>Slice test</button>}
      <button className="btn ghost small" title="Configure coupons or apply the best-fitting tolerance to your design" onClick={() => app.setJointTestOpen(true)}>Apply fit</button>
     </div>
    </li>;
   })() : <li className="fit-test-banner">
    <div><strong>Joint fit test</strong><small>Test joint clearance before full print</small></div>
    <button className="btn secondary small" onClick={() => app.setJointTestOpen(true)}>Setup</button>
   </li>}
   {rows.map(r => { const b = busy[String(r.i)], up = onPrinter(r.job), ver = r.job?.version ? `v${r.job.version}` : fileVersion(r.job?.filename), partNames = r.plate.parts.map(x => x.label.replace(/^Module /, '#')).join(', '); return <li key={r.i} className="plate-row" data-status={r.status}>
    <img className="plate-thumb" src={thumb(r.i)} alt="" />
    <div className="plate-text">
     <div className="plate-title"><b>Plate {pad(r.i + 1)}{ver && <span className="ver-tag">{ver}</span>}</b><span className="badge" data-tone={up ? 'ok' : r.status}>{up ? 'On printer' : STATUS_LABEL[r.status]}</span></div>
     <span className="plate-sub">{r.job?.stats && (r.done || r.status === 'stale') ? `${partNames} · ${r.job.stats.printTimeText || duration(r.job.stats.printTimeSeconds)} · ${filament(r.job.stats.filamentGrams)}` : `${partNames} (${r.plate.parts.length} ${r.plate.parts.length === 1 ? 'part' : 'parts'})`}</span>
     {error[String(r.i)] && <span className="plate-error">{error[String(r.i)]}</span>}
     {typeof b === 'number' && <span className="upload-bar gauge" role="progressbar" aria-label={`Uploading plate ${r.i + 1}`} aria-valuenow={Math.round(b * 100)}><i style={{ width: `${Math.max(4, b * 100)}%` }} /></span>}
    </div>
    <div className="plate-actions">
     {r.done ? <>
      <button className="btn ghost small" disabled={!connected || b !== undefined || targetLoaded(r.job)} onClick={() => upload(r)} title={targetLoaded(r.job) ? 'This file is printing; it can be replaced when the print ends' : up ? 'Upload again (replaces the file on the printer)' : `Upload to gcodes/${SLOTLY_DIR}/`}>{b !== undefined ? <i className="busy" /> : '↑'} {up ? 'Re-upload' : 'Upload'}</button>
      <button className="btn secondary small" disabled={!ready || printing || b !== undefined} title={!ready ? 'Connect to a ready printer first' : printing ? 'The printer is busy' : up ? 'Print the uploaded file' : 'Upload, then print'} onClick={() => up ? askPrintUploaded(r) : void askUploadPrint(r)}>{up ? 'Print' : 'Upload & print'}</button>
     </> : r.status === 'slicing' || r.status === 'queued' ? <i className="busy dim" /> : <button className="btn ghost small" onClick={() => setTab('slicing')}>{r.status === 'stale' ? 'Re-slice' : 'Slice'}</button>}
    </div>
   </li>; })}
  </ul>
 </>;
}

function QueuePane() {
 const f = useFeeds(), p = usePrinter(), { confirm, notify } = useConfirm();
 const q = f.queue, jobs = q?.queued_jobs ?? [], connected = p.conn === 'connected', ready = connected && p.klippy === 'ready';
 const idle = !isActive(p.status.print_stats?.state);
 const [busy, setBusy] = useState(false);
 const act = async (fn: () => Promise<unknown>, done?: string) => { setBusy(true); try { await fn(); if (done) notify(done); } catch (e) { notify(errText(e)); } finally { setBusy(false); } };
 const askStart = () => confirm({
  kicker: 'Job queue · physical action', title: idle && jobs.length ? 'Start the queue and print?' : 'Start the queue?', confirm: 'Start queue',
  details: [['Next job', jobs[0] ? basename(jobs[0].filename) : '—'], ['Queued', String(jobs.length)], ['Printer', p.status.print_stats?.state ?? '—']],
  checklist: idle && jobs.length ? [BED_CHECK] : undefined,
  body: <p className="readout-note">{idle && jobs.length ? 'The printer is idle, so Moonraker loads the next job and starts printing right away.' : 'The next job loads when the current print finishes.'}</p>,
  run: () => startQueue(), done: 'Queue started',
 });
 const askClear = () => confirm({ kicker: 'Job queue', title: `Remove all ${jobs.length} queued jobs?`, tone: 'danger', confirm: 'Clear queue', body: <p className="readout-note">Files stay on the printer.</p>, run: () => removeQueued('all'), done: 'Queue cleared' });
 const move = (i: number, d: number) => { const names = reorderQueue(jobs, i, d); if (names) void act(() => setQueueOrder(names)); };
 if (!connected) return <div className="empty-note">Connect to the printer to see its job queue.</div>;
 return <>
  <div className="pane-head">
   <span className="queue-state"><i className="dot" data-tone={q?.queue_state === 'ready' ? 'ok' : q?.queue_state === 'paused' ? 'warn' : 'busy'} /><span>{q ? q.queue_state : f.queueError ? 'unavailable' : 'loading'}</span></span>
   <span className="pane-actions">
    {q?.queue_state === 'paused' ? <button className="btn secondary small" disabled={!ready || busy} onClick={askStart}>Start</button>
     : <button className="btn secondary small" disabled={busy || !q} onClick={() => void act(() => pauseQueue(), 'Queue paused')} title="Hold the queue: no job loads automatically">Pause</button>}
    <button className="btn ghost small" disabled={!jobs.length || busy} onClick={askClear}>Clear</button>
   </span>
  </div>
  {f.queueError && <div className="empty-note">{f.queueError}</div>}
  {q && !jobs.length && <div className="pane-empty"><p>The queue is empty. Use <b>Queue all</b> on the Plates tab or <b>Queue</b> on a file.</p></div>}
  <ol className="file-list">
   {jobs.map((j, i) => { const ver = fileVersion(j.filename); return <li key={j.job_id} className="file-row">
    <span className="file-idx">{pad(i + 1)}</span>
    <div className="file-text"><span className="file-name" title={j.filename}>{ver && <span className="ver-tag">{ver}</span>}{basename(j.filename)}</span><span className="file-sub">{j.filename.includes('/') ? `${j.filename.slice(0, j.filename.lastIndexOf('/'))}/ · ` : ''}queued {duration(j.time_in_queue)} ago</span></div>
    <span className="row-actions">
     <button className="icon-btn sm" disabled={i === 0 || busy} onClick={() => move(i, -1)} aria-label={`Move ${basename(j.filename)} up`} title="Move up">↑</button>
     <button className="icon-btn sm" disabled={i === jobs.length - 1 || busy} onClick={() => move(i, 1)} aria-label={`Move ${basename(j.filename)} down`} title="Move down">↓</button>
     <button className="icon-btn sm" disabled={busy} onClick={() => void act(() => removeQueued([j.job_id]))} aria-label={`Remove ${basename(j.filename)} from the queue`} title="Remove from queue">×</button>
    </span>
   </li>; })}
  </ol>
  {q && <p className="readout-note pane-foot">Moonraker moves to the next job automatically only when <code>automatic_transition</code> is enabled in moonraker.conf.</p>}
 </>;
}

function FilesPane({ scope, setScope }: { scope: FileScope; setScope: (s: FileScope) => void }) {
 const f = useFeeds(), p = usePrinter(), { confirm, notify } = useConfirm();
 const [pendingPrint, setPendingPrint] = useState(false), click = useRef(0);
 const connected = p.conn === 'connected', ready = connected && p.klippy === 'ready', printing = isActive(p.status.print_stats?.state);
 const list = useMemo(() => (f.files ?? []).filter(x => scope === 'all' || x.path.startsWith(`${SLOTLY_DIR}/`)), [f.files, scope]);
 const visible = list.slice(0, 60);
 useEffect(() => { for (const x of visible) feeds.ensureMeta(x.path); }, [visible.map(x => x.path).join('|'), f.epoch]); // eslint-disable-line react-hooks/exhaustive-deps
 const loadedPath = p.status.print_stats?.filename;
 const askPrint = async (path: string) => {
  // Only the latest click opens a dialog (metadata may still be loading for an earlier one).
  const id = ++click.current;
  let meta: FileMetadata | null | undefined = f.meta[path];
  if (!meta) { setPendingPrint(true); try { meta = await printerClientMeta(path); } catch { meta = null; } finally { setPendingPrint(false); } }
  if (id !== click.current) return;
  const plan: ChangePlan = { layer: null };
  confirm({
   kicker: 'Printer file · start print', title: 'Start printing?', confirm: 'Start print',
   thumb: thumbnailUrl(p.url, path, meta),
   details: [['File', <span className="ellipsis" title={path}>{path}</span>], ['Estimated time', duration(meta?.estimated_time)], ['Filament', `${filament(meta?.filament_weight_total, meta?.filament_total)}${meta?.filament_name ? ` · ${meta.filament_name}` : meta?.filament_type ? ` · ${meta.filament_type}` : ''}`], ['Layer · height', meta?.layer_height ? `${meta.layer_height} mm · ${meta.object_height?.toFixed(2) ?? '—'} mm` : '—'], ['Nozzle · bed', `${temp(meta?.first_layer_extr_temp, 0)} · ${temp(meta?.first_layer_bed_temp, 0)}`], ['Printer', p.printer?.hostname ?? p.url]],
   body: <FilamentNeed mm={meta?.filament_total} seconds={meta?.estimated_time} type={meta?.filament_type} blob={() => printerBlob(path)} plan={plan} file={path} />,
   checklist: [BED_CHECK], run: () => go<unknown>(plan, () => startPrint(path), async layer => printWithChange(await printerBlob(path), path, layer)), done: `Printing ${basename(path)}`,
  });
 };
 const askDelete = (path: string) => confirm({ kicker: 'Printer file', title: `Delete ${basename(path)}?`, tone: 'danger', confirm: 'Delete file', body: <p className="readout-note">Removes <code>gcodes/{path}</code> from the printer. This cannot be undone.</p>, run: () => deleteFile(path), done: `Deleted ${basename(path)}` });
 const askQueue = (path: string) => { const terms = queueTerms(f.queue, printing); confirm({
  kicker: 'Job queue', title: `Queue ${basename(path)}?`, confirm: 'Add to queue',
  details: [['File', <span className="ellipsis" title={path}>{path}</span>], ['Estimated time', duration(f.meta[path]?.estimated_time)], ['Queue', f.queue ? `${f.queue.queued_jobs.length} queued · ${f.queue.queue_state}` : '—']],
  body: terms.body, checklist: terms.checklist, run: () => queueFiles([path]), done: `${basename(path)} added to the queue`,
 }); };
 if (!connected) return <div className="empty-note">Connect to the printer to see its files.</div>;
 return <>
  <div className="pane-head">
   <div className="seg-control" role="group" aria-label="Folder"><button aria-pressed={scope === 'slotly'} onClick={() => setScope('slotly')}>{SLOTLY_DIR}/</button><button aria-pressed={scope === 'all'} onClick={() => setScope('all')}>All files</button></div>
   <span className="readout-note">{f.files ? `${list.length} file${list.length === 1 ? '' : 's'}` : 'loading'}</span>
  </div>
  {f.filesError && <div className="empty-note">{f.filesError}</div>}
  {f.files && !list.length && <div className="pane-empty"><p>{scope === 'slotly' ? `Nothing in gcodes/${SLOTLY_DIR}/ yet. Upload sliced plates from the Plates tab.` : 'No G-code files on the printer.'}</p></div>}
  <ul className="file-list">
   {visible.map(x => { const m = f.meta[x.path], loaded = x.path === loadedPath, ver = fileVersion(x.path); return <li key={x.path} className="file-row" data-loaded={loaded || undefined}>
    <div className="file-text">
     <span className="file-name" title={x.path}>{ver && <span className="ver-tag">{ver}</span>}{changeLayer(x.path) && <span className="ver-tag" title={`Pauses before layer ${changeLayer(x.path)} to change the filament`}>pause L{changeLayer(x.path)}</span>}{scope === 'all' ? x.path : basename(x.path)}</span>
     <span className="file-sub">{[m?.estimated_time ? duration(m.estimated_time) : null, m ? filament(m.filament_weight_total, m.filament_total) : null, bytes(x.size), ago(x.modified)].filter(v => v && v !== '—').join(' · ')}</span>
    </div>
    <span className="row-actions">
     <button className="icon-btn sm" disabled={!ready || printing || pendingPrint} onClick={() => void askPrint(x.path)} aria-label={`Print ${basename(x.path)}`} title={printing ? 'The printer is busy' : 'Print'}>Print</button>
     <button className="icon-btn sm" disabled={!ready} onClick={() => askQueue(x.path)} aria-label={`Add ${basename(x.path)} to the queue`} title="Add to queue">+Q</button>
     <button className="icon-btn sm danger" disabled={loaded} onClick={() => askDelete(x.path)} aria-label={`Delete ${basename(x.path)}`} title={loaded ? 'Loaded in the printer' : 'Delete'}>Del</button>
    </span>
   </li>; })}
  </ul>
  {list.length > visible.length && <p className="readout-note pane-foot">Showing the 60 newest of {list.length} files.</p>}
 </>;
}
/** Start with the pause chosen in the dialog, or without one. */
const go = <T,>(plan: ChangePlan, normal: () => Promise<T>, changed: (layer: number) => Promise<T>) => {
 if (plan.problem) return Promise.reject(new Error(plan.problem));
 return plan.layer ? changed(plan.layer) : normal();
};
const printerClientMeta = (path: string) => printerStore.client()?.fileMetadata(path);
async function printerBlob(path: string) {
 const c = printerStore.client(); if (!c) throw new Error('Not connected to the printer.');
 const res = await fetch(c.fileUrl(path)); if (!res.ok) throw new Error(`The printer answered ${res.status}.`);
 return res.blob();
}

const HISTORY_TONE: Record<HistoryJob['status'], string> = { completed: 'ok', cancelled: 'idle', error: 'error', klippy_shutdown: 'error', klippy_disconnect: 'error', interrupted: 'warn', in_progress: 'busy', server_exit: 'warn' };
function HistoryPane() {
 const f = useFeeds(), p = usePrinter(), { setTab, setLibraryTarget } = useShell();
 if (p.conn !== 'connected') return <div className="empty-note">Connect to the printer to see its print history.</div>;
 if (f.historyError) return <div className="empty-note">{f.historyError}</div>;
 if (!f.history) return <div className="empty-note">Loading…</div>;
 if (!f.history.length) return <div className="pane-empty"><p>No prints recorded yet.</p></div>;
 return <ul className="file-list">
  {f.history.map(j => { const ver = fileVersion(j.filename); return <li key={j.job_id} className="file-row">
   <i className="dot" data-tone={HISTORY_TONE[j.status] ?? 'idle'} title={j.status} />
   <div className="file-text">
    <span className="file-name" title={j.filename}>{ver && <span className="ver-tag">{ver}</span>}{basename(j.filename)}</span>
    <span className="file-sub">{[j.status.replace(/_/g, ' '), ago(j.start_time), duration(j.print_duration), j.filament_used ? filament(null, j.filament_used) : null].filter(Boolean).join(' · ')}</span>
   </div>
   <button className="btn ghost small" disabled={!p.printer?.hostname} onClick={() => {
    setLibraryTarget({ filter: 'Prints', id: printKey({ printer: p.printer!.hostname, job: j.job_id, started: j.start_time }) });
    setTab('library');
   }}>View</button>
  </li>; })}
 </ul>;
}

