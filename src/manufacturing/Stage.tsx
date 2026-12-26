/**
 * Center column: the webcam (MJPEG stream, adaptive snapshot polling or snapshot fallback) framed as FIG. 01 with
 * job overlays and the sheet's title block, and the job strip below it: a hairline progress scale,
 * layer / time readouts and the print controls.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useViewActive } from '../shell';
import { useAppState } from '../appState';
import { useJobs } from '../jobs';
import { plateThumb } from './thumbs';
import { usePrinter } from './printer';
import { feeds, useFeeds } from './feeds';
import { basename, clockAt, dirname, duration, filament, fileVersion, isActive, printProgress, PRINT_STATE_LABEL, temp } from './format';
import { useConfirm } from './dialogs';
import { spools, useSpools } from './spools';
import { cancelPrint, pausePrint, resumePrint } from './actions';
import type { FileMetadata, Webcam } from './moonraker';
import { TitleBlock } from '../ui';

/** "16:9" → 1.777…; 4:3 by default. */
const aspect = (ratio?: string) => { const [w, h] = (ratio || '4:3').split(':').map(Number); return w > 0 && h > 0 ? w / h : 4 / 3; };
const bust = (url: string) => `${url}${url.includes('?') ? '&' : '?'}_ts=${Date.now()}`;

function usePageVisible() {
 const [visible, setVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden');
 useEffect(() => { const on = () => setVisible(document.visibilityState !== 'hidden'); document.addEventListener('visibilitychange', on); return () => document.removeEventListener('visibilitychange', on); }, []);
 return visible;
}

/** Double-buffered snapshot polling: the next frame loads behind the visible one, so there is no flicker. */
function PolledFrames({ url, intervalMs, onError, onRate, style }: { url: string; intervalMs: number; onError: () => void; /** Measured frames per second (every ~2 s). */ onRate?: (fps: number) => void; style: React.CSSProperties }) {
 const [src, setSrc] = useState<[string, string]>(() => [bust(url), '']), [front, setFront] = useState(0);
 const timer = useRef<ReturnType<typeof setTimeout>>(undefined), fails = useRef(0), frames = useRef<number[]>([]), reported = useRef(0);
 useEffect(() => () => clearTimeout(timer.current), []);
 const count = () => {
  const t = performance.now(), f = frames.current; f.push(t); while (f.length > 2 && t - f[0] > 5000) f.shift();
  if (onRate && f.length > 2 && t - reported.current > 2000) { reported.current = t; onRate((f.length - 1) / ((t - f[0]) / 1000)); }
 };
 const load = (slot: number, delay: number) => { clearTimeout(timer.current); timer.current = setTimeout(() => setSrc(s => slot === 0 ? [bust(url), s[1]] : [s[0], bust(url)]), delay); };
 const loaded = (slot: number) => { fails.current = 0; count(); setFront(slot); load(1 - slot, intervalMs); };
 const failed = (slot: number) => { if (++fails.current >= 3) onError(); else load(slot, 1500); };
 return <>{src.map((s, i) => s && <img key={i} className="cam-img" src={s} alt="" draggable={false} style={{ ...style, opacity: front === i ? 1 : 0 }} onLoad={() => loaded(i)} onError={() => failed(i)} />)}</>;
}

type Mode = 'live' | 'snapshot';
function CameraFeed({ cam, label }: { cam: Webcam; label: string }) {
 const active = useViewActive(), visible = usePageVisible();
 const adaptive = cam.service === 'mjpegstreamer-adaptive', streamable = !cam.service || /mjpeg|uv4l/i.test(cam.service);
 const [mode, setMode] = useState<Mode>(streamable ? 'live' : 'snapshot'), [failed, setFailed] = useState<'stream' | 'all' | null>(null), [attempt, setAttempt] = useState(0);
 const frame = useRef<HTMLElement>(null), [full, setFull] = useState(false);
 useEffect(() => { const on = () => setFull(document.fullscreenElement === frame.current); document.addEventListener('fullscreenchange', on); return () => document.removeEventListener('fullscreenchange', on); }, []);
 useEffect(() => { setMode(streamable ? 'live' : 'snapshot'); setFailed(null); }, [cam.uid, cam.stream_url, streamable]);
 const style = useMemo<React.CSSProperties>(() => ({ transform: `${cam.rotation ? `rotate(${cam.rotation}deg) ` : ''}${cam.flip_horizontal ? 'scaleX(-1) ' : ''}${cam.flip_vertical ? 'scaleY(-1)' : ''}`.trim() || undefined }), [cam]);
 const on = active && visible;
 // Stable per attempt: a new src would reopen the MJPEG connection on every render.
 const streamSrc = useMemo(() => bust(cam.stream_url), [cam.stream_url, attempt, on]);
 const fps = Math.min(10, Math.max(1, cam.target_fps || 5)), [rate, setRate] = useState<number | null>(null);
 useEffect(() => setRate(null), [cam.uid, mode, attempt]);
 const showing = failed === 'all' ? null : mode === 'live' && failed !== 'stream' ? (adaptive ? 'adaptive' : 'stream') : 'snapshot';
 const toggleFull = () => { if (document.fullscreenElement) void document.exitFullscreen(); else void frame.current?.requestFullscreen?.(); };
 return <figure className="cam-frame" ref={frame} data-full={full || undefined} style={{ '--ar': aspect(cam.aspect_ratio) } as React.CSSProperties}>
  {on && showing === 'stream' && <img key={`s${attempt}`} className="cam-img" src={streamSrc} alt="" draggable={false} style={style} onError={() => setFailed('stream')} />}
  {on && (showing === 'adaptive' || showing === 'snapshot') && <PolledFrames key={`${showing}${attempt}${cam.snapshot_url}`} url={cam.snapshot_url} intervalMs={showing === 'adaptive' ? 1000 / fps : 2000} style={style} onError={() => setFailed('all')} onRate={showing === 'adaptive' ? setRate : undefined} />}
  {!on && <div className="cam-note">Paused while hidden</div>}
  {failed === 'all' && <div className="cam-note"><span>Webcam unreachable</span><button className="btn secondary small" onClick={() => { setFailed(null); setAttempt(a => a + 1); }}>Retry</button></div>}
  {failed === 'stream' && <div className="cam-chip cam-warn">Stream unavailable · showing snapshots</div>}
  <JobOverlay />
  {/* Caption bar under the figure: caption left, camera tools right (off the image, clear of the camera's own overlay text). */}
  <figcaption className="cam-bar">
  <span className="fig-caption cam-caption"><b>Fig. 01</b> — {label} · <i className="live-dot" data-mode={showing ?? 'off'} />{showing === 'stream' ? 'MJPEG stream' : showing === 'adaptive' ? (rate ? `${rate < 9.5 ? rate.toFixed(1) : Math.round(rate)} fps` : 'measuring fps') : showing === 'snapshot' ? 'snapshot / 2 s' : 'offline'}</span>
  <div className="cam-tools">
   <button className="cam-btn" aria-pressed={mode === 'live'} title={mode === 'live' ? 'Switch to snapshots (less bandwidth)' : 'Switch to the live stream'} aria-label={mode === 'live' ? 'Show snapshots' : 'Show live stream'} onClick={() => { setMode(m => m === 'live' ? 'snapshot' : 'live'); setFailed(null); }}>{mode === 'live' ? 'Live' : 'Snap'}</button>
   <a className="cam-btn" href={cam.stream_url} target="_blank" rel="noreferrer" title="Open the stream in a new tab" aria-label="Open the stream in a new tab">↗</a>
   <button className="cam-btn" onClick={toggleFull} title={full ? 'Exit fullscreen' : 'Fullscreen'} aria-label={full ? 'Exit fullscreen' : 'Fullscreen'}>{full ? 'Exit' : 'Full'}</button>
  </div>
  </figcaption>
 </figure>;
}

/** Live readouts for the loaded job (shared by the overlay and the job strip). */
function useJob() {
 const p = usePrinter(), f = useFeeds();
 const ps = p.status.print_stats, file = ps?.filename || '';
 useEffect(() => { if (file && p.conn === 'connected') feeds.ensureMeta(file); }, [file, p.conn, f.epoch]);
 const meta: FileMetadata | null | undefined = file ? f.meta[file] : undefined;
 const pr = printProgress(p.status, meta);
 // A Slotly plate (or fit test) uploaded from this design shows its plate drawing (ink on paper, as everywhere else); other files their G-code thumbnail.
 const app = useAppState(), jobs = useJobs();
 const isTestFile = !!file && jobs.testJob?.uploaded?.path === file && jobs.testJob.uploaded.printerUrl === p.url;
 const plateJob = file ? Object.values(jobs.jobs).find(j => j.uploaded?.path === file && j.uploaded.printerUrl === p.url) : undefined;
 const plateIndex = plateJob?.plateIndex;
 const plate = plateIndex !== undefined ? app.plates[plateIndex] : undefined;
 const version = (isTestFile ? (jobs.testJob?.version ? `v${jobs.testJob.version}` : null) : plateJob?.version ? `v${plateJob.version}` : null) ?? fileVersion(file);
 const thumb = useMemo(() => isTestFile && app.jointTest.plate
  ? plateThumb(app.jointTest.plate, app.jointTest.hash, app.design, app.theme)
  : plate ? plateThumb(plate, app.plateHashes[plate.index], app.design, app.theme) : thumbnailUrl(p.url, file, meta), [meta, file, p.url, plate, isTestFile, app.jointTest.plate, app.jointTest.hash, app.plateHashes, app.design, app.theme]);
 return { p, ps, file, meta, pr, thumb, state: ps?.state, version };
}
/** Largest G-code thumbnail (Moonraker stores them next to the file, in .thumbs/). */
export function thumbnailUrl(base: string, file: string, meta: FileMetadata | null | undefined): string | null {
 const t = meta?.thumbnails?.slice().sort((a, b) => b.width - a.width)[0];
 if (!t?.relative_path) return null;
 const path = [dirname(file), t.relative_path].filter(Boolean).join('/');
 return `${base}/server/files/gcodes/${path.split('/').map(encodeURIComponent).join('/')}`;
}

function JobOverlay() {
 const { file, pr, state, version } = useJob();
 if (!file || !state || state === 'standby') return null;
 const eta = pr.remaining !== null && isActive(state) ? Date.now() + pr.remaining * 1000 : null;
 return <div className="cam-overlay" aria-hidden="true">
  <span className="cam-chip strong">{basename(file)}</span>
  {version && <span className="cam-chip"><b>{version}</b></span>}
  <span className="cam-chip"><b>{Math.floor(pr.progress * 100)}%</b></span>
  {pr.totalLayers ? <span className="cam-chip cam-extra">Layer {pr.currentLayer ?? 0}/{pr.totalLayers}</span> : null}
  <span className="cam-chip cam-extra">{duration(pr.elapsed)} elapsed</span>
  {eta && <span className="cam-chip">ETA {clockAt(eta)}</span>}
 </div>;
}

export default function Stage({ children }: { children?: React.ReactNode }) {
 const f = useFeeds(), { can } = useSpools(), { p, ps, file, meta, pr, thumb, state, version } = useJob(), { confirm } = useConfirm();
 const [camIndex, setCamIndex] = useState(0);
 const cams = f.webcams ?? [], cam = cams[Math.min(camIndex, cams.length - 1)];
 const ready = p.conn === 'connected' && p.klippy === 'ready', loaded = isActive(state);
 const eta = pr.remaining !== null && loaded ? Date.now() + pr.remaining * 1000 : null;
 const askCancel = () => confirm({
  kicker: 'Print · physical action', title: 'Cancel this print?', tone: 'danger', confirm: 'Cancel print',
  body: <p>Klipper runs the cancel macro: the print stops and cannot be resumed. The part on the bed is lost.</p>,
  details: [['File', basename(file)], ['Progress', `${Math.floor(pr.progress * 100)}%${pr.totalLayers ? ` · layer ${pr.currentLayer ?? 0}/${pr.totalLayers}` : ''}`], ['Elapsed', duration(pr.elapsed)]],
  run: () => cancelPrint(), done: 'Print cancelled',
 });
 const askPause = () => confirm({
  kicker: 'Print · physical action', title: 'Pause this print?', confirm: 'Pause',
  body: <p>The head moves aside and the print waits. {can?.macros ? 'Resume goes on from the same spot, also after hours: the bed stays warm and the nozzle heats up again.' : <>Resume goes on from the same spot. <b>Do that within {Math.round((p.status.idle_timeout?.idle_timeout ?? 600) / 60)} min</b>: after that this printer turns heaters and motors off, and the print is lost.</>}</p>,
  details: [['File', basename(file)], ['Progress', `${Math.floor(pr.progress * 100)}%`]],
  run: () => pausePrint(), done: 'Print paused',
 });
 const askResume = () => confirm({
  kicker: 'Print · physical action', title: 'Resume printing?', confirm: 'Resume',
  checklist: ['Nothing is in the way of the print head'],
  details: [['File', basename(file)], ['Progress', `${Math.floor(pr.progress * 100)}%`], ['Nozzle', `${temp(p.status.extruder?.temperature)} / ${Math.round(p.status.extruder?.target ?? 0)}°`]],
  run: () => resumePrint(), done: 'Print resumed',
 });

 return <main className="mfg-stage" aria-label="Webcam and current job">
  <div className="cam-wrap">
   {cam ? <CameraFeed key={cam.uid ?? cam.name} cam={cam} label={cam.name} />
    : <figure className="cam-frame cam-empty"><div className="cam-note"><span>{f.webcams === null ? 'Loading webcams…' : f.webcamError ? 'Webcams unavailable' : 'No webcam configured in Moonraker'}</span></div><JobOverlay /><figcaption className="cam-bar"><span className="fig-caption cam-caption"><b>Fig. 01</b> — No camera</span></figcaption></figure>}
   {cams.length > 1 && <div className="cam-pick seg-control" role="group" aria-label="Webcam">{cams.map((c, i) => <button key={c.uid ?? c.name} aria-pressed={c === cam} onClick={() => setCamIndex(i)}>{c.name}</button>)}</div>}
   <TitleBlock sheet={3} cells={[{ label: 'Klipper', value: p.conn === 'connected' ? p.klippy : p.conn, tone: p.klippy === 'shutdown' || p.klippy === 'error' ? 'error' : undefined }, { label: 'Link', value: p.transport === 'websocket' ? 'WS' : p.transport ? 'HTTP' : '—', hide: 'sm' }]} footer={{ label: 'Host', value: p.printer?.hostname || p.url.replace(/^https?:\/\//, ''), hide: 'sm' }} />
  </div>

  <section className="job-strip" aria-label="Current job" data-state={state ?? 'none'}>
   <div className="job-main">
    <div className="mfg-thumb">{thumb ? <img src={thumb} alt="" /> : <span className="micro">{file ? 'G-code' : 'No job'}</span>}</div>
    <div className="job-text">
     <span className="micro">{state ? PRINT_STATE_LABEL[state] : 'No printer'}{version ? ` · ${version}` : ''}{meta?.slicer ? ` · ${meta.slicer}` : ''}</span>
     <strong className="job-file" title={file || undefined}>{file ? basename(file) : ready ? 'Nothing printing' : p.conn === 'connected' ? 'Klipper is not ready' : 'Not connected'}</strong>
     <span className="job-meta">
      {file ? <>
       {pr.totalLayers ? <span>Layer <b>{pr.currentLayer ?? 0}</b>/{pr.totalLayers}</span> : null}
       <span>Elapsed <b>{duration(pr.elapsed)}</b></span>
       {loaded && <span>Left <b>{duration(pr.remaining)}</b></span>}
       {eta && <span>ETA <b>{clockAt(eta)}</b></span>}
       {pr.estimate && <span>Slicer {duration(pr.estimate)}</span>}
       {(ps?.filament_used ?? 0) > 0 && <span>{filament(null, ps?.filament_used)}{meta?.filament_weight_total ? ` of ${filament(meta.filament_weight_total)}` : ''}</span>}
      </> : <span>{ready ? 'Upload a sliced plate from Jobs, or print a file on the printer.' : 'Connect to see the current job.'}</span>}
     </span>
    </div>
    {file ? <div className="job-pct">{Math.floor(pr.progress * 100)}<i>%</i></div> : <span />}
    <div className="job-actions">
     {state === 'printing' && <button className="btn secondary" onClick={askPause} disabled={!ready}>Pause</button>}
     {state === 'paused' && <button className="btn secondary" onClick={() => spools.open('change')} disabled={!ready}>Change filament</button>}
     {state === 'paused' && <button className="btn primary" onClick={askResume} disabled={!ready}>Resume</button>}
     {loaded && <button className="btn danger-ghost" onClick={askCancel} disabled={!ready}>Cancel</button>}
    </div>
   </div>
   <div className="job-bar gauge" role="progressbar" aria-label="Print progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(pr.progress * 100)}><i style={{ width: `${pr.progress * 100}%` }} /></div>
   <div className="job-scale" aria-hidden="true"><span>0</span><span>25</span><span>50</span><span>75</span><span>100%</span></div>
  </section>
  {children}
 </main>;
}
