import { useEffect, useRef, useState, type ReactNode } from 'react';
import { type Settings, type Tile } from './geometry';
import { type Connection } from './connections';
import { type Printer } from './printers';
import { fmt } from './ui';
import { useAppState } from './appState';
import { ViewportEngine, type EngineHooks, type Theme, type View } from './viewportEngine';

export type { Theme };
type Props = { settings: Settings; tiles: Tile[]; selected: string; onSelect: (id: string) => void; color: string; connection: Connection; theme: Theme; printer: Printer;
 /** Drag handles are live only while the design is valid (the preview then shows the real design). */ editable?: boolean;
 /** A drag was released past a limit; the closest valid value was committed. */ onLimit?: (message: string) => void;
 /** Drawing scale at the orbit target ("1:4.2" in Top view, "NTS" in perspective), for the title block. */ onScale?: (text: string) => void;
 /** Rendered over the canvas (the title block). */ children?: ReactNode };
type Label = HTMLDivElement | null;
/** Dev-only test hook: drag handle screen positions, drawer-to-screen projection, and drag/limit state. */
declare global { interface Window { __slotlyViewport?: { handles: () => ReturnType<ViewportEngine['handleScreens']>; state: () => ReturnType<ViewportEngine['testState']>; project: ViewportEngine['project']; look: ViewportEngine['look'] } } }

export default function Viewport({ settings, tiles, selected, onSelect, color, connection, theme, printer, editable = false, onLimit, onScale, children }: Props) {
 const app = useAppState();
 const mount = useRef<HTMLDivElement>(null), callouts = useRef<HTMLDivElement>(null), engine = useRef<ViewportEngine | null>(null);
 const labels = useRef<{ width: Label; length: Label; height: Label; bed: Label }>({ width: null, length: null, height: null, bed: null }), axes = useRef<SVGSVGElement>(null);
 const [view, setView] = useState<View>('3d'), [exploded, setExploded] = useState(false), [dimensions, setDimensions] = useState(true), [bed, setBed] = useState(false), [failed, setFailed] = useState(false);
 const bedValid = [printer.width, printer.length, printer.height].every(n => Number.isFinite(n) && n > 0), showBed = bed && bedValid;
 // The engine is created once; its hooks read the latest props and app state through this ref.
 const live = useRef({ app, onSelect, onLimit, onScale }); live.current = { app, onSelect, onLimit, onScale };
 useEffect(() => {
  const host = mount.current; if (!host) return;
  const hooks: EngineHooks = {
   select: id => live.current.onSelect(id),
   context: () => { const a = live.current.app; return { settings: a.settings, layouts: a.layouts, connection: a.connection, printer: a.printer }; },
   begin: () => live.current.app.beginGesture(), end: commit => live.current.app.endGesture(commit),
   setSizes: (axis, sizes) => live.current.app.setSettings(s => ({ ...s, [axis === 'x' ? 'columnWidths' : 'rowLengths']: sizes })),
   setLayout: (id, layout) => live.current.app.setLayouts(l => ({ ...l, [id]: layout })),
   // Reported in the status bar (role=alert), not a toast over the drawing.
   limited: message => live.current.onLimit?.(message),
   labels: () => labels.current, axes: () => axes.current, callouts: () => callouts.current,
   scale: text => live.current.onScale?.(text),
  };
  const e = ViewportEngine.create(host, hooks);
  if (!e) { setFailed(true); return; }
  engine.current = e;
  if (import.meta.env.DEV) window.__slotlyViewport = { handles: () => e.handleScreens(), state: () => e.testState(), project: (x, y, z) => e.project(x, y, z), look: (eye, at) => e.look(eye, at) };
  return () => { e.dispose(); engine.current = null; if (import.meta.env.DEV) delete window.__slotlyViewport; };
 }, []);
 useEffect(() => { engine.current?.update({ settings, tiles, selected, color, connection, theme, printer, showBed, exploded, view, editable, dimensions }); }, [settings, tiles, selected, color, connection, theme, printer, showBed, exploded, view, editable, dimensions, failed]);
 const chip = (name: keyof typeof labels.current) => (el: HTMLDivElement | null) => { labels.current[name] = el; };
 const pick = (v: View) => { setView(v); if (v === 'top') engine.current?.top(); else engine.current?.reset(); };
 const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
 return <div className="viewport">
  <div ref={mount} className="three-mount" aria-label="Interactive 3D drawer organizer preview" />
  {failed && <div className="webgl-error"><strong>3D preview unavailable</strong><span>This browser has no WebGL. Configuration and exports still work.</span></div>}
  {dimensions && <><div ref={chip('width')} className="dim-chip dim-label mono" title="Drawer inside width, mm">{fmt(settings.width)}</div><div ref={chip('length')} className="dim-chip dim-label mono" title="Drawer inside length, mm">{fmt(settings.length)}</div><div ref={chip('height')} className="dim-chip dim-label mono" title="Organizer height, mm">{fmt(settings.height)}</div></>}
  {showBed && <div ref={chip('bed')} className="dim-chip mono bed-chip">{printer.name} · {fmt(printer.width)} × {fmt(printer.length)} × {fmt(printer.height)}</div>}
  <div ref={callouts} className="vp-callouts" aria-live="polite" />
  <div className="vp-toolbar">
   <div className="vp-group" role="group" aria-label="Camera view"><button aria-label="3D view" aria-pressed={view === '3d'} onClick={() => pick('3d')}>3D</button><button aria-label="Top view" aria-pressed={view === 'top'} onClick={() => pick('top')}>Top</button></div>
   <div className="vp-group"><button aria-pressed={exploded} onClick={() => setExploded(!exploded)} title="Separate modules in the preview (drag handles are off while exploded)">Explode</button><button aria-pressed={dimensions} onClick={() => setDimensions(!dimensions)} title="Toggle dimensions" aria-label="Toggle dimensions">Dims</button><button aria-pressed={showBed} disabled={!bedValid} onClick={() => setBed(!bed)} title="Show the printer's build volume for scale">Bed</button></div>
   <div className="vp-group" role="group" aria-label="History"><button aria-label="Undo" title={`Undo (${mod}Z)`} disabled={!app.canUndo} onClick={app.undo}>Undo</button><button aria-label="Redo" title={`Redo (${mod === '⌘' ? '⇧⌘Z' : 'Ctrl+Y'})`} disabled={!app.canRedo} onClick={app.redo}>Redo</button></div>
  </div>
  <div className="vp-readout mono"><span>{fmt(settings.width)} × {fmt(settings.length)} × {fmt(settings.height)}</span><i>mm</i></div>
  <div className="vp-zoom"><button title="Zoom in" aria-label="Zoom in" onClick={() => engine.current?.zoom(0.85)}>+</button><button title="Zoom out" aria-label="Zoom out" onClick={() => engine.current?.zoom(1.15)}>−</button><button className="fit" title="Reset camera" aria-label="Reset camera" onClick={() => pick('3d')}>Fit</button></div>
  <div className="vp-foot">
   <svg ref={axes} className="vp-axes" width="56" height="56" aria-hidden="true">{(['x', 'y', 'z'] as const).map(a => <g key={a} className={`axis-${a}`}><line className={`ax-${a}`} x1="28" y1="28" x2="28" y2="28" /><text className={`at-${a}`} textAnchor="middle">{a.toUpperCase()}</text></g>)}<circle cx="28" cy="28" r="1.5" /></svg>
   {/* One line; lower-priority items drop off the end rather than wrap (separators belong to the item after them). */}
   <div className="vp-hint">{editable && !exploded ? <><span>Drag <i className="handle-glyph" aria-label="handle" /> to resize</span><span>Esc cancel</span><span>Shift 5 mm</span><span>Alt free</span></> : <><span>Drag orbit</span><span>Scroll zoom</span><span>Click select</span></>}</div>
  </div>
  {children}
 </div>;
}
