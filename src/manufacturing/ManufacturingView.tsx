/**
 * Manufacturing workspace: drive the Klipper printer through Moonraker (direct from the browser).
 *   connection bar (address, versions, emergency stop) · alerts
 *   Printer (state, heaters + charts, toolhead) | Webcam + current job + console | Jobs (plates, queue, files, history)
 * Every physical action goes through a confirmation (dialogs.tsx); the emergency stop is press-and-hold.
 */
import { isOwner } from '../session';
import { useEffect, useState } from 'react';
import { StatusbarSlot, statusDotClass } from '../shell';
import { useAppState } from '../appState';
import { printerStore, usePrinter, type PrinterSnapshot } from './printer';
import { manufacturingHint } from './hint';
import { feeds, useFeeds } from './feeds';
import { ConfirmProvider, HoldButton, useConfirm } from './dialogs';
import { emergencyStop, firmwareRestart } from './actions';
import { clockAt, duration, isActive, printProgress, temp } from './format';
import { defaultPrinterUrl, mixedContent } from './moonraker';
import PrinterPanel from './PrinterPanel';
import Stage from './Stage';
import JobsPanel from './JobsPanel';
import Console from './Console';
import { FilamentDialogs, PauseNotice } from './FilamentPanel';
import { spools } from './spools';
import './manufacturing.css';

const CONN_LABEL: Record<PrinterSnapshot['conn'], string> = { idle: 'Not connected', closed: 'Disconnected', connecting: 'Connecting', reconnecting: 'Reconnecting', connected: 'Connected', offline: 'Offline' };

function ConnectionBar() {
 const p = usePrinter(), { confirm, notify } = useConfirm();
 const [url, setUrl] = useState(p.url);
 useEffect(() => setUrl(p.url), [p.url]);
 const hint = manufacturingHint(p)!, connected = p.conn === 'connected', busy = p.conn === 'connecting' || p.conn === 'reconnecting';
 const tone = connected ? (p.klippy === 'ready' ? 'ok' : p.klippy === 'startup' || p.klippy === 'unknown' ? 'busy' : 'error') : busy ? 'busy' : p.conn === 'offline' ? 'error' : 'idle';
 const label = connected ? (p.klippy === 'ready' ? 'Connected' : p.klippy === 'shutdown' ? 'Klipper shutdown' : p.klippy === 'startup' ? 'Klipper starting' : p.klippy === 'unknown' ? 'Connected' : 'Klipper not ready') : CONN_LABEL[p.conn];
 const estop = () => { emergencyStop().then(() => notify('Emergency stop sent. Klipper is shut down.'), e => notify(`Emergency stop failed: ${(e as Error).message}`)); };
 const askRestart = () => confirm({
  kicker: 'Klipper · physical action', title: 'Restart the firmware?', confirm: 'Firmware restart',
  body: <p>Sends <code>FIRMWARE_RESTART</code>: the printer's controller resets and Klipper reloads its configuration. Axes need homing afterwards.</p>,
  details: [['Reason', p.klippyMessage || p.klippy]], checklist: ['I fixed what caused the shutdown'],
  run: () => firmwareRestart(), done: 'Firmware restart sent',
 });
 return <div className="mfg-conn">
  <div className="mfg-conn-bar">
   <span className="conn-state" title={hint.title}><i className="dot" data-tone={tone} />{label}</span>
   <form id="printer-connect" className="conn-form" onSubmit={e => { e.preventDefault(); void printerStore.connect(url); }}>
    <input className="text-input" aria-label="Printer address (Moonraker)" value={url} onChange={e => setUrl(e.target.value)} placeholder={isOwner() ? defaultPrinterUrl() : 'https://your-printer'} required spellCheck={false} autoComplete="url" />
    {connected || busy
     ? <>{url.trim() && url.trim().replace(/\/+$/, '') !== p.url && <button type="submit" className="btn secondary">Switch</button>}<button type="button" className="btn ghost" onClick={() => printerStore.disconnect()}>{busy && <i className="busy" />}Disconnect</button></>
     : <button type="submit" className="btn primary">Connect</button>}
   </form>
   <dl className="conn-meta mono">
    {p.server && <div><dt>Moonraker</dt><dd>{p.server.moonraker_version.replace(/-g?[0-9a-f]{7,}$/, '')}</dd></div>}
    {p.printer && <div><dt>Klipper</dt><dd>{p.printer.software_version.replace(/-g?[0-9a-f]{7,}.*$/, '')}</dd></div>}
    {p.printer?.hostname && <div><dt>Host</dt><dd>{p.printer.hostname}</dd></div>}
    {p.transport && <div><dt>Link</dt><dd>{p.transport === 'websocket' ? 'websocket' : 'http polling'}</dd></div>}
   </dl>
   <HoldButton className="estop" label="Emergency stop: press and hold for one second" title="Emergency stop · press and hold 1 s" disabled={!connected} onHold={estop} early="Hold 1 s">
    <span className="estop-text">E-STOP</span><span className="estop-hint">Hold 1 s</span>
   </HoldButton>
  </div>
  {connected && (p.klippy === 'shutdown' || p.klippy === 'error') && <div className="mfg-alert" data-tone="error" role="alert">
   <span className="tag">Err</span><span><b>Klipper {p.klippy}.</b> {p.klippyMessage || 'The printer stopped.'}</span>
   <button className="btn secondary small" onClick={askRestart}>Firmware restart</button>
  </div>}
  {connected && (p.klippy === 'startup' || p.klippy === 'disconnected') && <div className="mfg-alert" data-tone="warn" role="status">
   <span className="tag">Info</span><span>{p.klippy === 'startup' ? 'Klipper is starting…' : 'Moonraker is up, but Klipper is not connected to it.'} {p.klippyMessage}</span>
  </div>}
  <PauseNotice />
  {p.conn === 'reconnecting' && p.error && <div className="mfg-alert" data-tone="warn" role="status"><i className="busy" /><span>Connection lost. Reconnecting… <span className="dim">{p.error.message}</span></span></div>}
 </div>;
}

/** Shown in place of the workspace while there is no printer connection. */
function NotConnected() {
 const p = usePrinter(), https = typeof location !== 'undefined' && location.protocol === 'https:';
 const mixed = https && !!p.url && mixedContent(p.url), busy = p.conn === 'connecting' || p.conn === 'reconnecting';
 const origin = typeof location !== 'undefined' ? location.origin : 'http://localhost:5199';
 return <div className="ws-empty mfg-empty sheet">
  <section className="ws-card crop" aria-labelledby="mfg-empty-title">
   <div><span className="micro">Sheet 03 · Make · Moonraker</span><h2 id="mfg-empty-title">{busy ? `Connecting to ${p.url.replace(/^https?:\/\//, '')}…` : mixed ? 'Run Slotly locally to reach your printer' : p.conn === 'offline' ? 'Printer not reachable' : 'Connect your Klipper printer'}</h2></div>
   <p>{isOwner() ? 'Check the Moonraker address above and connect to see printer status, the webcam and print history.' : 'Enter your own HTTPS Moonraker address above. The host printer is private.'} Slotly asks for confirmation before printing.</p>
   {mixed && <div className="info-line warn"><span className="tag">Warn</span><span>This page is served over https, so the browser blocks calls to an http printer (mixed content). Run Slotly on your computer with <code>npm run private</code> and open <code>http://localhost:5199</code>.</span></div>}
   {!mixed && p.conn === 'offline' && p.error && <div className="info-line warn"><span className="tag">Warn</span><span>{p.error.message}{p.autoConnect ? ' Retrying automatically.' : ''}</span></div>}
   <dl className="ws-kv">
    <div><dt>Address</dt><dd>{p.url || 'Not configured'}</dd></div>
    <div><dt>Status</dt><dd><i className="dot" data-tone={busy ? 'busy' : p.conn === 'offline' ? 'error' : 'idle'} />{CONN_LABEL[p.conn]}</dd></div>
    <div><dt>This page</dt><dd>{origin}</dd></div>
   </dl>
   <div className="info-line"><span className="tag">Note</span><span>If the printer is on but unreachable, allow this page in <code>moonraker.conf</code>: under <code>[authorization]</code> add <code>cors_domains: http://localhost:*</code>, then restart Moonraker.</span></div>
   <footer className="ws-card-foot">
    <span className="readout-note mono">Moonraker API 1.5 · websocket + http</span>
    {busy ? <span className="busy-label"><i className="busy" />Connecting</span> : !mixed && <button className="btn primary" type="submit" form="printer-connect">{p.conn === 'offline' ? 'Retry' : 'Connect'} <span className="arrow">→</span></button>}
   </footer>
  </section>
 </div>;
}

function Status() {
 const p = usePrinter(), f = useFeeds();
 const file = p.status.print_stats?.filename, meta = file ? f.meta[file] : undefined, hint = manufacturingHint(p, meta)!;
 const pr = printProgress(p.status, meta), active = isActive(p.status.print_stats?.state);
 return <StatusbarSlot>
  <span className="status-main" title={hint.title}><i className={statusDotClass(hint.tone)} />{p.printer?.hostname || p.url.replace(/^https?:\/\//, '') || 'Printer'} · {hint.text}</span>
  {active && pr.remaining !== null && <span className="seg">Left <b>{duration(pr.remaining)}</b> · ETA <b>{clockAt(Date.now() + pr.remaining * 1000)}</b></span>}
  {p.status.extruder && <span className="seg">Nozzle <b>{temp(p.status.extruder.temperature)} / {Math.round(p.status.extruder.target)}°</b></span>}
  {p.status.heater_bed && <span className="seg">Bed <b>{temp(p.status.heater_bed.temperature)} / {Math.round(p.status.heater_bed.target)}°</b></span>}
  {p.transport && <span className="seg">Link <b>{p.transport === 'websocket' ? 'WS' : 'HTTP'}</b></span>}
 </StatusbarSlot>;
}

export default function ManufacturingView() {
 const { notify } = useAppState(), p = usePrinter();
 useEffect(() => { feeds.start(); spools.start(); }, []);
 // Keep the workspace up through a brief reconnect; a fresh connect (no server info yet) shows the connect card.
 const live = p.conn === 'connected' || (p.conn === 'reconnecting' && !!p.server);
 return <ConfirmProvider notify={notify}>
  <ConnectionBar />
  {live ? <>
   <PrinterPanel />
   <Stage><Console /></Stage>
   <JobsPanel />
   <FilamentDialogs />
  </> : <NotConnected />}
  <Status />
 </ConfirmProvider>;
}
