/**
 * Compact temperature chart drawn as an instrument trace: the last 10 minutes of one heater, temperature as an
 * ink line and the target as a dashed blueprint step line, a hairline scale with a tick per minute, hover
 * crosshair with a readout. Hand-drawn SVG in token colors.
 */
import { useMemo, useRef, useState } from 'react';
import type { TempSeries } from './format';

const W = 280, H = 64;

export function TempChart({ series, label, window: windowS, live = false }: { series: TempSeries; label: string; window: number; /** Only live samples so far (no temperature_store backfill). */ live?: boolean }) {
 const n = series.t.length, ref = useRef<HTMLDivElement>(null), [hover, setHover] = useState<number | null>(null);
 const geo = useMemo(() => {
  if (n < 2) return null;
  const end = series.t[n - 1], start = end - windowS;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { lo = Math.min(lo, series.temp[i]); hi = Math.max(hi, series.temp[i]); if (series.target[i] > 0) { lo = Math.min(lo, series.target[i]); hi = Math.max(hi, series.target[i]); } }
  lo = Math.floor((lo - 2) / 10) * 10; hi = Math.ceil((hi + 2) / 10) * 10; if (hi - lo < 20) hi = lo + 20;
  const x = (t: number) => (t - start) / windowS * W, y = (v: number) => H - (v - lo) / (hi - lo) * H;
  // Decimate to ≤ 1 point per x pixel.
  const step = Math.max(1, Math.floor(n / W));
  let temp = '', target = '';
  for (let i = 0; i < n; i += step) temp += `${x(series.t[i]).toFixed(1)},${y(series.temp[i]).toFixed(1)} `;
  temp += `${x(series.t[n - 1]).toFixed(1)},${y(series.temp[n - 1]).toFixed(1)}`;
  // Target as a step line, broken where the heater is off (target 0).
  let on = false;
  for (let i = 0; i < n; i++) {
   const v = series.target[i];
   if (v > 0) { const X = x(series.t[i]).toFixed(1), Y = y(v).toFixed(1); target += on ? `H${X}V${Y}` : `M${X},${Y}`; on = true; }
   else on = false;
  }
  if (on) target += `H${x(series.t[n - 1]).toFixed(1)}`;
  return { lo, hi, x, y, start, temp, target };
 }, [series, n, windowS]);

 const onMove = (e: React.PointerEvent) => {
  if (!geo || !ref.current) return;
  const r = ref.current.getBoundingClientRect(), t = geo.start + (e.clientX - r.left) / r.width * windowS;
  let best = 0; for (let i = 1; i < n; i++) if (Math.abs(series.t[i] - t) < Math.abs(series.t[best] - t)) best = i;
  setHover(best);
 };
 if (!geo) return <div className="temp-chart empty mono" aria-hidden="true">Collecting samples…</div>;
 const h = hover !== null && hover < n ? hover : null;
 const ago = h !== null ? Math.round(series.t[n - 1] - series.t[h]) : 0;
 return <div className="temp-chart" ref={ref} onPointerMove={onMove} onPointerLeave={() => setHover(null)} role="img" aria-label={`${label}: ${live ? `live samples since ${Math.max(1, Math.round((series.t[n - 1] - series.t[0]) / 60))} min ago` : `last ${Math.round(windowS / 60)} minutes`}, now ${series.temp[n - 1].toFixed(1)}°, range ${geo.lo}° to ${geo.hi}°`}>
  <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
   <line className="tc-grid" x1="0" x2={W} y1="0.5" y2="0.5" />
   <line className="tc-grid" x1="0" x2={W} y1={H / 2} y2={H / 2} />
   <line className="tc-base" x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} />
   <path className="tc-tick" d={Array.from({ length: Math.floor(windowS / 60) + 1 }, (_, i) => `M${(i * 60 / windowS * W).toFixed(1)} ${H}v-4`).join('')} />
   <path className="tc-tick" d={`M${W} 0.5h-4M${W} ${H / 2}h-4`} />
   {geo.target && <path className="tc-target" d={geo.target} />}
   <polyline className="tc-line" points={geo.temp} />
   {h !== null && <line className="tc-cross" x1={geo.x(series.t[h])} x2={geo.x(series.t[h])} y1="0" y2={H} />}
  </svg>
  <span className="tc-label top mono">{geo.hi}°</span>
  <span className="tc-label bottom mono">{geo.lo}°</span>
  <span className="tc-label axis-start mono">−{Math.round(windowS / 60)}m</span>
  <span className="tc-label axis-end mono">now</span>
  {h !== null && <span className="tc-tip mono" style={{ left: `${Math.min(78, Math.max(4, geo.x(series.t[h]) / W * 100))}%` }}>
   <b>{series.temp[h].toFixed(1)}°</b>{series.target[h] > 0 ? ` → ${Math.round(series.target[h])}°` : ' · off'} · {ago ? `${ago >= 60 ? `${Math.floor(ago / 60)}m ` : ''}${ago % 60}s ago` : 'now'}
  </span>}
 </div>;
}
