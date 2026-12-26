/** Left panel: printer state, heaters (live readout + 10-minute charts + presets), toolhead. */
import { usePrinter } from './printer';
import { TEMP_WINDOW, useFeeds, type Heater } from './feeds';
import { PRESETS, PRINT_STATE_LABEL, isActive, temp } from './format';
import { TempChart } from './TempChart';
import { useConfirm } from './dialogs';
import { cooldown, setTemperatures } from './actions';
import { FilamentSection } from './FilamentPanel';
import type { HintTone } from '../shell';
import type { PrintState } from './moonraker';

/** idle_timeout states in words that do not clash with print_stats ("Standby") or the tab hint. */
const IDLE_LABEL: Record<string, string> = { Idle: 'steppers off', Ready: 'active', Printing: 'busy' };
const STATE_TONE: Record<PrintState, HintTone> = { standby: 'ok', printing: 'busy', paused: 'warn', complete: 'ok', cancelled: 'idle', error: 'error' };
const HEATERS: { id: Heater; label: string }[] = [{ id: 'extruder', label: 'Nozzle' }, { id: 'heater_bed', label: 'Bed' }];

export default function PrinterPanel() {
 const p = usePrinter(), f = useFeeds(), { confirm } = useConfirm();
 const ready = p.conn === 'connected' && p.klippy === 'ready';
 const ps = p.status.print_stats, state = ps?.state, active = isActive(state);
 const th = p.status.toolhead, homed = (th?.homed_axes ?? '').toLowerCase();
 const heating = (p.status.extruder?.target ?? 0) > 0 || (p.status.heater_bed?.target ?? 0) > 0;
 const presetBlocked = !ready ? 'Connect to a ready printer first.' : active ? 'Disabled while a print is loaded.' : undefined;

 const askPreset = (preset: typeof PRESETS[number]) => confirm({
  kicker: 'Heaters · physical action', title: `Preheat for ${preset.label}?`, confirm: `Heat to ${preset.extruder}° / ${preset.bed}°`,
  body: <p>The nozzle heats to <b>{preset.extruder}°C</b> and the bed to <b>{preset.bed}°C</b>. Heaters stay on until you cool down or Klipper's idle timeout turns them off.</p>,
  details: [['Printer', p.printer?.hostname ?? p.url], ['Nozzle now', temp(p.status.extruder?.temperature)], ['Bed now', temp(p.status.heater_bed?.temperature)]],
  run: () => setTemperatures({ extruder: preset.extruder, bed: preset.bed }), done: `Heating for ${preset.label}`,
 });
 const askCooldown = () => confirm({
  kicker: 'Heaters · physical action', title: 'Turn off all heaters?', confirm: 'Cool down',
  body: <p>Sends <code>TURN_OFF_HEATERS</code>. Targets drop to 0° immediately.</p>,
  run: () => cooldown(), done: 'Heaters off',
 });

 return <aside className="inspector mfg-printer" aria-label="Printer">
  <div className="panel-head"><h2>Printer</h2>{p.printer?.hostname && <span className="count mono">{p.printer.hostname}</span>}</div>
  <div className="panel-scroll">
   <section className="section mfg-state" aria-label="Print state">
    <div className="section-head"><span className="micro">State</span><span className="section-aside mono" title="Klipper idle timeout: whether steppers and heaters are active">{ready && p.status.idle_timeout?.state ? IDLE_LABEL[p.status.idle_timeout.state] ?? p.status.idle_timeout.state.toLowerCase() : ''}</span></div>
    <div className="mfg-state-line">
     <i className="dot" data-tone={!ready ? (p.klippy === 'shutdown' || p.klippy === 'error' ? 'error' : 'idle') : state ? STATE_TONE[state] : 'idle'} />
     <strong>{!ready ? (p.conn !== 'connected' ? 'Not connected' : p.klippy === 'shutdown' ? 'Shutdown' : 'Klipper not ready') : state ? PRINT_STATE_LABEL[state] : '—'}</strong>
    </div>
    {(ps?.message || (!ready && p.klippyMessage)) && <p className="readout-note">{ps?.message || p.klippyMessage}</p>}
   </section>

   <FilamentSection />

   <section className="section mfg-heaters" aria-label="Temperatures">
    <div className="section-head"><span className="micro">Temperatures</span><span className="section-aside mono">{f.tempsBackfilled ? 'last 10 min' : 'live'}</span></div>
    {HEATERS.map(({ id, label }) => { const h = p.status[id]; return <div key={id} className="heater">
     <div className="heater-row">
      <span className="heater-name">{label}</span>
      <span className="heater-temp"><b>{temp(h?.temperature)}</b><i>→ {h ? `${Math.round(h.target)}°` : '—'}</i></span>
     </div>
     <div className="heater-power" title={`Heater power ${h ? Math.round(h.power * 100) : 0}%`}>
      <span className="micro">PWR</span>
      <span className="gauge" aria-hidden="true"><i style={{ width: `${Math.round((h?.power ?? 0) * 100)}%` }} /></span>
      <span className="pwr">{h ? `${Math.round(h.power * 100)}%` : '—'}</span>
     </div>
     <TempChart series={f.temps[id]} label={`${label} temperature`} window={TEMP_WINDOW} live={!f.tempsBackfilled} />
    </div>; })}
    <div className="mfg-presets" role="group" aria-label="Temperature presets">
     {PRESETS.map(pr => <button key={pr.id} className="btn secondary small" disabled={!!presetBlocked} title={presetBlocked ?? `Heat nozzle ${pr.extruder}° and bed ${pr.bed}°`} onClick={() => askPreset(pr)}>{pr.label} <span className="key">{pr.extruder}/{pr.bed}</span></button>)}
     <button className="btn ghost small" disabled={!ready || active || !heating} title={!ready ? 'Connect to a ready printer first.' : active ? 'Disabled while a print is loaded.' : heating ? 'Turn off all heaters' : 'Heaters are already off'} onClick={askCooldown}>Cooldown</button>
    </div>
   </section>

   <section className="section mfg-toolhead" aria-label="Toolhead">
    <div className="section-head"><span className="micro">Toolhead</span>
     <span className="axes" aria-label={`Homed axes: ${homed ? homed.toUpperCase().split('').join(', ') : 'none'}`}>{['x', 'y', 'z'].map(a => <i key={a} data-homed={homed.includes(a) || undefined}>{a.toUpperCase()}</i>)}</span>
    </div>
    <div className="pos-grid">{['X', 'Y', 'Z'].map((a, i) => <div key={a}><span className="micro">{a}</span><span className="num">{th?.position ? th.position[i].toFixed(a === 'Z' ? 2 : 1) : '—'}</span></div>)}</div>
    <p className="readout-note">{homed ? `Homed ${homed.toUpperCase()}` : 'Not homed'}{th?.axis_maximum ? ` · travel ${th.axis_maximum.slice(0, 3).map(n => Math.round(n)).join(' × ')} mm` : ''}</p>
   </section>
  </div>
 </aside>;
}
