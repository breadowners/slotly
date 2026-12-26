import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { defaults, makeTiles, tileGeometry, tileVolume, validate, layoutIssue, binarySTL, type Settings, type Tile } from './geometry';
import { connectionErrors, defaultConnection, moduleFootprint, type Connection } from './connections';
import { CREASE_ANGLE, DEFAULT_FINISH, EDGE_ANGLE, FINISH_PRESETS, FINISH_RESOLUTION, MACHINED, MAX_FACET, RIM_LAND, SHARP, SOFT, STANDARD, arcSegments, capStats, clampFinish, creasedGeometry, finishErrors, finishName, finishParams, fittedPreset, followFinish, outlineGeometry, finishLimits, finishNotes, finishPreset, footJointMax, isSharp, resolveFinish, type Finish } from './finish';
import { PROJECT_VERSION, parseProject, serializeProject } from './project';
import { defaultPrinter } from './printers';
import { planPlates, plateSVG } from './printing';

type V3 = [number, number, number];
const tris = (g: THREE.BufferGeometry) => { const p = g.getAttribute('position'), out: V3[][] = []; for (let i = 0; i < p.count; i += 3) out.push([0, 1, 2].map(k => [p.getX(i + k), p.getY(i + k), p.getZ(i + k)] as V3)); return out; };
const normal = (t: V3[]) => { const u = t[1].map((v, i) => v - t[0][i]), w = t[2].map((v, i) => v - t[0][i]), n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n); return { n: n.map(v => v / l), area: l / 2 }; };
/** Closed 2-manifold: every edge shared by exactly two triangles with opposite orientation; no degenerate triangles; positive volume. */
function solid(g: THREE.BufferGeometry): number {
 const edges = new Map<string, number>(), key = (v: V3) => v.map(n => n.toFixed(4)).join(',');
 let volume = 0;
 for (const t of tris(g)) {
  const [a, b, c] = t;
  volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  assert.ok(normal(t).area > 1e-9, `No degenerate triangle ${t.map(key).join(' ')}`);
  for (const [u, v] of [[a, b], [b, c], [c, a]]) { const ku = key(u), kv = key(v); assert.notEqual(ku, kv, 'No degenerate edge'); const e = ku < kv ? `${ku}|${kv}` : `${kv}|${ku}`; edges.set(e, (edges.get(e) || 0) + (ku < kv ? 1 : 1000)); }
 }
 for (const [e, n] of edges) assert.equal(n, 1001, `Edge ${e} is shared by one triangle each way`);
 assert.ok(volume > 0, 'Positive volume');
 return volume;
}
const tile = (s: Settings, layout = { columns: 3, rows: 2 }, c: Connection = defaultConnection, index = 0): Tile => ({ ...makeTiles(s, {}, c)[index], layout });
const lone = (s: Settings, width = 160, length = 200, layout = { columns: 3, rows: 2 }): Tile => ({ id: '0-0', index: 0, row: 0, column: 0, x: 0, y: 0, width, length, layout, edges: { left: false, right: false, front: false, back: false } });
/** Horizontal section at z: closed loops, largest first. */
function section(g: THREE.BufferGeometry, z: number): [number, number][][] {
 const segs: [number, number][][] = [], cut = (a: V3, b: V3): [number, number] => { const [u, v] = a.join() < b.join() ? [a, b] : [b, a], t = (z - u[2]) / (v[2] - u[2]); return [u[0] + t * (v[0] - u[0]), u[1] + t * (v[1] - u[1])]; };
 for (const t of tris(g)) { const pts: [number, number][] = []; for (let k = 0; k < 3; k++) { const a = t[k], b = t[(k + 1) % 3]; if ((a[2] < z) !== (b[2] < z)) pts.push(cut(a, b)); } if (pts.length === 2) segs.push(pts); }
 const k = (p: [number, number]) => p.map(v => v.toFixed(7)).join(), next = new Map(segs.map(([a, b]) => [k(a), b])), used = new Set<string>(), loops: [number, number][][] = [];
 for (const [a] of segs) { if (used.has(k(a))) continue; const loop: [number, number][] = []; let q: [number, number] | undefined = a; while (q && !used.has(k(q))) { used.add(k(q)); loop.push(q); q = next.get(k(q)); } loops.push(loop); }
 const area = (l: [number, number][]) => Math.abs(l.reduce((n, p, i) => { const o = l[(i + 1) % l.length]; return n + p[0] * o[1] - o[0] * p[1]; }, 0));
 return loops.sort((a, b) => area(b) - area(a));
}
const pointSeg = (p: number[], a: number[], b: number[]) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, u = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0; return Math.hypot(p[0] - a[0] - u * dx, p[1] - a[1] - u * dy); };
const loopGap = (A: number[][], B: number[][]) => Math.min(...A.map(p => Math.min(...B.map((q, i) => pointSeg(p, q, B[(i + 1) % B.length])))), ...B.map(p => Math.min(...A.map((q, i) => pointSeg(p, q, A[(i + 1) % A.length])))));

test('presets and defaults: STANDARD by default, fitted to older designs, SOFT full round follows the wall', () => {
 assert.deepEqual(DEFAULT_FINISH, STANDARD);
 assert.deepEqual(resolveFinish(defaults), STANDARD, 'A design without a finish gets the professional defaults');
 assert.deepEqual(Object.keys(FINISH_PRESETS), ['sharp', 'machined', 'standard', 'soft']);
 assert.ok(isSharp(SHARP) && !isSharp(STANDARD) && !isSharp(MACHINED) && !isSharp(SOFT));
 // An older design with 0.8 mm walls stays valid: the defaults are clamped to it.
 const thin = { ...defaults, wall: 0.8, base: 3.5, height: 5, drawerHeight: 10 };
 assert.deepEqual(validate(thin), []); const f = resolveFinish(thin);
 assert.equal(f.rimSize, 0.4); assert.ok(Math.abs(f.floor - (5 - 3.5 - 0.4)) < 1e-9); assert.equal(f.foot, 0.5);
 assert.equal(finishPreset('soft', { ...defaults, wall: 2.4 }).rimSize, 1.2, 'SOFT rim is the full round of the actual wall');
 assert.deepEqual(finishPreset('machined', defaults), MACHINED);
 assert.equal(clampFinish({ ...SOFT, rimSize: 9, foot: 9, floor: 99, corner: -1 }, defaults).rimSize, 0.8);
 assert.deepEqual(resolveFinish({ ...defaults, finish: { rim: 'chamfer' } as Finish }).rim, 'chamfer', 'Absent fields fall back individually');
});

test('every preset × joint × flare × layout is one closed, consistently wound solid inside the unchanged footprint', () => {
 let checked = 0;
 for (const finish of Object.values(FINISH_PRESETS)) for (const type of ['none', 'dovetail', 'tongue'] as const) for (const flare of [0, 20, 45]) {
  const s = { ...defaults, finish: finishPreset(Object.keys(FINISH_PRESETS).find(k => FINISH_PRESETS[k as keyof typeof FINISH_PRESETS] === finish) as keyof typeof FINISH_PRESETS, defaults), flare }, c = { ...defaultConnection, type }, tiles = makeTiles(s, {}, c);
  for (const t0 of [tiles[0], tiles[4]]) for (const layout of [{ columns: 1, rows: 1 }, { columns: 3, rows: 2, xs: [0.2, 0.7] }, { columns: 4, rows: 4 }]) {
   const t = { ...t0, layout };
   if (layoutIssue(t, s) || connectionErrors(s, c, [t]).length) continue;
   const g = tileGeometry(t, s, c), v = solid(g);
   g.computeBoundingBox(); const b = g.boundingBox!, foot = moduleFootprint(t, s, c), rim = resolveFinish(s).rim === 'none' ? 0 : resolveFinish(s).rimSize, slack = flare ? rim * Math.tan(flare * Math.PI / 180) + 1e-4 : 1e-4;
   assert.ok(b.min.x > -1e-4 && b.min.y > -1e-4 && b.min.z === 0 && b.max.z === s.height && b.max.x < foot.width + 1e-4 && b.max.y < foot.length + 1e-4, 'Inside the envelope');
   // Unchanged top footprint; on a leaning wall a top break trims the outermost (top) edge by rim·tanθ.
   assert.ok(b.min.x < slack && b.min.y < slack && foot.width - b.max.x < slack && foot.length - b.max.y < slack, 'Footprint unchanged');
   assert.ok(Math.abs(tileVolume(t, s, c) - v) / v < 1e-5, 'Volume from the (float32) mesh');
   g.dispose(); checked++;
  }
 }
 assert.ok(checked > 60, `checked ${checked}`);
});

test('SHARP reproduces the pre-finish geometry exactly', () => {
 const s = { ...defaults, finish: SHARP };
 for (const layout of [{ columns: 1, rows: 1 }, { columns: 3, rows: 2 }, { columns: 6, rows: 5, xs: [0.1, 0.2, 0.5, 0.6, 0.9] }]) {
  const t = tile(s, layout), g = tileGeometry(t, s), v = solid(g);
  const open = (t.width - 2 * s.wall - (layout.columns - 1) * s.wall) * (t.length - 2 * s.wall - (layout.rows - 1) * s.wall);
  assert.ok(Math.abs(v - (t.width * t.length * s.height - open * (s.height - s.base))) / v < 1e-5, 'Analytic volume (float32 export)');
  assert.ok(Math.abs(tileVolume(t, s) - v) / v < 1e-5);
 }
});

test('foot chamfer: exactly 45° from the bed (also on a leaning wall), and no overhang steeper than 45° anywhere', () => {
 for (const flare of [0, 15, 30, 45]) for (const finish of [STANDARD, MACHINED, SOFT, { ...STANDARD, corner: 0.3, foot: 1.2 }]) {
  const s = { ...defaults, finish, flare }, t = tile(s), g = tileGeometry(t, s), foot = resolveFinish(s).foot;
  let chamfer = 0, worst = 0;
  for (const tr of tris(g)) {
   const { n, area } = normal(tr), zs = tr.map(v => v[2]);
   if (n[2] >= -1e-9 || zs.every(z => z === 0)) continue;
   worst = Math.max(worst, Math.asin(Math.min(1, -n[2])) * 180 / Math.PI);
   // Straight sides (normal in an axis plane); faceted corner cones are checked by the overhang bound.
   if (Math.max(...zs) <= foot + 1e-5 && area > 0.5 && Math.min(Math.abs(n[0]), Math.abs(n[1])) < 1e-6) { chamfer++; assert.ok(Math.abs(n[2] + Math.SQRT1_2) < 1e-4, `Chamfer face at 45°, got nz ${n[2]}`); }
  }
  assert.ok(flare === 45 || chamfer >= 4, 'Every straight side has its chamfer face');
  assert.ok(worst < 45.01, `Max overhang ${worst}° at flare ${flare}`);
 }
 // The bottom face steps in by the foot on vertical walls.
 const s = { ...defaults, finish: STANDARD }, t = lone(s), base = tris(tileGeometry(t, s)).flat().filter(v => v[2] === 0);
 assert.ok(Math.abs(Math.min(...base.map(v => v[0])) - 0.5) < 1e-9 && Math.abs(Math.max(...base.map(v => v[1])) - (200 - 0.5)) < 1e-9);
});

test('measured on the mesh: corner and pocket radii, rim break, floor fillet, constant wall around concentric corners', () => {
 for (const rim of ['fillet', 'chamfer'] as const) {
  const finish = { ...STANDARD, corner: 6, pocket: 2.5, floor: 3, rim, rimSize: 0.6, foot: 0.5 }, s = { ...defaults, finish }, g = tileGeometry(lone(s, 160, 200, { columns: 1, rows: 1 }), s), v = tris(g).flat();
  const at = (z: number) => v.filter(p => Math.abs(p[2] - z) < 1e-4);
  // Outer corner arc at mid height (offset 0): vertices on R6 about (6, 6).
  const mid = at(s.height - 0.6).filter(p => p[0] < 6 && p[1] < 6 && p[0] < 3), outerArc = mid.filter(p => Math.hypot(p[0] - 6, p[1] - 6) > 5);
  assert.ok(outerArc.length >= 4 && outerArc.every(p => Math.abs(Math.hypot(p[0] - 6, p[1] - 6) - 6) < 1e-5), 'R6 outer corner');
  // Concentric pocket corner: R6 − 1.6 = 4.4 about the same center.
  const pocketArc = at(s.height - 0.6).filter(p => p[0] < 6 && p[1] < 6 && Math.hypot(p[0] - 6, p[1] - 6) < 5);
  assert.ok(pocketArc.length >= 4 && pocketArc.every(p => Math.abs(Math.hypot(p[0] - 6, p[1] - 6) - 4.4) < 1e-5), 'Concentric R4.4 pocket corner');
  // Top land: the outer ring at z = H is inset by the rim on the straight sides.
  // Ring vertices on the straight left side sit at the corner tangent line y = 6 (concentric profiles keep it).
  const onSide = (p: V3) => Math.abs(p[1] - 6) < 1e-4, top = at(s.height), xs = top.filter(p => onSide(p) && p[0] < 1).map(p => p[0]);
  assert.ok(xs.length && xs.every(x => Math.abs(x - 0.6) < 1e-5), 'Rim break 0.6 mm');
  // Rim profile on the left outer face: quarter circle about (0.6, H − 0.6), or a 45° line.
  const side = v.filter(p => onSide(p) && p[0] < 0.61 && p[2] > s.height - 0.6 - 1e-4);
  assert.ok(side.length >= (rim === 'fillet' ? 7 : 2));
  for (const p of side) assert.ok(rim === 'fillet' ? Math.abs(Math.hypot(p[0] - 0.6, p[2] - (s.height - 0.6)) - 0.6) < 2e-5 : Math.abs(p[0] - (p[2] - (s.height - 0.6))) < 2e-5, `${rim} profile`);
  // Floor fillet on the pocket's left wall (x = wall): quarter circle about (wall + 3, base + 3).
  const fillet = v.filter(p => onSide(p) && p[0] > 1.59 && p[0] < 4.61 && p[2] <= s.base + 3 + 1e-4 && p[2] > 0.1);
  assert.ok(fillet.length > 6 && fillet.every(p => Math.abs(Math.hypot(p[0] - 4.6, p[2] - (s.base + 3)) - 3) < 1e-5), 'R3 floor fillet');
  // Wall thickness around the concentric corner (mid-height section): never thinner than the wall (chord tolerance 0.03).
  const loops = section(g, s.height / 2);
  assert.equal(loops.length, 2);
  const gap = loopGap(loops[0], loops[1]); assert.ok(gap > 1.6 - 0.03 && gap < 1.6 + 1e-6, `Wall ${gap}`);
  // At the top the land is the wall minus both breaks.
  const top2 = section(g, s.height - 1e-5), land = loopGap(top2[0], top2[1]); assert.ok(Math.abs(land - (1.6 - 1.2)) < 0.03, `Land ${land}`);
 }
 // Full round: a land of RIM_LAND remains on the wall top.
 const s = { ...defaults, finish: finishPreset('soft', defaults) }, g = tileGeometry(lone(s, 160, 200, { columns: 2, rows: 1 }), s), loops = section(g, s.height - 1e-6);
 assert.ok(Math.abs(loopGap(loops[0], loops[1]) - RIM_LAND) < 0.035);
});

test('flare + finish + joints: concentric corners hold the wall, top stays in place, meshes stay closed', () => {
 for (const flare of [10, 30, 45]) for (const type of ['none', 'dovetail', 'tongue'] as const) {
  const s = { ...defaults, finish: STANDARD, flare }, c = { ...defaultConnection, type }, tiles = makeTiles(s, {}, c);
  for (const t0 of tiles) {
   const t = { ...t0, layout: { columns: 2, rows: 2 } };
   if (layoutIssue(t, s) || connectionErrors(s, c, [t]).length) continue;
   const g = tileGeometry(t, s, c); solid(g);
   const loops = section(g, s.base + 3), walls = loops.slice(1).map(l => loopGap(loops[0], l));
   assert.ok(Math.min(...walls) > s.wall - 0.035, `Wall ${Math.min(...walls)} at flare ${flare}`);
   g.dispose();
  }
 }
});

test('constraints: unbuildable finishes are rejected with clear messages, buildable limits accepted', () => {
 const s = (finish: Partial<Finish>, extra: Partial<Settings> = {}) => ({ ...defaults, ...extra, finish: { ...STANDARD, ...finish } });
 assert.match(validate(s({ rimSize: 0.81 })).join(' '), /top edge break can be at most 0\.8 mm, half the 1\.6 mm wall/);
 assert.deepEqual(validate(s({ rimSize: 0.8 })), [], 'Full round is allowed');
 assert.deepEqual(validate(s({ rim: 'none', rimSize: 5 })), [], 'No rim: its size does not matter');
 assert.match(validate(s({ floor: 43.4 })).join(' '), /floor fillet and the top edge break must fit the 43\.8 mm/);
 assert.deepEqual(validate(s({ floor: 43.3 })), []);
 assert.match(validate(s({ foot: 2.1 })).join(' '), /foot chamfer can be at most 2 mm/);
 assert.deepEqual(validate(s({ foot: 2 })), []);
 assert.match(validate(s({ foot: 4 }, { base: 6, height: 9, drawerHeight: 20 })).join(' '), /at most 3 mm/, 'A third of the height');
 for (const bad of [{ corner: -1 }, { pocket: NaN }, { floor: Infinity }, { rim: 'round' as Finish['rim'] }]) assert.ok(validate(s(bad)).length, JSON.stringify(bad));
 assert.ok(validate({ ...defaults, finish: 'soft' as unknown as Finish }).length);
 assert.deepEqual(validate(s({ corner: 40, pocket: 30, floor: 30 })), [], 'Large radii are fitted per module and compartment, not rejected');
 // Below nozzle resolution: allowed, with a note.
 assert.deepEqual(validate(s({ rimSize: 0.1, foot: 0.15 })), []);
 const notes = finishNotes(s({ rimSize: 0.1, foot: 0.15 })); assert.match(notes.rimSize!, /Below nozzle resolution \(0\.2 mm\)/); assert.ok(notes.foot && !notes.corner);
 assert.equal(FINISH_RESOLUTION, 0.2);
 // Joints: a rounded corner must not run into a tab or receiver keepout; a foot chamfer must not cut through a receiver.
 const c = { ...defaultConnection, type: 'dovetail' as const }, small = { ...defaults, width: 200, length: 160, maxTile: 100 };
 const tiles = makeTiles({ ...small, finish: STANDARD }, {}, c);
 assert.deepEqual(connectionErrors({ ...small, finish: STANDARD }, c, tiles), []);
 const free = finishLimits({ ...small, finish: STANDARD }, tiles, c).corner;
 assert.match(connectionErrors({ ...small, finish: { ...STANDARD, corner: free + 0.1 } }, c, tiles).join(' '), /rounded module corner would run into a joint/);
 assert.deepEqual(connectionErrors({ ...small, finish: { ...STANDARD, corner: free } }, c, tiles), []);
 const shallow = { ...c, depth: 2, tolerance: 0.1 };
 assert.ok(Math.abs(footJointMax(shallow) - 1.7) < 1e-12);
 assert.match(connectionErrors({ ...small, base: 3, finish: { ...STANDARD, foot: 1.8 } }, shallow, makeTiles({ ...small, base: 3 }, {}, shallow)).join(' '), /foot chamfer would cut through the joint receivers/);
 // Limits for the UI.
 const lim = finishLimits(defaults, makeTiles(defaults));
 assert.equal(lim.rimSize, 0.8); assert.ok(Math.abs(lim.floor - 43.3) < 1e-9); assert.equal(lim.foot, 2); assert.ok(lim.corner > 70 && lim.pocket > 40);
});

test('the default design and its joints stay valid with the default finish (no new limits on existing designs)', () => {
 for (const type of ['none', 'dovetail', 'tongue'] as const) for (const width of [6, 12, 30]) for (const count of [1, 2, 4]) for (const flare of [0, 20]) {
  const c = { ...defaultConnection, type, width, count }, s = { ...defaults, flare }, tiles = makeTiles({ ...s, finish: SHARP }, {}, c);
  if (!tiles.length || connectionErrors({ ...s, finish: SHARP }, c, tiles).length) continue;
  assert.deepEqual(connectionErrors(s, c, tiles), [], `${type} ${width}×${count} flare ${flare}`);
 }
});

test('project files: v4 round-trips the finish; v1–v3 load with the defaults; malformed finishes are rejected', () => {
 const settings = { ...defaults, finish: { ...MACHINED, corner: 2.5 } };
 const saved = JSON.parse(JSON.stringify(serializeProject({ settings, layouts: {}, connection: defaultConnection, printer: defaultPrinter })));
 assert.equal(saved.version, PROJECT_VERSION); assert.ok(PROJECT_VERSION >= 4);
 assert.deepEqual(parseProject({ ...saved, version: 4 }).settings.finish, settings.finish);
 assert.deepEqual(parseProject(saved).settings.finish, settings.finish);
 const v3 = parseProject({ ...saved, version: 3, settings: defaults });
 assert.equal(v3.settings.finish, undefined); assert.deepEqual(resolveFinish(v3.settings), STANDARD);
 assert.equal(parseProject({ ...saved, version: 3 }).settings.finish, undefined, 'A v3 file has no finish');
 for (const finish of [{ corner: -1 }, { rim: 'round' }, { foot: '1' }, { rimSize: 2 }, 'soft', [1]]) assert.throws(() => parseProject({ ...saved, settings: { ...defaults, finish } }), JSON.stringify(finish));
 assert.deepEqual(parseProject({ ...saved, settings: { ...defaults, finish: { corner: 5, extra: 1 } } }).settings.finish, { corner: 5 }, 'Unknown keys are dropped');
});

test('rendering: fillet facets stay under the edge threshold, creased normals, tangent edges, top-view drawing', () => {
 for (const r of [0.2, 0.5, 2, 6, 40]) { const n = arcSegments(r, Math.PI / 2); assert.ok(90 / n <= MAX_FACET && n <= 24, `${r}: ${n}`); }
 assert.ok(MAX_FACET < EDGE_ANGLE && EDGE_ANGLE <= CREASE_ANGLE);
 const s = defaults, t = tile(s), g = tileGeometry(t, s), sharp = tileGeometry(t, { ...s, finish: SHARP });
 const edges = (x: THREE.BufferGeometry) => new THREE.EdgesGeometry(x, EDGE_ANGLE).getAttribute('position').count / 2;
 assert.ok(edges(g) < 2 * edges(sharp), 'Feature edges only, no fillet facets');
 const shaded = creasedGeometry(g); assert.equal(shaded.getAttribute('position').count, g.getAttribute('position').count); assert.ok(shaded.getAttribute('normal'));
 const lines = g.userData.tangentEdges as Float32Array; assert.ok(lines instanceof Float32Array && lines.length > 0 && lines.length % 6 === 0);
 const svg = plateSVG(planPlates(makeTiles(s), s, defaultConnection)[0], s, defaultConnection);
 assert.ok(!svg.includes('NaN') && !svg.includes('data-surface="slope"'), 'Rim and floor fillet are drawn as wall and floor, not as slopes');
});

test('exports stay valid and fast: STL count, 160×200 module meshes in a few ms', () => {
 const s = defaults, t = lone(s), bytes = binarySTL(t, s), count = new DataView(bytes.buffer).getUint32(80, true);
 assert.equal(bytes.length, 84 + 50 * count);
 let best = Infinity;
 for (let i = 0; i < 5; i++) { const t0 = performance.now(); tileGeometry(t, s).dispose(); best = Math.min(best, performance.now() - t0); }
 assert.ok(best < 20, `${best.toFixed(2)} ms`);
});

test('preview: creased normals shade flat faces flat and fillets round; outline = feature edges + tangent lines', () => {
 const s = defaults, t = tile(s), g = creasedGeometry(tileGeometry(t, s)), p = g.getAttribute('position'), n = g.getAttribute('normal');
 // Every face corner's normal is within the crease angle of its face (smooth across fillets, never across a real edge),
 // and a large flat face (a wall) shades exactly flat: its corners at fillet tangent lines keep the face normal.
 let flatWorst = 0;
 tris(g).forEach((tri, f) => { const { n: fn, area } = normal(tri); for (let c = 0; c < 3; c++) { const v = f * 3 + c, d = fn[0] * n.getX(v) + fn[1] * n.getY(v) + fn[2] * n.getZ(v); assert.ok(d >= Math.cos(CREASE_ANGLE * Math.PI / 180) - 1e-6, `face ${f}`); if (area > 50) flatWorst = Math.max(flatWorst, Math.acos(Math.min(1, d)) * 180 / Math.PI); } });
 assert.ok(flatWorst < 1, `large flat faces shade flat (worst ${flatWorst.toFixed(2)}°)`);
 assert.equal(p.count, tileGeometry(t, s).getAttribute('position').count);
 const raw = tileGeometry(t, s), tangent = raw.userData.tangentEdges as Float32Array; raw.userData.tangentEdges = undefined;
 assert.equal(outlineGeometry(raw).lines.getAttribute('position').count, new THREE.EdgesGeometry(raw, EDGE_ANGLE).getAttribute('position').count, 'Feature edges match THREE.EdgesGeometry');
 raw.userData.tangentEdges = tangent;
 const { lines, detail } = outlineGeometry(raw, z => Math.abs(z - s.height) < 1e-6 || Math.abs(z - s.base) < 1e-6), base = new THREE.EdgesGeometry(raw, EDGE_ANGLE).getAttribute('position').count;
 assert.equal(lines.getAttribute('position').count - base + detail.getAttribute('position').count, tangent.length / 3, 'Every tangent segment goes to the outline or the close-up detail');
 assert.ok(detail.getAttribute('position').count > 0);
});

test('finishName: presets fitted to the design are recognized; any edit is custom', () => {
 const s = defaults, tiles = makeTiles(s);
 assert.equal(finishName(s, tiles), 'standard', 'No finish stored: the default');
 for (const name of ['sharp', 'machined', 'standard', 'soft'] as const) assert.equal(finishName({ ...s, finish: fittedPreset(name, s, tiles) }, tiles), name);
 assert.equal(finishName({ ...s, finish: { ...STANDARD, corner: 5 } }, tiles), 'custom');
 assert.equal(finishName({ ...s, finish: { ...SHARP, rimSize: 0.7 } }, tiles), 'sharp', 'Rim size does not matter with no rim');
 const thin = { ...s, wall: 1.2 }; assert.equal(fittedPreset('soft', thin, makeTiles(thin)).rimSize, 0.6, 'SOFT is a full round of the actual wall');
});

test('limits stay consistent: the top break leaves room for the floor fillet, joints are checked before the corner', () => {
 // Rim and floor share the wall above the floor: each field's limit accounts for the other (clamp-on-commit never makes the design invalid).
 const low = { ...defaults, height: 8, drawerHeight: 20, finish: { ...STANDARD, floor: 6.3 } }, tiles = makeTiles(low);
 assert.deepEqual(validate(low), []);
 const lim = finishLimits(low, tiles); assert.ok(Math.abs(lim.rimSize - 0.5) < 1e-9, `${lim.rimSize}`);
 assert.deepEqual(validate({ ...low, finish: { ...low.finish, rimSize: lim.rimSize } }), []);
 assert.ok(validate({ ...low, finish: { ...low.finish, rimSize: 0.8 } }).length, 'A full round no longer fits under that floor fillet');
 // Joints that do not fit report the joint problem, whatever the finish.
 const c = { ...defaultConnection, type: 'dovetail' as const, count: 20 }, all = makeTiles({ ...defaults, finish: SHARP }, {}, { ...c, count: 2 });
 for (const finish of [SHARP, STANDARD, SOFT]) assert.match(connectionErrors({ ...defaults, finish }, c, all).join(' '), /joints are too wide/);
 // The foot message tells what the limit keeps.
 assert.match(validate({ ...defaults, finish: { ...STANDARD, foot: 2.1 } }).join(' '), /at least half the wall remains/);
});

test('presets: MACHINED and STANDARD corners are concentric on the default wall; a foot below nozzle resolution prints sharp', () => {
 for (const f of [MACHINED, STANDARD, SOFT]) assert.ok(f.corner - defaults.wall >= f.pocket - 1e-9, JSON.stringify(f));
 assert.equal(finishParams({ ...defaults, finish: { ...STANDARD, foot: 0.15 } }).foot, 0);
 assert.equal(finishParams({ ...defaults, finish: { ...STANDARD, foot: 0.2 } }).foot, 0.2);
});

test('a preset or full-round finish follows wall, base and height edits; custom values stay as typed', () => {
 const tiles = makeTiles(defaults), soft = { ...defaults, finish: finishPreset('soft', defaults) };
 const thin = { ...soft, wall: 1.2 }; assert.deepEqual(followFinish(soft, thin, tiles), fittedPreset('soft', thin, tiles));
 assert.deepEqual(validate({ ...thin, finish: followFinish(soft, thin, tiles) }), [], 'SOFT on a thinner wall stays valid (full round of the new wall)');
 const low = { ...soft, height: 6, drawerHeight: 20 }; assert.deepEqual(validate({ ...low, finish: followFinish(soft, low, tiles) }), [], 'and on a lower organizer');
 const custom = { ...defaults, finish: { ...STANDARD, corner: 7, rim: 'fillet' as const, rimSize: 0.8 } };
 const thick = { ...custom, wall: 2.4 }, next = followFinish(custom, thick, tiles)!;
 assert.equal(next.rimSize, 1.2, 'A custom full round stays a full round'); assert.equal(next.corner, 7, 'Custom values stay');
 assert.equal(followFinish(custom, { ...custom, wall: NaN }, tiles), custom.finish, 'Mid-edit (empty field): unchanged');
 assert.equal(followFinish(defaults, { ...defaults, wall: 1.2 }, tiles), undefined, 'An absent finish keeps following the defaults');
});

test('dense layouts mesh fast and closed: the top land is capped per compartment', () => {
 const s = { ...defaults, height: 20, drawerHeight: 30, wall: 1.2, finish: { ...SOFT, rimSize: 0.6 } };
 // Compared with a smaller tray on the same computer, so a slow or busy one does not fail: 3.5× the compartments take about 4×
 // the time (up to 5.3× measured under load). Work that grows with every pair of compartments would take 12×.
 const ms: number[] = [];
 for (const [n, check] of [[16, true], [30, false]] as const) {
  const t: Tile = { ...lone(s, 200, 200), layout: { columns: n, rows: n } }, before = capStats.global;
  let best = Infinity, g!: THREE.BufferGeometry;
  for (let i = 0; i < 3; i++) { const t0 = performance.now(); g = tileGeometry(t, s); best = Math.min(best, performance.now() - t0); }
  assert.equal(capStats.global, before, 'Per-compartment top caps');
  if (check) solid(g);
  ms.push(best);
 }
 assert.ok(ms[1] < 7 * ms[0], `16×16: ${ms[0].toFixed(0)} ms, 30×30: ${ms[1].toFixed(0)} ms`);
});

test('bottomless: every preset × joint × flare × layout is one closed, open-bottom solid with exact material savings', () => {
 let checked = 0;
 for (const preset of Object.keys(FINISH_PRESETS) as (keyof typeof FINISH_PRESETS)[]) {
  for (const type of ['none', 'dovetail', 'tongue'] as const) {
   for (const flare of [0, 18]) {
    const baseS: Settings = { ...defaults, bottomless: true, flare };
    const s: Settings = { ...baseS, finish: finishPreset(preset, baseS) };
    const c: Connection = { ...defaultConnection, type };
    const tiles = makeTiles(s, {}, c);
    for (const t0 of [tiles[0], tiles[4]]) {
     for (const layout of [{ columns: 1, rows: 1 }, { columns: 3, rows: 2, xs: [0.25, 0.7] }, { columns: 4, rows: 4 }]) {
      const t = { ...t0, layout };
      if (layoutIssue(t, s) || connectionErrors(s, c, [t]).length) continue;
      const g = tileGeometry(t, s, c), v = solid(g);
      g.computeBoundingBox();
      const b = g.boundingBox!;
      assert.equal(b.min.z, 0);
      assert.equal(b.max.z, s.height);
      assert.ok(Math.abs(tileVolume(t, s, c) - v) / v < 1e-5, 'Volume matches float32 mesh');
      // Open through the bottom: a horizontal slice near z = 0.05 has outer + every compartment loop.
      const loops = section(g, 0.05);
      assert.equal(loops.length, 1 + layout.columns * layout.rows, `Open bottom loops at z=0.05 (${preset}/${type}/flare=${flare})`);
      g.dispose();
      checked++;
     }
    }
   }
  }
 }
 assert.ok(checked >= 60, `checked ${checked} bottomless combinations`);

 // SHARP bottomless volume equals exact wall-only volume and saves openArea * base over floored.
 const sSharp: Settings = { ...defaults, finish: SHARP, bottomless: true };
 const t = tile(sSharp, { columns: 3, rows: 2 });
 const gOpen = tileGeometry(t, sSharp), vOpen = solid(gOpen);
 const gFloored = tileGeometry(t, { ...sSharp, bottomless: false }), vFloored = solid(gFloored);
 const openArea = (t.width - 2 * sSharp.wall - 2 * sSharp.wall) * (t.length - 2 * sSharp.wall - 1 * sSharp.wall);
 assert.ok(Math.abs((vFloored - vOpen) - openArea * sSharp.base) < 1e-1, 'Exact floor slab volume saved');
 gOpen.dispose(); gFloored.dispose();
});

test('bottomless: finish limits, preset round-trip, SVG bed map, and project save/load', () => {
 const sOpen: Settings = { ...defaults, bottomless: true, finish: finishPreset('standard', { ...defaults, bottomless: true }) };
 assert.deepEqual(validate(sOpen), []);
 const tiles = makeTiles(sOpen);
 const lim = finishLimits(sOpen, tiles);
 assert.equal(lim.floor, 0);
 assert.ok(Math.abs(lim.foot - (sOpen.wall / 2 - RIM_LAND / 2)) < 1e-9);
 assert.match(validate({ ...sOpen, finish: { ...sOpen.finish!, foot: 0.9 } }).join(' '), /bottomless/);
 assert.ok(validate({ ...sOpen, bottomless: 'yes' as unknown as boolean }).length > 0);

 // Toggling bottomless on and back off preserves preset recognition via followFinish.
 const sStart: Settings = { ...defaults, finish: fittedPreset('standard', defaults, tiles) };
 assert.equal(finishName(sStart, tiles), 'standard');
 const toOpen: Settings = { ...sStart, bottomless: true };
 const openFinish = clampFinish(followFinish(sStart, toOpen, tiles)!, toOpen);
 assert.equal(finishName({ ...toOpen, finish: openFinish }, tiles), 'standard');
 const backFloored: Settings = { ...toOpen, finish: openFinish, bottomless: false };
 const flooredFinish = followFinish({ ...toOpen, finish: openFinish }, backFloored, tiles)!;
 assert.equal(finishName({ ...backFloored, finish: flooredFinish }, tiles), 'standard');
 assert.equal(flooredFinish.floor, STANDARD.floor);

 // Plate SVG omits floor surfaces on bottomless parts.
 const plates = planPlates(tiles, sOpen, defaultConnection, defaultPrinter);
 const svg = plateSVG(plates[0], sOpen, defaultConnection);
 assert.ok(!svg.includes('data-surface="floor"'), 'Bottomless plate SVG has no floor paths');

 // Project serialization round-trips bottomless: true.
 const saved = JSON.parse(JSON.stringify(serializeProject({ settings: sOpen, layouts: {}, connection: defaultConnection, printer: defaultPrinter })));
 const loaded = parseProject(saved);
 assert.equal(loaded.settings.bottomless, true);
});
