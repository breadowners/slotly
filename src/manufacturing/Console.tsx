/** Collapsible console drawer: Klipper's gcode responses, and a G-code input (confirmed on first use per session). */
import { storageKey } from '../session';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { printerStore, usePrinter } from './printer';
import { feeds, useFeeds } from './feeds';
import { consoleScript } from './format';
import { useConfirm } from './dialogs';
import { sendGcode } from './actions';

const OPEN_KEY = storageKey('slotly-mfg-console');
const readOpen = () => { try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; } };
/**
 * Console confirmation, armed in memory only: a reload asks again, and so does any other printer (or a reconnect),
 * because the armed address must equal the current one and the live client object must be the same.
 */
let armedFor: { url: string; client: unknown } | null = null;
const armed = () => { const { url } = printerStore.getState(); return !!armedFor && armedFor.url === url && armedFor.client === printerStore.client(); };
const arm = () => { armedFor = { url: printerStore.getState().url, client: printerStore.client() }; };
const time = (ms: number) => new Date(ms).toTimeString().slice(0, 8);

export default function Console() {
 const p = usePrinter(), f = useFeeds(), { confirm } = useConfirm();
 const [open, setOpenState] = useState(readOpen), [input, setInput] = useState(''), [error, setError] = useState(''), [sending, setSending] = useState(false);
 const [seen, setSeen] = useState(0), sent = useRef<string[]>([]), cursor = useRef(-1);
 const list = useRef<HTMLOListElement>(null), stick = useRef(true);
 const ready = p.conn === 'connected' && p.klippy === 'ready';
 const setOpen = (v: boolean) => { setOpenState(v); try { localStorage.setItem(OPEN_KEY, v ? '1' : '0'); } catch { /* session only */ } };
 useEffect(() => { if (open && p.conn === 'connected') void feeds.loadConsoleHistory(); }, [open, p.conn, f.epoch]);
 const lastId = f.console[f.console.length - 1]?.id ?? 0;
 useEffect(() => { if (open) setSeen(lastId); }, [open, lastId]);
 useLayoutEffect(() => { const el = list.current; if (el && stick.current) el.scrollTop = el.scrollHeight; }, [lastId, open]);
 const unread = open ? 0 : f.console.filter(l => l.id > seen && l.kind !== 'command').length;
 const last = f.console[f.console.length - 1];

 const send = async (script: string) => {
  setSending(true); setError('');
  sent.current = [script, ...sent.current.filter(s => s !== script)].slice(0, 50); cursor.current = -1;
  try { await sendGcode(script); setInput(''); } catch (e) { setError((e as Error).message); } finally { setSending(false); }
 };
 const submit = () => {
  const script = consoleScript(input); if (!script || !ready || sending) return;
  if (armed()) { void send(script); return; }
  confirm({
   kicker: 'Console · physical action', title: 'Send G-code to the printer?', confirm: 'Send',
   body: <><p>Console commands run on the printer immediately. They can heat, home and move the machine.</p><pre className="mfg-code">{script}</pre><p className="readout-note">Slotly will not ask again for this printer until you reload the page, reconnect or switch printers.</p></>,
   run: async () => { arm(); await send(script); },
  });
 };
 const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
  if (e.key === 'Enter') { e.preventDefault(); submit(); }
  else if (e.key === 'ArrowUp' && sent.current.length) { e.preventDefault(); cursor.current = Math.min(sent.current.length - 1, cursor.current + 1); setInput(sent.current[cursor.current]); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); cursor.current = Math.max(-1, cursor.current - 1); setInput(cursor.current < 0 ? '' : sent.current[cursor.current]); }
 };

 return <section className="console" data-open={open || undefined} aria-label="Console">
  <button className="console-head" aria-expanded={open} aria-controls="mfg-console-body" onClick={() => setOpen(!open)}>
   <span className="console-title">Console</span>
   {!open && last && <span className="console-peek" data-kind={last.kind}>{last.text}</span>}
   {unread > 0 && <span className="count">{unread > 99 ? '99+' : unread}</span>}
   <span className="console-chev" aria-hidden="true">{open ? 'Close ▾' : 'Open ▴'}</span>
  </button>
  {open && <div id="mfg-console-body" className="console-body">
   <ol className="console-lines" ref={list} aria-live="polite" aria-relevant="additions" onScroll={e => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
    {!f.console.length && <li className="console-empty">{p.conn === 'connected' ? 'No messages yet. Klipper responses appear here.' : 'Not connected.'}</li>}
    {f.console.map(l => <li key={l.id} data-kind={l.kind}><time>{time(l.time)}</time><span>{l.kind === 'command' ? '› ' : ''}{l.text}</span></li>)}
   </ol>
   <form className="console-input" onSubmit={e => { e.preventDefault(); submit(); }}>
    <span className="prompt" aria-hidden="true">›</span>
    <input value={input} onChange={e => setInput(e.target.value)} onKeyDown={onKey} placeholder={ready ? 'G-code, e.g. M114 or STATUS' : 'Klipper is not ready'} disabled={!ready} aria-label="G-code command" spellCheck={false} autoComplete="off" />
    {error && <span className="console-error" role="alert">{error}</span>}
    <button type="submit" className="btn secondary small" disabled={!ready || sending || !input.trim()}>Send ↵</button>
    <button type="button" className="icon-btn sm" onClick={() => feeds.clearConsole()} aria-label="Clear console" title="Clear">Clr</button>
   </form>
  </div>}
 </section>;
}
