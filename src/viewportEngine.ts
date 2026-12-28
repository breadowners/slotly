/**
 * The Design 3D view. Renderer, scene, camera, controls and lights are created once; update() rebuilds only
 * the trays (geometry cached per module shape), the stage when the scene bounds change, the drag handles and
 * the overlays. Direct manipulation: drag the seam between module columns/rows or a compartment divider
 * (see drag.ts for the limits), or a side of the drawer to resize it. Over-limit requests render as a red ghost and are
 * never committed.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { dividerFractions, dividerPositions, flareOf, levelFrame, resolveZones, tileGeometry, tileSettings, type Axis, type Layout, type Settings, type Side, type Tile } from './geometry';
import { creasedGeometry, finishParams, outlineGeometry, resolveFinish } from './finish';
import { type Connection } from './connections';
import { type Printer } from './printers';
import { connectedSpaces, defaultOpenJoint, rodGeometry, seamKey, spaceDividerCoords, totalStackHeight, type LevelData, type LevelGrid, type MergedSpace, type OpenSeamJoint, type RodPart } from './levels';
import { clickSelection, groupIds, type Click, type SizeOf } from './stack';
import { drawRulers } from './rulers';
import { moduleStart, openings, planDivider, planJointSeam, planLayerEdge, planSize, planSpaceDivider, planZoneSeam, seamAt, sizeStep, snapStep, snapTo, startSize, type DividerPlan, type EdgePlan, type EditContext, type JointSeamPlan, type SeamPlan, type SizePlan, type SpaceDividerPlan } from './drag';

export type Theme = 'paper' | 'graphite';
export type View = '3d' | 'top';
/**
 * Scene colors per theme. The live values come from the CSS tokens (readTokens), so the drawing follows
 * styles.css; this table is the fallback and holds the lighting, which has no token. Lighting is set so an upward
 * face renders at about the swatch color ((ambient + key·cos + fill·cos) / π ≈ 1): matte, never clipped to white.
 */
const SCENE = {
 paper: { ink: 0x0a0a0a, inkSoft: 0x4a4a49, inkFaint: 0x6e6e6c, rule: 0xd6d6d3, ruleSoft: 0xe9e9e7, paper: 0xffffff, blueprint: 0x00a3b7, signal: 0x00a3b7, danger: 0xd0103a, edgeOpacity: 0.9, shadow: 0.06, ambient: 2.1, key: 0.9, fill: 0.4 },
 graphite: { ink: 0xf6f6f3, inkSoft: 0xb9b9b6, inkFaint: 0x8d8d8a, rule: 0x333332, ruleSoft: 0x222221, paper: 0x0a0a0a, blueprint: 0x2ccfe0, signal: 0x2ccfe0, danger: 0xff4a6b, edgeOpacity: 0.85, shadow: 0.3, ambient: 1.72, key: 1.05, fill: 0.48 },
};
type Palette = typeof SCENE.paper;
const TOKENS: [keyof Palette, string][] = [['ink', '--ink'], ['inkSoft', '--ink-soft'], ['inkFaint', '--ink-faint'], ['rule', '--rule'], ['ruleSoft', '--rule-soft'], ['paper', '--paper'], ['blueprint', '--blueprint'], ['signal', '--signal'], ['danger', '--danger']];
/** The theme's colors from the CSS custom properties on :root (falls back to SCENE). */
function readTokens(theme: Theme): Palette {
 const C = { ...SCENE[theme] };
 if (typeof getComputedStyle === 'undefined') return C;
 const css = getComputedStyle(document.documentElement);
 for (const [key, name] of TOKENS) { const v = css.getPropertyValue(name).trim(); if (/^#[0-9a-f]{6}$/i.test(v)) C[key] = parseInt(v.slice(1), 16); }
 return C;
}
type Pointer = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>;
export type ElementSelection =
 | { kind: 'divider'; axis: Axis; index: number; tileId: string; level: number }
 | { kind: 'space-divider'; axis: Axis; index: number; spaceId: string; level: number }
 | { kind: 'seam-wall'; tileId: string; side: Side; seam: string; level: number }
 | { kind: 'outer-wall'; tileId: string; side: Side; level: number }
 | { kind: 'floor'; tileId: string; level: number };
export type SceneInput = {
 settings: Settings; tiles: Tile[]; selected: string; selectedIds?: string[]; selectedElement?: ElementSelection | null; color: string; connection: Connection; theme: Theme; printer: Printer;
 showBed: boolean; showDrawer?: boolean; exploded: boolean; view: View; editable: boolean; dimensions: boolean;
 showPlates?: boolean; tilePlateIndex?: Record<string, number>; platePartCounts?: Record<number, number>;
 openJoint?: OpenSeamJoint; rods?: RodPart[]; levels?: LevelData[]; activeLevel?: number; isolateLevel?: boolean;
 /** Trays that would not stay up (structure.ts trayKey), shown in red. */ weak?: string[];
};
type Segment = [THREE.Vector3, THREE.Vector3];
/** `of`, `spots` and `grip` belong to a 'size' handle: what it resizes, everything that can be grabbed for it (its wall and the end of its dimension line), and whether an arrow shows there. */
export type Handle = { id: string; kind: 'seam' | 'divider' | 'space-divider' | 'joint' | 'edge' | 'size'; of?: SizeOf; spots?: Segment[]; grip?: boolean; axis: Axis; index: number; tileId?: string; spaceId?: string; zoneIndex?: number; zoneStart?: number; a: THREE.Vector3; b: THREE.Vector3; width: number; probe: THREE.Vector3 };
/** A click on a tray: which module, the part under the pointer, and how deep to go (stack.ts clickSelection). */
export type PickClick = Click<ElementSelection> & { level: number };
export type EngineHooks = {
 /** Select one module without a click (a drag started on it). */ select: (id: string, level?: number) => void;
 /** Click on a tray, or on empty space (null). */ pick: (click: PickClick | null) => void;
 /** The live design to plan a drag against (read once at drag start). */ context: () => EditContext;
 begin: () => void; end: (commit: boolean) => void;
 setSizes: (axis: Axis, sizes: number[]) => void; /** The drawer, the shelf or the trays got another size. */ setSize?: (design: SizePlan['design']) => void; setFootprint?: (grid: EdgePlan['grid']) => void; setLayout: (id: string, layout: Layout, level?: number) => void;
 setSpaceLayouts?: (patch: Record<string, Layout>, level?: number) => void;
 setJointSplit?: (key: string, fractions: number[]) => void;
 /** Released while the pointer asked for more than the limit; the closest valid value was committed. */ limited: (message: string) => void;
 labels: () => Partial<Record<Anchor, HTMLDivElement | null>>; axes: () => SVGSVGElement | null; callouts: () => HTMLElement | null; /** Canvas for the Top view's millimeter rulers. */ rulers?: () => HTMLCanvasElement | null;
 /** Drawing scale at the orbit target, e.g. "1:4.2" in Top view, "NTS" in perspective (called when it changes). */ scale?: (text: string) => void;
};
type Anchor = 'width' | 'length' | 'height' | 'drawer' | 'bed';
type Plan = SeamPlan | JointSeamPlan | DividerPlan | SpaceDividerPlan | EdgePlan | SizePlan;
type Drag = { handle: Handle; pointerId: number; grab: number; origin: number; ctx: EditContext; start: number[]; /** Module to select once the drag moves something. */ select?: string; tile?: Tile; space?: MergedSpace; /** 'size': the size at the start, the height of the spot that was grabbed, and where on screen. */ size?: { from: number; z: number; x: number; y: number }; pending?: { x: number; y: number; shiftKey: boolean; altKey: boolean }; last: { x: number; y: number }; plan?: Plan; committed: string; cursor: string };
type Chip = { text: string; tone: 'ok' | 'error' | 'mark'; at: THREE.Vector3 };
/** One square millimetre from the origin, scaled to the opening of a tray without a bottom. */
const OPENING = new THREE.PlaneGeometry(1, 1).translate(0.5, 0.5, 0);
const isJoint = (p: Plan): p is JointSeamPlan => 'fractions' in p;
const isSeam = (p: Plan): p is SeamPlan => 'sizes' in p && !('fractions' in p);
const isEdge = (p: Plan): p is EdgePlan => 'grid' in p;
const isSize = (p: Plan): p is SizePlan => 'design' in p;
const upright = (h: Handle) => h.of === 'height' || h.of === 'drawer';
const isSpaceDivider = (p: Plan): p is SpaceDividerPlan => 'layouts' in p;
const fmt = (n: number) => Number.isFinite(n) ? Number(n.toFixed(1)).toLocaleString('en-US') : '—';
const unit = (axis: Axis) => axis === 'x' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);

export class ViewportEngine {
 readonly renderer: THREE.WebGLRenderer; readonly scene = new THREE.Scene(); readonly camera: THREE.PerspectiveCamera; readonly controls: OrbitControls;
 private stage = new THREE.Group(); private dims = new THREE.Group(); private trays = new THREE.Group(); private overlay = new THREE.Group(); private picks = new THREE.Group();
 private ambient = new THREE.AmbientLight(0xffffff, 1); private key = new THREE.DirectionalLight(0xffffff, 1); private fill = new THREE.DirectionalLight(0xffffff, 1);
 private C: Palette = SCENE.paper; private dimsKey = ''; private hoverKeys: string[] = []; private lines = new Map<string, THREE.LineSegments>(); private scaleText = '';
 private cache = new Map<string, { geometry: THREE.BufferGeometry; edges: THREE.BufferGeometry; land: THREE.BufferGeometry; detail: THREE.BufferGeometry }>();
 private rodCache = new Map<string, { geometry: THREE.BufferGeometry; edges: THREE.BufferGeometry }>();
 /**
  * Fillet tangent lines by zoom, so the outline never thickens into a heavy line: the top land's edges once the land
  * spans ~1.5 px (until then the wall top reads like a sharp one, its two faces' tangents a wall apart), the floor
  * fillets' upper tangents once the smallest fillet spans ~3 px.
  */
 private detailGap = Infinity; private detailShown = false; private landGap = Infinity; private landShown = false;
 private meshes: THREE.Mesh[] = []; private openings: THREE.Mesh[] = []; private handles: Handle[] = []; private pickBox = new THREE.BoxGeometry(1, 1, 1); private pickMaterial = new THREE.MeshBasicMaterial();
 private input?: SceneInput; private stageKey = ''; private corners: THREE.Vector3[] = []; private target = new THREE.Vector3(); private radius = 1; private span = 1;
 private drawerWall = 0; private anchors: [Anchor, THREE.Vector3][] = []; private chips: Chip[] = []; private chipEls: HTMLDivElement[] = [];
 private plateTags: { text: string; selected: boolean; weak: boolean; at: THREE.Vector3 }[] = []; private plateTagEls: HTMLDivElement[] = [];
 private pointer?: { x: number; y: number }; private rulerKey = ''; private auto = true; private frame = 0; private resize: ResizeObserver; private raycaster = new THREE.Raycaster(); private ndc = new THREE.Vector2();
 private hover?: Handle; private hoverPending?: PointerEvent; private drag?: Drag; private down?: { x: number; y: number; handled: boolean }; private lastClick?: { x: number; y: number; at: number; key: string };
 /** Last release that hit a limit (for the dev test hook). */ lastLimit?: { kind: string; label: string; message: string };
 private cleanup: (() => void)[] = [];
 /** The front or left side is being dragged: the drawing starts at that corner, so the view moves along to hold the opposite side still. */
 private slide?: { key: 'width' | 'length'; axis: Axis; from: number; by: number; to?: number };
 /** Set after a resize: the default framing is on its way to the new size (see ease). */
 private easing = 0; private grabZ = 0; private gripEls = new Map<string, HTMLDivElement>();
 /**
  * Materials are made once per look and reused: disposing a material's last user deletes its WebGL program, and the
  * next frame would recompile it synchronously (that cost dominated every drag step). Only geometries are rebuilt.
  */
 private mats = new Map<string, THREE.Material>();
 private mat<T extends THREE.Material>(key: string, make: () => T): T { let m = this.mats.get(key) as T | undefined; if (!m) { m = make(); this.mats.set(key, m); } return m; }
 private basic(color: number, opacity = 1, depthTest = true) { return this.mat(`basic|${color}|${opacity}|${depthTest}`, () => new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest, depthWrite: opacity >= 1, side: THREE.DoubleSide })); }
 private lineMat(color: number, opacity = 1, depthTest = true) { return this.mat(`line|${color}|${opacity}|${depthTest}`, () => new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest })); }
 private dashMat(color: number, opacity: number, dash: number) { return this.mat(`dash|${color}|${opacity}|${dash}`, () => new THREE.LineDashedMaterial({ color, dashSize: dash, gapSize: dash * 0.8, transparent: true, opacity, depthTest: false })); }

 static create(host: HTMLElement, hooks: EngineHooks): ViewportEngine | null {
  try { return new ViewportEngine(host, hooks, new THREE.WebGLRenderer({ antialias: true, alpha: true })); } catch { return null; }
 }
 private constructor(private host: HTMLElement, private hooks: EngineHooks, renderer: THREE.WebGLRenderer) {
  this.renderer = renderer;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.setClearColor(0x000000, 0); host.appendChild(renderer.domElement);
  this.scene.up.set(0, 0, 1);
  this.camera = new THREE.PerspectiveCamera(36, host.clientWidth / Math.max(1, host.clientHeight), 0.1, 1000); this.camera.up.set(0, 0, 1);
  const controls = this.controls = new OrbitControls(this.camera, renderer.domElement); controls.enableDamping = true; controls.maxPolarAngle = Math.PI / 2 - 0.04;
  controls.addEventListener('start', () => { this.auto = false; this.easing = 0; });
  // Soft PCF edges (a Vogel-disk filter several texels wide), so no stair-stepped shadow edge shows on the floors.
  this.key.castShadow = true; this.key.shadow.mapSize.set(2048, 2048); this.key.shadow.radius = 4;
  this.scene.add(this.ambient, this.key, this.key.target, this.fill, this.fill.target, this.stage, this.dims, this.trays, this.overlay);
  this.overlay.renderOrder = 10;
  this.resize = new ResizeObserver(() => { const cw = host.clientWidth, ch = host.clientHeight; if (!cw || !ch) return; renderer.setSize(cw, ch); this.layout(); if (this.auto) this.fit(); });
  this.resize.observe(host);
  const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => { el.addEventListener(type, fn as EventListener, opts); this.cleanup.push(() => el.removeEventListener(type, fn as EventListener, opts)); };
  // Capture phase on the host runs before OrbitControls' canvas listener, so a handle grab never orbits.
  on(host, 'pointerdown', e => this.onDown(e), { capture: true });
  on(host, 'pointermove', e => { const r = host.getBoundingClientRect(); this.pointer = { x: e.clientX - r.left, y: e.clientY - r.top }; this.onMove(e); });
  on(window, 'pointerup', e => this.onUp(e));
  on(window, 'pointercancel', e => { if (this.drag?.pointerId === e.pointerId) this.cancel(); });
  // Capture lost without a pointerup (window switch, element removed): treat as a release.
  on(renderer.domElement, 'lostpointercapture', e => { if (this.drag?.pointerId === e.pointerId) this.onUp(e); });
  on(host, 'pointerleave', () => { this.pointer = undefined; if (!this.drag) { this.setHover(undefined); this.setHoverTile(undefined); } });
  on(window, 'keydown', e => { if (e.key === 'Escape' && this.drag) { e.preventDefault(); e.stopPropagation(); this.cancel(); } else this.modifier(e); }, { capture: true });
  // Shift (5 mm) / Alt (free) re-snap at once, without waiting for the pointer to move.
  on(window, 'keyup', e => this.modifier(e), { capture: true });
  // Skip frames while the Design workspace is hidden (other tab active).
  const draw = () => {
   this.frame = requestAnimationFrame(draw); if (!host.clientWidth) return;
   if (this.drag?.pending) this.step();
   else if (this.hoverPending && !this.drag) { const e = this.hoverPending; this.hoverPending = undefined; const h = this.pick(e); this.setHover(h); this.setHoverTile(h ? undefined : this.trayAt(e)); }
   if (this.easing) this.ease(); this.controls.update(); this.planDepth(); this.showDetail(); this.renderer.render(this.scene, this.camera); this.place(); this.reportScale();
  };
  draw();
 }

 // ── Camera ──
 /** Free band (px) between the toolbar and the title block: the part is framed there, like a drawing beside its title block. */
 private band = { top: 0, bottom: 0 };
 private layout() {
  const cw = this.host.clientWidth, ch = this.host.clientHeight; if (!cw || !ch) return;
  // Phones: the title block is narrow, so the part may sit beside it; frame tighter.
  const tb = this.host.parentElement?.querySelector<HTMLElement>('.title-block'), narrow = cw < 640, bottom = tb?.offsetHeight ? (narrow ? tb.offsetHeight * 0.45 : tb.offsetHeight + 24) : 46, top = narrow ? 48 : 62;
  this.band = { top: Math.min(top, ch * 0.15), bottom: Math.min(bottom, ch * 0.3) };
  const shift = (this.band.bottom - this.band.top) / 2;
  this.camera.aspect = cw / ch;
  if (Math.abs(shift) > 0.5) this.camera.setViewOffset(cw, ch, 0, shift, cw, ch); else this.camera.clearViewOffset();
  this.camera.updateProjectionMatrix();
 }
 /** 3D uses a 36° lens. Top view is a plan: a 1° lens from far away shows every height at the same scale, so the rulers hold for upper layers too. */
 private setLens(plan: boolean) { this.camera.fov = plan ? 1 : 36; this.limits(); this.camera.updateProjectionMatrix(); }
 private limits() {
  const { camera, controls, radius } = this, k = Math.tan(Math.PI / 10) / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  controls.minDistance = radius * 0.15 * k; controls.maxDistance = radius * 12 * k;
  if (camera.fov > 10) { camera.near = Math.max(0.05, radius / 200); camera.far = radius * 60; } else this.planDepth();
 }
 /** The plan camera stands very far off, so its depth range follows it closely; a fixed one would make edges flicker. */
 private planDepth() {
  const { camera, radius } = this; if (camera.fov > 10) return;
  const d = camera.position.distanceTo(this.controls.target), near = Math.max(d * 0.02, d - radius * 12), far = d + radius * 12;
  if (Math.abs(near - camera.near) + Math.abs(far - camera.far) < radius * 0.01) return;
  camera.near = near; camera.far = far; camera.updateProjectionMatrix();
 }
 /** Exact perspective fit: the closest distance along dir at which every bounding-box corner stays inside the free band. */
 private pose(dir: THREE.Vector3, center: THREE.Vector3, margin: number) {
  if (this.host.clientWidth < 640) margin = Math.min(0.94, margin + 0.08);
  const camera = this.camera, f = dir.clone().normalize(), back = f.clone().negate(), right = new THREE.Vector3().crossVectors(back, camera.up).normalize(), up = new THREE.Vector3().crossVectors(right, back);
  const ch = Math.max(1, this.host.clientHeight), free = Math.max(0.4, (ch - this.band.top - this.band.bottom) / ch), T = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const tv = T * Math.min(0.94, margin + 0.08) * free, th = T * margin * camera.aspect, r = new THREE.Vector3();
  const d = Math.max(...this.corners.map(c => { r.copy(c).sub(center); return r.dot(f) + Math.max(Math.abs(r.dot(right)) / th, Math.abs(r.dot(up)) / tv); }));
  return { position: f.multiplyScalar(d).add(center), target: center };
 }
 /** Where the default framing puts the camera: straight above for the plan, else over the front right corner. */
 private viewPose(plan: boolean) {
  const t = this.target;
  return plan ? this.pose(new THREE.Vector3(0, -0.001, 1), new THREE.Vector3(t.x, t.y, 0), 0.88) : this.pose(new THREE.Vector3(1.03, -1.12, 1.24), t.clone(), 0.84);
 }
 private frameView(plan: boolean) {
  this.auto = true; this.easing = 0; this.setLens(plan); const { position, target } = this.viewPose(plan);
  // A view that is still swinging from a drag would turn the new one, too: use up what is left of it first.
  this.controls.enableDamping = false; this.controls.update(); this.controls.enableDamping = true;
  this.camera.position.copy(position); this.controls.target.copy(target); this.controls.update(); this.planDepth();
 }
 /** After a resize the drawing glides back to the default framing, so the eye keeps hold of the side that was dragged. */
 private ease() {
  const now = performance.now(), { position, target } = this.viewPose(this.input?.view === 'top'), k = 1 - Math.exp((this.easing - now) / 80); this.easing = now;
  if (this.camera.position.distanceTo(position) < this.radius * 0.004 || matchMedia('(prefers-reduced-motion: reduce)').matches) { this.fit(); return; }
  this.camera.position.lerp(position, k); this.controls.target.lerp(target, k);
 }
 reset() { this.frameView(false); }
 top() { this.frameView(true); }
 zoom(f: number) { this.auto = false; const c = this.camera, t = this.controls.target; c.position.sub(t).multiplyScalar(f).add(t); this.controls.update(); }
 /** Until the user moves the camera, the default framing follows the canvas size and scene bounds. */
 private fit() { if (this.input?.view === 'top') this.top(); else this.reset(); }

 // ── Scene ──
 private activeTopZ(): number {
  const inp = this.input;
  if (!inp) return 0;
  const lv = inp.levels?.[inp.activeLevel ?? 0];
  return lv ? lv.baseZ + lv.height : inp.settings.height;
 }
 /** The active layer's footprint and its columns/rows (coordinates are the footprint's own: add frame.dx / frame.dy). */
 private activeGrid() {
  const { settings, connection, printer, openJoint = defaultOpenJoint, levels = [], activeLevel = 0 } = this.input!, frame = levelFrame(settings, levels[activeLevel]?.grid);
  return { frame, rz: resolveZones(frame.settings, connection, printer, openJoint, levels.some(lv => lv.openSeams.length > 0)) };
 }
 private activeTiles(): Tile[] {
  const inp = this.input;
  if (!inp) return [];
  const al = inp.activeLevel ?? 0;
  return inp.tiles.filter(t => (t.level ?? 0) === al);
 }
 update(input: SceneInput) {
  const prev = this.input; this.input = input;
  const { settings: s, tiles, printer, showBed, showDrawer = false, exploded, theme, levels = [], isolateLevel = false, activeLevel = 0 } = input, C = this.C = readTokens(theme);
  const { width: w, length: l } = s, slide = this.slide;
  if (slide) {
   const by = s[slide.key] - slide.from, move = by - slide.by; slide.by = by;
   this.camera.position[slide.axis] += move; this.controls.target[slide.axis] += move;
   // The next drag step may measure before the next frame is drawn.
   this.camera.updateMatrixWorld();
   if (!this.drag && s[slide.key] === slide.to) this.slide = undefined;
  }
  const shelf = s.place === 'shelf', dH = shelf ? 0 : Number.isFinite(s.drawerHeight) && s.drawerHeight > 0 ? s.drawerHeight : s.height;
  const drawerWall = this.drawerWall = showDrawer ? Math.max(6, Math.min(12, Math.min(w, l) * 0.025)) : 0;
  const stackH = levels.length ? totalStackHeight(levels) : s.height;
  const zSpread = exploded && levels.length > 1 ? Math.max(22, stackH * 0.28) : 0;
  const h = isolateLevel && levels[activeLevel] ? levels[activeLevel].baseZ + levels[activeLevel].height : stackH + (levels.length > 1 ? (levels.length - 1) * zSpread : 0);
  const cell = (() => { const raw = Math.max(w, l) / 20, p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map(m => m * p).find(c => c >= raw)!; })();
  // Each layer spreads around its own middle (layers can have different grids).
  const last = new Map<number, [number, number]>(), spread = Math.max(4, cell * 0.88);
  for (const t of tiles) { const m = last.get(t.level ?? 0) ?? [0, 0]; last.set(t.level ?? 0, [Math.max(m[0], t.column), Math.max(m[1], t.row)]); }
  const offset = (t: Tile) => { const [c, r] = last.get(t.level ?? 0)!; return exploded ? [(t.column - c / 2) * spread, (t.row - r / 2) * spread, (t.level ?? 0) * zSpread] : [0, 0, 0]; };
  // Scene bounds cover the drawer, exploded trays, and the printer's build volume when shown for scale.
  // The bed sits left of the drawer (+x/-y faces the camera), so it is always behind the trays, never over them.
  const tx0 = Math.min(-drawerWall, ...tiles.map(t => t.x + offset(t)[0])), y0 = Math.min(-drawerWall, ...tiles.map(t => t.y + offset(t)[1]));
  const x1 = Math.max(w + drawerWall, ...tiles.map(t => t.x + t.width + offset(t)[0])), ty1 = Math.max(l + drawerWall, ...tiles.map(t => t.y + t.length + offset(t)[1]));
  const bedX = tx0 - Math.max(40, w * 0.1) - printer.width;
  const x0 = showBed ? bedX : tx0, y1 = showBed ? Math.max(ty1, printer.length) : ty1, bh = Math.max(h, showDrawer ? dH : 0, showBed ? printer.height : 0);
  const stageKey = [theme, C.ink, w, l, h, stackH, cell, x0, y0, x1, y1, bh, showDrawer && dH, showDrawer && shelf, showBed && `${printer.width}x${printer.length}x${printer.height}`].join('|');
  if (stageKey !== this.stageKey) {
   this.stageKey = stageKey;
   const bw = x1 - x0, bl = y1 - y0;
   // Everything scales with the bounding sphere, from 40 mm trays to 5 m drawers.
   this.radius = Math.hypot(bw, bl, bh) / 2; this.span = Math.max(bw, bl, bh);
   this.target.set((x0 + x1) / 2, (y0 + y1) / 2, bh * 0.45);
   // Frame the drawing dimensions too (W in front, L right, H left), so their figures stay clear of the title block.
   const dim = Math.max(8, Math.max(bw, bl, bh) * 0.07) * 1.25;
   this.corners = [x0 - dim, x1 + dim].flatMap(x => [y0 - dim, y1].flatMap(y => [0, bh].map(z => new THREE.Vector3(x, y, z))));
   const { radius, span, target, camera, controls } = this;
   this.limits(); camera.updateProjectionMatrix();
   this.ambient.intensity = C.ambient; this.key.intensity = C.key; this.fill.intensity = C.fill;
   this.key.position.copy(new THREE.Vector3(-0.2, -0.3, 0.93).multiplyScalar(radius * 3).add(target)); this.key.target.position.copy(target);
   const shadow = this.key.shadow.camera, reach = radius * 1.6; shadow.left = -reach; shadow.right = reach; shadow.top = reach; shadow.bottom = -reach; shadow.near = radius * 0.5; shadow.far = radius * 6; shadow.updateProjectionMatrix(); this.key.shadow.normalBias = Math.max(0.3, radius / 500);
   this.fill.position.copy(new THREE.Vector3(0.55, 0.45, 0.7).multiplyScalar(radius * 3).add(target)); this.fill.target.position.copy(target);
   clear(this.stage, true, true);
   const ground = Math.max(bw, bl) * 5 + bh * 4, lift = Math.max(0.05, Math.min(0.6, radius / 1000));
   // A shelf is a board, so what it stands on lies below its thickness.
   const board = showDrawer && shelf ? Math.max(10, Math.min(24, drawerWall * 2)) : 0;
   const plane = new THREE.Mesh(new THREE.PlaneGeometry(ground * 1.4, ground * 1.4), new THREE.ShadowMaterial({ opacity: C.shadow })); plane.position.set(target.x, target.y, -lift - board); plane.receiveShadow = true; this.stage.add(plane);
   // A hairline ground grid under the part only (the dot-grid paper shows around it), in whole cells.
   const divisions = Math.min(400, Math.ceil((Math.max(bw, bl) + 4 * cell) / cell / 2) * 2), gx = Math.round(target.x / cell) * cell, gy = Math.round(target.y / cell) * cell;
   const grid = new THREE.GridHelper(cell * divisions, divisions, C.rule, C.ruleSoft); grid.rotation.x = Math.PI / 2; grid.position.set(gx, gy, -lift * 0.6 - board);
   // Drawn first in the opaque pass without writing depth: trays (whose faces carry a polygon offset) always cover it.
   const gridMaterial = grid.material as THREE.Material; gridMaterial.depthWrite = false; grid.renderOrder = -1; this.stage.add(grid);
   // Drawer inside outline as a blueprint center line (long dash · dot), only when the edge clearance leaves it visibly clear of the trays.
   if (!showDrawer && s.clearance >= Math.max(3, span / 120)) this.stage.add(centerline([new THREE.Vector3(0, 0, 0), new THREE.Vector3(w, 0, 0), new THREE.Vector3(w, l, 0), new THREE.Vector3(0, l, 0), new THREE.Vector3(0, 0, 0)], C.blueprint, 0.9, Math.max(2.5, span / 110)));
   if (showDrawer) {
    const t = drawerWall, tb = Math.max(4, Math.min(8, t * 0.65));
    const fillColor = theme === 'graphite' ? 0xc8b496 : 0xb08f64;
    const edgeColor = theme === 'graphite' ? 0xd6c6ad : 0x7c6344;
    const wallMat = new THREE.MeshStandardMaterial({ color: fillColor, roughness: 0.7, metalness: 0, transparent: true, opacity: theme === 'graphite' ? 0.16 : 0.14, depthWrite: false });
    const floorMat = new THREE.MeshStandardMaterial({ color: fillColor, roughness: 0.8, metalness: 0, transparent: true, opacity: theme === 'graphite' ? 0.22 : 0.18, depthWrite: false });
    const edgeMat = new THREE.LineBasicMaterial({ color: edgeColor, transparent: true, opacity: theme === 'graphite' ? 0.42 : 0.36, depthWrite: false });
    const addPanel = (sx: number, sy: number, sz: number, cx: number, cy: number, cz: number, mat: THREE.Material) => {
     const geo = new THREE.BoxGeometry(sx, sy, sz);
     const mesh = new THREE.Mesh(geo, mat);
     mesh.position.set(cx, cy, cz); mesh.renderOrder = 2; mesh.receiveShadow = shelf; this.stage.add(mesh);
     const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat);
     edges.position.copy(mesh.position); edges.renderOrder = 3; this.stage.add(edges);
    };
    if (shelf) {
     // A board a little larger than the space the trays fill: nothing around them, nothing above.
     floorMat.opacity *= 2; edgeMat.opacity = 0.75;
     addPanel(w + 2 * t, l + 2 * t, board - lift, w / 2, l / 2, -lift - (board - lift) / 2, floorMat);
    } else {
    // Bottom panel (under z = 0) + 4 exterior walls enclosing the exact inside cavity [0..w] × [0..l] × [0..dH]
    addPanel(w + 2 * t, l + 2 * t, tb, w / 2, l / 2, -tb / 2, floorMat);
    addPanel(t, l, dH, -t / 2, l / 2, dH / 2, wallMat);
    addPanel(t, l, dH, w + t / 2, l / 2, dH / 2, wallMat);
    addPanel(w + 2 * t, t, dH, w / 2, -t / 2, dH / 2, wallMat);
    addPanel(w + 2 * t, t, dH, w / 2, l + t / 2, dH / 2, wallMat);
    }
   }
   if (showBed) {
    const box = new THREE.BoxGeometry(printer.width, printer.length, printer.height);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: C.blueprint, transparent: true, opacity: 0.75 })); edges.position.set(bedX + printer.width / 2, printer.length / 2, printer.height / 2); this.stage.add(edges);
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(printer.width, printer.length), new THREE.MeshBasicMaterial({ color: C.blueprint, transparent: true, opacity: 0.08, depthWrite: false })); plate.position.set(bedX + printer.width / 2, printer.length / 2, lift * 0.2); this.stage.add(plate);
   }
   this.anchors = [['bed', new THREE.Vector3(bedX + printer.width / 2, 0, printer.height)]];
   if (!prev || this.auto && !this.easing && this.drag?.handle.kind !== 'size') this.fit();
  }
  // A plan view carries no cast shadows (a drawing, not a scene). Intensity, not castShadow: no shader variant to compile.
  this.key.shadow.intensity = input.view === 'top' ? 0 : 1;
  this.buildDims(stageKey);
  this.buildTrays(offset, zSpread);
  this.buildHandles();
  if (this.drag && (!input.editable || exploded)) this.cancel(); else this.drawOverlay();
 }
 /** Overall W, L and H as drawing dimensions in blueprint: extension lines with a gap, arrowheads, figures on the line (HTML labels). */
 private buildDims(stageKey: string) {
  const { settings: s, dimensions, view, levels = [], showDrawer } = this.input!, C = this.C, key = `${stageKey}|${dimensions}|${view}`;
  if (key === this.dimsKey) return; this.dimsKey = key;
  clear(this.dims); this.anchors = this.anchors.filter(([n]) => n === 'bed');
  if (!dimensions) return;
  const H = levels.length ? totalStackHeight(levels) : s.height;
  const { width: w, length: l, clearance: c } = s, off = Math.max(8, this.span * 0.07), gap = off * 0.16, over = off * 0.18, a = Math.max(2, off * 0.22), b = a * 0.3;
  const mat = this.lineMat(C.blueprint), fill = this.basic(C.blueprint), V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const seg = (...pts: THREE.Vector3[]) => this.dims.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), mat));
  const head = (tip: THREE.Vector3, dir: THREE.Vector3, normal: THREE.Vector3) => this.dims.add(new THREE.Mesh(arrowGeometry(tip, dir, normal, a, b), fill));
  const X = V(1, 0, 0), Y = V(0, 1, 0), Z = V(0, 0, 1);
  // W along the front, L along the right side, H up the front-right edge nearest the camera, in front of it and sharing
  // W's extension line (not in Top view, where it has no length).
  seg(V(0, -off, 0), V(w, -off, 0), V(0, -gap, 0), V(0, -off - over, 0), V(w, -gap, 0), V(w, -off - over, 0)); head(V(0, -off, 0), X.clone().negate(), Z); head(V(w, -off, 0), X, Z);
  seg(V(w + off, 0, 0), V(w + off, l, 0), V(w + gap, 0, 0), V(w + off + over, 0, 0), V(w + gap, l, 0), V(w + off + over, l, 0)); head(V(w + off, 0, 0), Y.clone().negate(), Z); head(V(w + off, l, 0), Y, Z);
  this.anchors.push(['width', V(w / 2, -off, 0)], ['length', V(w + off, l / 2, 0)]);
  if (view !== 'top') {
   const x = w - c, y = c - off * 0.55, face = V(1, -1, 0).normalize();
   seg(V(x, y, 0), V(x, y, H), V(x, c - gap, 0), V(x, y - over, 0), V(x, c - gap, H), V(x, y - over, H)); head(V(x, y, 0), Z.clone().negate(), face); head(V(x, y, H), Z, face);
   this.anchors.push(['height', V(x, y, H / 2)]);
   // The drawer's own height at its left corner, so it is never mistaken for the height of the trays.
   if (showDrawer && s.place !== 'shelf' && s.drawerHeight > 0) {
    const t = this.drawerWall, dx = -t - off * 0.7, D = s.drawerHeight;
    seg(V(dx, -t, 0), V(dx, -t, D), V(-t - gap, -t, 0), V(dx - over, -t, 0), V(-t - gap, -t, D), V(dx - over, -t, D)); head(V(dx, -t, 0), Z.clone().negate(), face); head(V(dx, -t, D), Z, face);
    this.anchors.push(['drawer', V(dx, -t, D / 2)]);
   }
  }
 }
 /** Close enough that the land spans ~1.5 px / the smallest fillet ~3 px: show those tangent lines too. */
 private showDetail() {
  const wpp = this.worldPerPixel(), land = wpp * 1.5 < this.landGap, detail = wpp * 3 < this.detailGap;
  if (land === this.landShown && detail === this.detailShown) return;
  this.landShown = land; this.detailShown = detail;
  for (const l of this.lines.values()) for (const c of l.children) c.visible = c.userData.tier === 'land' ? land : detail;
 }
 /** Drawing scale at the orbit target: true scale only in Top view (1 css px = 25.4/96 mm), "NTS" otherwise. */
 private reportScale() {
  if (!this.hooks.scale || !this.host.clientHeight) return;
  const dist = this.camera.position.distanceTo(this.controls.target), ppm = this.host.clientHeight / (2 * dist * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
  const top = this.input?.view === 'top' && this.camera.position.clone().sub(this.controls.target).normalize().z > 0.999, r = 96 / 25.4 / ppm;
  const text = !top || !Number.isFinite(r) ? 'NTS' : r >= 1 ? `1:${r < 10 ? r.toFixed(1) : Math.round(r)}` : `${(1 / r).toFixed(1)}:1`;
  if (text !== this.scaleText) { this.scaleText = text; this.hooks.scale(text); }
 }
 private buildTrays(offset: (t: Tile) => number[], zSpread: number) {
  const { settings: s, tiles, selected, selectedIds, color, connection, openJoint = defaultOpenJoint, rods = [], levels = [], activeLevel = 0, isolateLevel = false, showPlates = false, tilePlateIndex, platePartCounts, weak = [] } = this.input!, C = this.C;
  const selSet = new Set(selectedIds?.length ? selectedIds : [selected]);
  clear(this.trays, false); this.meshes = []; this.openings = []; this.lines.clear(); this.plateTags = [];
  // Matte material in the chosen finish; crisp edges. Selected: signal edges, a faint orange cast. Faces sit a hair
  // behind their edge lines (polygon offset), so the lines always win the depth test.
  const base = new THREE.Color(color), dark = base.r * 0.2126 + base.g * 0.7152 + base.b * 0.0722 < 0.12;
  const solid = (c: THREE.Color) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.92, metalness: 0, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const material = this.mat(`tray|${color}`, () => solid(base)), pickedMaterial = this.mat(`tray-picked|${color}|${C.signal}`, () => solid(base.clone().lerp(new THREE.Color(C.signal), 0.28))), weakMaterial = this.mat(`tray-weak|${color}|${C.danger}`, () => solid(base.clone().lerp(new THREE.Color(C.danger), 0.45)));
  // Rods read as solid black pins (white on the black sheet).
  const rodMat = this.mat(`rod|${C.ink}`, () => new THREE.MeshStandardMaterial({ color: new THREE.Color(C.ink).lerp(new THREE.Color(0x8c8c87), 0.18), roughness: 0.6, metalness: 0.1, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
  // Edges follow the finish's brightness, not the theme: ink on light finishes, a light hairline on dark ones.
  const edge = this.lineMat(dark ? 0xefede8 : 0x121212, dark ? 0.8 : C.edgeOpacity), pickedEdge = this.lineMat(C.signal), hoverEdge = this.lineMat(C.blueprint);
  const rodEdge = this.lineMat(C.inkSoft, 0.75);
  const shape = `${s.wall}|${s.base}|${s.bottomless ? 1 : 0}|${s.flare || 0}|${s.gap}|${JSON.stringify(connection)}|${JSON.stringify(openJoint)}|${JSON.stringify(resolveFinish(s))}`, used = new Set<string>();
  const visibleTiles = isolateLevel && levels.length > 1 ? tiles.filter(t => (t.level ?? 0) === activeLevel) : tiles;
  const tileKey = (t: Tile) => `${t.level ?? 0}:${t.id}`;
  for (const tile of visibleTiles) {
   const h = tile.height ?? s.height;
   const key = `${tile.width}|${tile.length}|${h}|${JSON.stringify(tile.layout)}|${JSON.stringify(tile.edges)}|${JSON.stringify(tile.openEdges)}|${JSON.stringify(tile.wallLocks)}|${JSON.stringify(tile.sockets)}|${shape}`;
   let entry = this.cache.get(key);
   // Fillets shade smooth (creased normals); the outline is the feature edges plus the fillet tangent lines.
   if (!entry) { const geometry = creasedGeometry(tileGeometry(tile, s, connection, openJoint)), { lines, land, detail } = outlineGeometry(geometry); entry = { geometry, edges: lines, land, detail }; this.cache.set(key, entry); }
   used.add(key);
   // A lone tray is always selected; tinting it would hide the preview material.
   const tk = tileKey(tile);
   const allSelected = visibleTiles.every(t => selSet.has(t.id) && (t.level ?? 0) === activeLevel);
   const isSelected = selSet.has(tile.id) && (tile.level ?? 0) === activeLevel && !allSelected, [dx, dy, dz] = offset(tile);
   const mesh = new THREE.Mesh(entry.geometry, weak.includes(tk) ? weakMaterial : isSelected ? pickedMaterial : material); mesh.position.set(tile.x + dx, tile.y + dy, (tile.z ?? 0) + dz);
   mesh.castShadow = true; mesh.receiveShadow = true; mesh.userData.tileId = tile.id; mesh.userData.level = tile.level ?? 0; mesh.userData.tileKey = tk; this.trays.add(mesh); this.meshes.push(mesh);
   // A second click can come before the next frame: the new tray must be where the pointer looks for it.
   mesh.updateMatrixWorld();
   if (tileSettings(tile, s).bottomless) {
    // A tray without a bottom is still one tray: the opening takes the click, and shows that it is selected.
    const opening = new THREE.Mesh(OPENING, this.basic(C.signal, 0.16)); opening.scale.set(tile.width, tile.length, 1); opening.position.copy(mesh.position); opening.renderOrder = 4; opening.visible = isSelected;
    opening.userData = { ...mesh.userData }; this.trays.add(opening); opening.updateMatrixWorld(); this.openings.push(opening);
   }
   const lines = new THREE.LineSegments(entry.edges, isSelected ? pickedEdge : this.hoverKeys.includes(tk) ? hoverEdge : edge); lines.position.copy(mesh.position); lines.userData = { selected: isSelected }; this.trays.add(lines); this.lines.set(tk, lines);
   for (const tier of ['land', 'detail'] as const) if (entry[tier].getAttribute('position').count) { const child = new THREE.LineSegments(entry[tier], lines.material); child.userData.tier = tier; child.visible = tier === 'land' ? this.landShown : this.detailShown; lines.add(child); }
   if (showPlates && tilePlateIndex && tk in tilePlateIndex) {
    const pIdx = tilePlateIndex[tk];
    const pNum = String(pIdx + 1).padStart(2, '0');
    const shared = (platePartCounts?.[pIdx] ?? 1) > 1;
    const modNum = String(tile.index + 1).padStart(2, '0');
    this.plateTags.push({
     text: shared ? `P${pNum} · #${modNum}` : `P${pNum}`,
     selected: isSelected, weak: weak.includes(tk),
     at: new THREE.Vector3(tile.x + dx + tile.width / 2, tile.y + dy + tile.length / 2, (tile.z ?? 0) + dz + Math.max(s.base, h * 0.35)),
    });
   }
  }
  for (const [key, entry] of this.cache) if (!used.has(key)) { entry.geometry.dispose(); entry.edges.dispose(); entry.land.dispose(); entry.detail.dispose(); this.cache.delete(key); }

  // Support rods spanning between adjacent levels (hidden when isolating a single level)
  const usedRods = new Set<string>();
  if (!isolateLevel && rods.length) {
   for (const rod of rods) {
    const rk = `${rod.diameter}|${rod.length}`;
    let re = this.rodCache.get(rk);
    if (!re) {
     const geometry = creasedGeometry(rodGeometry(rod, 'upright')), { lines } = outlineGeometry(geometry);
     re = { geometry, edges: lines };
     this.rodCache.set(rk, re);
    }
    usedRods.add(rk);
    // Find the lower host tile to follow its XY explode offset; lift Z halfway between levelBelow and levelAbove
    const host = tiles.find(t => (t.level ?? 0) === rod.levelBelow && rod.x >= t.x - 0.1 && rod.x <= t.x + t.width + 0.1 && rod.y >= t.y - 0.1 && rod.y <= t.y + t.length + 0.1);
    const [dx, dy] = host ? offset(host) : [0, 0];
    const dz = (rod.levelBelow + 0.5) * zSpread;
    const mesh = new THREE.Mesh(re.geometry, rodMat);
    mesh.position.set(rod.x + dx, rod.y + dy, rod.z0 + dz);
    mesh.castShadow = true; mesh.receiveShadow = true;
    this.trays.add(mesh);
    const rLines = new THREE.LineSegments(re.edges, rodEdge);
    rLines.position.copy(mesh.position);
    this.trays.add(rLines);
   }
  }
  for (const [rk, re] of this.rodCache) if (!usedRods.has(rk)) { re.geometry.dispose(); re.edges.dispose(); this.rodCache.delete(rk); }

  const F = finishParams(s); this.detailGap = F.floor || Infinity; this.landGap = F.rimKind === 'fillet' ? s.wall - 2 * F.rim : Infinity;
  this.trays.userData.edges = { edge, hoverEdge };
 }
 /** Drag handles: seams between user space columns/rows (auto-tiling past bed), and every interior divider on the active level. */
 private buildHandles() {
  const { settings: s, printer, activeLevel = 0, editable, exploded } = this.input!;
  const tiles = this.activeTiles();
  this.handles = []; this.picks.clear();
  if (!editable || exploded || !tiles.length) { this.setHover(undefined); return; }
  const H = this.activeTopZ();
  const { frame, rz } = this.activeGrid(), { dx, dy } = frame;
  const sx = rz.zonesX, sy = rz.zonesY;
  const x0 = s.clearance + dx, x1 = x0 + frame.width, y0 = s.clearance + dy, y1 = y0 + frame.length;
  const first = tiles[0], mid = (t: Tile, axis: Axis) => { const b = dividerPositions(t, axis), size = axis === 'x' ? t.width : t.length; return (b.length ? b[0] : size) / 2; };
  for (let i = 0; i < sx.length - 1; i++) { const x = seamAt(s, sx, i) + dx; this.handles.push({ id: `seam-x-${i}`, kind: 'seam', axis: 'x', index: i, a: new THREE.Vector3(x, y0, H), b: new THREE.Vector3(x, y1, H), width: s.gap + 2 * s.wall, probe: new THREE.Vector3(x, first.y + mid(first, 'y'), H) }); }
  for (let i = 0; i < sy.length - 1; i++) { const y = seamAt(s, sy, i) + dy; this.handles.push({ id: `seam-y-${i}`, kind: 'seam', axis: 'y', index: i, a: new THREE.Vector3(x0, y, H), b: new THREE.Vector3(x1, y, H), width: s.gap + 2 * s.wall, probe: new THREE.Vector3(first.x + mid(first, 'x'), y, H) }); }
  for (const js of rz.jointSeams) {
   const isX = js.axis === 'x', shift = isX ? dx : dy, at = js.position + shift;
   const a = isX ? new THREE.Vector3(at, y0, H) : new THREE.Vector3(x0, at, H);
   const b = isX ? new THREE.Vector3(at, y1, H) : new THREE.Vector3(x1, at, H);
   const probe = isX ? new THREE.Vector3(at, (y0 + y1) / 2, H) : new THREE.Vector3((x0 + x1) / 2, at, H);
   this.handles.push({ id: `joint-${js.axis}-${js.zoneIndex}-${js.splitIndex}`, kind: 'joint', axis: js.axis, index: js.splitIndex, zoneIndex: js.zoneIndex, zoneStart: js.zoneStart + shift, a, b, width: Math.max(s.gap + 2 * s.wall, 5), probe });
  }
  // Outer edges of a stacked layer resize it; Layer 1 always fills the drawer.
  if (activeLevel > 0) for (const axis of ['x', 'y'] as const) for (const side of [0, 1] as const) {
   const isX = axis === 'x', u = isX ? (side ? x1 - s.wall / 2 : x0 + s.wall / 2) : (side ? y1 - s.wall / 2 : y0 + s.wall / 2);
   const at = (v: number) => isX ? new THREE.Vector3(u, v, H) : new THREE.Vector3(v, u, H), v0 = isX ? y0 : x0, v1 = isX ? y1 : x1;
   this.handles.push({ id: `edge-${axis}-${side}`, kind: 'edge', axis, index: side, a: at(v0), b: at(v1), width: s.wall, probe: at(v0 + (v1 - v0) * 0.37) });
  }
  this.handles.push(...this.sizeHandles());
  const activeSpaces = connectedSpaces(tiles, printer);
  const mergedTileIds = new Set(activeSpaces.flatMap(sp => sp.tileIds));
  for (const t of tiles) {
   if (mergedTileIds.has(t.id)) continue;
   for (const axis of ['x', 'y'] as const) dividerPositions(t, axis).forEach((p, i) => {
    const other = axis === 'x' ? 'y' : 'x', len = axis === 'x' ? t.length : t.width, o = mid(t, other);
    const at = (u: number) => axis === 'x' ? new THREE.Vector3(t.x + p, t.y + u, H) : new THREE.Vector3(t.x + u, t.y + p, H);
    this.handles.push({ id: `divider-${t.id}-${axis}-${i}`, kind: 'divider', axis, index: i, tileId: t.id, a: at(s.wall), b: at(len - s.wall), width: s.wall, probe: at(o) });
   });
  }
  for (const sp of activeSpaces) {
   for (const axis of ['x', 'y'] as const) {
    const isX = axis === 'x';
    spaceDividerCoords(sp, axis).forEach((pos, i) => {
     const hits = sp.tiles.filter(t => isX ? pos >= t.x - 0.1 && pos <= t.x + t.width + 0.1 : pos >= t.y - 0.1 && pos <= t.y + t.length + 0.1);
     const spanTiles = hits.length ? hits : sp.tiles;
     const v0 = Math.min(...spanTiles.map(t => isX ? t.y : t.x));
     const v1 = Math.max(...spanTiles.map(t => isX ? t.y + t.length : t.x + t.width));
     const at = (v: number) => isX ? new THREE.Vector3(pos, v, H) : new THREE.Vector3(v, pos, H);
     this.handles.push({ id: `space-divider-${sp.id}-${axis}-${i}`, kind: 'space-divider', axis, index: i, spaceId: sp.id, a: at(v0 + s.wall), b: at(v1 - s.wall), width: s.wall, probe: at((v0 + v1) / 2) });
    });
   }
  }
  for (const h of this.handles) for (const spot of h.spots ?? [undefined]) { const m = new THREE.Mesh(this.pickBox, this.pickMaterial); m.userData = { handle: h, spot }; this.picks.add(m); }
  if (this.hover) this.hover = this.handles.find(h => h.id === this.hover!.id);
 }
 /** Resize the whole thing: the four sides of the drawer or shelf, and the upper ends of the two height lines. */
 private sizeHandles(): Handle[] {
  const { settings: s, showDrawer, dimensions, view, levels = [], activeLevel = 0 } = this.input!, V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z), out: Handle[] = [];
  const { width: w, length: l, clearance: c } = s, shelf = s.place === 'shelf', t = this.drawerWall, off = Math.max(8, this.span * 0.07), over = off * 0.18;
  const H = levels.length ? totalStackHeight(levels) : s.height, z = !showDrawer ? this.activeTopZ() : shelf ? 0 : s.drawerHeight;
  for (const axis of ['x', 'y'] as const) for (const side of [0, 1] as const) {
   const isX = axis === 'x', size = isX ? w : l, other = isX ? l : w, end = side ? size : 0, u = showDrawer ? end + (side ? t : -t) / 2 : end + (side ? -1 : 1) * (c + s.wall / 2);
   const at = (v: number) => isX ? V(u, v, z) : V(v, u, z), a = at(0), b = at(other), spots: Segment[] = [];
   // Without the drawer the outer walls of the trays stand for it, except where they resize their own layer.
   if (showDrawer || !activeLevel) spots.push([a, b]);
   if (dimensions) spots.push(isX ? [V(end, -off - over, 0), V(end, -off * 0.6, 0)] : [V(w + off * 0.6, end, 0), V(w + off + over, end, 0)]);
   if (spots.length) out.push({ id: `size-${axis}-${side}`, kind: 'size', of: isX ? 'width' : 'length', axis, index: side, a, b, width: showDrawer ? t : s.wall, probe: at(other / 2), spots, grip: side === 1 && spots[0][0] === a });
  }
  if (dimensions && view !== 'top') {
   const top = (of: SizeOf, x: number, y: number, h: number): Handle => ({ id: `size-${of}`, kind: 'size', of, axis: 'x', index: 1, a: V(x, y, h), b: V(x, y, h), width: over, probe: V(x, y, h), spots: [[V(x, y, h * 0.72), V(x, y, h + over)]] });
   out.push(top('height', w - c, c - off * 0.55, H));
   if (showDrawer && !shelf && s.drawerHeight > 0) out.push(top('drawer', -t - off * 0.7, -t, s.drawerHeight));
  }
  return out;
 }
 /** Currently selected interior divider handle on the active level, if any. */
 private selectedDividerHandle(): Handle | undefined {
  const sel = this.input?.selectedElement;
  if (!sel || (sel.kind !== 'divider' && sel.kind !== 'space-divider') || sel.level !== (this.input?.activeLevel ?? 0)) return undefined;
  return this.handles.find(h => h.kind === sel.kind && h.axis === sel.axis && h.index === sel.index && (sel.kind === 'divider' ? h.tileId === sel.tileId : h.spaceId === sel.spaceId));
 }
 /** Classify a click on a tray mesh into an outer wall, shared seam wall, or floor element. */
 private pickTileElement(hit: THREE.Intersection): ElementSelection | null {
  if (!this.input || this.input.exploded) return null;
  const tileId = hit.object.userData.tileId as string | undefined;
  const level = (hit.object.userData.level as number | undefined) ?? 0;
  const tile = this.input.tiles.find(t => t.id === tileId && (t.level ?? 0) === level);
  if (!tile) return null;
  const s = this.input.settings, ts = tileSettings(tile, s);
  const isBottomless = !!ts.bottomless, base = isBottomless ? 0 : ts.base;
  const lx = hit.point.x - hit.object.position.x, ly = hit.point.y - hit.object.position.y, lz = hit.point.z - hit.object.position.z;
  const W = tile.width, L = tile.length, nz = hit.face ? Math.abs(hit.face.normal.z) : 0;
  const removed = new Set(tile.layout.openWalls || []);
  const hasWall = (side: Side) => !tile.openEdges?.[side] && (!!tile.edges?.[side] || !removed.has(side));
  const dists: [Side, number][] = [
   ['left', hasWall('left') ? Math.abs(lx) : Infinity],
   ['right', hasWall('right') ? Math.abs(W - lx) : Infinity],
   ['front', hasWall('front') ? Math.abs(ly) : Infinity],
   ['back', hasWall('back') ? Math.abs(L - ly) : Infinity],
  ];
  dists.sort((a, b) => a[1] - b[1]);
  const [bestSide, bestDist] = dists[0];
  const wallBand = Math.max(s.wall + 2.5, 8 * this.worldPerPixel());
  const flatFloorHit = !isBottomless && lz <= base + 0.8 && nz > 0.75 && bestDist > s.wall + 0.6;
  if (!flatFloorHit && bestDist <= wallBand && (lz > base + 0.8 || bestDist <= s.wall + 0.8)) {
   if (tile.edges?.[bestSide]) {
    const seam = bestSide === 'left' ? seamKey('x', tile.row, tile.column - 1)
     : bestSide === 'right' ? seamKey('x', tile.row, tile.column)
      : bestSide === 'front' ? seamKey('y', tile.row - 1, tile.column)
       : seamKey('y', tile.row, tile.column);
    return { kind: 'seam-wall', tileId: tile.id, side: bestSide, seam, level };
   }
   return { kind: 'outer-wall', tileId: tile.id, side: bestSide, level };
  }
  if (!isBottomless && lz <= base + 2.2) return { kind: 'floor', tileId: tile.id, level };
  return null;
 }
 /** Resolve a non-drag click on a seam handle into the specific shared wall between the two adjacent cells under the pointer. */
 private pickSeamWall(handle: Handle, e: PointerEvent): Extract<ElementSelection, { kind: 'seam-wall' }> | null {
  if (!this.input || handle.kind !== 'seam') return null;
  const at = this.planeAt(e); if (!at) return null;
  const s = this.input.settings, lv = this.input.activeLevel ?? 0, tiles = this.activeTiles(), isX = handle.axis === 'x';
  const seamCoord = isX ? handle.a.x : handle.a.y;
  const side: Side = isX ? 'right' : 'back';
  const match = tiles.find(t => {
   if (!t.edges?.[side] || t.openEdges?.[side]) return false;
   const edgePos = (isX ? t.x + t.width : t.y + t.length) + s.gap / 2;
   const spanLo = isX ? t.y : t.x, spanHi = spanLo + (isX ? t.length : t.width);
   const along = isX ? at.y : at.x;
   return Math.abs(edgePos - seamCoord) <= Math.max(2, s.gap + s.wall) && along >= spanLo - 2 && along <= spanHi + 2;
  });
  if (!match) return null;
  return { kind: 'seam-wall', tileId: match.id, side, seam: seamKey(handle.axis, match.row, match.column), level: lv };
 }

 // ── Picking ──
 private worldPerPixel() { return 2 * this.camera.position.distanceTo(this.controls.target) * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / Math.max(1, this.host.clientHeight); }
 private ray(e: { clientX: number; clientY: number }) { const r = this.host.getBoundingClientRect(); this.ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1); this.raycaster.setFromCamera(this.ndc, this.camera); }
 /** Handle under the pointer: invisible boxes on the wall tops, sized to at least a finger/cursor width on screen, not hidden behind a nearer tray. */
 private pick(e: PointerEvent): Handle | undefined {
  if (!this.handles.length || !this.input) return;
  const H = this.activeTopZ(), lvH = this.input.levels?.[this.input.activeLevel ?? 0]?.height ?? this.input.settings.height;
  const wpp = this.worldPerPixel(), px = e.pointerType === 'mouse' ? 6 : 14, depth = Math.max(lvH * 0.6, 2);
  for (const m of this.picks.children) {
   const h = m.userData.handle as Handle, spot = m.userData.spot as Segment | undefined, w = Math.max(h.width + 1, 2 * px * wpp), len = h.a.distanceTo(h.b);
   if (spot) { m.position.copy(spot[0]).add(spot[1]).multiplyScalar(0.5); m.scale.set(Math.max(w, Math.abs(spot[1].x - spot[0].x)), Math.max(w, Math.abs(spot[1].y - spot[0].y)), Math.max(w, Math.abs(spot[1].z - spot[0].z))); continue; }
   m.scale.set(h.axis === 'x' ? w : len, h.axis === 'x' ? len : w, depth + 1); m.position.copy(h.a).add(h.b).multiplyScalar(0.5); m.position.z = H + 1 - (depth + 1) / 2;
  }
  this.picks.updateMatrixWorld(true); this.ray(e);
  const hits = this.raycaster.intersectObjects(this.picks.children, false); if (!hits.length) return;
  const tray = this.raycaster.intersectObjects(this.meshes, false)[0], tol = 2 * px * wpp + this.input.settings.wall * 2;
  const open = hits.filter(hit => !tray || hit.distance <= tray.distance + tol), handle = (hit: THREE.Intersection) => hit.object.userData.handle as Handle;
  let best = open[0]; if (!best) return;
  // A layer that fills the drawer has its own edge right beside the drawer's: take the one the pointer is closer to.
  const off = (hit: THREE.Intersection) => this.raycaster.ray.distanceSqToSegment(handle(hit).a, handle(hit).b), outer = open.filter(hit => /^(edge|size)$/.test(handle(hit).kind));
  if (outer[0] === best && outer.some(hit => handle(hit).kind === 'edge')) best = outer.reduce((a, b) => off(b) < off(a) ? b : a);
  const spot = best.object.userData.spot as Segment | undefined; if (spot) this.grabZ = (spot[0].z + spot[1].z) / 2;
  return handle(best);
 }
 /** Pointer on the horizontal plane at the active level's top, drawer mm. */
 private planeAt(e: { clientX: number; clientY: number }) {
  this.ray(e); const p = new THREE.Vector3();
  return this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -this.activeTopZ()), p) ? p : undefined;
 }
 /** Pointer along a size handle's direction, mm: on the plane at height `z`, or up the handle's own vertical line. */
 private sizeAt(e: { clientX: number; clientY: number }, h: Handle, z: number): number | undefined {
  this.ray(e); const p = new THREE.Vector3(), plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -z);
  if (upright(h)) { const facing = this.camera.position.clone().sub(this.controls.target).setZ(0); if (facing.lengthSq() < 1e-9) return; plane.setFromNormalAndCoplanarPoint(facing.normalize(), h.a); }
  return this.raycaster.ray.intersectPlane(plane, p) ? upright(h) ? p.z : p[h.axis] : undefined;
 }
 private cursorFor(h: Handle) {
  if (upright(h)) return 'ns-resize';
  const a = h.probe.clone().project(this.camera), b = h.probe.clone().add(unit(h.axis).multiplyScalar(this.span * 0.05)).project(this.camera);
  return Math.abs((b.x - a.x) * this.camera.aspect) >= Math.abs(b.y - a.y) ? 'ew-resize' : 'ns-resize';
 }
 /** Tray under the pointer (hover highlights whatever a click would select, in blueprint). */
 private trayAt(e: PointerEvent) { this.ray(e); return this.trayHit()?.object.userData.tileKey as string | undefined; }
 /** The tray on the pointer's ray: its walls and bottom first, then the opening of one without a bottom. */
 private trayHit(): THREE.Intersection | undefined { return this.raycaster.intersectObjects(this.meshes, false)[0] ?? this.raycaster.intersectObjects(this.openings, false)[0]; }
 private unitKeysFor(tk: string | undefined): string[] {
  if (!tk || !this.input) return [];
  const [lvStr, id] = tk.split(':'), lv = Number(lvStr);
  const { tiles, printer, levels = [], activeLevel = 0, selected, selectedIds, selectedElement = null } = this.input, lvTiles = tiles.filter(t => (t.level ?? 0) === lv);
  const spaces = connectedSpaces(lvTiles, printer), groups = levels[lv]?.groups;
  // Exactly what a click here would select.
  const ids = lv === activeLevel ? clickSelection({ ids: selectedIds ?? [selected], part: selectedElement }, { id, part: null }, spaces, groups).ids : groupIds(id, spaces, groups);
  return ids.map(tid => `${lv}:${tid}`);
 }
 private setHoverTile(id: string | undefined) {
  const next = this.unitKeysFor(id);
  if (next.length === this.hoverKeys.length && next.every((k, i) => k === this.hoverKeys[i])) return;
  const m = this.trays.userData.edges as { edge: THREE.Material; hoverEdge: THREE.Material } | undefined;
  const apply = (keys: string[], mat: THREE.Material | undefined) => {
   if (!mat) return;
   for (const k of keys) {
    const l = this.lines.get(k);
    if (l && !l.userData.selected) { l.material = mat; for (const c of l.children) (c as THREE.LineSegments).material = mat; }
   }
  };
  apply(this.hoverKeys, m?.edge);
  this.hoverKeys = next;
  apply(next, m?.hoverEdge);
 }
 private setHover(h: Handle | undefined) {
  if (h?.id === this.hover?.id) return;
  this.hover = h; this.renderer.domElement.style.cursor = h ? this.cursorFor(h) : '';
  this.drawOverlay();
 }

 // ── Pointer ──
 private onDown(e: PointerEvent) {
  this.down = { x: e.clientX, y: e.clientY, handled: false };
  if (this.drag || e.button !== 0 || !this.input?.editable || this.input.exploded) return;
  const h = this.pick(e); if (!h) return;
  if (h.kind === 'size') {
   if (this.holdSize(h, e, this.grabZ)) { e.stopPropagation(); e.preventDefault(); this.down.handled = true; }
   return;
  }
  const at = this.planeAt(e); if (!at) return;
  e.stopPropagation(); e.preventDefault(); this.down.handled = true;
  const { settings: s, printer, selected } = this.input, { frame, rz } = this.activeGrid(), tiles = this.activeTiles(), ctx = this.hooks.context(), coord = h.axis === 'x' ? at.x : at.y;
  let origin: number, start: number[] = [], tile: Tile | undefined, space: MergedSpace | undefined, select: string | undefined;
  if (h.kind === 'seam') {
   start = h.axis === 'x' ? rz.zonesX : rz.zonesY; origin = seamAt(s, start, h.index) + (h.axis === 'x' ? frame.dx : frame.dy);
   // Keep the selection when it is inside one of the two zones being resized; otherwise pick a tray in the zone.
   const zKey = h.axis === 'x' ? 'zoneCol' : 'zoneRow', other = h.axis === 'x' ? at.y : at.x, cur = tiles.find(t => t.id === selected);
   if (!cur || ((cur[zKey] ?? cur[h.axis === 'x' ? 'column' : 'row']) !== h.index && (cur[zKey] ?? cur[h.axis === 'x' ? 'column' : 'row']) !== h.index + 1)) {
    select = (tiles.find(t => (t[zKey] ?? t[h.axis === 'x' ? 'column' : 'row']) === h.index && (h.axis === 'x' ? other >= t.y && other <= t.y + t.length : other >= t.x && other <= t.x + t.width)) || tiles.find(t => (t[zKey] ?? t[h.axis === 'x' ? 'column' : 'row']) === h.index))?.id;
   }
  } else if (h.kind === 'joint') {
   const js = rz.jointSeams.find(j => j.axis === h.axis && j.zoneIndex === h.zoneIndex && j.splitIndex === h.index);
   if (!js) return;
   start = [...js.pieces]; origin = js.position + (h.axis === 'x' ? frame.dx : frame.dy);
  } else if (h.kind === 'edge') {
   origin = h.axis === 'x' ? h.a.x : h.a.y;
  } else if (h.kind === 'space-divider') {
   space = connectedSpaces(tiles, printer).find(sp => sp.id === h.spaceId);
   if (!space) return;
   origin = spaceDividerCoords(space, h.axis)[h.index];
   if (!Number.isFinite(origin)) return;
   select = space.tileIds[0];
  } else {
   tile = tiles.find(t => t.id === h.tileId)!; origin = (h.axis === 'x' ? tile.x : tile.y) + dividerPositions(tile, h.axis)[h.index]; select = tile.id;
  }
  this.hold(e, { handle: h, grab: coord - origin, origin, ctx, start, select: select !== selected ? select : undefined, tile, space });
 }
 /** Start a resize at the pointer. */
 private holdSize(h: Handle, e: Pointer, z: number): boolean {
  const grab = this.sizeAt(e, h, z); if (grab === undefined) return false;
  const ctx = this.hooks.context(), key = h.of as 'width' | 'length';
  this.easing = 0; this.slide = h.index || upright(h) ? undefined : { key, axis: h.axis, from: this.input!.settings[key], by: 0 };
  this.hold(e, { handle: h, grab, origin: 0, ctx, start: [], size: { from: startSize(ctx, h.of!), z, x: e.clientX, y: e.clientY } });
  return true;
 }
 /** The figure of a size was pulled: carry on as if its arrow had been. `down` is where the press began. */
 pull(of: SizeOf, down: Pointer) {
  const h = !this.drag && this.input?.editable && !this.input.exploded ? this.handles.find(x => x.of === of && x.index === 1) : undefined;
  if (h) this.holdSize(h, down, 0);
 }
 private hold(e: Pointer, drag: Omit<Drag, 'pointerId' | 'committed' | 'cursor' | 'last'>) {
  const cursor = this.cursorFor(drag.handle);
  this.drag = { ...drag, pointerId: e.pointerId, committed: '', cursor, last: { x: e.clientX, y: e.clientY } };
  try { this.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
  this.controls.enabled = false; this.hover = drag.handle; this.renderer.domElement.style.cursor = cursor; document.documentElement.style.cursor = cursor;
  this.hooks.begin();
  this.drawOverlay();
 }
 private onMove(e: PointerEvent) {
  const d = this.drag;
  if (d) { if (e.pointerId === d.pointerId) { d.last = { x: e.clientX, y: e.clientY }; d.pending = { ...d.last, shiftKey: e.shiftKey, altKey: e.altKey }; } return; }
  if (e.buttons || e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
  this.hoverPending = e;
 }
 private onUp(e: PointerEvent) {
  const d = this.drag, down = this.down; this.down = undefined;
  if (d) {
   if (e.pointerId !== d.pointerId) return;
   if (d.pending) this.step();
   const plan = d.plan, over = plan && (plan.errors[0] || plan.errors[1]) && plan.limit;
   const wasClick = !!down && Math.hypot(e.clientX - down.x, e.clientY - down.y) <= 5 && !d.committed;
   this.finish();
   if (over) { this.lastLimit = { kind: over.kind, label: over.label, message: over.message }; this.hooks.limited(over.message); } else this.lastLimit = undefined;
   this.hooks.end(true);
   if (wasClick) this.click(e, d.handle);
   return;
  }
  if (!down || down.handled || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
  this.click(e);
 }
 /** Report a click: the module and the part under the pointer (a wall top is a handle, which knows its part exactly). */
 private click(e: PointerEvent, handle?: Handle) {
  const lv = this.input?.activeLevel ?? 0; this.ray(e);
  const hit = this.trayHit(), hitId = hit?.object.userData.tileId as string | undefined, onLayer = hit?.object.userData.level === lv;
  let id: string | undefined, level = lv, part: ElementSelection | null = null;
  if (handle?.kind === 'divider') { id = handle.tileId; part = { kind: 'divider', axis: handle.axis, index: handle.index, tileId: handle.tileId!, level: lv }; }
  else if (handle?.kind === 'space-divider') {
   const ids = connectedSpaces(this.activeTiles(), this.input!.printer).find(sp => sp.id === handle.spaceId)?.tileIds ?? [];
   id = ids.find(x => onLayer && x === hitId) ?? ids[0]; part = { kind: 'space-divider', axis: handle.axis, index: handle.index, spaceId: handle.spaceId!, level: lv };
  } else if (handle?.kind === 'seam') { const wall = this.pickSeamWall(handle, e); if (wall) { id = onLayer ? hitId : wall.tileId; part = wall; } }
  if (!id && hit) { id = hitId; level = hit.object.userData.level ?? 0; part = this.pickTileElement(hit); }
  if (!id) { this.lastClick = undefined; this.hooks.pick(null); return; }
  const command = e.metaKey || e.ctrlKey, key = `${level}:${id}`, prev = this.lastClick;
  const deeper = !e.shiftKey && !command && !!prev && prev.key === key && e.timeStamp - prev.at < 500 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= 8;
  this.lastClick = deeper ? undefined : { x: e.clientX, y: e.clientY, at: e.timeStamp, key };
  this.hooks.pick({ id, level, part, additive: e.shiftKey || command, direct: e.shiftKey && command, deeper });
 }
 /** Shift / Alt pressed or released mid-drag: plan again at the last pointer position with the new snap mode. */
 private modifier(e: KeyboardEvent) {
  const d = this.drag; if (!d || (e.key !== 'Shift' && e.key !== 'Alt')) return;
  if (e.key === 'Alt') e.preventDefault(); // keep the browser menu from taking focus
  d.pending = { ...d.last, shiftKey: e.shiftKey, altKey: e.altKey };
 }
 private finish() {
  const d = this.drag; if (!d) return;
  this.drag = undefined; this.controls.enabled = true; document.documentElement.style.cursor = '';
  try { this.renderer.domElement.releasePointerCapture(d.pointerId); } catch { /* already released */ }
  this.chips = [];
  if (d.handle.kind === 'size' && d.plan) {
   const to = (d.plan as SizePlan).size; if (this.auto) this.easing = performance.now();
   if (this.slide) { this.slide.to = to; if (this.input?.settings[this.slide.key] === to || !d.committed) this.slide = undefined; }
  }
  this.drawOverlay();
 }
 /** Esc / pointer cancel: revert the whole drag. */
 cancel() {
  const s = this.slide; if (!this.drag) return;
  if (s) { this.camera.position[s.axis] -= s.by; this.controls.target[s.axis] -= s.by; }
  this.slide = undefined; this.finish(); this.hooks.end(false);
 }
 /** One rAF-throttled drag step: plan against the drag-start design, commit only the valid value when it changes. */
 private step() {
  const d = this.drag!, e = d.pending!; d.pending = undefined;
  if (d.size) {
   const from = d.size.from, q = this.sizeAt({ clientX: e.x, clientY: e.y }, d.handle, d.size.z);
   // A click may tremble: it takes a real move to start.
   if (q === undefined || !d.committed && Math.hypot(e.x - d.size.x, e.y - d.size.y) <= 3) return;
   const want = from + (this.slide ? d.grab - (q - this.slide.by) : q - d.grab), plan = d.plan = planSize(d.ctx, d.handle.of!, snapTo(want, sizeStep(e))), key = String(plan.size);
   if (key !== d.committed && (d.committed || plan.size !== from)) { d.committed = key; this.hooks.setSize?.(plan.design); }
   this.drawOverlay(); return;
  }
  const at = this.planeAt({ clientX: e.x, clientY: e.y }); if (!at) return;
  const h = d.handle, pos = (h.axis === 'x' ? at.x : at.y) - d.grab, stepMm = snapStep(e), before = d.committed;
  if (h.kind === 'seam') {
   const a = d.start[h.index], delta = stepMm ? snapTo(a + pos - d.origin, stepMm) - a : pos - d.origin;
   const plan = d.plan = planZoneSeam(d.ctx, h.axis, h.index, d.start, delta), key = plan.sizes.join(',');
   if (key !== d.committed) { d.committed = key; this.hooks.setSizes(h.axis, plan.sizes); }
  } else if (h.kind === 'joint') {
   const a = d.start[h.index], delta = stepMm ? snapTo(a + pos - d.origin, stepMm) - a : pos - d.origin;
   const plan = d.plan = planJointSeam(d.ctx, h.axis, h.zoneIndex!, h.index, d.start, delta), key = plan.fractions.map(v => v.toFixed(6)).join(',');
   if (key !== d.committed) { d.committed = key; this.hooks.setJointSplit?.(`${h.axis}:${h.zoneIndex!}`, plan.fractions); }
  } else if (h.kind === 'edge') {
   // Snap the outer face, measured from the drawer's usable area.
   const u = d.origin - this.input!.settings.clearance + (h.index ? 1 : -1) * this.input!.settings.wall / 2, delta = stepMm ? snapTo(u + pos - d.origin, stepMm) - u : pos - d.origin;
   const plan = d.plan = planLayerEdge(d.ctx, h.axis, h.index as 0 | 1, delta), key = JSON.stringify(plan.span);
   if ((Math.abs(delta) > 1e-6 || d.committed) && key !== d.committed) { d.committed = key; this.hooks.setFootprint?.(plan.grid); }
  } else if (h.kind === 'space-divider') {
   const sp = d.space!, isX = h.axis === 'x';
   const u0 = Math.min(...sp.tiles.map(t => isX ? t.x : t.y));
   const target = stepMm ? u0 + snapTo(pos - u0, stepMm) : pos;
   const plan = d.plan = planSpaceDivider(d.ctx, sp, h.axis, h.index, target), key = JSON.stringify(plan.layouts);
   if (key !== d.committed) { d.committed = key; this.hooks.setSpaceLayouts?.(plan.layouts, sp.tiles[0]?.level ?? 0); }
  } else {
   const t = d.tile!, size = h.axis === 'x' ? t.width : t.length, local = pos - (h.axis === 'x' ? t.x : t.y);
   const plan = d.plan = planDivider(d.ctx, t, h.axis, h.index, (stepMm ? snapTo(local, stepMm) : local) / size), key = String(plan.fraction);
   if (key !== d.committed) { d.committed = key; this.hooks.setLayout(t.id, plan.layout, t.level ?? 0); }
  }
  if (!before && d.committed && d.select) this.hooks.select(d.select, this.input?.activeLevel ?? 0);
  this.drawOverlay();
 }

 // ── Overlay: handle highlight, ghost, limit markers, dimension callouts ──
 // Geometry is rebuilt each step; every material comes from the cache (no shader recompiles while dragging).
 private drawOverlay() {
  clear(this.overlay); this.chips = [];
  if (!this.input) return;
  const { settings: s } = this.input, C = this.C, H = this.activeTopZ(), top = H + 0.35;
  const bar = (a: THREE.Vector3, b: THREE.Vector3, axis: Axis, width: number, color: number, opacity = 0.95) => {
   const len = a.distanceTo(b), m = new THREE.Mesh(new THREE.BoxGeometry(axis === 'x' ? width : len, axis === 'x' ? len : width, 0.5), this.basic(color, opacity, false));
   m.position.copy(a).add(b).multiplyScalar(0.5); m.position.z = top; m.renderOrder = 12; this.overlay.add(m);
  };
  const wallHighlight = (cx: number, cy: number, z0: number, z1: number, wx: number, wy: number, color: number, opacity = 0.28) => {
   const h = Math.max(0.5, z1 - z0);
   const box = new THREE.BoxGeometry(wx, wy, h);
   const fill = new THREE.Mesh(box, this.basic(color, opacity, false));
   fill.position.set(cx, cy, z0 + h / 2); fill.renderOrder = 11; this.overlay.add(fill);
   const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), this.lineMat(color, 0.95, false));
   edges.position.copy(fill.position); edges.renderOrder = 13; this.overlay.add(edges);
  };
  const d = this.drag, selEl = d || this.input.exploded ? null : (this.input.selectedElement ?? null);
  const sel = d ? undefined : this.selectedDividerHandle(), h = d?.handle || this.hover, wpp = this.worldPerPixel();
  if (!h && !sel && !selEl) return;
  const thick = (x: number) => Math.max(x, 3 * wpp);
  if (h?.kind === 'size') this.drawSize(this.handles.find(x => x.id === h.id) ?? h, d?.plan as SizePlan | undefined, wallHighlight, thick(1));
  if (d?.size) return;
  if (!d?.plan) {
   if (sel) {
    const lv = this.input.levels?.[this.input.activeLevel ?? 0], z0 = lv?.baseZ ?? 0;
    const len = sel.a.distanceTo(sel.b), mid = sel.a.clone().add(sel.b).multiplyScalar(0.5);
    const w = Math.max(s.wall + 0.5, 3 * wpp);
    wallHighlight(mid.x, mid.y, z0, H, sel.axis === 'x' ? w : len, sel.axis === 'x' ? len : w, C.danger);
   } else if (selEl && (selEl.kind === 'outer-wall' || selEl.kind === 'seam-wall' || selEl.kind === 'floor') && selEl.level === (this.input.activeLevel ?? 0)) {
    const t = this.activeTiles().find(x => x.id === selEl.tileId);
    if (t) {
     const z0 = t.z ?? 0, z1 = z0 + (t.height ?? s.height), ts = tileSettings(t, s);
     if (selEl.kind === 'floor' && !ts.bottomless) {
      const w = Math.max(1, t.width - 2 * s.wall), l = Math.max(1, t.length - 2 * s.wall);
      wallHighlight(t.x + t.width / 2, t.y + t.length / 2, z0, z0 + Math.max(ts.base, 0.6) + 0.25, w, l, C.danger);
     } else if (selEl.kind === 'outer-wall' || selEl.kind === 'seam-wall') {
      const w = Math.max(s.wall + (selEl.kind === 'seam-wall' ? s.gap + s.wall : 0.6), 3 * wpp);
      const sd = selEl.side;
      if (sd === 'left') wallHighlight(t.x + (selEl.kind === 'seam-wall' ? -s.gap / 2 : s.wall / 2), t.y + t.length / 2, z0, z1, w, t.length, C.danger);
      else if (sd === 'right') wallHighlight(t.x + t.width + (selEl.kind === 'seam-wall' ? s.gap / 2 : -s.wall / 2), t.y + t.length / 2, z0, z1, w, t.length, C.danger);
      else if (sd === 'front') wallHighlight(t.x + t.width / 2, t.y + (selEl.kind === 'seam-wall' ? -s.gap / 2 : s.wall / 2), z0, z1, t.width, w, C.danger);
      else wallHighlight(t.x + t.width / 2, t.y + t.length + (selEl.kind === 'seam-wall' ? s.gap / 2 : -s.wall / 2), z0, z1, t.width, w, C.danger);
     }
    }
   }
   if (h && h.kind !== 'size' && (!sel || h.id !== sel.id)) bar(h.a, h.b, h.axis, thick(h.width), C.signal, d ? 1 : 0.85);
   return;
  }
  if (!h || isSize(d.plan)) return;
  const { frame } = this.activeGrid(), low = this.input.levels?.[this.input.activeLevel ?? 0]?.baseZ ?? 0, shift = h.axis === 'x' ? frame.dx : frame.dy;
  /** The layer's extent across the drag axis. */
  const across: [number, number] = h.axis === 'x' ? [s.clearance + frame.dy, s.clearance + frame.dy + frame.length] : [s.clearance + frame.dx, s.clearance + frame.dx + frame.width];
  const plan = d.plan, danger = C.danger, off = Math.max(8, this.span * 0.045), dash = Math.max(2, Math.round(this.span / 120));
  // In-plane helpers: u runs along the drag axis, v across it.
  const P = (u: number, v: number, z = top) => h.axis === 'x' ? new THREE.Vector3(u, v, z) : new THREE.Vector3(v, u, z);
  const line = (pts: THREE.Vector3[], color: number, opacity = 0.95, dashed_ = false) => {
   const g = new THREE.BufferGeometry().setFromPoints(pts), o = new THREE.Line(g, dashed_ ? this.dashMat(color, opacity, dash) : this.lineMat(color, opacity, false));
   if (dashed_) o.computeLineDistances(); o.renderOrder = 13; this.overlay.add(o);
  };
  const ghost = (u0: number, u1: number, v0: number, v1: number) => {
   if (u1 - u0 < 0.2) return;
   const tall = Math.max(0.5, H - low), box = new THREE.BoxGeometry(...(h.axis === 'x' ? [u1 - u0, v1 - v0, tall] : [v1 - v0, u1 - u0, tall]) as [number, number, number]), c = P((u0 + u1) / 2, (v0 + v1) / 2, low + tall / 2);
   const fillMesh = new THREE.Mesh(box, this.basic(danger, 0.06)); fillMesh.position.copy(c); fillMesh.renderOrder = 11; this.overlay.add(fillMesh);
   const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), this.lineMat(danger, 0.9, false)); edges.position.copy(c); edges.renderOrder = 13; this.overlay.add(edges);
  };
  /** Dimension line between u0 and u1 at v (extension lines from vFrom); `chip` adds its callout. */
  const dim = (u0: number, u1: number, v: number, vFrom: number, text: string, error: string | undefined, chip: boolean) => {
   const color = error ? danger : C.blueprint, tick = off * 0.18, ext = v + Math.sign(v - vFrom) * tick;
   line([P(u0, v), P(u1, v)], color); line([P(u0, vFrom), P(u0, ext)], color, 0.6); line([P(u1, vFrom), P(u1, ext)], color, 0.6);
   const along = P(1, v).sub(P(0, v)), n = new THREE.Vector3(0, 0, 1);
   if (Math.abs(u1 - u0) > tick * 2.6) for (const [u, sgn] of [[Math.min(u0, u1), -1], [Math.max(u0, u1), 1]] as const) { const m = new THREE.Mesh(arrowGeometry(P(u, v), along.clone().multiplyScalar(sgn), n, tick * 1.1, tick * 0.34), this.basic(color, 1, false)); m.renderOrder = 13; this.overlay.add(m); }
   if (chip) this.chips.push({ text: error ? `${text} — ${error}` : text, tone: error ? 'error' : 'ok', at: P((u0 + u1) / 2, v) });
  };
  /** Limit marker; each tag steps further out so two never overlap. */
  const mark = (u: number, v0: number, v1: number, label: string, k: number) => { line([P(u, v0, top), P(u, v1, top)], danger, 1, true); line([P(u, v0, low + 0.2), P(u, v1, low + 0.2)], danger, 0.7, true); line([P(u, v1, low + 0.2), P(u, v1, top)], danger, 0.7, true); this.chips.push({ text: label, tone: 'mark', at: P(u, v1 + off * (0.35 + 0.8 * k), top) }); };
  // Within the limits both spans get a callout; past a limit only the span that hit it does (one red callout).
  const over = !!(plan.errors[0] || plan.errors[1]), side = plan.limit?.side ?? (plan.errors[0] ? 0 : 1), callout = (i: 0 | 1) => !over || i === side;
  const mm = (n: number) => `${fmt(Math.max(0, n))} mm`;
  if (isSeam(plan)) {
   const i = h.index, sizes = plan.sizes, startU = moduleStart(s, d.start, i) + shift, seam = seamAt(s, sizes, i) + shift, req = plan.requested, reqSeam = startU + req[0] + s.gap / 2;
   const [v0, v1] = across;
   const rows = this.activeTiles().filter(t => (h.axis === 'x' ? t.zoneCol ?? t.column : t.zoneRow ?? t.row) === i);
   const spans = rows.map(t => h.axis === 'x' ? [t.y, t.y + t.length] : [t.x, t.x + t.width]);
   if (plan.errors[0]) for (const [a, b] of spans) ghost(startU, startU + Math.max(0, req[0]), a, b);
   if (plan.errors[1]) for (const [a, b] of spans) ghost(reqSeam + s.gap / 2, reqSeam + s.gap / 2 + Math.max(0, req[1]), a, b);
   bar(P(seam, v0), P(seam, v1), h.axis, thick(h.width), C.signal);
   if (over) line([P(reqSeam, v0 - off * 0.5), P(reqSeam, v1)], danger, 0.9, true);
   plan.marks.forEach((m, k) => mark(d.origin + m.at, v0 - off * 1.4, v1 + off * 0.3, m.label, k));
   const v = v0 - off, e0 = plan.errors[0], e1 = plan.errors[1];
   const lbl0 = plan.notes?.[0] && !e0 ? `${mm(req[0])} · ${plan.notes[0]}` : mm(req[0]);
   const lbl1 = plan.notes?.[1] && !e1 ? `${mm(req[1])} · ${plan.notes[1]}` : mm(req[1]);
   dim(startU, startU + Math.max(0, req[0]), v, v0, lbl0, e0, callout(0));
   dim(reqSeam + s.gap / 2, reqSeam + s.gap / 2 + Math.max(0, req[1]), v, v0, lbl1, e1, callout(1));
  } else if (isJoint(plan)) {
   const i = h.index;
   let startU = h.zoneStart ?? s.clearance;
   for (let j = 0; j < i; j++) startU += d.start[j] + s.gap;
   const seam = startU + plan.sizes[i] + s.gap / 2, req = plan.requested, reqSeam = startU + req[0] + s.gap / 2;
   const [v0, v1] = across;
   if (plan.errors[0]) ghost(startU, startU + Math.max(0, req[0]), v0, v1);
   if (plan.errors[1]) ghost(reqSeam + s.gap / 2, reqSeam + s.gap / 2 + Math.max(0, req[1]), v0, v1);
   bar(P(seam, v0), P(seam, v1), h.axis, thick(h.width), C.blueprint);
   line([P(seam, v0, 0.3), P(seam, v1, 0.3)], C.blueprint, 0.85, true);
   if (over) line([P(reqSeam, v0 - off * 0.5), P(reqSeam, v1)], danger, 0.9, true);
   plan.marks.forEach((m, k) => mark(d.origin + m.at, v0 - off * 1.4, v1 + off * 0.3, m.label, k));
   const v = v0 - off, e0 = plan.errors[0], e1 = plan.errors[1];
   dim(startU, startU + Math.max(0, req[0]), v, v0, `Piece ${i + 1}: ${mm(req[0])}`, e0, callout(0));
   dim(reqSeam + s.gap / 2, reqSeam + s.gap / 2 + Math.max(0, req[1]), v, v0, `Piece ${i + 2}: ${mm(req[1])}`, e1, callout(1));
  } else if (isEdge(plan)) {
   const [u0, u1] = plan.span, [v0, v1] = across, error = plan.errors[0], v = v0 - off, edge = h.index ? u1 : u0;
   bar(P(edge, v0), P(edge, v1), h.axis, thick(s.wall), C.signal);
   if (error) line([P(plan.requested, v0 - off * 0.5), P(plan.requested, v1)], danger, 0.9, true);
   plan.marks.forEach((m, k) => mark(d.origin + m.at, v0 - off * 1.4, v1 + off * 0.3, m.label, k));
   dim(u0, u1, v, v0, `Layer ${(this.input.activeLevel ?? 0) + 1}: ${mm(u1 - u0)}`, error, true);
  } else if (isSpaceDivider(plan)) {
   const sp = d.space!, isX = h.axis === 'x';
   const v0 = Math.min(...sp.tiles.map(t => isX ? t.y : t.x));
   const v1 = Math.max(...sp.tiles.map(t => isX ? t.y + t.length : t.x + t.width));
   const [prevB, nextB] = plan.bounds;
   const u0 = Math.min(...sp.tiles.map(t => isX ? t.x : t.y));
   const u1 = Math.max(...sp.tiles.map(t => isX ? t.x + t.width : t.y + t.length));
   const leftFace = Math.abs(prevB - u0) < 1e-4 ? u0 + s.wall : prevB + s.wall / 2;
   const rightFace = Math.abs(nextB - u1) < 1e-4 ? u1 - s.wall : nextB - s.wall / 2;
   if (over) ghost(plan.requested - s.wall / 2, plan.requested + s.wall / 2, v0 + s.wall, v1 - s.wall);
   bar(P(plan.position, v0 + s.wall), P(plan.position, v1 - s.wall), h.axis, thick(s.wall), C.signal);
   plan.marks.forEach((m, j) => mark(m.at, v0 - off * 1.2, v1 + off * 0.2, m.label, j));
   const v = v0 - off * 0.7;
   dim(leftFace, Math.max(leftFace, plan.position - s.wall / 2), v, v0, mm(plan.openings[0]), plan.errors[0], callout(0));
   dim(plan.position + s.wall / 2, Math.max(plan.position + s.wall / 2, rightFace), v, v0, mm(plan.openings[1]), plan.errors[1], callout(1));
  } else {
   const t = d.tile!, size = h.axis === 'x' ? t.width : t.length, o = h.axis === 'x' ? t.x : t.y, f = flareOf(t, s);
   const [lo, hi] = h.axis === 'x' ? ['left', 'right'] as const : ['front', 'back'] as const;
   const fr = dividerFractions(t.layout, h.axis).map((v, k) => k === h.index ? plan.requested : v), b = [0, ...fr.map(v => v * size), size], open = openings(t, s, h.axis, fr), k = h.index, last = b.length - 2;
   const v0 = (h.axis === 'x' ? t.y : t.x), v1 = v0 + (h.axis === 'x' ? t.length : t.width);
   const face = (j: number, side: 0 | 1) => o + (side ? b[j + 1] - (j === last ? f.wall(hi) : s.wall / 2) : b[j] + (j === 0 ? f.wall(lo) : s.wall / 2));
   if (over) ghost(o + plan.requested * size - s.wall / 2, o + plan.requested * size + s.wall / 2, v0 + s.wall, v1 - s.wall);
   bar(P(o + plan.fraction * size, v0 + s.wall), P(o + plan.fraction * size, v1 - s.wall), h.axis, thick(s.wall), C.signal);
   plan.marks.forEach((m, j) => mark(o + m.at * size, v0 - off * 1.2, v1 + off * 0.2, m.label, j));
   const v = v0 - off * 0.7;
   dim(face(k, 0), Math.max(face(k, 0), face(k, 1)), v, v0, mm(open[k]), plan.errors[0], callout(0));
   dim(face(k + 1, 0), Math.max(face(k + 1, 0), face(k + 1, 1)), v, v0, mm(open[k + 1]), plan.errors[1], callout(1));
  }
 }

 /** What a size handle moves: the side of the drawer or shelf, or the rim that goes up and down. */
 private drawSize(h: Handle, plan: SizePlan | undefined, box: (cx: number, cy: number, z0: number, z1: number, wx: number, wy: number, color: number, opacity?: number) => void, line: number) {
  const { settings: s, showDrawer, dimensions, levels = [], activeLevel = 0 } = this.input!, { width: w, length: l, clearance: c } = s, color = this.C.signal, t = this.drawerWall, shelf = s.place === 'shelf';
  if (upright(h)) {
   // Around the top of the drawer, or of the trays.
   const z = h.a.z, o = h.of === 'drawer' ? t : -c, x0 = -o, x1 = w + o, y0 = -o, y1 = l + o, m = h.of === 'drawer' ? t : Math.max(line, s.wall);
   for (const x of [x0 + m / 2, x1 - m / 2]) box(x, (y0 + y1) / 2, z - line, z, m, y1 - y0, color);
   for (const y of [y0 + m / 2, y1 - m / 2]) box((x0 + x1) / 2, y, z - line, z, x1 - x0 - 2 * m, m, color);
  } else {
   const isX = h.axis === 'x', u = isX ? h.a.x : h.a.y, long = (isX ? l : w) + (showDrawer ? 2 * t : 0), mid = (isX ? l : w) / 2, m = Math.max(h.width, line), lv = levels[activeLevel];
   const [z0, z1] = !showDrawer ? [lv?.baseZ ?? 0, h.a.z] : shelf ? [-Math.max(10, Math.min(24, t * 2)), 0] : [0, h.a.z];
   box(isX ? u : mid, isX ? mid : u, z0, z1, isX ? m : long, isX ? long : m, color, 0.14);
  }
  const error = plan?.errors[0];
  if (plan && (error || !dimensions)) this.chips.push({ text: `${fmt(plan.size)} mm${error ? ` — ${error}` : ''}`, tone: error ? 'error' : 'ok', at: h.probe });
 }

 // ── Labels ──
 /** Millimeter rulers while looking straight down (redrawn only when something moved). */
 private rulers() {
  const canvas = this.hooks.rulers?.(); if (!canvas || !this.input) return;
  const { settings: s, view, theme } = this.input, cw = this.host.clientWidth, ch = this.host.clientHeight, v = new THREE.Vector3();
  const at = (x: number, y: number) => { v.set(x, y, 0).project(this.camera); return { x: (v.x + 1) / 2 * cw, y: (1 - v.y) / 2 * ch - canvas.offsetTop }; };
  const a = at(0, 0), b = at(s.width, s.length), c = at(s.width, 0), slack = Math.max(0.5, (b.x - a.x) * 0.001), ok = view === 'top' && b.x > a.x && a.y > b.y && Math.abs(c.y - a.y) < slack && Math.abs(c.x - b.x) < slack;
  if (canvas.hidden === ok) { canvas.hidden = !ok; this.rulerKey = ''; } if (!ok) return;
  const p = this.pointer && { x: this.pointer.x, y: this.pointer.y - canvas.offsetTop }, key = [a.x, a.y, b.x, b.y, p?.x ?? -1, p?.y ?? -1].map(n => n.toFixed(1)).join() + theme + s.width + s.length + document.fonts?.status + canvas.clientWidth + canvas.clientHeight;
  if (key === this.rulerKey) return; this.rulerKey = key;
  const css = (n: number) => `#${n.toString(16).padStart(6, '0')}`, C = this.C;
  drawRulers(canvas, { x0: a.x, x1: b.x, y0: a.y, y1: b.y, width: s.width, length: s.length, pointer: p }, { ink: css(C.ink), faint: css(C.inkFaint), rule: css(C.rule), paper: css(C.paper), accent: css(C.signal) });
 }
 private place() {
  const host = this.host, cw = host.clientWidth, ch = host.clientHeight, v = new THREE.Vector3(), labels = this.hooks.labels();
  /** Position a chip over a scene point; `keep` holds it inside the canvas (drag callouts must stay readable). */
  const put = (el: HTMLElement, at: THREE.Vector3, keep = false) => {
   v.copy(at).project(this.camera); let x = (v.x + 1) / 2 * cw, y = (1 - v.y) / 2 * ch;
   if (keep) { const hw = el.offsetWidth / 2 + 8, hh = el.offsetHeight / 2 + 8; x = Math.min(cw - hw, Math.max(hw, x)); y = Math.min(ch - hh, Math.max(hh, y)); }
   const visible = v.z < 1 && (keep || Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1); el.style.opacity = visible ? '' : '0'; el.style.pointerEvents = visible ? '' : 'none'; el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%)`;
  };
  // The drawer chips step aside while a drag shows its own dimensions. A resize works on them: its figure stands out.
  const sizing = this.drag?.handle.kind === 'size', active = (this.drag?.handle ?? this.hover)?.of;
  for (const name of ['width', 'length', 'height', 'drawer', 'bed'] as const) { const el = labels[name], at = this.anchors.find(([n]) => n === name)?.[1]; if (!el) continue; if (!at) { el.style.opacity = '0'; el.style.pointerEvents = 'none'; continue; } put(el, at); if (this.drag && !sizing && name !== 'bed') { el.style.opacity = '0'; el.style.pointerEvents = 'none'; } el.toggleAttribute('data-active', !!active && active === name); }
  this.dims.visible = !this.drag || sizing;
  const layer = this.hooks.callouts();
  if (layer) {
   while (this.chipEls.length < this.chips.length) { const el = document.createElement('div'); el.className = 'dim-chip mono drag-chip'; layer.appendChild(el); this.chipEls.push(el); }
   this.chipEls.forEach((el, i) => { const c = this.chips[i]; el.hidden = !c; if (!c) return; if (el.textContent !== c.text) el.textContent = c.text; el.dataset.tone = c.tone; put(el, c.at, true); });
   for (const h of this.handles) if (h.grip) {
    let el = this.gripEls.get(h.id);
    if (!el) { el = document.createElement('div'); el.className = 'size-grip'; el.setAttribute('aria-hidden', 'true'); el.innerHTML = '<svg viewBox="0 0 24 12" width="24" height="12"><path class="halo" d="M6 1 1 6l5 5M18 1l5 5-5 5M1 6h22"/><path d="M6 1 1 6l5 5M18 1l5 5-5 5M1 6h22"/></svg>'; layer.appendChild(el); this.gripEls.set(h.id, el); }
    put(el, h.probe); el.style.pointerEvents = 'none';
    const a = h.probe.clone().project(this.camera), b = h.probe.clone().add(unit(h.axis).multiplyScalar(this.span * 0.05)).project(this.camera);
    el.style.transform += ` rotate(${Math.atan2(-(b.y - a.y) * ch, (b.x - a.x) * cw).toFixed(3)}rad)`;
    el.toggleAttribute('data-active', (this.drag?.handle ?? this.hover)?.id === h.id);
   }
   for (const [id, el] of this.gripEls) el.hidden = !!this.drag && !sizing || !this.handles.some(h => h.id === id && h.grip);
   const showTags = !this.drag && this.plateTags.length > 0;
   while (this.plateTagEls.length < this.plateTags.length) { const el = document.createElement('div'); el.className = 'plate-3d-tag mono'; layer.appendChild(el); this.plateTagEls.push(el); }
   this.plateTagEls.forEach((el, i) => {
    const tag = showTags ? this.plateTags[i] : undefined;
    el.hidden = !tag;
    if (!tag) return;
    if (el.textContent !== tag.text) el.textContent = tag.text;
    el.dataset.selected = tag.selected ? 'true' : ''; el.dataset.weak = tag.weak ? 'true' : '';
    put(el, tag.at, false);
    el.style.pointerEvents = 'none';
   });
  }
  this.rulers();
  const svg = this.hooks.axes(); if (!svg) return; const q = this.camera.quaternion.clone().invert();
  (['x', 'y', 'z'] as const).forEach((a, i) => { v.set(+(i === 0), +(i === 1), +(i === 2)).applyQuaternion(q); const line = svg.querySelector<SVGLineElement>(`.ax-${a}`), text = svg.querySelector<SVGTextElement>(`.at-${a}`); line?.setAttribute('x2', String(28 + v.x * 18)); line?.setAttribute('y2', String(28 - v.y * 18)); text?.setAttribute('x', String(28 + v.x * 24)); text?.setAttribute('y', String(31 - v.y * 24)); });
 }

 // ── Dev test hook ──
 /** Every drag handle with its probe point in client (page) pixels. */
 handleScreens() {
  const r = this.host.getBoundingClientRect(), v = new THREE.Vector3();
  return this.handles.map(h => { v.copy(h.probe).project(this.camera); return { id: h.id, kind: h.kind, axis: h.axis, index: h.index, tileId: h.tileId, x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height, world: h.probe.toArray() }; });
 }
 /** A drawer-space point (mm) in client pixels. */
 /** Dev/test: place the camera (drawer mm), e.g. for close-ups. */
 look(eye: [number, number, number], at: [number, number, number]) { this.auto = false; this.camera.position.set(...eye); this.controls.target.set(...at); this.controls.update(); }
 project(x: number, y: number, z: number) { const r = this.host.getBoundingClientRect(), v = new THREE.Vector3(x, y, z).project(this.camera); return { x: r.left + (v.x + 1) / 2 * r.width, y: r.top + (1 - v.y) / 2 * r.height }; }
 testState() {
  const d = this.drag, p = d?.plan;
  return {
   hover: this.hover?.id, editable: !!this.input?.editable, exploded: !!this.input?.exploded, view: this.input?.view, auto: this.auto,
   camera: this.camera.position.toArray(), lastLimit: this.lastLimit,
   drag: d ? { handle: d.handle.id, requested: p?.requested, committed: p ? (isSeam(p) || isJoint(p) ? p.sizes : isEdge(p) ? p.span : isSpaceDivider(p) ? p.position : isSize(p) ? p.size : p.fraction) : undefined, errors: p?.errors, limit: p?.limit && { kind: p.limit.kind, label: p.limit.label, message: p.limit.message }, marks: p?.marks, overLimit: !!p && !!(p.errors[0] || p.errors[1]) } : null,
   chips: this.chips.map(c => ({ text: c.text, tone: c.tone })),
  };
 }

 dispose() {
  cancelAnimationFrame(this.frame); this.resize.disconnect(); this.cleanup.forEach(f => f()); this.controls.dispose();
  this.chipEls.forEach(el => el.remove());
  this.plateTagEls.forEach(el => el.remove()); this.gripEls.forEach(el => el.remove());
  clear(this.stage, true, true); clear(this.dims); clear(this.trays, false); clear(this.overlay);
  this.mats.forEach(m => m.dispose()); this.mats.clear();
  for (const e of this.cache.values()) { e.geometry.dispose(); e.edges.dispose(); e.land.dispose(); e.detail.dispose(); }
  for (const e of this.rodCache.values()) { e.geometry.dispose(); e.edges.dispose(); }
  this.pickBox.dispose(); this.pickMaterial.dispose(); this.key.shadow.map?.dispose();
  // Give the WebGL context back now: a page may hold about 16, and past that the browser drops the oldest one still in use.
  this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove();
 }
}

/** Flat filled arrowhead: tip at `tip`, pointing along `dir`, lying in the plane with normal `normal` (length a, half-width b). */
function arrowGeometry(tip: THREE.Vector3, dir: THREE.Vector3, normal: THREE.Vector3, a: number, b: number) {
 const d = dir.clone().normalize(), side = new THREE.Vector3().crossVectors(d, normal).normalize().multiplyScalar(b), base = tip.clone().sub(d.multiplyScalar(a));
 const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([...tip.toArray(), ...base.clone().add(side).toArray(), ...base.sub(side).toArray()], 3)); return g;
}
/** Drafting center line: long dash, gap, dot, gap (unit = dot length), as line segments along a polyline. */
function centerline(points: THREE.Vector3[], color: number, opacity: number, unit: number) {
 const pattern = [8 * unit, 2 * unit, unit, 2 * unit], out: number[] = [], d = new THREE.Vector3();
 let k = 0, left = pattern[0];
 for (let i = 0; i < points.length - 1; i++) {
  const a = points[i], len = a.distanceTo(points[i + 1]); d.subVectors(points[i + 1], a).normalize();
  for (let t = 0; t < len - 1e-9;) {
   const step = Math.min(left, len - t);
   if (k % 2 === 0) out.push(a.x + d.x * t, a.y + d.y * t, a.z + d.z * t, a.x + d.x * (t + step), a.y + d.y * (t + step), a.z + d.z * (t + step));
   t += step; left -= step; if (left <= 1e-9) { k = (k + 1) % pattern.length; left = pattern[k]; }
  }
 }
 const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
 return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
}
/** Remove a group's children, disposing their geometry (tray geometry is cached: pass false). Materials are cached and shared, so only `materials` disposes them. */
function clear(group: THREE.Group, geometry = true, materials = false) {
 for (const o of [...group.children]) {
  group.remove(o);
  const m = o as THREE.Mesh;
  if (geometry) m.geometry?.dispose();
  if (materials && m.material) (Array.isArray(m.material) ? m.material : [m.material]).forEach(x => x.dispose());
 }
}
