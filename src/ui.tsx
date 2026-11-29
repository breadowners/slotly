import React, { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { dividerFractions, type Layout, type Settings, type Tile } from './geometry';
import type { Printer } from './printers';
import { revLetter, useAppState } from './appState';

export const mm = (n: number) => Number(n.toFixed(1));
export const fmt = (n: number) => Number.isFinite(n) ? mm(n).toLocaleString('en-US') : '—';
export const pad = (n: number) => String(n).padStart(2, '0');
const decimals = (step: number) => (String(step).split('.')[1] || '').length;
const clamp = (n: number, min: number, max = Infinity) => Math.min(max, Math.max(min, n));

/** Drag a field label horizontally to scrub its value: one step per 4 px, Shift for ×10. A plain click still focuses the input. */
function useScrub(value: number, onChange: (n: number) => void, step: number, min: number, max?: number) {
 const drag = useRef<{ x: number; v: number; moved: boolean } | null>(null);
 const end = () => document.documentElement.classList.remove('scrubbing');
 return {
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => { if (e.button !== 0 || !Number.isFinite(value)) return; drag.current = { x: e.clientX, v: value, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); },
  onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
   const d = drag.current; if (!d) return;
   const dx = e.clientX - d.x; if (!d.moved && Math.abs(dx) < 3) return;
   d.moved = true; document.documentElement.classList.add('scrubbing');
   onChange(Number(clamp(d.v + Math.round(dx / 4) * step * (e.shiftKey ? 10 : 1), min, max).toFixed(decimals(step))));
  },
  onPointerUp: () => { end(); if (!drag.current?.moved) drag.current = null; },
  onPointerCancel: () => { end(); drag.current = null; },
  onClick: (e: React.MouseEvent) => { if (drag.current?.moved) e.preventDefault(); drag.current = null; },
 };
}

type FieldProps = { label: string; value: number; onChange: (n: number) => void; min: number; max?: number; step?: number; unit?: string; hint?: string };
function FieldRow({ id, label, value, onChange, min, max, step = 1, unit = 'mm', hint, inputMax }: FieldProps & { id: string; inputMax?: number }) {
 const scrub = useScrub(value, onChange, step, min, max);
 return <div className="field">
  <label htmlFor={id} className="field-label" title={`${hint ? hint + ' · ' : ''}Drag to adjust · Shift ×10`} {...scrub}>{label}</label>
  <div className="num-input"><input id={id} aria-label={label} type="number" inputMode="decimal" value={Number.isFinite(value) ? value : ''} min={min} max={inputMax} step={step} onChange={e => onChange(e.target.value === '' ? NaN : Number(e.target.value))} /><span>{unit}</span></div>
 </div>;
}
export function NumField(p: FieldProps) { const id = useId(); return <FieldRow id={id} {...p} inputMax={p.max} />; }

export function Range({ label, value, min, max, step = 0.1, onChange, valueText }: { label: string; value: number; min: number; max: number; step?: number; onChange: (n: number) => void; valueText?: string }) {
 const pct = max > min ? (clamp(value, min, max) - min) / (max - min) * 100 : 0;
 return <input className="range" aria-label={label} aria-valuetext={valueText} type="range" min={min} max={max} step={step} value={value} style={{ '--fill': `${pct}%` } as React.CSSProperties} onChange={e => onChange(e.target.valueAsNumber)} />;
}

/** Field plus slider. With grow, the slider range expands (never shrinks) to twice any larger typed value; typed input is unbounded. */
export function DimField({ label, value, onChange, min, max, grow = false, step = 0.1, unit = 'mm', children }: FieldProps & { max: number; grow?: boolean; children?: ReactNode }) {
 const id = useId(), [range, setRange] = useState(0);
 useEffect(() => { if (grow && Number.isFinite(value) && value > Math.max(max, range)) setRange(Math.ceil(value * 2 / 100) * 100); }, [grow, value, max, range]);
 const limit = Number.isFinite(max) ? Math.max(min, max, grow ? range : 0) : min;
 const sliderValue = Number.isFinite(value) ? clamp(value, min, limit) : min;
 return <div className="dim-field">
  <FieldRow id={id} label={label} value={value} onChange={onChange} min={min} max={grow ? undefined : limit} step={step} unit={unit} inputMax={grow ? undefined : limit} />
  <Range label={`${label} slider`} step={unit === '°' ? step : undefined} valueText={`${sliderValue} ${unit === '°' ? 'degrees' : 'millimeters'}`} value={sliderValue} min={min} max={limit} onChange={onChange} />
  {children}
 </div>;
}

/** SVG ids must not contain the colons React's useId produces. */
const useSvgId = () => useId().replace(/[^a-zA-Z0-9_-]/g, '');
/** 45° section hatching and blueprint arrowheads for the inspector drawings. */
export function DrawingDefs({ id }: { id: string }) {
 return <defs>
  <pattern id={`${id}-hatch`} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" fill="var(--paper)" /><line className="hatch-line" x1="0" y1="0" x2="0" y2="4" /></pattern>
  <marker id={`${id}-arrow`} viewBox="0 0 8 8" refX="8" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path className="fs-arrow" d="M0 1.2L8 4L0 6.8Z" /></marker>
 </defs>;
}
/** Section A–A through a drawer-facing wall: hatched cut, plumb center line, flare angle arc, base inset H·tanθ and height, to scale. */
export function FlareSection({ angle, height, wall, base }: { angle: number; height: number; wall: number; base: number }) {
 const id = useSvgId();
 if (![angle, height, wall, base].every(Number.isFinite) || height <= 0) return null;
 const deg = clamp(angle, 0, 89), r = deg * Math.PI / 180, inset = height * Math.tan(r), W = 276, H = 148;
 const k = Math.min(80 / height, 112 / Math.max(inset, 1)), ox = 62, oy = 30, bottom = oy + height * k, bx = ox + inset * k;
 const t = Math.max(3.5, wall / Math.cos(r) * k), b = Math.max(3, base * k), right = W - 56, tanK = Math.tan(r);
 const innerAtBase = ox + t + (height - base) * tanK * k, R = 28, p = (n: number) => n.toFixed(1);
 const solid = `M${p(ox)} ${p(oy)}L${p(ox + t)} ${p(oy)}L${p(innerAtBase)} ${p(bottom - b)}L${p(right)} ${p(bottom - b)}L${p(right)} ${p(bottom)}L${p(bx)} ${p(bottom)}Z`;
 // The angle sits outside the material: between the plumb line through the top outer edge and the leaning outer face.
 const arcEnd = [ox + R * Math.sin(r), oy + R * Math.cos(r)], dy = bottom + 14, hx = W - 30, arrow = `url(#${id}-arrow)`;
 return <svg className="flare-sketch" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Wall section: ${fmt(deg)} degree outward flare, base inset ${fmt(inset)} mm over ${fmt(height)} mm height`}>
  <DrawingDefs id={id} />
  <text className="fs-text label" x="10" y="14">Section A–A</text>
  <text className="fs-text dim" x={W - 10} y="14" textAnchor="end">Scale {(k >= 1 ? `${fmt(k)}:1` : `1:${fmt(1 / k)}`)}</text>
  <path className="fs-ref" d={`M${p(ox)} ${p(oy - 10)}V${p(bottom + 6)}`} />
  <path className="fs-solid" d={solid} fill={`url(#${id}-hatch)`} />
  <path className="fs-ref" d={`M${p(right)} ${p(bottom)}H${p(W - 44)}M${p(right)} ${p(bottom - b)}H${p(W - 44)}`} />
  {deg > 0 && <><path className="fs-arc" d={`M${p(ox)} ${p(oy + R)}A${R} ${R} 0 0 0 ${p(arcEnd[0])} ${p(arcEnd[1])}`} markerEnd={arrow} /><text className="fs-text accent" x={p(ox - 6)} y={p(oy + R + 3)} textAnchor="end">{fmt(deg)}°</text></>}
  {inset * k > 10 ? <path className="fs-dim" d={`M${p(ox)} ${p(dy)}H${p(bx)}`} markerStart={arrow} markerEnd={arrow} /> : <path className="fs-dim" d={`M${p(ox - 10)} ${p(dy)}H${p(ox)}M${p(Math.max(bx, ox))} ${p(dy)}H${p(Math.max(bx, ox) + 10)}`} />}
  <path className="fs-dim" d={`M${p(ox)} ${p(oy + 4)}V${p(dy + 4)}M${p(bx)} ${p(bottom + 2)}V${p(dy + 4)}`} strokeOpacity=".6" />
  <text className="fs-text accent" x={p(Math.max(bx, ox) + (inset * k > 10 ? 6 : 14))} y={p(dy + 3)}>{deg > 0 ? `${fmt(inset)}` : '0 · vertical'}</text>
  <path className="fs-dim" d={`M${hx} ${p(oy)}V${p(bottom)}`} markerStart={arrow} markerEnd={arrow} />
  <path className="fs-dim" d={`M${p(ox + t + 3)} ${p(oy)}H${hx + 4}`} strokeOpacity=".6" />
  <text className="fs-text accent" x={hx + 4} y={p((oy + bottom) / 2 + 3)}>{fmt(height)}</text>
  <text className="fs-text dim" x={ox - 8} y={p(oy + 4)} textAnchor="end">Drawer</text>
  <text className="fs-text dim" x={p(right - 4)} y={p(bottom - b - 6)} textAnchor="end">Inside</text>
 </svg>;
}

/** CSS grid track sizes that follow the module's divider positions. */
const spans = (layout: Layout, axis: 'x' | 'y') => { const b = [0, ...dividerFractions(layout, axis), 1]; return b.slice(1).map((v, i) => `${Number((v - b[i]).toFixed(4))}fr`).join(' '); };
export function MiniTile({ layout, selected = false }: { layout: Layout; selected?: boolean }) {
 return <span className={`mini-tile${selected ? ' selected' : ''}`} style={{ gridTemplateColumns: spans(layout, 'x'), gridTemplateRows: spans(layout, 'y') }}>{Array.from({ length: Math.min(64, layout.columns * layout.rows) }, (_, i) => <i key={i} />)}</span>;
}

/** − n + control that steps through the allowed values only. */
export function Stepper({ label, value, options, onChange }: { label: string; value: number; options: number[]; onChange: (n: number) => void }) {
 const prev = options.filter(n => n < value).pop(), next = options.find(n => n > value);
 return <div className="stepper" role="group" aria-label={label}>
  <button aria-label={`Fewer ${label.toLowerCase().replace('compartment ', '')}`} disabled={prev === undefined} onClick={() => prev !== undefined && onChange(prev)}>−</button>
  <output aria-live="polite">{value}</output>
  <button aria-label={`More ${label.toLowerCase().replace('compartment ', '')}`} disabled={next === undefined} onClick={() => next !== undefined && onChange(next)}>+</button>
 </div>;
}

const edgeAlign = (p: number) => p > 78 ? 'end' : p < 22 ? 'start' : 'mid';
/** Organizer height against the two real limits: drawer internal height and printer build height. */
export function HeightBudget({ height, drawer, printer }: { height: number; drawer: number; printer: Printer }) {
 if (![height, drawer, printer.height].every(Number.isFinite)) return null;
 const scale = Math.max(height, drawer, printer.height) * 1.04, at = (n: number) => clamp(n / scale * 100, 0, 100);
 const limit = Math.min(drawer - 1, printer.height), byPrinter = printer.height < drawer - 1, over = height > limit;
 return <div className="budget" data-over={over || undefined}>
  <div className="readout-head"><span className="micro">Height budget</span><span className="mono"><b>{fmt(height)}</b> / {fmt(limit)}<i className="u">mm</i></span></div>
  <div className="budget-track">
   <span className="budget-label top" data-align={edgeAlign(at(printer.height))} data-binding={byPrinter || undefined} style={{ left: `${at(printer.height)}%` }}>{printer.name} · Z {fmt(printer.height)}</span>
   <div className="budget-bar">
    <i className="budget-void" style={{ left: `${at(limit)}%` }} />
    <i className="budget-fill" style={{ width: `${at(height)}%` }} />
    <i className="budget-tick" data-binding={!byPrinter || undefined} style={{ left: `${at(drawer)}%` }} />
    <i className="budget-tick printer" data-binding={byPrinter || undefined} style={{ left: `${at(printer.height)}%` }} />
   </div>
   <span className="budget-label bottom" data-align={edgeAlign(at(drawer))} data-binding={!byPrinter || undefined} style={{ left: `${at(drawer)}%` }}>Drawer · {fmt(drawer)}</span>
  </div>
  <p className="readout-note">{over ? <>Exceeds the {byPrinter ? `${printer.name} build height` : 'drawer'} by {fmt(height - limit)} mm.</> : byPrinter ? <>Limited by your printer, not the drawer. {fmt(limit - height)} mm left.</> : <>Limited by the drawer (1 mm lid clearance). {fmt(limit - height)} mm left.</>}</p>
 </div>;
}

/** Drawer plan with the module grid and the largest printable tile (per-axis, long bed side on one axis) drawn to scale. */
export function Footprint({ settings: s, tiles, limits, bed, printer }: { settings: Settings; tiles: Tile[]; limits: { x: number; y: number }; bed: { short: number; long: number }; printer: Printer }) {
 if (![s.width, s.length, limits.x, limits.y].every(Number.isFinite) || s.width <= 0 || s.length <= 0) return null;
 const W = 276, H = 96, k = Math.min((W - 2) / s.width, (H - 2) / s.length), dw = s.width * k, dl = s.length * k, ox = (W - dw) / 2, oy = (H - dl) / 2;
 const cols = tiles.filter(t => t.row === 0), rows = tiles.filter(t => t.column === 0), tw = limits.x * k, tl = limits.y * k;
 return <div className="footprint">
  <div className="readout-head"><span className="micro">Footprint</span><span className="mono">{cols.length || '—'} × {rows.length || '—'} modules</span></div>
  <svg viewBox={`0 0 ${W} ${H}`} aria-label={`Drawer ${fmt(s.width)} by ${fmt(s.length)} mm divided into ${tiles.length} modules; the largest printable tile is ${fmt(limits.x)} by ${fmt(limits.y)} mm`}>
   <defs><clipPath id="fp-clip"><rect x={ox} y={oy} width={dw} height={dl} /></clipPath></defs>
   <rect className="fp-drawer" x={ox} y={oy} width={dw} height={dl} />
   {tiles.length <= 400 && tiles.map(t => <rect key={t.id} className="fp-module" x={ox + t.x * k} y={oy + dl - (t.y + t.length) * k} width={Math.max(0, t.width * k)} height={Math.max(0, t.length * k)} />)}
   <rect className="fp-tile" clipPath="url(#fp-clip)" x={ox + s.clearance * k} y={oy + dl - s.clearance * k - tl} width={tw} height={tl} />
  </svg>
  <div className="kv"><span>Largest tile</span><span className="mono">{fmt(limits.x)} × {fmt(limits.y)}<i className="u">mm</i></span></div>
  <div className="kv"><span>{printer.name} bed</span><span className="mono">{bed.short === bed.long ? fmt(bed.short) : `${fmt(bed.short)} × ${fmt(bed.long)}`}<i className="u">mm usable</i></span></div>
 </div>;
}

/** Isometric wireframe of the build volume with the tallest module drawn to scale inside it. */
export function BuildVolume({ printer: p, height, tile }: { printer: Printer; height: number; tile: { width: number; length: number } }) {
 if (![p.width, p.length, p.height].every(n => Number.isFinite(n) && n > 0)) return <div className="build-volume empty mono">Enter a build volume</div>;
 const c = Math.cos(Math.PI / 6), s = 0.5, iso = (x: number, y: number, z: number) => [(x - y) * c, (x + y) * s - z];
 const corners = [0, p.width].flatMap(x => [0, p.length].flatMap(y => [0, p.height].map(z => iso(x, y, z))));
 const xs = corners.map(q => q[0]), ys = corners.map(q => q[1]), minX = Math.min(...xs), minY = Math.min(...ys);
 const W = 276, H = 168, padding = 20, k = Math.min((W - 2 * padding) / (Math.max(...xs) - minX), (H - 2 * padding) / (Math.max(...ys) - minY));
 const offX = (W - (Math.max(...xs) - minX) * k) / 2, offY = (H - (Math.max(...ys) - minY) * k) / 2;
 const P = (x: number, y: number, z: number) => { const [u, v] = iso(x, y, z); return `${((u - minX) * k + offX).toFixed(1)},${((v - minY) * k + offY).toFixed(1)}`; };
 const poly = (pts: [number, number, number][]) => pts.map(q => P(...q)).join(' ');
 const { width: W0, length: L0, height: H0 } = p, h = clamp(Number.isFinite(height) ? height : 0, 0, H0);
 const tw = clamp(tile.width, 0, W0), tl = clamp(tile.length, 0, L0), x0 = (W0 - tw) / 2, y0 = (L0 - tl) / 2, x1 = x0 + tw, y1 = y0 + tl;
 const [lx, ly] = P(W0, 0, H0).split(',').map(Number), [zx, zy] = P(0, L0, H0 / 2).split(',').map(Number);
 return <svg className="build-volume" viewBox={`0 0 ${W} ${H}`} aria-label={`${p.name} build volume ${p.width} by ${p.length} by ${p.height} mm with a ${fmt(h)} mm tall module inside`}>
  <polygon className="bv-bed" points={poly([[0, 0, 0], [W0, 0, 0], [W0, L0, 0], [0, L0, 0]])} />
  <path className="bv-hidden" d={`M${P(0, 0, 0)}L${P(W0, 0, 0)}M${P(0, 0, 0)}L${P(0, L0, 0)}M${P(0, 0, 0)}L${P(0, 0, H0)}`} />
  <polygon className="bv-part side" points={poly([[x1, y0, 0], [x1, y1, 0], [x1, y1, h], [x1, y0, h]])} />
  <polygon className="bv-part front" points={poly([[x0, y1, 0], [x1, y1, 0], [x1, y1, h], [x0, y1, h]])} />
  <polygon className="bv-part top" points={poly([[x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h]])} />
  <path className="bv-level" d={`M${P(0, L0, h)}L${P(W0, L0, h)}L${P(W0, 0, h)}`} />
  <path className="bv-edge" d={`M${P(W0, 0, 0)}L${P(W0, L0, 0)}L${P(0, L0, 0)}M${P(W0, 0, 0)}L${P(W0, 0, H0)}M${P(W0, L0, 0)}L${P(W0, L0, H0)}M${P(0, L0, 0)}L${P(0, L0, H0)}M${P(0, 0, H0)}L${P(W0, 0, H0)}L${P(W0, L0, H0)}L${P(0, L0, H0)}Z`} />
  <text x={lx + 6} y={ly + 10} className="bv-text">Z {p.height}</text>
  <text x={W - 8} y={H - 8} textAnchor="end" className="bv-text">{p.width} × {p.length} bed</text>
  <text x={zx - 6} y={zy} textAnchor="end" className="bv-text accent">{fmt(h)} mm</text>
 </svg>;
}

/** One bar per print plate, height = share of the usable bed covered by parts. Past 16 plates, each bar averages a run of plates. */
export function PlateBars({ fills }: { fills: number[] }) {
 const bars = Math.min(16, fills.length), per = fills.length / bars || 1;
 const bins = Array.from({ length: bars }, (_, i) => { const from = Math.round(i * per), to = Math.round((i + 1) * per), run = fills.slice(from, to); return { from, to, fill: run.reduce((a, b) => a + b, 0) / run.length }; });
 return <div className="plate-bars" aria-hidden="true" data-binned={per > 1 || undefined}>{bins.map(b => <i key={b.from} title={b.to - b.from > 1 ? `Plates ${pad(b.from + 1)}–${pad(b.to)} · avg ${Math.round(b.fill * 100)}% of bed` : `Plate ${pad(b.from + 1)} · ${Math.round(b.fill * 100)}% of bed`} style={{ '--f': `${Math.max(6, b.fill * 100)}%` } as React.CSSProperties} />)}</div>;
}

/** Mark: a hairline compartment grid with one signal cell. */
export const Glyph = ({ className = 'glyph' }: { className?: string }) => <svg className={className} viewBox="0 0 20 20" aria-hidden="true"><rect className="cell" x="11" y="2.5" width="6.5" height="6.5" /><rect x="2.5" y="2.5" width="15" height="15" /><path d="M11 2.5v15M2.5 9h15M7 9v8.5" /></svg>;

export type TitleCell = { label: string; value: ReactNode; span?: 2 | 3; /** Dropped on smaller screens. */ hide?: 'md' | 'sm'; tone?: 'signal' | 'error'; title?: string };
/**
 * Engineering title block for the bottom-right corner of a workspace's main view: PROJECT (editable) · DWG No. on top,
 * the workspace's own cells in between, REV (advances with each undo step) and DATE.
 */
/** Today in local time (YYYY-MM-DD); toISOString would give the UTC date, a day off around midnight. */
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export function TitleBlock({ sheet, cells, footer, caption }: { sheet: number; cells: TitleCell[]; /** Wide cell beside DATE on the last row. */ footer: TitleCell; /** Figure caption, set on its own line right above the block. */ caption?: ReactNode }) {
 const { projectName, setProjectName, drawingNo, revision } = useAppState(), [draft, setDraft] = useState<string | null>(null);
 const all: TitleCell[] = [...cells, { label: 'Rev', value: revLetter(revision), hide: 'sm', title: `${revision} recorded edit${revision === 1 ? '' : 's'} in this session's history` }, { ...footer, span: 3 }, { label: 'Date', value: localDate(), hide: 'sm' }];
 const commit = () => { if (draft !== null) setProjectName(draft.trim() || 'Untitled'); setDraft(null); };
 return <div className="title-block mono" role="group" aria-label="Drawing title block">
  {caption && <div className="fig-caption tb-caption" aria-live="polite">{caption}</div>}
  <label className="tb-cell" data-span="3" data-k="project"><span>Project</span><input aria-label="Project name" value={draft ?? projectName} maxLength={40} spellCheck={false} onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setDraft(null); (e.target as HTMLInputElement).blur(); } }} /></label>
  <div className="tb-cell" data-k="dwg" title="Drawing number: changes with the design"><span>Dwg No.</span><b>{drawingNo}</b></div>
  <div className="tb-cell" data-k="sheet" data-hide="sm"><span>Sheet</span><b>{sheet} / 3</b></div>
  {all.map(c => <div key={c.label} className="tb-cell" data-k={c.label === footer.label ? 'footer' : c.label.toLowerCase()} data-span={c.span} data-hide={c.hide} title={c.title}><span>{c.label}</span><b data-tone={c.tone}>{c.value}</b></div>)}
 </div>;
}
