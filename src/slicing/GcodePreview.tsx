/**
 * G-code toolpath preview (three.js). One LineSegments per feature type over a shared position buffer, so a
 * layer range is just a drawRange per feature: no re-upload while scrubbing. Only the current (top visible) layer is
 * drawn in its feature color; the layers below are shaded, low-saturation surfaces (fainter still while you scrub
 * down), so signal orange marks the cut and not the whole part. Bed outline and grid come from the profile bed.
 * Colors come from the theme's CSS tokens (feature palette in slicing.css), so it reads as part of the drawing.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { useViewActive } from '../shell';
import type { Theme } from '../Viewport';
import { FEATURES, layerRange, type FeatureId, type GcodeModel } from './gcode';
import { formatMm } from './settings';

export type Bed = { x0: number; y0: number; x1: number; y1: number };
export type Ghost = { x: number; y: number; width: number; length: number; label: string };
type Props = { model: GcodeModel | null; bed?: Bed; ghosts?: Ghost[]; theme: Theme;
 compact?: boolean;
 /** Figure caption after "FIG. 02 —" (the plate); the visible layer and Z are appended. */ caption?: React.ReactNode;
 /** The sheet's title block; the figure caption is handed to it so it sits on its own line right above the block. */ titleBlock?: (caption: React.ReactNode) => React.ReactNode;
 /** Rendered over the canvas (stage cards, the title block). */ children?: React.ReactNode };

/** Scene colors per theme (fallbacks for the CSS tokens read by `palette`). */
const SCENE = {
 graphite: { bg: 0x171715, major: 0x3a3935, minor: 0x2b2a27, bed: 0x4a7fb5, ink: 0xefede8, inkSoft: 0xb8b5ae, bedFill: 0.06, dim: 0.66 },
 paper: { bg: 0xfbfaf7, major: 0xdcdad4, minor: 0xebe9e4, bed: 0x2f5d8a, ink: 0x121212, inkSoft: 0x4a4a47, bedFill: 0.05, dim: 0.72 },
};
const hex = (css: CSSStyleDeclaration | null, name: string, fallback: number) => { const v = css?.getPropertyValue(name).trim() ?? ''; return /^#[0-9a-f]{6}$/i.test(v) ? parseInt(v.slice(1), 16) : fallback; };
function palette(theme: Theme) {
 const css = typeof getComputedStyle === 'undefined' ? null : getComputedStyle(document.documentElement), C = SCENE[theme];
 return { ...C, bg: hex(css, '--paper', C.bg), major: hex(css, '--rule', C.major), minor: hex(css, '--rule-soft', C.minor), bed: hex(css, '--blueprint', C.bed), ink: hex(css, '--ink', C.ink), inkSoft: hex(css, '--ink-soft', C.inkSoft), feature: (i: number) => hex(css, FEATURES[i].token, parseInt(FEATURES[i].color.slice(1), 16)) };
}
const DEFAULT_HIDDEN: FeatureId[] = ['travel'];
/** Drawing-note names for the legend (the full name is the row's tooltip). */
const SHORT: Partial<Record<FeatureId, string>> = { outer: 'Ext. perim.', overhang: 'Overhang', top: 'Top solid', interface: 'Sup. interface', bridge: 'Bridge' };

type Feature = { base: THREE.LineSegments; top: THREE.LineSegments; rest: THREE.Color; dimmed: THREE.Color };
type Api = { reset: () => void; top: () => void; zoom: (f: number) => void; apply: () => void };

/** While its workspace is hidden the preview keeps what it last showed: a drag in Design changes the plates at every step. */
export default function GcodePreview(props: Props) {
 const shown = useRef(props); if (useViewActive()) shown.current = props;
 return <Preview {...shown.current} />;
}

function Preview({ model, bed, ghosts, theme, caption, titleBlock, children, compact }: Props) {
 const mount = useRef<HTMLDivElement>(null), axes = useRef<SVGSVGElement>(null), api = useRef<Api | null>(null), gl = useRef<THREE.WebGLRenderer | null>(null);
 const layers = model?.layerZ.length ?? 0;
 const [range, setRange] = useState<[number, number]>([0, Math.max(0, layers - 1)]);
 const [hidden, setHidden] = useState<Set<FeatureId>>(() => new Set(DEFAULT_HIDDEN));
 const [view, setView] = useState<'3d' | 'top'>('3d'), [legendOpen, setLegendOpen] = useState(() => !compact && (typeof matchMedia === 'undefined' || matchMedia('(min-width: 1024px)').matches)), [failed, setFailed] = useState(false);
 const state = useRef({ range, hidden, layers }); state.current = { range, hidden, layers };
 // A new model shows every layer.
 useEffect(() => { setRange([0, Math.max(0, layers - 1)]); }, [model, layers]);
 const bedKey = bed ? `${bed.x0},${bed.y0},${bed.x1},${bed.y1}` : 'none', ghostKey = JSON.stringify(ghosts ?? []);

 useEffect(() => {
  const host = mount.current; if (!host) return;
  // One renderer for as long as the preview is open. A page may hold about 16 WebGL contexts, and past that the browser
  // drops the oldest one, which is the Design view: never make one per scene.
  if (!gl.current) {
   try { gl.current = new THREE.WebGLRenderer({ antialias: true, alpha: true }); } catch { setFailed(true); return; }
   gl.current.setPixelRatio(Math.min(devicePixelRatio, 2)); gl.current.setClearColor(0x000000, 0); host.appendChild(gl.current.domElement);
  }
  const renderer = gl.current, C = palette(theme);
  const scene = new THREE.Scene(); scene.up.set(0, 0, 1);
  const b = model?.bounds, bx0 = bed?.x0 ?? b?.minX ?? 0, by0 = bed?.y0 ?? b?.minY ?? 0, bx1 = bed?.x1 ?? b?.maxX ?? 220, by1 = bed?.y1 ?? b?.maxY ?? 220;
  const top = Math.max(b?.maxZ ?? 0, 10), span = Math.max(bx1 - bx0, by1 - by0);
  const target = new THREE.Vector3((bx0 + bx1) / 2, (by0 + by1) / 2, top * 0.3);
  // A hidden workspace has a 0 × 0 host: fall back to a sane aspect (the resize observer fixes it once shown).
  const camera = new THREE.PerspectiveCamera(32, host.clientWidth && host.clientHeight ? host.clientWidth / host.clientHeight : 1.5, 0.5, span * 40); camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true; controls.maxPolarAngle = Math.PI / 2 - 0.02; controls.minDistance = 8; controls.maxDistance = span * 8; controls.screenSpacePanning = true;
  const corners = [bx0, bx1].flatMap(x => [by0, by1].flatMap(y => [0, top].map(z => new THREE.Vector3(x, y, z))));
  const frameTo = (dir: THREE.Vector3, center: THREE.Vector3, margin = 0.86) => {
   const f = dir.clone().normalize(), back = f.clone().negate(), right = new THREE.Vector3().crossVectors(back, camera.up).normalize(), up = new THREE.Vector3().crossVectors(right, back);
   const tv = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * margin, th = tv * (camera.aspect > 0 && Number.isFinite(camera.aspect) ? camera.aspect : 1.5), r = new THREE.Vector3();
   const d = Math.max(...corners.map(c => { r.copy(c).sub(center); return r.dot(f) + Math.max(Math.abs(r.dot(right)) / th, Math.abs(r.dot(up)) / tv); }));
   camera.position.copy(f.multiplyScalar(d).add(center)); controls.target.copy(center); controls.update();
  };
  let auto = true; controls.addEventListener('start', () => { auto = false; });
  const reset = () => frameTo(new THREE.Vector3(0.62, -1.15, 0.95), target);
  const topView = () => frameTo(new THREE.Vector3(0, -0.0001, 1), new THREE.Vector3(target.x, target.y, 0), 0.9);
  (view === 'top' ? topView : reset)();

  // Bed: faint blueprint fill, 10 mm hairline grid with 50 mm majors, ink outline.
  const lift = 0.02;
  const fill = new THREE.Mesh(new THREE.PlaneGeometry(bx1 - bx0, by1 - by0), new THREE.MeshBasicMaterial({ color: C.bed, transparent: true, opacity: C.bedFill, depthWrite: false }));
  fill.position.set((bx0 + bx1) / 2, (by0 + by1) / 2, -lift * 2); scene.add(fill);
  const grid = (step: number, color: number, opacity: number) => {
   const pts: number[] = [];
   for (let x = Math.ceil(bx0 / step) * step; x <= bx1 + 1e-6; x += step) pts.push(x, by0, -lift, x, by1, -lift);
   for (let y = Math.ceil(by0 / step) * step; y <= by1 + 1e-6; y += step) pts.push(bx0, y, -lift, bx1, y, -lift);
   const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
   scene.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false })));
  };
  grid(10, C.minor, 1); grid(50, C.major, 1);
  const outline = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(bx0, by0, 0), new THREE.Vector3(bx1, by0, 0), new THREE.Vector3(bx1, by1, 0), new THREE.Vector3(bx0, by1, 0), new THREE.Vector3(bx0, by0, 0)]);
  scene.add(new THREE.Line(outline, new THREE.LineBasicMaterial({ color: C.ink, transparent: true, opacity: 0.85 })));

  // Unsliced plate: dashed part footprints where Slotly will place them.
  for (const g of model ? [] : ghosts ?? []) {
   const pts = [[g.x, g.y], [g.x + g.width, g.y], [g.x + g.width, g.y + g.length], [g.x, g.y + g.length], [g.x, g.y]].map(([x, y]) => new THREE.Vector3(x, y, 0.05));
   const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: C.bed, dashSize: 3, gapSize: 2, transparent: true, opacity: 0.9 }));
   line.computeLineDistances(); scene.add(line);
   const plate = new THREE.Mesh(new THREE.PlaneGeometry(g.width, g.length), new THREE.MeshBasicMaterial({ color: C.bed, transparent: true, opacity: 0.07, depthWrite: false }));
   plate.position.set(g.x + g.width / 2, g.y + g.length / 2, 0.03); scene.add(plate);
  }

  // Toolpaths.
  // Below the current layer a feature keeps only a trace of its hue: mixed into a neutral between ink-soft and paper.
  const bgColor = new THREE.Color(C.bg), neutral = new THREE.Color(C.inkSoft).lerp(bgColor, 0.35), features: (Feature | null)[] = (model?.features ?? []).map((f, i) => {
   if (!f.segments) return null;
   const attr = new THREE.BufferAttribute(f.positions, 3), base = new THREE.BufferGeometry(), topGeo = new THREE.BufferGeometry();
   base.setAttribute('position', attr); topGeo.setAttribute('position', attr);
   const shade = new THREE.BufferAttribute(shading(f.positions, f.layerStart), 3, true);
   base.setAttribute('color', shade); topGeo.setAttribute('color', shade);
   base.boundingSphere = topGeo.boundingSphere = new THREE.Sphere(target.clone(), span); // skip per-frame bounds work
   const isTravel = FEATURES[i].id === 'travel', color = new THREE.Color(C.feature(i));
   const mat = (c: THREE.Color) => new THREE.LineBasicMaterial({ color: c.clone(), vertexColors: true, transparent: isTravel, opacity: isTravel ? 0.7 : 1 });
   const baseLine = new THREE.LineSegments(base, mat(color)), topLine = new THREE.LineSegments(topGeo, mat(color));
   baseLine.frustumCulled = topLine.frustumCulled = false; topLine.renderOrder = 1;
   scene.add(baseLine, topLine);
   const rest = isTravel ? color.clone() : color.clone().lerp(neutral, FEATURES[i].id === 'outer' || FEATURES[i].id === 'overhang' ? 0.94 : 0.65);
   (baseLine.material as THREE.LineBasicMaterial).color.copy(rest);
   return { base: baseLine, top: topLine, rest, dimmed: rest.clone().lerp(bgColor, C.dim) };
  });
  const apply = () => {
   const { range: [lo, hi], hidden: off, layers: n } = state.current, focused = hi < n - 1;
   model?.features.forEach((f, i) => {
    const o = features[i]; if (!o) return;
    const visible = !off.has(FEATURES[i].id);
    const [a, b2] = layerRange(f, lo, hi - 1), [c, d] = layerRange(f, hi, hi);
    o.base.geometry.setDrawRange(a * 2, (b2 - a) * 2); o.top.geometry.setDrawRange(c * 2, (d - c) * 2);
    o.base.visible = visible && b2 > a; o.top.visible = visible && d > c;
    (o.base.material as THREE.LineBasicMaterial).color.copy(focused ? o.dimmed : o.rest);
   });
  };
  apply();

  api.current = { reset: () => { auto = false; reset(); }, top: () => { auto = false; topView(); }, zoom: f => { auto = false; camera.position.sub(controls.target).multiplyScalar(f).add(controls.target); controls.update(); }, apply };
  const resize = new ResizeObserver(() => { const w = host.clientWidth, h = host.clientHeight; if (!w || !h) return; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); if (auto) (view === 'top' ? topView : reset)(); });
  resize.observe(host);
  const v = new THREE.Vector3(), q = new THREE.Quaternion();
  const gizmo = () => {
   const svg = axes.current; if (!svg) return; q.copy(camera.quaternion).invert();
   if (![q.x, q.y, q.z, q.w].every(Number.isFinite)) return; // degenerate camera (never write NaN attributes)
   (['x', 'y', 'z'] as const).forEach((a, i) => { v.set(+(i === 0), +(i === 1), +(i === 2)).applyQuaternion(q); if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) return; const line = svg.querySelector<SVGLineElement>(`.ax-${a}`), text = svg.querySelector<SVGTextElement>(`.at-${a}`); line?.setAttribute('x2', String(28 + v.x * 18)); line?.setAttribute('y2', String(28 - v.y * 18)); text?.setAttribute('x', String(28 + v.x * 24)); text?.setAttribute('y', String(31 - v.y * 24)); });
  };
  // Hidden workspace (other tab active): the host has no size, so skip rendering.
  let frame = 0; const draw = () => { frame = requestAnimationFrame(draw); if (!host.clientWidth || !host.clientHeight) return; controls.update(); renderer.render(scene, camera); gizmo(); }; draw();
  return () => { api.current = null; cancelAnimationFrame(frame); resize.disconnect(); controls.dispose(); scene.traverse(o => { const m = o as THREE.Mesh; m.geometry?.dispose(); if (m.material) (Array.isArray(m.material) ? m.material : [m.material]).forEach(x => x.dispose()); }); };
 }, [model, theme, bedKey, ghostKey]);
 // After the scene's own cleanup (effects clean up in order), so the controls still find their canvas in the page.
 useEffect(() => () => { const r = gl.current; gl.current = null; r?.dispose(); r?.forceContextLoss(); r?.domElement.remove(); }, []);
 useEffect(() => { api.current?.apply(); }, [range, hidden, model]);

 const shares = useMemo(() => {
  if (!model) return [];
  const total = model.features.reduce((n, f, i) => n + (FEATURES[i].id === 'travel' ? 0 : f.filament), 0) || 1;
  return FEATURES.map((def, i) => ({ def, segments: model.features[i].segments, share: def.id === 'travel' ? null : model.features[i].filament / total, length: model.features[i].length })).filter(f => f.segments > 0);
 }, [model]);
 const toggle = (id: FeatureId) => setHidden(h => { const n = new Set(h); n.has(id) ? n.delete(id) : n.add(id); return n; });
 const [lo, hi] = range, z = model?.layerZ[hi], height = model?.layerHeight[hi];
 const single = layers > 1 && lo === hi;

 const pct = (share: number | null) => share === null ? '' : share < 0.001 ? '<0.1%' : `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;
 return <div className="viewport gcode-viewport">
  <div ref={mount} className="three-mount" aria-label={model ? `G-code preview, layers ${lo + 1} to ${hi + 1} of ${layers}` : 'Print bed preview'} />
  {failed && <div className="webgl-error"><strong>3D preview unavailable</strong><span>This browser has no WebGL. Slicing and downloads still work.</span></div>}
  <div className="vp-toolbar">
   <div className="vp-group" role="group" aria-label="Camera view"><button aria-label="3D view" aria-pressed={view === '3d'} onClick={() => { setView('3d'); api.current?.reset(); }}>3D</button><button aria-label="Top view" aria-pressed={view === 'top'} onClick={() => { setView('top'); api.current?.top(); }}>Top</button></div>
   {model && layers > 1 && <div className="vp-group"><button aria-pressed={single} onClick={() => setRange(single ? [0, hi] : [hi, hi])} title="Show only the selected layer">Single layer</button></div>}
  </div>
  {model && shares.length > 0 && <div className={`gc-legend${legendOpen ? '' : ' collapsed'}`}>
   <button className="gc-legend-head" aria-expanded={legendOpen} onClick={() => setLegendOpen(o => !o)}><span>Toolpath features</span><span className="dim">{legendOpen ? 'Hide' : 'Show'}</span></button>
   {legendOpen && <div className="gc-table">
    <div className="gc-row gc-th" aria-hidden="true"><span /><span>Feature</span><span>Share</span><span>Vis.</span></div>
    <ul aria-label="Toolpath features">{shares.map(({ def, share }) => { const on = !hidden.has(def.id); return <li key={def.id}><button className="gc-row" aria-pressed={on} onClick={() => toggle(def.id)} title={`${on ? 'Hide' : 'Show'} ${def.label.toLowerCase()}`}>
     <i className="gc-swatch" style={{ '--sw': `var(${def.token})` } as React.CSSProperties} data-travel={def.id === 'travel' || undefined} />
     <span className="gc-name" title={def.label}>{SHORT[def.id] ?? def.label}</span>
     <span className="gc-share">{pct(share)}</span>
     <span className="gc-on">{on ? 'On' : 'Off'}</span>
    </button></li>; })}</ul>
   </div>}
  </div>}
  {model && layers > 1 && <LayerSlider layers={layers} value={range} z={model.layerZ} onChange={setRange} />}
  <div className="vp-zoom"><button title="Zoom in" aria-label="Zoom in" onClick={() => api.current?.zoom(0.85)}>+</button><button title="Zoom out" aria-label="Zoom out" onClick={() => api.current?.zoom(1.15)}>−</button><button className="fit" title="Reset camera" aria-label="Reset camera" onClick={() => { setView('3d'); api.current?.reset(); }}>Fit</button></div>
  <div className="vp-foot">
   <svg ref={axes} className="vp-axes" width="56" height="56" aria-hidden="true">{(['x', 'y', 'z'] as const).map(a => <g key={a} className={`axis-${a}`}><line className={`ax-${a}`} x1="28" y1="28" x2="28" y2="28" /><text className={`at-${a}`} textAnchor="middle">{a.toUpperCase()}</text></g>)}<circle cx="28" cy="28" r="1.5" /></svg>
  </div>
  {children}
  {titleBlock?.(caption ? <><b>Fig. 02</b> — <span>{caption}</span>{model && layers > 0 ? <><span>Layer {hi + 1}/{layers}</span><span>Z {formatMm(z)}</span>{height ? <span className="dim hide-sm">Δ {formatMm(height)}</span> : null}</> : null}</> : null)}
 </div>;
}

/**
 * Per-vertex brightness so line previews read as solid objects: walls facing the light are brighter than walls
 * facing away (from each segment's direction), and alternate layers differ slightly to show layer lines.
 */
const LIGHT = { x: 0.55, y: -0.835 };
function shading(pos: Float32Array, layerStart: Uint32Array): Uint8Array {
 const n = pos.length / 6, out = new Uint8Array(n * 6);
 for (let L = 0; L < layerStart.length - 1; L++) {
  const band = L % 2 ? 1 : 0.92;
  for (let s = layerStart[L]; s < layerStart[L + 1]; s++) {
   const i = s * 6, dx = pos[i + 3] - pos[i], dy = pos[i + 4] - pos[i + 1], len = Math.hypot(dx, dy);
   const facing = len > 1e-6 ? Math.abs((-dy * LIGHT.x + dx * LIGHT.y) / len) : 1;
   const v = Math.round(255 * band * (0.46 + 0.54 * facing));
   out[i] = out[i + 1] = out[i + 2] = out[i + 3] = out[i + 4] = out[i + 5] = v;
  }
 }
 return out;
}

/** Vertical two-handle layer range: top handle = highest visible layer, bottom handle = lowest. Arrow keys ±1, Page ±10. */
function LayerSlider({ layers, value: [lo, hi], z, onChange }: { layers: number; value: [number, number]; z: Float32Array; onChange: (r: [number, number]) => void }) {
 const track = useRef<HTMLDivElement>(null), drag = useRef<'lo' | 'hi' | null>(null);
 const max = layers - 1, pct = (i: number) => max ? i / max * 100 : 0;
 const at = (clientY: number) => { const r = track.current!.getBoundingClientRect(); return Math.round(Math.min(1, Math.max(0, (r.bottom - clientY) / r.height)) * max); };
 const set = (which: 'lo' | 'hi', i: number) => { i = Math.min(max, Math.max(0, i)); onChange(which === 'hi' ? [Math.min(lo, i), i] : [i, Math.max(hi, i)]); };
 const key = (which: 'lo' | 'hi') => (e: React.KeyboardEvent) => {
  const cur = which === 'hi' ? hi : lo;
  const next = { ArrowUp: cur + 1, ArrowRight: cur + 1, ArrowDown: cur - 1, ArrowLeft: cur - 1, PageUp: cur + 10, PageDown: cur - 10, Home: 0, End: max }[e.key];
  if (next === undefined) return;
  e.preventDefault(); set(which, next);
 };
 const thumb = (which: 'lo' | 'hi') => { const i = which === 'hi' ? hi : lo; return <button type="button" className={`ls-thumb ${which}`} role="slider" aria-orientation="vertical" aria-label={which === 'hi' ? 'Top visible layer' : 'Bottom visible layer'} aria-valuemin={1} aria-valuemax={layers} aria-valuenow={i + 1} aria-valuetext={`Layer ${i + 1} of ${layers}, Z ${formatMm(z[i])} millimeters`} style={{ bottom: `${pct(i)}%` }} onKeyDown={key(which)} onPointerDown={e => { e.stopPropagation(); drag.current = which; track.current?.setPointerCapture(e.pointerId); }} />; };
 return <div className="layer-slider">
  <span className="ls-label" title="Top visible layer">{hi + 1}</span>
  <div ref={track} className="ls-track"
   onPointerDown={e => { if (e.button !== 0) return; const i = at(e.clientY), which = Math.abs(i - hi) <= Math.abs(i - lo) ? 'hi' : 'lo'; drag.current = which; e.currentTarget.setPointerCapture(e.pointerId); set(which, i); }}
   onPointerMove={e => { if (drag.current) set(drag.current, at(e.clientY)); }}
   onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
   <i className="ls-rail" />
   <i className="ls-fill" style={{ bottom: `${pct(lo)}%`, top: `${100 - pct(hi)}%` }} />
   {thumb('lo')}{thumb('hi')}
  </div>
  <span className="ls-label dim" title="Bottom visible layer">{lo + 1}</span>
 </div>;
}
