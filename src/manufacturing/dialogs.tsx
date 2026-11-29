/**
 * Confirmation for every physical action. `useConfirm()` opens a modal; the action runs only after the
 * user confirms (and ticks the checklist, for anything that starts a print). `HoldButton` is the
 * deliberate press-and-hold control used for the emergency stop.
 */
import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';

export type ConfirmSpec = {
 kicker: string;
 title: string;
 body?: ReactNode;
 /** Key/value rows (filename, time, filament, temps …). */ details?: [string, ReactNode][];
 /** Image URL (plate drawing or G-code thumbnail). */ thumb?: string | null;
 /** Every item must be ticked before the confirm button enables. */ checklist?: string[];
 confirm: string;
 tone?: 'primary' | 'danger';
 /** Runs after confirmation. A thrown error is shown in the dialog (it stays open). */ run: () => Promise<unknown> | unknown;
 /** Toast after success. */ done?: string;
};
type Ctx = { confirm: (spec: ConfirmSpec) => void; notify: (text: string) => void };
const ConfirmCtx = createContext<Ctx>({ confirm: () => undefined, notify: () => undefined });
export const useConfirm = () => useContext(ConfirmCtx);

export function ConfirmProvider({ notify, children }: { notify: (text: string) => void; children: ReactNode }) {
 // Every confirm() gets its own key: a dialog that replaces another remounts with a fresh (unticked) checklist.
 const [open, setOpen] = useState<{ spec: ConfirmSpec; key: number } | null>(null), seq = useRef(0);
 const confirm = useCallback((spec: ConfirmSpec) => setOpen({ spec, key: ++seq.current }), []);
 return <ConfirmCtx.Provider value={{ confirm, notify }}>
  {children}
  {open && <ConfirmDialog key={open.key} spec={open.spec} onClose={() => setOpen(null)} notify={notify} />}
 </ConfirmCtx.Provider>;
}

/** Modal shell: Esc closes, focus moves in and returns to the opener, Tab stays inside. */
export function Modal({ labelledBy, onClose, className = '', children, busy = false }: { labelledBy: string; onClose: () => void; className?: string; children: ReactNode; busy?: boolean }) {
 const ref = useRef<HTMLElement>(null);
 useEffect(() => {
  const opener = document.activeElement as HTMLElement | null;
  const first = ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current?.querySelector<HTMLElement>('button, input, [tabindex]');
  first?.focus();
  return () => { opener?.focus?.(); };
 }, []);
 const onKey = (e: React.KeyboardEvent) => {
  if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose(); }
  if (e.key !== 'Tab' || !ref.current) return;
  const items = [...ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')];
  if (!items.length) return;
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (e.shiftKey && i <= 0) { e.preventDefault(); items[items.length - 1].focus(); }
  else if (!e.shiftKey && i === items.length - 1) { e.preventDefault(); items[0].focus(); }
 };
 return <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose(); }} onKeyDown={onKey}>
  <section ref={ref} className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy}>{children}</section>
 </div>;
}

function ConfirmDialog({ spec, onClose, notify }: { spec: ConfirmSpec; onClose: () => void; notify: (t: string) => void }) {
 const id = useId(), [ticked, setTicked] = useState<boolean[]>(() => (spec.checklist ?? []).map(() => false));
 const [busy, setBusy] = useState(false), [error, setError] = useState('');
 const ready = ticked.every(Boolean) && !busy;
 const go = async () => {
  if (!ready) return;
  setBusy(true); setError('');
  try { await spec.run(); onClose(); if (spec.done) notify(spec.done); }
  catch (e) { setError((e as Error)?.message || String(e)); setBusy(false); }
 };
 return <Modal labelledBy={`${id}-title`} onClose={onClose} busy={busy} className={`mfg-confirm${spec.tone === 'danger' ? ' danger' : ''}`}>
  <header className="modal-head">
   <div><span className="micro">{spec.kicker}</span><h2 id={`${id}-title`}>{spec.title}</h2></div>
   <button className="icon-btn" aria-label="Close" onClick={onClose} disabled={busy}>×</button>
  </header>
  <div className="modal-body">
   {(spec.thumb !== undefined || spec.details) && <div className={`mfg-confirm-summary${spec.thumb !== undefined ? ' has-thumb' : ''}`}>
    {spec.thumb !== undefined && <div className="mfg-thumb large">{spec.thumb ? <img src={spec.thumb} alt="" /> : <span className="micro">No preview</span>}</div>}
    {spec.details && <dl className="ws-kv">{spec.details.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
   </div>}
   {spec.body && <div className="mfg-confirm-body">{spec.body}</div>}
   {spec.checklist && <div className="mfg-checklist" role="group" aria-label="Before you start">
    {spec.checklist.map((item, i) => <label key={item} className="mfg-check"><input type="checkbox" checked={ticked[i]} onChange={e => setTicked(t => t.map((v, j) => j === i ? e.target.checked : v))} data-autofocus={i === 0 || undefined} /><span className="mfg-checkbox" aria-hidden="true" />{item}</label>)}
   </div>}
   {error && <div className="info-line error" role="alert"><span className="tag">Err</span><span>{error}</span></div>}
  </div>
  <footer className="modal-foot">
   <button className="btn ghost" onClick={onClose} disabled={busy} data-autofocus={(spec.tone === 'danger' && !spec.checklist) || undefined}>Cancel</button>
   <button className={`btn ${spec.tone === 'danger' ? 'danger' : 'primary'}`} onClick={go} disabled={!ready} data-autofocus={(!spec.checklist && spec.tone !== 'danger') || undefined}>{busy && <i className="busy" />}{spec.confirm} <span className="arrow">→</span></button>
  </footer>
 </Modal>;
}

/**
 * Press and hold for `ms` to fire (pointer, or Space/Enter held down). Releasing early cancels.
 * The fill shows progress; screen readers get the instruction in the label.
 */
export function HoldButton({ onHold, ms = 1000, disabled, className = '', label, children, title, early: earlyText }: { onHold: () => void; ms?: number; disabled?: boolean; className?: string; label: string; children: ReactNode; title?: string; /** Shown briefly when released too early (e.g. "Hold 1 s"). */ early?: string }) {
 const [progress, setProgress] = useState(0), raf = useRef(0), start = useRef(0), fired = useRef(false);
 const [early, setEarly] = useState(false), earlyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
 const stop = useCallback(() => { cancelAnimationFrame(raf.current); start.current = 0; setProgress(0); }, []);
 /** Released before the hold completed: say how to use it (a tap otherwise does nothing visible). */
 const release = () => {
  const wasHolding = start.current !== 0 && !fired.current;
  stop();
  if (wasHolding && earlyText) { clearTimeout(earlyTimer.current); setEarly(true); earlyTimer.current = setTimeout(() => setEarly(false), 1600); }
 };
 useEffect(() => () => clearTimeout(earlyTimer.current), []);
 const begin = () => {
  if (disabled || start.current) return;
  fired.current = false; start.current = performance.now(); setEarly(false);
  const step = (t: number) => {
   const p = Math.min(1, (t - start.current) / ms); setProgress(p);
   if (p >= 1) { fired.current = true; start.current = 0; setProgress(0); onHold(); return; }
   raf.current = requestAnimationFrame(step);
  };
  raf.current = requestAnimationFrame(step);
 };
 useEffect(() => stop, [stop]);
 return <button type="button" className={`hold-btn ${className}`} disabled={disabled} aria-label={label} title={title ?? label}
  style={{ '--hold': progress } as React.CSSProperties} data-holding={progress > 0 || undefined}
  onPointerDown={e => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); begin(); } }}
  onPointerUp={release} onPointerCancel={stop} onPointerLeave={e => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) stop(); }}
  onKeyDown={e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); begin(); } else if (e.key === ' ' || e.key === 'Enter') e.preventDefault(); }}
  onKeyUp={e => { if (e.key === ' ' || e.key === 'Enter') release(); }}
  onBlur={stop} onContextMenu={e => e.preventDefault()}>
  {children}
  {/* The fill repeats the label in the inverse colors and is revealed left to right, so the text reads throughout. */}
  <span className="hold-fill" aria-hidden="true">{children}</span>
  {early && <span className="hold-early" role="status">{earlyText}</span>}
 </button>;
}
