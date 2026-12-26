import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { unzipSync, strFromU8 } from 'fflate';
import { buildLevels, defaults } from './geometry';
import { defaultConnection, femaleJointPolygon, jointTipChamfer, maleJointPolygon, type Connection } from './connections';
import { defaultPrinter } from './printers';
import { defaultOpenJoint, defaultRodConfig, seamKey, type UpperLevel } from './levels';
import { placedGeometry, plate3MF, plateSTL, plateSVG } from './printing';
import { buildJointTestPlate, DEFAULT_JOINT_TEST_CONFIG, detectActiveJoints, sweepTolerances, type JointTestConfig } from './jointTest';
import { jobsStore, effectiveStatus, configHash } from './jobs';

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

test('sweepTolerances keeps current value, respects minimum 0.10 mm, and shifts upward near bound', () => {
  assert.deepEqual(sweepTolerances(0.2, 'single', 0.05), [0.2]);
  assert.deepEqual(sweepTolerances(0.2, 'sweep3', 0.05), [0.15, 0.2, 0.25]);
  assert.deepEqual(sweepTolerances(0.2, 'sweep5', 0.05), [0.1, 0.15, 0.2, 0.25, 0.3]);
  // At minimum: shifts upward while keeping 0.10 mm
  assert.deepEqual(sweepTolerances(0.1, 'sweep3', 0.05), [0.1, 0.15, 0.2]);
  assert.deepEqual(sweepTolerances(0.1, 'sweep5', 0.05), [0.1, 0.15, 0.2, 0.25, 0.3]);
  // Near minimum: keeps 0.12 mm exact
  assert.deepEqual(sweepTolerances(0.12, 'sweep3', 0.05), [0.12, 0.17, 0.22]);
  // 0.10 mm step
  assert.deepEqual(sweepTolerances(0.2, 'sweep3', 0.1), [0.1, 0.2, 0.3]);
});

test('wall dovetail & tongue fit test plates generate watertight manifold coupons with tactile pips and valid 3MF/STL/SVG', () => {
  for (const type of ['dovetail', 'tongue'] as const) {
    const conn: Connection = { ...defaultConnection, type, width: 12, depth: 4, tolerance: 0.2, count: 2 };
    const built = buildLevels(defaults, {}, conn, defaultPrinter);
    assert.deepEqual(built.errors, []);

    for (const mode of ['single', 'sweep3', 'sweep5'] as const) {
      const cfg: JointTestConfig = { ...DEFAULT_JOINT_TEST_CONFIG, mode, step: 0.05, height: 14 };
      const jt = buildJointTestPlate(defaults, conn, defaultOpenJoint, defaultRodConfig, defaultPrinter, built.allTiles, built.rods, cfg);
      assert.deepEqual(jt.errors, []);
      assert.ok(jt.plate, `Expected plate for ${type} ${mode}`);
      assert.equal(jt.groups.length, 1);
      const expectedRx = mode === 'single' ? 1 : mode === 'sweep3' ? 3 : 5;
      assert.equal(jt.plate.parts.length, 1 + expectedRx);
      assert.equal(jt.groups[0].coupons.length, expectedRx);

      // Every placed coupon must be a single watertight manifold solid inside its packed bounds
      for (const part of jt.plate.parts) {
        const g = placedGeometry(part, defaults, conn, defaultOpenJoint);
        const vol = inspect(g);
        assert.ok(vol > 50, `${part.id} has non-trivial solid volume`);
        g.computeBoundingBox();
        assert.ok(g.boundingBox!.min.x >= part.x - 0.02, `${part.id} min.x within placement`);
        assert.ok(g.boundingBox!.max.x <= part.x + part.placedWidth + 0.02, `${part.id} max.x within placement`);
        assert.ok(g.boundingBox!.min.y >= part.y - 0.02, `${part.id} min.y within placement`);
        assert.ok(g.boundingBox!.max.y <= part.y + part.placedLength + 0.02, `${part.id} max.y within placement`);
        assert.ok(Math.abs(g.boundingBox!.min.z) < 1e-4);
        assert.ok(Math.abs(g.boundingBox!.max.z - 14) < 0.02);
        g.dispose();
      }

      // Check 3MF, STL, and SVG exports
      const threeMf = plate3MF(jt.plate, defaults, conn, defaultPrinter, defaultOpenJoint);
      const unzipped = unzipSync(threeMf);
      const modelXml = strFromU8(unzipped['3D/3dmodel.model']);
      assert.ok(modelXml.includes('<object id="1"'));
      const stl = plateSTL(jt.plate, defaults, conn, defaultOpenJoint);
      assert.ok(stl.byteLength > 84);
      const svg = plateSVG(jt.plate, defaults, conn, true, defaultPrinter, undefined, false, defaultOpenJoint);
      assert.ok(svg.includes('KEY'), 'SVG contains KEY tag');
      if (mode === 'sweep3') {
        assert.ok(svg.includes('1:.15') && svg.includes('2:.20') && svg.includes('3:.25'), 'SVG renders sweep tolerance tags');
      }
    }
  }
});

test('all three joint families together (wall + merged open seam + stacking rod sockets) pack onto one watertight test plate', () => {
  const conn: Connection = { ...defaultConnection, type: 'dovetail', tolerance: 0.2 };
  const s = { ...defaults, drawerHeight: 140, height: 40 };
  const openSeams = [seamKey('x', 0, 0)];
  const upper: UpperLevel[] = [{ id: 'L1', height: 28, lift: 25, layouts: {}, openSeams: [] }];
  const built = buildLevels(s, {}, conn, defaultPrinter, openSeams, defaultOpenJoint, upper, defaultRodConfig);
  assert.deepEqual(built.errors, []);

  const active = detectActiveJoints(conn, built.allTiles, built.rods);
  assert.deepEqual(active, { wall: true, open: true, rod: true });

  const jt = buildJointTestPlate(s, conn, defaultOpenJoint, defaultRodConfig, defaultPrinter, built.allTiles, built.rods, {
    ...DEFAULT_JOINT_TEST_CONFIG,
    mode: 'sweep3',
    step: 0.05,
    height: 14,
  });
  assert.deepEqual(jt.errors, []);
  assert.ok(jt.plate);
  assert.equal(jt.groups.length, 3);
  // 3 groups × (1 key + 3 receivers) = 12 parts, all fitting on one Ender 3 Pro bed!
  assert.equal(jt.plates.length, 1);
  assert.equal(jt.plate.parts.length, 12);
  assert.ok(jt.volumeCm3 > 5 && jt.volumeCm3 < 100, `Compact test volume: ${jt.volumeCm3} cm³`);

  for (const part of jt.plate.parts) {
    const g = placedGeometry(part, s, conn, defaultOpenJoint);
    inspect(g);
    g.computeBoundingBox();
    assert.ok(g.boundingBox!.min.x >= 5 - 0.02 && g.boundingBox!.max.x <= defaultPrinter.width - 5 + 0.02);
    assert.ok(g.boundingBox!.min.y >= 5 - 0.02 && g.boundingBox!.max.y <= defaultPrinter.length - 5 + 0.02);
    g.dispose();
  }
});

test('open-seam test without wall locks and rod test without printed rods (dowels) build cleanly', () => {
  const oj = { ...defaultOpenJoint, wallLock: false };
  const rc = { ...defaultRodConfig, printRods: false };
  const jt = buildJointTestPlate(defaults, defaultConnection, oj, rc, defaultPrinter, [], [], {
    ...DEFAULT_JOINT_TEST_CONFIG,
    include: { wall: false, open: true, rod: true },
    mode: 'sweep3',
    height: 12,
  });
  assert.deepEqual(jt.errors, []);
  assert.ok(jt.plate);
  // open: 1 key + 3 rx = 4; rod without printRods: 0 rod + 3 sockets = 3 → total 7 parts
  assert.equal(jt.plate.parts.length, 7);
  for (const part of jt.plate.parts) {
    const g = placedGeometry(part, defaults, defaultConnection, oj);
    inspect(g);
    g.dispose();
  }
});

test('rod blocks test the hole in the top and the one in the underside, at the depth and size of a real stack', () => {
  for (const s of [defaults, { ...defaults, height: 12 }]) {
    const jt = buildJointTestPlate(s, defaultConnection, defaultOpenJoint, defaultRodConfig, defaultPrinter, [], [], { ...DEFAULT_JOINT_TEST_CONFIG, include: { wall: false, open: false, rod: true } });
    assert.deepEqual(jt.errors, []);
    const blocks = jt.plate!.parts.filter(p => p.tile);
    assert.equal(blocks.length, 3);
    blocks.forEach((part, i) => {
      const [sk] = part.tile!.sockets!;
      assert.equal(sk.topDepth, 8); assert.equal(sk.bottomDepth, 8); assert.equal(sk.through, false);
      assert.ok(Math.abs(sk.holeR - (3 + jt.groups[0].coupons[i].tolerance)) < 1e-9);
      assert.ok(part.height >= 16 + sk.holeR + 0.8, 'solid material between both holes');
      const g = placedGeometry(part, s, defaultConnection, defaultOpenJoint);
      inspect(g);
      // The mesh really is open on both faces: rays up the axis hit the roof of the lower hole and the floor of the upper one
      const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide })), p = g.getAttribute('position');
      const rim = (z: number) => { const xs: number[] = [], ys: number[] = []; for (let k = 0; k < p.count; k++) if (Math.abs(p.getZ(k) - z) < 1e-4) { xs.push(p.getX(k)); ys.push(p.getY(k)); } return [xs, ys]; };
      const [fx, fy] = rim(part.height - 8), cx = (Math.min(...fx) + Math.max(...fx)) / 2, cy = (Math.min(...fy) + Math.max(...fy)) / 2;
      const hits = new THREE.Raycaster(new THREE.Vector3(cx + 0.05, cy + 0.03, -5), new THREE.Vector3(0, 0, 1)).intersectObject(mesh).map(h => h.point.z);
      const zs = [...new Set(hits.map(z => z.toFixed(1)))].map(Number);
      assert.equal(zs.length, 2, `only the solid middle is hit: ${zs}`);
      assert.ok(Math.abs(zs[0] - (8 + sk.holeR)) < 0.2 && Math.abs(zs[1] - (part.height - 8)) < 0.1, `${zs}`);
      g.dispose();
    });
  }
});

test('jobsStore tracks testJob independently from organizer plate jobs and detects stale hashes', () => {
  jobsStore.reset();
  const cfg = configHash(jobsStore.getState().config);
  jobsStore.setJob(0, { designHash: 'plate0', configHash: cfg, status: 'done', jobId: 'j0' });
  jobsStore.setTestJob({ designHash: 'testA', configHash: cfg, status: 'done', jobId: 'jtest', filename: 'slotly-joint-test.gcode' });

  // Pruning organizer plates must never drop testJob
  jobsStore.prune(0);
  assert.equal(Object.keys(jobsStore.getState().jobs).length, 0);
  assert.equal(jobsStore.getState().testJob?.jobId, 'jtest');
  assert.equal(effectiveStatus(jobsStore.getState().testJob, 'testA', cfg), 'done');
  assert.equal(effectiveStatus(jobsStore.getState().testJob, 'testB', cfg), 'stale');

  jobsStore.clearTestJob();
  assert.equal(jobsStore.getState().testJob, undefined);

  // Version counters increment monotonically per key
  assert.equal(jobsStore.nextVersion('test'), 1);
  assert.equal(jobsStore.nextVersion('test'), 2);
  assert.equal(jobsStore.nextVersion('0'), 1);
});

test('male joint tabs have FDM tip chamfers that stay well clear of female inside corners', () => {
  const ch = jointTipChamfer(12, 4);
  assert.ok(ch >= 0.7 && ch <= 0.85, `Expected ~0.8 mm tip chamfer, got ${ch}`);
  const male = maleJointPolygon(20, 12 * 0.7, 12, 4, 0.6, 0.01);
  assert.equal(male.length, 8, 'Chamfered male tab has 8 vertices (two beveled tips)');
  // End face is narrower than the flank peak so acute corners cannot bulge into the female socket corners
  const endHalf = Math.abs(male[3][1] - 20);
  const peakHalf = Math.abs(male[2][1] - 20);
  assert.ok(endHalf < peakHalf - 0.5, `Tip end half-width (${endHalf}) should be well inside flank peak (${peakHalf})`);

  // Verify diagonal distance from the female inside corner to the chamfered male tip exceeds 2.5x a 0.4 mm nozzle radius
  const female = femaleJointPolygon(20, 12 * 0.7, 12, 4, 0.2, 0.01);
  const fCorner = female[2]; // (depth + tol, center - tipHalf)
  const mA = [male[2][0] - 0.6, male[2][1]]; // chamfer start in female coords
  const mB = [male[3][0] - 0.6, male[3][1]]; // chamfer end in female coords
  const dx = mB[0] - mA[0], dy = mB[1] - mA[1];
  const t = Math.max(0, Math.min(1, ((fCorner[0] - mA[0]) * dx + (fCorner[1] - mA[1]) * dy) / (dx * dx + dy * dy)));
  const dist = Math.hypot(fCorner[0] - (mA[0] + t * dx), fCorner[1] - (mA[1] + t * dy));
  assert.ok(dist > 1.0, `Expected > 1.0 mm clearance at female inside corner, got ${dist.toFixed(2)} mm`);
});
