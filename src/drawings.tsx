/**
 * Inspector drawings of the tray's edge finish, drawn from the same numbers the mesher uses (finishParams):
 * SECTION A–A (drawer-facing wall, to scale, with the flare), DETAIL B (the wall profile enlarged and broken:
 * top edge break, floor fillet, foot chamfer) and VIEW C (a module corner in plan: concentric outer and pocket radii).
 * Conventions: hatched cuts, ink outlines, thin tangent / break lines, blueprint dimensions and leaders, mono labels.
 */
import { DrawingDefs, fmt, useSvgId } from './ui';
import { FINISH_RESOLUTION, finishParams, resolveFinish, type Finish } from './finish';
import { MAX_FLARE, type Settings } from './geometry';

type P = [number, number];
const p = (n: number) => n.toFixed(1);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const line = (pts: P[]) => pts.map((q, i) => `${i ? 'L' : 'M'}${p(q[0])} ${p(q[1])}`).join('');
/** Standard drawing scales (ISO 5455), largest first: the largest that fits is used. */
const SCALES = [50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1];
const scaleText = (k: number) => k >= 1 ? `${fmt(k)}:1` : `1:${fmt(1 / k)}`;
const pick = (fits: (k: number) => boolean) => SCALES.find(fits) ?? SCALES[SCALES.length - 1];

/**
 * Cut through a drawer-facing (perimeter) wall, as the mesher builds it. x: mm from the plumb line through the top
 * outer edge, + into the tray; z: mm up from the bed. outer: bottom (foot chamfer) to top (outer break); inner: top
 * (inner break) down the inner face and floor fillet to the floor.
 */
export function wallProfile(s: Settings) {
 const F = finishParams(s), deg = clamp(Number.isFinite(s.flare) ? s.flare! : 0, 0, MAX_FLARE), r = deg * Math.PI / 180, T = Math.tan(r), t = s.wall / Math.cos(r), H = s.height, bottomless = !!s.bottomless, base = bottomless ? 0 : s.base;
 const xo = (z: number) => (H - z) * T, xi = (z: number) => xo(z) + t, N = 10;
 const arc = (f: (phi: number) => P) => Array.from({ length: N + 1 }, (_, i) => f(Math.PI / 2 * i / N));
 const outer: P[] = F.foot ? [[xo(0) + F.foot * (1 - T), 0], [xo(F.foot), F.foot]] : [[xo(0), 0]];
 const rimAt = (phi: number) => { const z = H - F.rim + F.rim * Math.sin(phi); return { z, d: F.rim * (1 - Math.cos(phi)) }; };
 if (!F.rim) outer.push([xo(H), H]);
 else if (F.rimKind === 'chamfer') outer.push([xo(H - F.rim), H - F.rim], [xo(H) + F.rim, H]);
 else outer.push(...arc(phi => { const { z, d } = rimAt(phi); return [xo(z) + d, z]; }));
 const inner: P[] = !F.rim ? [[xi(H), H]] : F.rimKind === 'chamfer' ? [[xi(H) - F.rim, H], [xi(H - F.rim), H - F.rim]] : arc(phi => { const { z, d } = rimAt(phi); return [xi(z) - d, z]; }).reverse();
 if (F.floor) inner.push(...arc(phi => { const z = base + F.floor - F.floor * Math.sin(phi); return [xi(z) + F.floor * (1 - Math.cos(phi)), z]; }));
 else inner.push([xi(base), base]);
 return { F, T, t, H, base, bottomless, deg, outer, inner, xo, xi };
}
type Profile = ReturnType<typeof wallProfile>;
/**
 * Leader: arrowhead on the feature, one straight oblique run, then a short shoulder pointing away from the feature, with
 * the label beyond it. The label stays inside the drawing (≈ 6.8 units per character at 10 px mono); when it does not
 * fit on the requested side of the feature, the leader is mirrored to the other side (never doubled back).
 */
function Leader({ at, to: [tx, ty], text, arrow, side = 'end', width = 276 }: { at: P; to: P; text: string; arrow: string; side?: 'start' | 'end'; width?: number }) {
 const room = text.length * 6.8 + 13, lo = 6 + room, hi = width - 6 - room;
 let sd = side, x: number;
 if (sd === 'end') { if (lo <= at[0] - 2) x = clamp(tx, lo, at[0] - 2); else { sd = 'start'; x = clamp(2 * at[0] - tx, at[0] + 2, Math.max(at[0] + 2, hi)); } }
 else if (hi >= at[0] + 2) x = clamp(tx, at[0] + 2, hi);
 else { sd = 'end'; x = clamp(2 * at[0] - tx, Math.min(lo, at[0] - 2), at[0] - 2); }
 const shoulder = sd === 'end' ? -8 : 8;
 return <g>
  <path className="fs-dim" d={`M${p(x + shoulder)} ${p(ty)}L${p(x)} ${p(ty)}L${p(at[0])} ${p(at[1])}`} markerEnd={arrow} />
  <text className="fs-text accent" x={p(x + shoulder + (sd === 'end' ? -3 : 3))} y={p(ty + 3.5)} textAnchor={sd}>{text}</text>
 </g>;
}
/**
 * Virtual sharp (ISO 128 imaginary intersection): both faces of a broken edge continued as thin lines to where they would
 * meet, crossing there by `ext` units, with a small gap where they leave the profile. a, b: where each real face ends.
 */
function vsharp(corner: P, a: P, b: P, gap = 1.5, ext = 5): string {
 const run = (q: P) => { const dx = corner[0] - q[0], dy = corner[1] - q[1], l = Math.hypot(dx, dy); if (l <= gap) return ''; const ux = dx / l, uy = dy / l; return `M${p(q[0] + ux * gap)} ${p(q[1] + uy * gap)}L${p(corner[0] + ux * ext)} ${p(corner[1] + uy * ext)}`; };
 return run(a) + run(b);
}
/** Short break line between two points: a straight run with one sharp zig in the middle (ISO 128 long-break style). */
function breakPath(a: P, b: P, h = 4): string {
 const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, ux = dx / l, uy = dy / l, nx = -uy * h, ny = ux * h, m: P = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], w = Math.min(3, l / 5);
 return line([[a[0] - ux * 4, a[1] - uy * 4], [m[0] - ux * w, m[1] - uy * w], [m[0] - ux * w * 0.3 + nx, m[1] - uy * w * 0.3 + ny], [m[0] + ux * w * 0.3 - nx, m[1] + uy * w * 0.3 - ny], [m[0] + ux * w, m[1] + uy * w], [b[0] + ux * 4, b[1] + uy * 4]]);
}
const rimText = (f: Finish, s: Settings) => f.rim === 'none' || f.rimSize <= 0 ? '' : f.rim === 'chamfer' ? `${fmt2(f.rimSize)} × 45° TYP.` : f.rimSize >= s.wall / 2 - 1e-6 ? `R${fmt2(f.rimSize)} FULL RND` : `R${fmt2(f.rimSize)} TYP.`;
const fmt2 = (n: number) => Number(n.toFixed(2)).toString();

/** Section A–A through a drawer-facing wall, to scale: the finished wall profile, plumb line, flare angle, base inset H·tanθ, height, and the outline of detail B. */
export function FlareSection({ settings: s }: { settings: Settings }) {
 const id = useSvgId();
 if (![s.flare ?? 0, s.height, s.wall, s.base].every(Number.isFinite) || s.height <= 0 || s.wall <= 0) return null;
 const P = wallProfile(s), { deg, H: height, T } = P, inset = height * T, W = 276;
 // The largest standard scale (ISO 5455) at which the wall fits the box.
 const k = pick(k => height * k <= 96 && inset * k <= 112), ox = 62, oy = 30, bottom = oy + height * k, bx = ox + inset * k, right = W - 56, R = Math.min(28, Math.max(16, height * k * 0.6));
 const Hs = Math.max(84, Math.ceil(bottom + 30));
 const X = (x: number) => ox + x * k, Y = (z: number) => oy + (height - z) * k, xr = (right - ox) / k;
 const solid = P.bottomless
  ? `${line([...P.outer, ...P.inner].map(([x, z]) => [X(x), Y(z)] as P))}Z`
  : `${line([[xr, 0], ...P.outer, ...P.inner, [xr, P.base]].map(([x, z]) => [X(x), Y(z)] as P))}Z`;
 const arcEnd = [ox + R * Math.sin(deg * Math.PI / 180), oy + R * Math.cos(deg * Math.PI / 180)], dy = bottom + 14, hx = W - 30, arrow = `url(#${id}-arrow)`;
 // Detail B: the wall and its floor fillet, outlined with a thin rounded frame.
 const b0 = Math.min(X(0), bx) - 6, b1 = Math.max(X(P.xi(0)), X(P.xi(P.base) + P.F.floor)) + 7;
 return <svg className="flare-sketch" viewBox={`0 0 ${W} ${Hs}`} role="img" aria-label={`Wall section: ${fmt(deg)} degree outward flare, base inset ${fmt(inset)} mm over ${fmt(height)} mm height; detail B marks the wall profile`}>
  <DrawingDefs id={id} />
  <text className="fs-text label" x="10" y="14">Section A–A</text>
  <text className="fs-text dim" x={W - 10} y="14" textAnchor="end">Scale {scaleText(k)}</text>
  <path className="fs-ref" d={`M${p(ox)} ${p(oy - 10)}V${p(bottom + 6)}`} />
  <path className="fs-solid" d={solid} fill={`url(#${id}-hatch)`} />
  <path className="fs-ref" d={P.bottomless ? `M${p(ox - 6)} ${p(bottom)}H${p(W - 44)}` : `M${p(right)} ${p(bottom)}H${p(W - 44)}M${p(right)} ${p(Y(P.base))}H${p(W - 44)}`} />
  <rect className="fs-detail" x={p(b0)} y={p(oy - 6)} width={p(b1 - b0)} height={p(bottom - oy + 12)} rx="5" />
  <text className="fs-text label" x={p(b1 + 3)} y={p(oy - 1)}>B</text>
  {deg > 0 && <><path className="fs-arc" d={`M${p(ox)} ${p(oy + R)}A${R} ${R} 0 0 0 ${p(arcEnd[0])} ${p(arcEnd[1])}`} markerEnd={arrow} /><text className="fs-text accent" x={p(ox - 6)} y={p(oy + R + 3)} textAnchor="end">{fmt(deg)}°</text></>}
  {inset * k > 10 ? <path className="fs-dim" d={`M${p(ox)} ${p(dy)}H${p(bx)}`} markerStart={arrow} markerEnd={arrow} /> : <path className="fs-dim" d={`M${p(ox - 10)} ${p(dy)}H${p(ox)}M${p(Math.max(bx, ox))} ${p(dy)}H${p(Math.max(bx, ox) + 10)}`} />}
  <path className="fs-dim" d={`M${p(ox)} ${p(oy + 4)}V${p(dy + 4)}M${p(bx)} ${p(bottom + 2)}V${p(dy + 4)}`} strokeOpacity=".6" />
  <text className="fs-text accent" x={p(Math.max(bx, ox) + (inset * k > 10 ? 6 : 14))} y={p(dy + 3)}>{deg > 0 ? `${fmt(inset)}` : '0 · vertical'}</text>
  <path className="fs-dim" d={`M${hx} ${p(oy)}V${p(bottom)}`} markerStart={arrow} markerEnd={arrow} />
  <path className="fs-dim" d={`M${p(b1 + 2)} ${p(oy)}H${hx + 4}`} strokeOpacity=".6" />
  <text className="fs-text accent" x={hx + 4} y={p((oy + bottom) / 2 + 3)}>{fmt(height)}</text>
  <text className="fs-text dim" x={p(Math.min(ox, b0) - 8)} y={p(oy + 4)} textAnchor="end">Drawer</text>
  <text className="fs-text dim" x={p(right - 4)} y={p(Y(P.base) - 6)} textAnchor="end">{P.bottomless ? 'Open bottom' : 'Inside'}</text>
 </svg>;
}

/**
 * Detail B: the wall profile enlarged at a standard scale, broken between its top and its foot (the removed run follows
 * the wall's lean), with the top edge break, floor fillet, foot chamfer, wall and base called out.
 */
export function FinishDetail({ settings: s }: { settings: Settings }) {
 const id = useSvgId();
 if (![s.height, s.wall, s.base].every(Number.isFinite) || (!s.bottomless && s.height <= s.base) || s.height <= 0 || s.wall <= 0) return null;
 const P = wallProfile(s), f = resolveFinish(s), { F, T, t, H, base, bottomless, xo, xi } = P, arrow = `url(#${id}-arrow)`;
 const a = Math.max(1.2, s.wall * 0.8), zb = Math.max(base + F.floor, F.foot) + a, zt = H - F.rim - a, broken = zt > zb + 1;
 const zb1 = broken ? zb : H, zt0 = broken ? zt : H, floorEnd = bottomless ? xi(0) + 1.6 : xi(base) + F.floor + Math.max(1.6, F.floor * 0.4), shiftTop = broken ? (zt0 - zb1) * T : 0;
 const cut = (pts: P[], keep: (z: number) => boolean) => pts.filter(q => keep(q[1]));
 const outerB: P[] = broken ? [...cut(P.outer, z => z < zb1), [xo(zb1), zb1]] : P.outer, innerB: P[] = broken ? [[xi(zb1), zb1], ...cut(P.inner, z => z < zb1)] : P.inner;
 const outerT: P[] = broken ? [[xo(zt0), zt0], ...cut(P.outer, z => z > zt0)] : [], innerT: P[] = broken ? [...cut(P.inner, z => z > zt0), [xi(zt0), zt0]] : [];
 // Layout: fit the content box (mm) at the largest standard scale; the break takes a fixed gap.
 const gap = broken ? 16 : 0, mL = 82, mR = 46, top = 30, w = 276, xmin = Math.min(xo(zb1), shiftTop, xo(0)) - 0.4, xmax = floorEnd, hmm = zb1 + (broken ? H - zt0 : 0);
 const S = pick(k => (xmax - xmin) * k <= w - mL - mR && hmm * k + gap <= 150);
 const yB = top + 12 + (broken ? (H - zt0) * S + gap : 0) + zb1 * S, Hs = Math.ceil(yB + 34);
 const B = ([x, z]: readonly number[]): P => [mL + (x - xmin) * S, yB - z * S], Tq = ([x, z]: readonly number[]): P => [mL + (x + shiftTop - xmin) * S, top + 12 + (H - z) * S];
 const hatch = `url(#${id}-hatch)`, bottomFill = (bottomless ? [...outerB, ...innerB] : [...outerB, ...innerB, [floorEnd, base], [floorEnd, 0]]) as P[];
 // Callout anchors.
 const at45 = Math.SQRT1_2, footMid: P = [xo(F.foot / 2) + F.foot / 2 * (1 - T) * 1, F.foot / 2];
 const floorMid: P = [xi(base + F.floor * (1 - at45)) + F.floor * (1 - at45), base + F.floor * (1 - at45)];
 const rimZ = H - F.rim + F.rim * (F.rimKind === 'chamfer' ? 0.5 : at45), rimMid: P = [xo(rimZ) + F.rim * (F.rimKind === 'chamfer' ? 0.5 : 1 - at45), rimZ];
 const place = broken ? Tq : B, rimAt = place(rimMid), floorAt = B(floorMid), footAt = B(footMid);
 // Wall thickness, normal to the (leaning) wall, across the straight run of the top part.
 const zw = broken ? (zt0 + H - F.rim) / 2 : Math.min(H - F.rim, base + F.floor + a) - a / 2, c = Math.cos(P.deg * Math.PI / 180), sn = Math.sin(P.deg * Math.PI / 180);
 const wo = place([xo(zw), zw]), wi = place([xo(zw) + s.wall * c, zw + s.wall * sn]), nx = (wi[0] - wo[0]) / (Math.hypot(wi[0] - wo[0], wi[1] - wo[1]) || 1), ny = (wi[1] - wo[1]) / (Math.hypot(wi[0] - wo[0], wi[1] - wo[1]) || 1);
 const baseX = B([floorEnd, 0])[0] + 14, nozzle = (v: number) => v > 0 && v < FINISH_RESOLUTION;
 return <svg className="flare-sketch finish-sketch" viewBox={`0 0 ${w} ${Hs}`} role="img" aria-label={`Detail B, wall profile at scale ${scaleText(S)}: ${rimText(f, s) || 'sharp top edges'}, floor fillet ${fmt2(F.floor)} mm, foot chamfer ${fmt2(F.foot)} mm at 45 degrees`}>
  <DrawingDefs id={id} />
  <text className="fs-text label" x="10" y="14">Detail B</text>
  <text className="fs-text dim" x={w - 10} y="14" textAnchor="end">Scale {scaleText(S)}</text>
  {/* Bottom part: foot, and base + floor fillet when floored. */}
  <path className="fs-fill" d={`${line(bottomFill.map(B))}Z`} fill={hatch} />
  {bottomless ? <>
   <path className="fs-solid" fill="none" d={broken ? line([...innerB, ...outerB].map(B)) : `${line([...outerB, ...innerB].map(B))}Z`} />
   <path className="fs-ref" d={`M${p(B([xo(0) - 0.6, 0])[0])} ${p(B([0, 0])[1])}H${p(B([floorEnd + 0.6, 0])[0])}`} />
   {broken && <path className="fs-thin" d={breakPath(B(outerB[outerB.length - 1]), B(innerB[0]))} />}
  </> : <>
   <path className="fs-solid" fill="none" d={`${line([[floorEnd, 0], ...outerB].map(B))}${line([...innerB, [floorEnd, base]].map(B))}`} />
   <path className="fs-thin" d={breakPath(B([floorEnd, base]), B([floorEnd, 0]), 3) + (broken ? breakPath(B(outerB[outerB.length - 1]), B(innerB[0])) : '')} />
  </>}
  {/* Top part: both top edge breaks. */}
  {broken && <><path className="fs-fill" d={`${line([...outerT, ...innerT].map(Tq))}Z`} fill={hatch} /><path className="fs-solid" fill="none" d={line([...outerT, ...innerT].map(Tq))} /><path className="fs-thin" d={breakPath(Tq(innerT[innerT.length - 1]), Tq(outerT[0]))} /></>}
  {/* Virtual sharps: the faces extended to where the unbroken edges would meet. */}
  {F.foot > 0 && <path className="fs-phantom" d={vsharp(B([xo(0), 0]), B(P.outer[1]), B(P.outer[0]))} />}
  {F.rim > 0 && <path className="fs-phantom" d={vsharp(place([xo(H), H]), place([xo(H - F.rim), H - F.rim]), place([xo(H) + F.rim, H])) + vsharp(place([xi(H), H]), place([xi(H - F.rim), H - F.rim]), place([xi(H) - F.rim, H]))} />}
  {/* Wall thickness (true, normal to the wall) and base. */}
  <path className="fs-dim" d={`M${p(wo[0] - nx * 16)} ${p(wo[1] - ny * 16)}L${p(wo[0])} ${p(wo[1])}`} markerEnd={arrow} />
  <path className="fs-dim" d={`M${p(wi[0] + nx * 16)} ${p(wi[1] + ny * 16)}L${p(wi[0])} ${p(wi[1])}`} markerEnd={arrow} />
  <text className="fs-text accent" x={p(wi[0] + nx * 19)} y={p(wi[1] + ny * 19 + 3.5)}>{fmt2(s.wall)}</text>
  {bottomless ? (
   <text className="fs-text dim" x={p(B([xi(0), 0])[0] + 8)} y={p(B([0, 0])[1] - 4)}>No floor</text>
  ) : <>
   <path className="fs-dim" d={`M${p(baseX - 12)} ${p(B([0, 0])[1])}H${p(baseX + 4)}M${p(baseX - 12)} ${p(B([0, base])[1])}H${p(baseX + 4)}`} strokeOpacity=".6" />
   <path className="fs-dim" d={`M${p(baseX)} ${p(B([0, base])[1] - 14)}V${p(B([0, base])[1])}M${p(baseX)} ${p(B([0, 0])[1] + 14)}V${p(B([0, 0])[1])}`} markerEnd={arrow} />
   <text className="fs-text accent" x={p(baseX + 5)} y={p((B([0, 0])[1] + B([0, base])[1]) / 2 + 3.5)}>{fmt2(base)}</text>
  </>}
  {/* Callouts. */}
  {/* Rim callout: up and to the left of the part; when its label needs the room on the right, higher, in the band above
      the part, clear of the wall-thickness dimension on the top piece. */}
  {F.rim > 0 && <Leader at={rimAt} to={[rimAt[0] - 12, 6 + rimText(f, s).length * 6.8 + 13 <= rimAt[0] - 2 ? Math.min(top + 2, rimAt[1] - 14) : top - 8]} text={rimText(f, s)} arrow={arrow} />}
  {F.floor > 0 && <Leader at={floorAt} to={[Math.max(floorAt[0] + 20, B([xi(base) + F.floor, 0])[0] + 8), floorAt[1] - Math.max(18, F.floor * S * 0.5)]} text={`R${fmt2(f.floor)}`} arrow={arrow} side="start" />}
  {F.foot > 0 && <Leader at={footAt} to={[Math.min(footAt[0] - 16, mL - 4), footAt[1] + 16]} text={`${fmt2(f.foot)} × 45°`} arrow={arrow} />}
  {!F.rim && !F.floor && !F.foot && <text className="fs-text dim" x={w - 10} y={Hs - 8} textAnchor="end">Sharp edges</text>}
  {(nozzle(f.foot) || nozzle(f.floor) || f.rim !== 'none' && nozzle(f.rimSize)) && <text className="fs-text dim" x="10" y={Hs - 8}>&lt; {FINISH_RESOLUTION} prints sharp</text>}
 </svg>;
}

/**
 * View C: a module corner in plan (top, at the rim). The pocket corner is concentric with the outer corner when the
 * wall allows (constant wall around the corner); thin lines are the tangent edges of the top breaks and floor fillet.
 */
export function CornerView({ settings: s }: { settings: Settings }) {
 const id = useSvgId();
 if (![s.wall, s.height].every(Number.isFinite) || s.wall <= 0) return null;
 const f = resolveFinish(s), F = finishParams(s), deg = clamp(Number.isFinite(s.flare) ? s.flare! : 0, 0, MAX_FLARE), t = s.wall / Math.cos(deg * Math.PI / 180), arrow = `url(#${id}-arrow)`;
 const Ro = F.corner, concentric = Ro - t >= F.pocket - 1e-9 && Ro > 0, Rp = concentric ? Ro - t : F.pocket;
 // Centers closer than 0.2 mm read as one (one center mark): the wall at the corner is then within 0.1 mm of the wall.
 const co: P = [Ro, Ro], cp: P = concentric ? co : [t + Rp, t + Rp], oneCenter = Math.SQRT2 * Math.abs(t + Rp - Ro) < 0.2, E = Math.max(Ro + t + 4, 2.4 * Ro, t + Rp * 2.2 + 3, 8);
 // The largest standard scale that fits; small radii get the enlargement they need to be read.
 const w = 276, mL = 76, mB = 34, top = 36, S = pick(k => E * k <= 190), Hs = Math.ceil(top + E * S + mB);
 const V = ([u, v]: readonly number[]): P => [mL + u * S, top + (E - v) * S];
 const arcTo = (q: P, r: number, sweep: 0 | 1) => { const v = V(q); return `A${p(r * S)} ${p(r * S)} 0 0 ${sweep} ${p(v[0])} ${p(v[1])}`; };
 /** A contour in plan from (E, y0) round the corner to (x0, E), radius r about c (sharp when r ≤ 0); back: the reverse, continuing a path. */
 const corner = (x0: number, y0: number, r: number, c: P) => r <= 1e-6 ? line([[E, y0], [x0, y0], [x0, E]].map(V)) : `${line([[E, y0], [c[0], y0]].map(V))}${arcTo([x0, c[1]], r, 1)}${line([[x0, E]].map(V)).replace('M', 'L')}`;
 const back = (x0: number, y0: number, r: number, c: P) => r <= 1e-6 ? line([[x0, E], [x0, y0], [E, y0]].map(V)).replace('M', 'L') : `${line([[x0, E], [x0, c[1]]].map(V)).replace('M', 'L')}${arcTo([c[0], y0], r, 0)}${line([[E, y0]].map(V)).replace('M', 'L')}`;
 const outer = corner(0, 0, Ro, co), pocket = corner(t, t, Rp, cp), fill = `${outer}${back(t, t, Rp, cp)}Z`;
 // Tangent lines: top breaks (outer inward, pocket outward) and the floor fillet's edge on the floor.
 const thin = [F.rim > 0 ? corner(F.rim, F.rim, Math.max(0, Ro - F.rim), co) : '', F.rim > 0 ? corner(t - F.rim, t - F.rim, Rp + F.rim, cp) : '', F.floor > 0 ? corner(t + F.floor, t + F.floor, Math.max(0, Rp - F.floor), cp) : ''].join('');
 // Dimensions: R outer (leader from outside), R pocket (from its center), wall across the corner on the diagonal.
 const dir = (phi: number): P => [-Math.cos(phi), -Math.sin(phi)], on = (c: P, r: number, phi: number): P => { const d = dir(phi); return [c[0] + d[0] * r, c[1] + d[1] * r]; };
 const ro = V(on(co, Ro, 0.36)), roOut = V(on(co, Ro + 18 / S, 0.36)), rp = V(on(cp, Rp, 1.2)), rpIn = V(on(cp, -Math.max(16, Rp * S * 0.7) / S, 1.2));
 const d0 = V(on(co, Ro, Math.PI / 4)), d1 = V(on(cp, Rp, Math.PI / 4)), dn = [(d0[0] - d1[0]) / (Math.hypot(d0[0] - d1[0], d0[1] - d1[1]) || 1), (d0[1] - d1[1]) / (Math.hypot(d0[0] - d1[0], d0[1] - d1[1]) || 1)];
 const diag = Math.hypot(d0[0] - d1[0], d0[1] - d1[1]) / S, mark = (c: P) => { const q = V(c), r = Math.max(6, Rp * S + 5); return `M${p(q[0] - r)} ${p(q[1])}H${p(q[0] + r)}M${p(q[0])} ${p(q[1] - r)}V${p(q[1] + r)}`; };
 const sharp = Ro <= 0;
 return <svg className="flare-sketch finish-sketch" viewBox={`0 0 ${w} ${Hs}`} role="img" aria-label={`View C, module corner in plan at scale ${scaleText(S)}: outer radius ${fmt2(Ro)} mm, pocket radius ${fmt2(Rp)} mm${concentric ? ', concentric' : ''}, wall ${fmt2(t)} mm`}>
  <DrawingDefs id={id} />
  <text className="fs-text label" x="10" y="14">View C · Corner</text>
  <text className="fs-text dim" x={w - 10} y="14" textAnchor="end">Plan · Scale {scaleText(S)}</text>
  <path className="fs-land" d={fill} />
  <path className="fs-solid" fill="none" d={outer + pocket} />
  {thin && <path className="fs-thin" d={thin} />}
  <path className="fs-thin" d={breakPath(V([E, 0]), V([E, t]), 3) + breakPath(V([0, E]), V([t, E]), 3)} />
  {!sharp && <path className="fs-ref" d={mark(co) + (concentric || oneCenter ? '' : mark(cp))} />}
  {!sharp && <Leader at={ro} to={[Math.min(roOut[0], mL - 6), roOut[1]]} text={`R${fmt2(f.corner)}`} arrow={arrow} />}
  {Rp > 0 && <><path className="fs-dim" d={`M${p(rpIn[0])} ${p(rpIn[1])}L${p(rp[0])} ${p(rp[1])}`} markerEnd={arrow} /><text className="fs-text accent" x={p(rpIn[0] + 3)} y={p(rpIn[1] - 3)}>R{fmt2(Rp)}</text></>}
  {sharp ? <text className="fs-text accent" x={p(V([0, 0])[0] - 8)} y={p(V([0, 0])[1] + 14)} textAnchor="end">Sharp</text> : <>
   <path className="fs-dim" d={`M${p(d0[0] + dn[0] * 14)} ${p(d0[1] + dn[1] * 14)}L${p(d0[0])} ${p(d0[1])}M${p(d1[0] - dn[0] * 12)} ${p(d1[1] - dn[1] * 12)}L${p(d1[0])} ${p(d1[1])}`} markerEnd={arrow} />
   <text className="fs-text accent" x={p(d0[0] + dn[0] * 16 - 2)} y={p(d0[1] + dn[1] * 16 + 9)} textAnchor="end">{fmt2(diag)}{concentric ? ' TYP.' : ''}</text>
  </>}
  {concentric && <text className="fs-text dim" x={w - 10} y={Hs - 8} textAnchor="end">Concentric · constant wall</text>}
  {!concentric && !sharp && Rp > 0 && <text className="fs-text dim" x={w - 10} y={Hs - 8} textAnchor="end">Non-concentric · {fmt2(diag)} at corner</text>}
 </svg>;
}
