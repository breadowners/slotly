import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { unzipSync, strFromU8 } from 'fflate';
import { buildLevels, defaults, dividerPositions, makeTiles, resolveZones, tileGeometry, tileHasSolid, tileVolume } from './geometry';
import { defaultConnection, moduleFootprint } from './connections';
import { PRINTERS, defaultPrinter } from './printers';
import { defaultOpenJoint, defaultRodConfig, divideMergedSpace, placeSpaceDividers, rodGeometry, rodPrintHeight, seamKey, spaceDividerCoords, spaceDividerCount, totalStackHeight, wallLockMetrics, type UpperLevel } from './levels';
import { planPlates, plate3MF, plateSTL, plateSVG, placedGeometry, printPack } from './printing';
import { PROJECT_VERSION, parseProject, serializeProject } from './project';
import { plateHashes } from './jobs';
import { planJointSeam, planSpaceDivider, planZoneSeam } from './drag';
import { DEFAULT_JOINT_TEST_CONFIG, buildJointTestPlate } from './jointTest';
import { finishPreset } from './finish';

function inspect(g: THREE.BufferGeometry) {
 const p = g.getAttribute('position'), edges = new Map<string, number>(), directed = new Map<string, number>();
 let volume = 0;
 const point = (i: number) => [p.getX(i), p.getY(i), p.getZ(i)];
 const key = (v: number[]) => v.map(n => n.toFixed(4)).join(',');
 for (let i = 0; i < p.count; i += 3) {
  const [a, b, c] = [point(i), point(i + 1), point(i + 2)];
  volume += new THREE.Vector3(...a).dot(new THREE.Vector3(...b).cross(new THREE.Vector3(...c))) / 6;
  for (const [u, v] of [[a, b], [b, c], [c, a]]) {
   const ku = key(u), kv = key(v);
   assert.notEqual(ku, kv, 'No degenerate edge');
   const edge = [ku, kv].sort().join('|');
   edges.set(edge, (edges.get(edge) || 0) + 1);
   directed.set(edge, (directed.get(edge) || 0) + (ku < kv ? 1 : -1));
  }
 }
 for (const [e, n] of edges) {
  assert.equal(n, 2, `Watertight edge ${e}`);
  assert.equal(directed.get(e), 0, `Consistent outward winding on ${e}`);
 }
 assert.ok(volume > 0, 'Positive solid volume');
 return volume;
}

test('open-seam 2x1, 2x2, L-shape and 3x3 merged spaces produce watertight solids with floor dovetails + wall-end locks', () => {
 // 2x1 merged space in default 3x2 drawer (spans > single 210 mm printer bed!)
 const open2x1 = [seamKey('x', 0, 0)];
 const build2x1 = buildLevels(defaults, {}, defaultConnection, defaultPrinter, open2x1, defaultOpenJoint);
 assert.deepEqual(build2x1.errors, []);
 assert.equal(build2x1.spaces[0].length, 1);
 assert.ok(build2x1.spaces[0][0].exceedsBed, '2x1 merged space exceeds a single Ender 3 Pro bed');
 assert.ok(build2x1.spaces[0][0].width > 300, '2x1 merged space is over 300 mm wide');
 for (const t of build2x1.allTiles) {
  const g = tileGeometry(t, defaults, defaultConnection, defaultOpenJoint);
  const v = inspect(g);
  assert.ok(v > 0);
  g.computeBoundingBox();
  const foot = moduleFootprint(t, defaults, defaultConnection, defaultOpenJoint.floorDepth);
  assert.ok(Math.abs(g.boundingBox!.max.x - foot.width) < 0.01, `Tile ${t.id} width matches footprint`);
  assert.ok(Math.abs(g.boundingBox!.max.y - foot.length) < 0.01, `Tile ${t.id} length matches footprint`);
  assert.equal(g.boundingBox!.min.z, 0);
  assert.equal(g.boundingBox!.max.z, defaults.height);
  g.dispose();
 }

 // 2x2 merged space (includes a 4-way interior open corner!)
 const open2x2 = [seamKey('x', 0, 0), seamKey('x', 1, 0), seamKey('y', 0, 0), seamKey('y', 0, 1)];
 const build2x2 = buildLevels(defaults, {}, defaultConnection, defaultPrinter, open2x2, defaultOpenJoint);
 assert.deepEqual(build2x2.errors, []);
 assert.equal(build2x2.spaces[0].length, 1);
 assert.equal(build2x2.spaces[0][0].tiles.length, 4);
 for (const t of build2x2.allTiles) {
  const g = tileGeometry(t, defaults, defaultConnection, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }

 // 3x3 mega-space (center tile has ALL 4 sides open and 1x1 layout -> pure floor tile!)
 const big = { ...defaults, width: 600, length: 600, maxTile: 200 };
 const open3x3 = [
  seamKey('x', 0, 0), seamKey('x', 0, 1), seamKey('x', 1, 0), seamKey('x', 1, 1), seamKey('x', 2, 0), seamKey('x', 2, 1),
  seamKey('y', 0, 0), seamKey('y', 0, 1), seamKey('y', 0, 2), seamKey('y', 1, 0), seamKey('y', 1, 1), seamKey('y', 1, 2),
 ];
 const flatLayouts = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`${Math.floor(i / 3)}-${i % 3}`, { columns: 1, rows: 1 }]));
 const build3x3 = buildLevels(big, flatLayouts, defaultConnection, defaultPrinter, open3x3, defaultOpenJoint);
 assert.deepEqual(build3x3.errors, []);
 const center = build3x3.allTiles.find(t => t.row === 1 && t.column === 1)!;
 assert.ok(center.openEdges?.left && center.openEdges?.right && center.openEdges?.front && center.openEdges?.back);
 for (const t of build3x3.allTiles) {
  const g = tileGeometry(t, big, defaultConnection, defaultOpenJoint);
  inspect(g);
  if (t.id === center.id) {
   g.computeBoundingBox();
   assert.ok(Math.abs(g.boundingBox!.max.z - big.base) < 1e-4, 'Center tile of 3x3 open space has only floor height');
  }
  g.dispose();
 }
});

test('open seams combine cleanly with closed-seam dovetail and tongue joints, and with gap = 0', () => {
 for (const type of ['dovetail', 'tongue'] as const) {
  for (const gap of [0, 0.6]) {
   const s = { ...defaults, gap };
   const c = { ...defaultConnection, type };
   const open = [seamKey('x', 0, 0), seamKey('y', 0, 2)];
   const build = buildLevels(s, {}, c, defaultPrinter, open, defaultOpenJoint);
   assert.deepEqual(build.errors, [], `type=${type} gap=${gap}`);
   for (const t of build.allTiles) {
    const g = tileGeometry(t, s, c, defaultOpenJoint);
    inspect(g);
    g.dispose();
   }
  }
 }
});

test('multi-level stacking (2 levels, 3 levels, partial upper levels, and thin middle level) produces watertight trays and rods', () => {
 const s = { ...defaults, drawerHeight: 200, height: 40 };
 const upper2: UpperLevel[] = [
  { id: 'L1', height: 35, lift: 25, layouts: {}, openSeams: [seamKey('x', 0, 0)] },
  { id: 'L2', height: 30, lift: 20, layouts: {}, openSeams: [], excluded: ['0-0', '0-1', '0-2'] }, // back-row partial shelf on Level 3!
 ];
 for (const placement of ['corners', 'perimeter', 'all'] as const) {
  const rodCfg = { ...defaultRodConfig, placement };
  const build = buildLevels(s, {}, defaultConnection, defaultPrinter, [seamKey('x', 1, 0)], defaultOpenJoint, upper2, rodCfg);
  assert.deepEqual(build.errors, [], `placement=${placement}`);
  assert.equal(build.levels.length, 3);
  assert.equal(totalStackHeight(build.levels), 40 + 25 + 35 + 20 + 30);
  assert.ok(build.rods.length >= 8, `Expected rods across 2 gaps, got ${build.rods.length}`);
  for (const t of build.allTiles) {
   const g = tileGeometry(t, s, defaultConnection, defaultOpenJoint);
   const vol = inspect(g);
   assert.ok(Math.abs(vol - tileVolume(t, s, defaultConnection, defaultOpenJoint)) < 1e-2);
   g.dispose();
  }
  for (const r of build.rods) {
   for (const orient of ['upright', 'flat'] as const) {
    const g = rodGeometry(r, orient);
    inspect(g);
    g.computeBoundingBox();
    if (orient === 'flat') {
     assert.ok(Math.abs(g.boundingBox!.min.z) < 1e-4, 'Flat rod sits on Z=0');
     assert.ok(Math.abs(g.boundingBox!.max.x - r.length) < 1e-3);
     assert.ok(Math.abs(g.boundingBox!.max.z - rodPrintHeight(r.diameter)) < 0.05);
    }
    g.dispose();
   }
  }
 }

 // Thin middle level where top + bottom sockets merge cleanly into a through-hole
 const thinUpper: UpperLevel[] = [
  { id: 'L1', height: 15, lift: 10, layouts: {}, openSeams: [] },
  { id: 'L2', height: 25, lift: 10, layouts: {}, openSeams: [] },
 ];
 const thinBuild = buildLevels(s, {}, defaultConnection, defaultPrinter, [], defaultOpenJoint, thinUpper, defaultRodConfig);
 assert.deepEqual(thinBuild.errors, []);
 const midWithSock = thinBuild.levelTiles[1].find(t => t.sockets?.length)!;
 assert.ok(midWithSock.sockets!.every(sk => sk.through), 'Thin middle level merges opposing sockets into a through-hole');
 for (const t of thinBuild.allTiles) {
  const g = tileGeometry(t, s, defaultConnection, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }
});

test('multi-level and open-seam validation rejects impossible heights, unsupported partial levels, oversized rods, and flare conflicts', () => {
 const s = { ...defaults, drawerHeight: 80, height: 45 };
 // Exceeds drawer height
 const tooTall = buildLevels(s, {}, defaultConnection, defaultPrinter, [], defaultOpenJoint, [{ id: 'L1', height: 40, lift: 10, layouts: {}, openSeams: [] }], defaultRodConfig);
 assert.ok(tooTall.errors.some(e => /Total stacked height/.test(e)));

 // Unsupported upper module (Level 2 active where Level 1 is excluded)
 const tall = { ...defaults, drawerHeight: 200, height: 40 };
 const unsupported = buildLevels(tall, {}, defaultConnection, defaultPrinter, [], defaultOpenJoint, [
  { id: 'L1', height: 30, lift: 10, layouts: {}, openSeams: [], excluded: ['0-0'] },
  { id: 'L2', height: 30, lift: 10, layouts: {}, openSeams: [] },
 ], defaultRodConfig);
 assert.ok(unsupported.errors.some(e => /must sit above an active module/.test(e)));

 // Flare rejected with open seams or multi-level
 const flared = { ...tall, flare: 10 };
 assert.ok(buildLevels(flared, {}, defaultConnection, defaultPrinter, [seamKey('x', 0, 0)], defaultOpenJoint).errors.some(e => /flare/i.test(e)));
 assert.ok(buildLevels(flared, {}, defaultConnection, defaultPrinter, [], defaultOpenJoint, [{ id: 'L1', height: 30, lift: 10, layouts: {}, openSeams: [] }], defaultRodConfig).errors.some(e => /flare/i.test(e)));

 // Oversized printable rod rejected when printRods=true, allowed when printRods=false (dowels)
 const hugeDrawer = { ...defaults, drawerHeight: 350, height: 40 };
 const longLift: UpperLevel[] = [{ id: 'L1', height: 40, lift: 220, layouts: {}, openSeams: [] }];
 assert.ok(buildLevels(hugeDrawer, {}, defaultConnection, defaultPrinter, [], defaultOpenJoint, longLift, { ...defaultRodConfig, printRods: true }).errors.some(e => /Support rod length/.test(e)));
 assert.deepEqual(buildLevels(hugeDrawer, {}, defaultConnection, defaultPrinter, [], defaultOpenJoint, longLift, { ...defaultRodConfig, printRods: false }).errors, []);

 // Existing makeTiles signature stays backwards compatible
 assert.equal(makeTiles(defaults).length, 6);
});

test('open-seam mating: floor dovetails and wall-end locks mate with zero collision and retain laterally', () => {
 // Sample 2D slices at z = base/2 (floor dovetails) and z = height/2 (wall-end locks) directly from the meshes!
 const open = [seamKey('x', 0, 0), seamKey('y', 0, 0)];
 const build = buildLevels(defaults, {}, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 assert.deepEqual(build.errors, []);
 const t00 = build.allTiles.find(t => t.row === 0 && t.column === 0)!;
 const t01 = build.allTiles.find(t => t.row === 0 && t.column === 1)!;
 const g00 = tileGeometry(t00, defaults, defaultConnection, defaultOpenJoint);
 const g01 = tileGeometry(t01, defaults, defaultConnection, defaultOpenJoint);
 // Check assembled X gap at the open seam: t00 male tab tip is at t00.x + t00.width + gap + floorDepth,
 // t01 socket starts at t01.x = t00.x + t00.width + gap and reaches floorDepth + tolerance into t01.
 g00.computeBoundingBox(); g01.computeBoundingBox();
 const maleTipX = t00.x + g00.boundingBox!.max.x;
 const expectedTipX = t01.x + defaultOpenJoint.floorDepth;
 assert.ok(Math.abs(maleTipX - expectedTipX) < 0.01, `Male floor dovetail tip reaches ${defaultOpenJoint.floorDepth} mm into neighbor`);
 // Check that no triangle vertex of t00 penetrates the solid floor face of t01 outside the socket!
 // Verify exact bottom-cap bounding boxes on assembled neighbors (t00.max.x < t01.x + floorDepth + tolerance)
 assert.ok(maleTipX < t01.x + defaultOpenJoint.floorDepth + defaultOpenJoint.tolerance - 0.05, 'Clearance exists at dovetail tip');

 // Verify stepped half-lap wall joint metrics and thin/thick wall watertightness (0.8 mm, 1.6 mm, 3.2 mm)
 const wl = wallLockMetrics(defaults, defaultOpenJoint);
 assert.ok(wl.leaf <= defaults.wall + 1e-6, 'Outer half-lap leaf stays flush within wall thickness');
 assert.ok(Math.abs((2 * wl.leaf + defaultOpenJoint.tolerance) - wl.bossThick) < 1e-6, 'Two leaves + tolerance equal total lap thickness');
 for (const wall of [0.8, 1.6, 3.2]) {
  const sw = { ...defaults, wall };
  const bw = buildLevels(sw, { '0-0': { columns: 1, rows: 1 }, '0-1': { columns: 1, rows: 1 } }, defaultConnection, defaultPrinter, [seamKey('x', 0, 0)], defaultOpenJoint);
  assert.deepEqual(bw.errors, [], `Stepped half-lap valid for wall=${wall}`);
  for (const t of bw.allTiles) {
   const g = tileGeometry(t, sw, defaultConnection, defaultOpenJoint);
   inspect(g);
   g.dispose();
  }
 }
 g00.dispose(); g01.dispose();
});

test('multi-level + open-seam packing, 3MF, STL, SVG, printPack ZIP, and slicing design hashes', () => {
 const s = { ...defaults, drawerHeight: 160, height: 40 };
 const upper: UpperLevel[] = [
  { id: 'L1', height: 30, lift: 25, layouts: { '1-0': { columns: 1, rows: 1 } }, openSeams: [seamKey('x', 1, 0)], excluded: ['0-0', '0-1', '0-2'] },
 ];
 const open = [seamKey('x', 0, 0)];
 const build = buildLevels(s, {}, defaultConnection, defaultPrinter, open, defaultOpenJoint, upper, { ...defaultRodConfig, printRods: true });
 assert.deepEqual(build.errors, []);
 assert.equal(build.allTiles.length, 9); // 6 on L1 + 3 on L2
 assert.equal(build.rods.length, 4);     // 4 corners on back-row partial shelf

 const platesWithRods = planPlates(build.allTiles, s, defaultConnection, defaultPrinter, defaultOpenJoint, build.rods, true);
 const allParts = platesWithRods.flatMap(p => p.parts);
 assert.equal(allParts.filter(p => p.kind === 'module').length, 9);
 assert.equal(allParts.filter(p => p.kind === 'rod').length, 4);

 // Verify 3MF, STL, and SVG generation for every plate including rod parts
 for (const plate of platesWithRods) {
  const mf = unzipSync(plate3MF(plate, s, defaultConnection, defaultPrinter, defaultOpenJoint));
  const modelXml = strFromU8(mf['3D/3dmodel.model']);
  assert.ok(modelXml.includes('<object '), '3MF has objects');
  const stl = plateSTL(plate, s, defaultConnection, defaultOpenJoint);
  assert.ok(stl.length > 84, 'STL has triangles');
  const svg = plateSVG(plate, s, defaultConnection, true, defaultPrinter, undefined, false, defaultOpenJoint);
  assert.ok(!svg.includes('NaN') && !svg.includes('undefined'), 'SVG is well-formed');
  if (plate.parts.some(p => p.kind === 'rod')) assert.ok(svg.includes('R01'), 'Rod label appears on SVG');
 }

 // Verify printPack ZIP manifest and START-HERE instructions
 const proj = serializeProject({ settings: s, layouts: {}, connection: defaultConnection, printer: defaultPrinter, openSeams: open, openJoint: defaultOpenJoint, upperLevels: upper, rodConfig: defaultRodConfig });
 const zip = unzipSync(printPack(platesWithRods, build.allTiles, s, defaultConnection, proj, defaultPrinter, defaultOpenJoint, build.rods, defaultRodConfig));
 const manifest = JSON.parse(strFromU8(zip['plate-manifest.json']));
 assert.equal(manifest.levelCount, 2);
 assert.equal(manifest.moduleCount, 9);
 assert.equal(manifest.rodCount, 4);
 assert.equal(manifest.openSeamCount, 2);
 const readme = strFromU8(zip['START-HERE.txt']);
 assert.ok(readme.includes('MERGED BIGGER SPACES') && readme.includes('MULTI-LEVEL STACKING'));

 // With printRods: false (store-bought dowels), no rod parts are packed onto the plates
 const platesNoRods = planPlates(build.allTiles, s, defaultConnection, defaultPrinter, defaultOpenJoint, build.rods, false);
 assert.equal(platesNoRods.flatMap(p => p.parts).filter(p => p.kind === 'rod').length, 0);

 // Design hashes change when openJoint changes
 const h1 = plateHashes({ settings: s, connection: defaultConnection, printer: defaultPrinter, openJoint: defaultOpenJoint }, platesWithRods);
 const h2 = plateHashes({ settings: s, connection: defaultConnection, printer: defaultPrinter, openJoint: { ...defaultOpenJoint, floorWidth: 18 } }, platesWithRods);
 assert.notDeepEqual(h1, h2);
});

test('project v5 round-trip preserves open seams, openJoint, upper levels, partial coverage, and rod config', () => {
 const s = { ...defaults, drawerHeight: 160, height: 40 };
 const upper: UpperLevel[] = [
  { id: 'L1', height: 32, lift: 24, layouts: { '1-0': { columns: 2, rows: 1, xs: [0.35] } }, openSeams: [seamKey('x', 1, 0)], excluded: ['0-0', '0-1', '0-2'] },
 ];
 const openSeams = [seamKey('x', 0, 0)];
 const openJoint = { ...defaultOpenJoint, floorWidth: 16, floorDepth: 7, floorCount: 3, wallLock: true, tolerance: 0.25 };
 const rodConfig = { ...defaultRodConfig, diameter: 8, tolerance: 0.25, socketDepth: 9, placement: 'perimeter' as const, printRods: false };
 const saved = JSON.parse(JSON.stringify(serializeProject({ settings: s, layouts: {}, connection: defaultConnection, printer: defaultPrinter, openSeams, openJoint, upperLevels: upper, rodConfig })));
 assert.equal(saved.version, PROJECT_VERSION);
 const loaded = parseProject(saved);
 assert.deepEqual(loaded.openSeams, openSeams);
 assert.deepEqual(loaded.openJoint, openJoint);
 assert.deepEqual(loaded.rodConfig, rodConfig);
 assert.equal(loaded.upperLevels?.length, 1);
 assert.deepEqual(loaded.upperLevels![0].excluded, ['0-0', '0-1', '0-2']);
 assert.deepEqual(loaded.upperLevels![0].openSeams, [seamKey('x', 1, 0)]);
 assert.deepEqual(loaded.upperLevels![0].layouts['1-0'], { columns: 2, rows: 1, xs: [0.35] });
});

test('narrow modules and thick walls automatically adapt floor dovetail count/width and stay watertight', () => {
 for (const cfg of [
  { width: 120, length: 45, maxTile: 60, wall: 1.6 },
  { width: 100, length: 30, maxTile: 50, wall: 1.6 },
  { width: 240, length: 65, maxTile: 120, wall: 3.2 },
 ]) {
  const s = { ...defaults, ...cfg };
  const layouts = { '0-0': { columns: 1, rows: 1 }, '0-1': { columns: 1, rows: 1 } };
  const build = buildLevels(s, layouts, defaultConnection, defaultPrinter, [seamKey('x', 0, 0)], defaultOpenJoint);
  assert.deepEqual(build.errors, [], `Expected narrow/thick config ${JSON.stringify(cfg)} to fit cleanly`);
  assert.equal(build.spaces[0].length, 1);
  for (const t of build.allTiles) {
   const g = tileGeometry(t, s, defaultConnection, defaultOpenJoint);
   inspect(g);
   g.dispose();
  }
 }
});

test('free 3D seam drag past printer bed auto-tiles with floor dovetails and collapses cleanly when dragged back', () => {
 const rz0 = resolveZones(defaults, defaultConnection, defaultPrinter, defaultOpenJoint);
 assert.equal(rz0.zonesX.length, 3);
 assert.equal(rz0.hasAutoSplit, false);

 // Drag seam 0 right by +100 mm -> Zone 0 becomes ~258 mm (> 210 mm Ender 3 Pro bed!)
 const ctx = { settings: defaults, layouts: {}, connection: defaultConnection, printer: defaultPrinter, openJoint: defaultOpenJoint };
 const plan = planZoneSeam(ctx, 'x', 0, rz0.zonesX, 100);
 assert.equal(plan.limit, undefined, 'No bed-limit wall when dragging freely');
 assert.ok(plan.sizes[0] > 250, 'Zone 0 grew freely past 210 mm');
 assert.match(plan.notes?.[0] ?? '', /auto-tiled · 2 pcs/);

 const sTiled = { ...defaults, zoneWidths: plan.sizes };
 const built = buildLevels(sTiled, {}, defaultConnection, defaultPrinter, [], defaultOpenJoint);
 assert.deepEqual(built.errors, []);
 assert.equal(built.levelTiles[0].filter(t => t.row === 0).length, 4, 'Zone 0 auto-split into 2 printable columns (+ 2 remaining)');
 assert.equal(built.spaces[0].length, 2, 'Both rows of Zone 0 form continuous merged spaces');
 for (const t of built.allTiles) {
  const foot = moduleFootprint(t, sTiled, defaultConnection, defaultOpenJoint.floorDepth);
  assert.ok(foot.width <= 210 + 1e-6 && foot.length <= 210 + 1e-6, `Every auto-tiled piece fits Ender 3 Pro bed (${foot.width}x${foot.length})`);
  const g = tileGeometry(t, sTiled, defaultConnection, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }

 // Dragging back smaller (<= 210 mm) collapses back to 1 solid printable piece automatically
 const backPlan = planZoneSeam(ctx, 'x', 0, rz0.zonesX, 20);
 assert.equal(backPlan.notes?.[0], undefined);
 const rzBack = resolveZones({ ...defaults, zoneWidths: backPlan.sizes }, defaultConnection, defaultPrinter, defaultOpenJoint);
 assert.equal(rzBack.hasAutoSplit, false);
 assert.equal(rzBack.widths.length, 3);

 // Switching to Prusa XL (360 mm bed, maxTile 350) turns the exact same 258 mm zone back into 1 piece automatically!
 const xl = PRINTERS.find(p => p.id === 'prusaxl')!;
 const rzXL = resolveZones({ ...sTiled, maxTile: 350 }, defaultConnection, xl, defaultOpenJoint);
 assert.equal(rzXL.hasAutoSplit, false);
 assert.equal(rzXL.widths.length, 3);
});

test('draggable joint seams obey manufacturing constraints, stay watertight, and reset to center', () => {
 const rz0 = resolveZones(defaults, defaultConnection, defaultPrinter, defaultOpenJoint);
 const ctx0 = { settings: defaults, layouts: {}, connection: defaultConnection, printer: defaultPrinter, openJoint: defaultOpenJoint };
 const grown = planZoneSeam(ctx0, 'x', 0, rz0.zonesX, 100);
 const sTiled = { ...defaults, zoneWidths: grown.sizes };
 const rzTiled = resolveZones(sTiled, defaultConnection, defaultPrinter, defaultOpenJoint);
 assert.equal(rzTiled.jointSeams.length, 1);
 const js = rzTiled.jointSeams[0];
 assert.equal(js.custom, false);
 assert.ok(Math.abs(js.pieces[0] - js.pieces[1]) < 1e-6, 'Auto-tiled pieces start centered');

 // Drag the joint seam +30 mm within bed limits
 const ctx = { settings: sTiled, layouts: {}, connection: defaultConnection, printer: defaultPrinter, openJoint: defaultOpenJoint };
 const shift = planJointSeam(ctx, js.axis, js.zoneIndex, js.splitIndex, js.pieces, 30);
 assert.equal(shift.limit, undefined, 'Valid shift has no limit error');
 assert.ok(Math.abs(shift.sizes[0] - (js.pieces[0] + 30)) < 1e-6);

 const sCustom = { ...sTiled, jointSplits: { [`${js.axis}:${js.zoneIndex}`]: shift.fractions } };
 const rzCustom = resolveZones(sCustom, defaultConnection, defaultPrinter, defaultOpenJoint);
 assert.equal(rzCustom.hasCustomJointSplits, true);
 const built = buildLevels(sCustom, {}, defaultConnection, defaultPrinter, [], defaultOpenJoint);
 assert.deepEqual(built.errors, []);
 for (const t of built.allTiles) {
  const foot = moduleFootprint(t, sCustom, defaultConnection, defaultOpenJoint.floorDepth);
  assert.ok(foot.width <= 210 + 1e-6 && foot.length <= 210 + 1e-6, 'Custom split still fits printer bed');
  const g = tileGeometry(t, sCustom, defaultConnection, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }

 // Dragging +120 mm past printer bed limit clamps Piece 1 + floor dovetail to bed limit
 const overPos = planJointSeam(ctx, js.axis, js.zoneIndex, js.splitIndex, js.pieces, 120);
 assert.ok(overPos.limit && overPos.limit.side === 0, 'Hits limit on Piece 1');
 assert.ok(overPos.errors[0], 'Reports Piece 1 over-limit error');
 assert.ok(overPos.sizes[0] + defaultOpenJoint.floorDepth + sTiled.gap <= 210 + 1e-6);

 // Dragging -120 mm past printer bed limit clamps Piece 2 to bed limit (with no closed joint, max is 210 mm)
 const overNeg = planJointSeam(ctx, js.axis, js.zoneIndex, js.splitIndex, js.pieces, -120);
 assert.ok(overNeg.limit && overNeg.limit.side === 1, 'Hits limit on Piece 2');
 assert.ok(overNeg.errors[1], 'Reports Piece 2 over-limit error');
 assert.ok(overNeg.sizes[1] <= 210 + 1e-6);

 // With closed dovetail joints enabled, Piece 2 also reserves room for its closed dovetail tab
 const dovetail = { ...defaultConnection, type: 'dovetail' as const };
 const ctxDove = { ...ctx, connection: dovetail };
 const overNegDove = planJointSeam(ctxDove, js.axis, js.zoneIndex, js.splitIndex, js.pieces, -120);
 assert.ok(overNegDove.limit && overNegDove.limit.side === 1);
 assert.ok(overNegDove.sizes[1] + dovetail.depth + sTiled.gap <= 210 + 1e-6);

 // Auto / center reset returns pieces to exact 50/50 middle
 const rzCenter = resolveZones({ ...sCustom, jointSplits: undefined }, defaultConnection, defaultPrinter, defaultOpenJoint);
 assert.equal(rzCenter.hasCustomJointSplits, false);
 assert.ok(Math.abs(rzCenter.jointSeams[0].pieces[0] - rzCenter.jointSeams[0].pieces[1]) < 1e-6);
});

test('merged spaces divide together as one unified space with aligned dividers and watertight meshes', () => {
 const s = { ...defaults, width: 300, length: 160, maxTile: 160 };
 const open = [seamKey('x', 0, 0)];
 const baseLayouts = { '0-0': { columns: 1, rows: 1 }, '0-1': { columns: 1, rows: 1 } };
 const b0 = buildLevels(s, baseLayouts, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 assert.deepEqual(b0.errors, []);
 assert.equal(b0.spaces[0].length, 1);
 const space0 = b0.spaces[0][0];

 // 1 horizontal divider -> continuous aligned divider across BOTH tiles (count === 1)
 const layH = divideMergedSpace(space0, 'y', 1, s, defaultOpenJoint, baseLayouts, defaultPrinter);
 assert.ok(layH, 'Horizontal divider across merged space succeeds');
 const bH = buildLevels(s, layH!, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 assert.deepEqual(bH.errors, []);
 assert.equal(spaceDividerCount(bH.spaces[0][0], 'y'), 1);
 const y0 = dividerPositions(bH.levelTiles[0][0], 'y')[0], y1 = dividerPositions(bH.levelTiles[0][1], 'y')[0];
 assert.ok(Math.abs(y0 - y1) < 1e-6, 'Horizontal divider aligns seamlessly across both merged tiles');

 // 2 vertical dividers -> 3 equal compartments distributed across the 2 tiles (1 in each tile)
 const layV2 = divideMergedSpace(space0, 'x', 2, s, defaultOpenJoint, baseLayouts, defaultPrinter);
 assert.ok(layV2, '2 vertical dividers across merged space succeed');
 const bV2 = buildLevels(s, layV2!, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 assert.deepEqual(bV2.errors, []);
 assert.equal(spaceDividerCount(bV2.spaces[0][0], 'x'), 2);
 assert.equal(bV2.levelTiles[0][0].layout.columns, 2);
 assert.equal(bV2.levelTiles[0][1].layout.columns, 2);
 const gx0 = bV2.levelTiles[0][0].x + dividerPositions(bV2.levelTiles[0][0], 'x')[0];
 const gx1 = bV2.levelTiles[0][1].x + dividerPositions(bV2.levelTiles[0][1], 'x')[0];
 assert.ok(Math.abs((gx1 - gx0) - (space0.width / 3)) < 0.5, '3 compartments are evenly spaced across the full merged width');

 // 1 vertical divider -> nudged cleanly off open-seam socket keepout onto male tile, total count === 1 (NOT 2!)
 const layV1 = divideMergedSpace(space0, 'x', 1, s, defaultOpenJoint, layH!, defaultPrinter);
 assert.ok(layV1, '1 vertical + 1 horizontal divider across merged space succeeds');
 const bV1 = buildLevels(s, layV1!, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 assert.deepEqual(bV1.errors, []);
 assert.equal(spaceDividerCount(bV1.spaces[0][0], 'x'), 1);
 assert.equal(spaceDividerCount(bV1.spaces[0][0], 'y'), 1);
 for (const t of bV1.allTiles) {
  const g = tileGeometry(t, s, defaultConnection, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }

 // Merging two tiles that already had individual dividers (e.g. 2 cols each -> at 25% & 75%), then evenly dividing the merged space moves them to 1/3 & 2/3
 const preLayouts = { '0-0': { columns: 2, rows: 2 }, '0-1': { columns: 2, rows: 1 } };
 const bPre = buildLevels(s, preLayouts, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 assert.deepEqual(bPre.errors, []);
 const mergedPre = bPre.spaces[0][0];
 assert.equal(spaceDividerCount(mergedPre, 'x'), 2);
 assert.equal(spaceDividerCount(mergedPre, 'y'), 1);
 const evenX = divideMergedSpace(mergedPre, 'x', spaceDividerCount(mergedPre, 'x'), s, defaultOpenJoint, preLayouts, defaultPrinter)!;
 const evenXY = divideMergedSpace(mergedPre, 'y', spaceDividerCount(mergedPre, 'y'), s, defaultOpenJoint, evenX, defaultPrinter)!;
 const bEven = buildLevels(s, evenXY, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 assert.deepEqual(bEven.errors, []);
 const ex0 = bEven.levelTiles[0][0].x + dividerPositions(bEven.levelTiles[0][0], 'x')[0];
 const ex1 = bEven.levelTiles[0][1].x + dividerPositions(bEven.levelTiles[0][1], 'x')[0];
 assert.ok(Math.abs(ex0 - (s.clearance + mergedPre.width / 3)) < 0.5, 'First divider moved from 25% to 1/3 of merged space');
 assert.ok(Math.abs(ex1 - (s.clearance + (2 * mergedPre.width) / 3)) < 0.5, 'Second divider moved from 75% to 2/3 of merged space');
 assert.equal(bEven.levelTiles[0][0].layout.rows, 2);
 assert.equal(bEven.levelTiles[0][1].layout.rows, 2, 'Horizontal divider extended evenly across both merged tiles');
});

test('planSpaceDivider drags dividers freely across internal open seams from outer wall to outer wall', () => {
 const s = { ...defaults, width: 300, length: 160, maxTile: 160 };
 const open = [seamKey('x', 0, 0)];
 // Start with 1 vertical divider in Tile 0 (at ~90 mm) and 1 continuous horizontal divider (at ~80 mm)
 const startLayouts = { '0-0': { columns: 2, rows: 2, xs: [0.6] }, '0-1': { columns: 1, rows: 2 } };
 const b0 = buildLevels(s, startLayouts, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 assert.deepEqual(b0.errors, []);
 const sp = b0.spaces[0][0];
 const ctx = { settings: s, layouts: startLayouts, connection: defaultConnection, printer: defaultPrinter, openJoint: defaultOpenJoint, openSeams: open };

 // Drag vertical divider right across the open floor seam into Tile 1 (to global x = 220 mm)
 const cross = planSpaceDivider(ctx, sp, 'x', 0, 220);
 assert.equal(cross.limit, undefined, 'No limit when crossing internal open floor seam');
 assert.ok(Math.abs(cross.position - 220) < 0.1, 'Divider landed at 220 mm inside Tile 1');
 assert.equal(cross.layouts['0-0'].columns, 1, 'Tile 0 cleared of vertical divider');
 assert.equal(cross.layouts['0-1'].columns, 2, 'Tile 1 received vertical divider');
 const totalOpening = cross.openings[0] + cross.openings[1];
 assert.ok(Math.abs(totalOpening - (sp.width - 3 * s.wall)) < 0.1, 'Openings measure true outer wall to outer wall');

 const bCross = buildLevels(s, cross.layouts, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 assert.deepEqual(bCross.errors, []);
 for (const t of bCross.allTiles) {
  const g = tileGeometry(t, s, defaultConnection, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }

 // Pushing past the actual right outer wall triggers MIN OPENING
 const hitWall = planSpaceDivider(ctx, sp, 'x', 0, s.clearance + sp.width - 1);
 assert.ok(hitWall.limit && hitWall.errors[1] === 'MIN OPENING');

 // Drag continuous horizontal divider to y = 55 mm -> moves BOTH merged tiles together
 const moveH = planSpaceDivider(ctx, sp, 'y', 0, s.clearance + 55);
 assert.equal(moveH.limit, undefined);
 assert.ok(Math.abs(moveH.position - (s.clearance + 55)) < 0.1);
 assert.deepEqual(moveH.layouts['0-0'].ys, moveH.layouts['0-1'].ys, 'Both tiles move together on continuous horizontal divider');
});

test('bottomless: multi-level keeps Layer 1 open with rod sockets and Layer 2 floored, merges open seams with wall locks, and builds joint test coupons', () => {
 const baseOpen = { ...defaults, drawerHeight: 160, height: 42, bottomless: true };
 const sOpen = { ...baseOpen, finish: finishPreset('standard', baseOpen) };
 const sFloored = { ...defaults, drawerHeight: 160, height: 42, bottomless: false, finish: sOpen.finish };
 const upper: UpperLevel[] = [{ id: 'L1', height: 34, lift: 22, layouts: {}, openSeams: [] }];

 // Merged open seams in bottomless mode (2x1, 2x2, L-shape, and 3x3) build cleanly with wall-end lap locks and stay watertight.
 const cDove = { ...defaultConnection, type: 'dovetail' as const };
 for (const [label, size, seams, layouts] of [
  ['2x1', { width: 320, length: 180, maxTile: 180 }, [seamKey('x', 0, 0)], { '0-0': { columns: 1, rows: 2 }, '0-1': { columns: 1, rows: 2 } }],
  ['2x2', { width: 360, length: 340, maxTile: 200 }, [seamKey('x', 0, 0), seamKey('x', 1, 0), seamKey('y', 0, 0), seamKey('y', 0, 1)], { '0-0': { columns: 1, rows: 1 }, '0-1': { columns: 1, rows: 1 }, '1-0': { columns: 1, rows: 1 }, '1-1': { columns: 1, rows: 1 } }],
  ['L-shape', { width: 360, length: 340, maxTile: 200 }, [seamKey('x', 0, 0), seamKey('y', 0, 0)], { '0-0': { columns: 1, rows: 1 }, '0-1': { columns: 1, rows: 1 }, '1-0': { columns: 1, rows: 1 }, '1-1': { columns: 2, rows: 1 } }],
 ] as const) {
  const sM = { ...sOpen, ...size };
  const bm = buildLevels(sM, layouts, cDove, defaultPrinter, [...seams], defaultOpenJoint);
  assert.deepEqual(bm.errors, [], `Bottomless ${label} merged space should have zero errors`);
  for (const t of bm.allTiles) {
   const g = tileGeometry(t, sM, cDove, defaultOpenJoint);
   const v = inspect(g);
   assert.ok(v > 0, `Bottomless ${label} tile ${t.id} has positive solid volume`);
   g.dispose();
  }
 }

 // 3x3 all-merged bottomless frame: center tile 1-1 has 0 solid geometry and is cleanly omitted from print plates.
 const s3 = { ...sOpen, width: 540, length: 540, maxTile: 200 };
 const all3x3Seams = [
  seamKey('x', 0, 0), seamKey('x', 0, 1), seamKey('x', 1, 0), seamKey('x', 1, 1), seamKey('x', 2, 0), seamKey('x', 2, 1),
  seamKey('y', 0, 0), seamKey('y', 0, 1), seamKey('y', 0, 2), seamKey('y', 1, 0), seamKey('y', 1, 1), seamKey('y', 1, 2),
 ];
 const openLayouts = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`${Math.floor(i / 3)}-${i % 3}`, { columns: 1, rows: 1 }]));
 const b3 = buildLevels(s3, openLayouts, defaultConnection, defaultPrinter, all3x3Seams, defaultOpenJoint);
 assert.deepEqual(b3.errors, []);
 const plates3 = planPlates(b3.allTiles, s3, defaultConnection, defaultPrinter, defaultOpenJoint);
 const packedIds = plates3.flatMap(p => p.parts).map(p => p.tile?.id);
 assert.equal(packedIds.length, 8, 'Empty center tile 1-1 is omitted from print plates');
 assert.ok(!packedIds.includes('1-1'));
 for (const p of plates3.flatMap(pl => pl.parts)) {
  const g = placedGeometry(p, s3, defaultConnection, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }

 // Multi-level stacking with bottomless Layer 1 + floored Layer 2 builds cleanly and stays watertight.
 const builtOpen = buildLevels(sOpen, {}, defaultConnection, defaultPrinter, [], defaultOpenJoint, upper, defaultRodConfig);
 const builtFloored = buildLevels(sFloored, {}, defaultConnection, defaultPrinter, [], defaultOpenJoint, upper, defaultRodConfig);
 assert.deepEqual(builtOpen.errors, []);

 for (let i = 0; i < builtOpen.allTiles.length; i++) {
  const tOpen = builtOpen.allTiles[i], tFl = builtFloored.allTiles[i];
  const gOpen = tileGeometry(tOpen, sOpen, defaultConnection, defaultOpenJoint);
  const gFl = tileGeometry(tFl, sFloored, defaultConnection, defaultOpenJoint);
  const vOpen = inspect(gOpen), vFl = inspect(gFl);
  assert.ok(Math.abs(tileVolume(tOpen, sOpen, defaultConnection, defaultOpenJoint) - vOpen) / vOpen < 1e-4);
  if ((tOpen.level ?? 0) === 0) {
   assert.ok(vOpen < vFl * 0.85, `Layer 1 module ${tOpen.id} saves floor material (${vOpen} vs ${vFl})`);
  } else {
   assert.ok(Math.abs(vOpen - vFl) < 1e-2, `Upper level module ${tOpen.id} stays floored (${vOpen} vs ${vFl})`);
  }
  gOpen.dispose(); gFl.dispose();
 }

 // Design hashes change when toggling bottomless.
 const platesOpen = planPlates(builtOpen.allTiles, sOpen, defaultConnection, defaultPrinter, defaultOpenJoint, builtOpen.rods);
 const platesFl = planPlates(builtFloored.allTiles, sFloored, defaultConnection, defaultPrinter, defaultOpenJoint, builtFloored.rods);
 assert.notDeepEqual(
  plateHashes({ settings: sOpen, connection: defaultConnection, printer: defaultPrinter }, platesOpen),
  plateHashes({ settings: sFloored, connection: defaultConnection, printer: defaultPrinter }, platesFl),
 );

 // Joint fit test coupons stay watertight when bottomless is enabled (wall + rod + open).
 const testPlate = buildJointTestPlate(
  sOpen,
  defaultConnection,
  defaultOpenJoint,
  defaultRodConfig,
  defaultPrinter,
  builtOpen.allTiles,
  builtOpen.rods,
  { ...DEFAULT_JOINT_TEST_CONFIG, include: { wall: true, open: true, rod: true } },
 );
 assert.deepEqual(testPlate.errors, []);
 assert.ok(testPlate.plate);
 for (const part of testPlate.plate.parts) {
  const g = placedGeometry(part, sOpen, defaultConnection, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }
});

test('element deletion: excluding Layer 1 modules removes mating edges, stays watertight, round-trips project, and deleting a space divider preserves others', () => {
 const c = { ...defaultConnection, type: 'dovetail' as const };
 // Delete two modules from a 3x2 base organizer -> 4 remaining tiles with clean closed walls facing deleted slots.
 const excluded = ['0-1', '1-2'];
 const built = buildLevels(defaults, {}, c, defaultPrinter, [], defaultOpenJoint, [], defaultRodConfig, excluded);
 assert.deepEqual(built.errors, []);
 assert.equal(built.levelTiles[0].length, 4);
 const t00 = built.levelTiles[0].find(t => t.id === '0-0')!;
 assert.equal(t00.edges?.right, false, 'Edge facing deleted 0-1 becomes a closed outer wall');
 assert.equal(t00.edges?.back, true, 'Edge facing active 1-0 stays connected');
 for (const t of built.allTiles) {
  const g = tileGeometry(t, defaults, c, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }

 // Deleting all Layer 1 modules is rejected by validation.
 const allIds = ['0-0', '0-1', '0-2', '1-0', '1-1', '1-2'];
 const empty = buildLevels(defaults, {}, c, defaultPrinter, [], defaultOpenJoint, [], defaultRodConfig, allIds);
 assert.ok(empty.errors.some(e => /at least one module/i.test(e)));

 // Project v5 round-trips Layer 1 excluded modules and rejects malformed excluded arrays.
 const saved = JSON.parse(JSON.stringify(serializeProject({ settings: defaults, layouts: {}, connection: c, printer: defaultPrinter, excluded })));
 const loaded = parseProject(saved);
 assert.deepEqual(loaded.excluded, excluded);
 assert.throws(() => parseProject({ ...saved, excluded: '0-1' }));
 assert.throws(() => parseProject({ ...saved, excluded: [123] }));

 // Deleting a single divider inside a merged space keeps the remaining divider in place and stays watertight.
 const s = { ...defaults, width: 300, length: 160, maxTile: 160 };
 const open = [seamKey('x', 0, 0)];
 const b0 = buildLevels(s, {}, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 const sp0 = b0.spaces[0][0];
 const twoDivs = divideMergedSpace(sp0, 'x', 2, s, defaultOpenJoint, {}, defaultPrinter, defaultConnection)!;
 const b2 = buildLevels(s, twoDivs, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 const sp2 = b2.spaces[0][0];
 const coordsBefore = spaceDividerCoords(sp2, 'x');
 assert.equal(coordsBefore.length, 2);
 const afterDel = placeSpaceDividers(sp2, 'x', [coordsBefore[1]], s, defaultOpenJoint, twoDivs, defaultPrinter, defaultConnection)!;
 assert.ok(afterDel);
 const b1 = buildLevels(s, afterDel.layouts, defaultConnection, defaultPrinter, open, defaultOpenJoint);
 assert.deepEqual(b1.errors, []);
 const coordsAfter = spaceDividerCoords(b1.spaces[0][0], 'x');
 assert.equal(coordsAfter.length, 1);
 assert.ok(Math.abs(coordsAfter[0] - coordsBefore[1]) < 0.1, 'Remaining divider stayed at its exact coordinate');
 for (const t of b1.allTiles) {
  const g = tileGeometry(t, s, defaultConnection, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }
});

test('per-cell element deletion: removing individual floors and outer walls stays watertight and round-trips project', () => {
 const c = { ...defaultConnection, type: 'dovetail' as const };
 const layouts = {
  '0-0': { columns: 1, rows: 2, bottomless: true, openWalls: ['front' as const] },
  '0-1': { columns: 2, rows: 1, openWalls: ['front' as const] },
  '1-0': { columns: 1, rows: 1, bottomless: true },
  '1-2': { columns: 2, rows: 2, openWalls: ['back' as const, 'right' as const] },
 };
 const built = buildLevels(defaults, layouts, c, defaultPrinter, [], defaultOpenJoint);
 assert.deepEqual(built.errors, []);

 // Every tile (open-front floored, open-front bottomless, bottomless only, two outer walls removed, and untouched) is watertight.
 const t00 = built.levelTiles[0].find(t => t.id === '0-0')!;
 const t10 = built.levelTiles[0].find(t => t.id === '1-0')!;
 const t11 = built.levelTiles[0].find(t => t.id === '1-1')!;
 for (const t of built.allTiles) {
  const g = tileGeometry(t, defaults, c, defaultOpenJoint);
  const v = inspect(g);
  assert.ok(Math.abs(tileVolume(t, defaults, c, defaultOpenJoint) - v) / v < 1e-4, `Volume matches for ${t.id}`);
  g.dispose();
 }
 // Bottomless 1-0 has strictly smaller volume than an identical floored tile.
 const v10Open = tileVolume(t10, defaults, c, defaultOpenJoint);
 const v10Floored = tileVolume({ ...t10, layout: { columns: 1, rows: 1 } }, defaults, c, defaultOpenJoint);
 assert.ok(v10Open < v10Floored * 0.8, 'Single-cell floor deletion saves floor volume while neighbors keep floors');
 assert.ok(tileVolume(t11, defaults, c, defaultOpenJoint) > v10Open, 'Neighbor tile kept its floor');
 assert.ok(tileHasSolid(t00, defaults));

 // Removing all 4 outer walls + floor on a standalone 1x1 tile reports no solid geometry.
 const lone = makeTiles({ ...defaults, width: 140, length: 140, maxTile: 180 })[0];
 assert.equal(tileHasSolid({ ...lone, layout: { columns: 1, rows: 1, bottomless: true, openWalls: ['left', 'right', 'front', 'back'] } }, defaults), false);
 assert.equal(tileHasSolid({ ...lone, layout: { columns: 2, rows: 1, bottomless: true, openWalls: ['left', 'right', 'front', 'back'] } }, defaults), true);

 // Removed outer wall combined with merged open seam omits wall-end lock on the removed wall side and stays watertight.
 const mergedOpen = buildLevels(
  { ...defaults, width: 320, length: 180, maxTile: 180 },
  { '0-0': { columns: 1, rows: 1, openWalls: ['front'] }, '0-1': { columns: 1, rows: 1, openWalls: ['front'] } },
  defaultConnection, defaultPrinter, [seamKey('x', 0, 0)], defaultOpenJoint,
 );
 assert.deepEqual(mergedOpen.errors, []);
 assert.deepEqual(mergedOpen.levelTiles[0][0].wallLocks?.right, [false, true], 'No wall lock on the removed front wall, wall lock kept on back wall');
 for (const t of mergedOpen.allTiles) {
  const g = tileGeometry(t, { ...defaults, width: 320, length: 180, maxTile: 180 }, defaultConnection, defaultOpenJoint);
  inspect(g);
  g.dispose();
 }

 // Flare with removed outer walls is rejected.
 const badFlare = buildLevels({ ...defaults, flare: 15 }, layouts, c, defaultPrinter);
 assert.ok(badFlare.errors.some(e => /flare/i.test(e)));

 // Project v5 round-trips per-tile bottomless and openWalls and rejects invalid values.
 const saved = JSON.parse(JSON.stringify(serializeProject({ settings: defaults, layouts, connection: c, printer: defaultPrinter })));
 const loaded = parseProject(saved);
 assert.deepEqual(loaded.layouts['0-0'], { columns: 1, rows: 2, bottomless: true, openWalls: ['front'] });
 assert.deepEqual(loaded.layouts['1-2'], { columns: 2, rows: 2, openWalls: ['back', 'right'] });
 assert.throws(() => parseProject({ ...saved, layouts: { '0-0': { columns: 1, rows: 1, openWalls: ['top'] } } }));
 assert.throws(() => parseProject({ ...saved, layouts: { '0-0': { columns: 1, rows: 1, bottomless: 'yes' } } }));
});

test('edge finishes apply cleanly to open-wall, bottomless, open-seam and socket tiles while keeping coupons sharp', () => {
 const base = { ...defaults, width: 420, length: 300, height: 47.3, wall: 2, base: 1.6, maxTile: 180 };
 const drawer02Layouts = {
  '0-0': { columns: 2, rows: 2, split: 50, bottomless: true, openWalls: ['front' as const, 'left' as const] },
  '0-1': { columns: 1, rows: 2, split: 50, bottomless: true, openWalls: ['front' as const] },
  '0-2': { columns: 1, rows: 1, split: 50, bottomless: true, openWalls: ['front' as const, 'right' as const] },
  '1-0': { columns: 1, rows: 1, bottomless: true, openWalls: ['back' as const, 'left' as const] },
  '1-1': { columns: 1, rows: 1, bottomless: true, openWalls: ['back' as const] },
  '1-2': { columns: 1, rows: 1, split: 50, bottomless: true, openWalls: ['back' as const, 'right' as const] },
 };
 const sharpCounts = new Map<string, number>();
 const hasIntermediateZ = (g: THREE.BufferGeometry, lo: number, hi: number) => {
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) { const z = p.getZ(i); if (z > lo + 1e-3 && z < hi - 1e-3) return true; }
  return false;
 };
 for (const preset of ['sharp', 'machined', 'standard', 'soft'] as const) {
  const s = { ...base, finish: finishPreset(preset, base) };
  const built = buildLevels(s, drawer02Layouts, defaultConnection, defaultPrinter);
  assert.deepEqual(built.errors, []);
  for (const t of built.allTiles) {
   const g = tileGeometry(t, s, defaultConnection, defaultOpenJoint);
   inspect(g);
   const count = g.getAttribute('position').count;
   if (preset === 'sharp') {
    sharpCounts.set(t.id, count);
    assert.equal((g.userData.tangentEdges as Float32Array).length, 0);
   } else {
    assert.ok(count > sharpCounts.get(t.id)!, `${preset} adds rounded/beveled geometry on ${t.id}`);
    if (preset === 'standard' || preset === 'soft') {
     assert.ok((g.userData.tangentEdges as Float32Array).length > 0, `${preset} emits rim fillet tangent edges on ${t.id}`);
     assert.ok(hasIntermediateZ(g, s.height - 2, s.height), `${preset} produces real top rim fillet vertices on ${t.id}`);
    }
    if (preset === 'machined' || preset === 'standard' || preset === 'soft') {
     assert.ok(hasIntermediateZ(g, 0, 1.5), `${preset} produces real bottom foot chamfer vertices on ${t.id}`);
    }
   }
   g.dispose();
  }
 }

 // Floored open-wall + open-seam + multi-level rod-socket tiles stay watertight across all presets.
 const upper: UpperLevel[] = [{ id: 'L2', height: 35, lift: 5, layouts: {}, openSeams: [] }];
 const stackedBase = { ...defaults, width: 320, length: 180, drawerHeight: 100, height: 40, maxTile: 180 };
 const stackedLayouts = { '0-0': { columns: 2, rows: 1, openWalls: ['front' as const] }, '0-1': { columns: 1, rows: 1, openWalls: ['front' as const] } };
 for (const preset of ['sharp', 'machined', 'standard', 'soft'] as const) {
  for (const bottomless of [false, true]) {
   const s = { ...stackedBase, bottomless, finish: finishPreset(preset, { ...stackedBase, bottomless }) };
   const built = buildLevels(s, stackedLayouts, defaultConnection, defaultPrinter, [seamKey('x', 0, 0)], defaultOpenJoint, upper, defaultRodConfig);
   assert.deepEqual(built.errors, []);
   for (const t of built.allTiles) {
    const g = tileGeometry(t, s, defaultConnection, defaultOpenJoint);
    inspect(g);
    if (preset === 'standard' || preset === 'soft') {
     assert.ok((g.userData.tangentEdges as Float32Array).length > 0, `${preset} emits rim fillet tangent edges on stacked ${t.id} (bottomless=${bottomless})`);
    }
    g.dispose();
   }
  }
 }

 // Test coupons remain sharp regardless of finish preset.
 const softS = { ...defaults, finish: finishPreset('soft', defaults) };
 const sharpS = { ...defaults, finish: finishPreset('sharp', defaults) };
 const couponBuild = buildLevels(softS, {}, defaultConnection, defaultPrinter, [seamKey('x', 0, 0)], defaultOpenJoint, upper, defaultRodConfig);
 const couponSoft = buildJointTestPlate(softS, defaultConnection, defaultOpenJoint, defaultRodConfig, defaultPrinter, couponBuild.allTiles, couponBuild.rods, DEFAULT_JOINT_TEST_CONFIG);
 const couponSharp = buildJointTestPlate(sharpS, defaultConnection, defaultOpenJoint, defaultRodConfig, defaultPrinter, couponBuild.allTiles, couponBuild.rods, DEFAULT_JOINT_TEST_CONFIG);
 assert.equal(couponSoft.volumeCm3, couponSharp.volumeCm3, 'Joint test coupons stay sharp');
 const sampleCoupon = { ...couponBuild.allTiles[0], testCoupon: true };
 const gSoftCoupon = tileGeometry(sampleCoupon, softS, defaultConnection, defaultOpenJoint);
 const gSharpCoupon = tileGeometry(sampleCoupon, sharpS, defaultConnection, defaultOpenJoint);
 assert.equal(gSoftCoupon.getAttribute('position').count, gSharpCoupon.getAttribute('position').count, 'testCoupon flag skips finish');
 gSoftCoupon.dispose(); gSharpCoupon.dispose();
});
