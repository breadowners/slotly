/**
 * Joint Fit Test ("Tolerance Gauge") engine.
 *
 * Generates a compact, fast-printing calibration plate containing miniature mating coupons
 * built with the EXACT same joint geometry as the real organizer:
 *  - Wall joints (dovetail / tongue-and-slot)
 *  - Merged-space open seams (floor dovetails + optional stepped half-lap wall locks)
 *  - Multi-level stacking rod sockets, one in the top and one in the underside of each block as in a stacked tray
 *    (+ compact flat-printed test rod when printRods is on)
 *
 * In sweep mode (3-step or 5-step), one male key is paired with N receiver coupons spanning
 * around the current design tolerance. Each receiver carries 1..N tactile index pips on its
 * free right edge so pieces can never be mixed up after removing them from the build plate.
 */
import { meshVolume, tileGeometry, type Settings, type Tile } from './geometry';
import { defaultConnection, JOINT_LIMITS, type Connection } from './connections';
import { SHARP } from './finish';
import {
  defaultOpenJoint,
  effectiveSocketDepth,
  floorDovetailMargin,
  OPEN_JOINT_LIMITS,
  ROD_LIMITS,
  rodBossRadius,
  rodGeometry,
  rodPrintHeight,
  wallLockMetrics,
  type OpenSeamJoint,
  type RodConfig,
  type RodPart,
} from './levels';
import { bedFor, packPlates, type PrintPart, type PrintPlate } from './printing';
import { defaultPrinter, type Printer } from './printers';
import { designHash, type DesignInput } from './jobs';
import { TEST_MARK_DEPTH, TEST_MARK_PITCH, TEST_MARK_WIDTH } from './zstack';

export type JointFamily = 'wall' | 'open' | 'rod';
export type SweepMode = 'single' | 'sweep3' | 'sweep5';

export type JointTestConfig = {
  /** Which joint families to include on the test plate. Undefined fields follow what is active in the design. */
  include: Partial<Record<JointFamily, boolean>>;
  /** Wall joint style used if the user tests a wall joint while design connection.type is 'none'. */
  fallbackWallType: 'dovetail' | 'tongue';
  /** Number of tolerance steps per joint family: 1 (current only), 3 (tight/current/loose), or 5. */
  mode: SweepMode;
  /** Clearance increment between adjacent sweep coupons, mm (typically 0.05 or 0.10). */
  step: number;
  /** Test coupon height, mm (capped to organizer height; shorter prints much faster). */
  height: number;
  /** Print coupons at full organizer height instead of the compact test height. */
  fullHeight: boolean;
};

export const DEFAULT_JOINT_TEST_CONFIG: JointTestConfig = {
  include: {},
  fallbackWallType: 'dovetail',
  mode: 'sweep3',
  step: 0.05,
  height: 14,
  fullHeight: false,
};

export type ActiveJoints = Record<JointFamily, boolean>;

export type TestCouponSpec = {
  partId: string;
  tolerance: number;
  /** 1-based tactile pip count on the right edge (0 for single-tolerance mode). */
  marks: number;
  isCurrent: boolean;
  tag: string;
};

export type TestGroupSpec = {
  family: JointFamily;
  title: string;
  subtitle: string;
  keyLabel: string;
  currentTolerance: number;
  activeInDesign: boolean;
  coupons: TestCouponSpec[];
};

export type JointTestBuild = {
  active: ActiveJoints;
  selected: ActiveJoints;
  groups: TestGroupSpec[];
  plate: PrintPlate | null;
  /** All packed plates (normally 1; >1 only if a huge coupon sweep exceeds a tiny bed). */
  plates: PrintPlate[];
  /** Deterministic hash of the test plate geometry for stale detection in Slicing & Manufacturing. */
  hash: string;
  /** Compact bounding footprint of placed test parts on the bed, mm. */
  footprint: { width: number; length: number; height: number };
  /** Exact solid volume of all test coupons, cm³. */
  volumeCm3: number;
  /** Effective test coupon height used, mm. */
  effectiveHeight: number;
  errors: string[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const fmtTol = (n: number) => n.toFixed(2);
const shortTolTag = (tol: number, marks: number) => `${marks > 0 ? `${marks}:` : ''}${tol.toFixed(2).replace(/^0/, '')}`;

/** Detect which joint families are currently active in the user's organizer design. */
export function detectActiveJoints(connection: Connection, tiles: Tile[], rods: RodPart[]): ActiveJoints {
  return {
    wall: connection.type !== 'none',
    open: tiles.some(t => !!(t.openEdges && (t.openEdges.left || t.openEdges.right || t.openEdges.front || t.openEdges.back))),
    rod: rods.length > 0,
  };
}

/**
 * Compute strictly increasing tolerances (>= minTol) centered around `current`, always including `current`.
 * When `current` is near `minTol`, extra steps shift upward so every coupon stays printable and distinct.
 */
export function sweepTolerances(current: number, mode: SweepMode, step: number, minTol = 0.1): number[] {
  const safeCur = Math.max(minTol, round2(Number.isFinite(current) ? current : 0.2));
  const safeStep = Math.max(0.01, round2(Number.isFinite(step) && step > 0 ? step : 0.05));
  const count = mode === 'single' ? 1 : mode === 'sweep3' ? 3 : 5;
  if (count === 1) return [safeCur];
  const maxBelow = Math.floor((safeCur - minTol + 1e-9) / safeStep);
  const nBelow = Math.min(maxBelow, Math.floor((count - 1) / 2));
  const nAbove = count - 1 - nBelow;
  const out: number[] = [];
  for (let i = -nBelow; i <= nAbove; i++) {
    out.push(round2(safeCur + i * safeStep));
  }
  return out;
}

/** Tactile pip visual indicator string, e.g. 1 → "▪", 2 → "▪▪", 3 → "▪▪▪". */
export const pipDots = (marks: number) => (marks > 0 ? '●'.repeat(marks) : '●');

function pipSpanY(maxMarks: number): number {
  if (maxMarks <= 0) return 16;
  return (maxMarks - 1) * TEST_MARK_PITCH + TEST_MARK_WIDTH + 6;
}

function couponSettings(s: Settings, height: number, allowBottomless = true): Settings {
  return {
    ...s,
    height,
    ...(allowBottomless ? {} : { bottomless: false }),
    flare: 0,
    finish: SHARP,
    columnWidths: undefined,
    rowLengths: undefined,
    zoneWidths: undefined,
    zoneLengths: undefined,
    jointSplits: undefined,
  };
}

/**
 * Build a complete, pre-packed Joint Fit Test plate from the current organizer design and test config.
 */
export function buildJointTestPlate(
  s: Settings,
  connection: Connection,
  openJoint: OpenSeamJoint,
  rodConfig: RodConfig,
  printer: Printer = defaultPrinter,
  tiles: Tile[] = [],
  rods: RodPart[] = [],
  config: JointTestConfig = DEFAULT_JOINT_TEST_CONFIG,
): JointTestBuild {
  const active = detectActiveJoints(connection, tiles, rods);
  const selected: ActiveJoints = {
    wall: config.include.wall ?? active.wall,
    open: config.include.open ?? active.open,
    rod: config.include.rod ?? active.rod,
  };

  const minH = Math.min(s.height, Math.max(6, Math.ceil(s.base + 4)));
  const rawH = config.fullHeight ? s.height : Math.min(s.height, Math.max(minH, Number.isFinite(config.height) ? config.height : 14));
  const effectiveHeight = round2(Math.max(5, Math.min(s.height, printer.height, rawH)));
  const baseTestSettings = couponSettings(s, effectiveHeight);
  const noConn: Connection = { ...defaultConnection, type: 'none' };

  const parts: PrintPart[] = [];
  const groups: TestGroupSpec[] = [];
  const errors: string[] = [];

  // ── 1. Wall joint (dovetail / tongue-and-slot) ──
  if (selected.wall) {
    const wallType: 'dovetail' | 'tongue' = connection.type !== 'none' ? connection.type : config.fallbackWallType;
    const baseConn: Connection = {
      type: wallType,
      width: Math.max(JOINT_LIMITS.width.min, Number.isFinite(connection.width) ? connection.width : defaultConnection.width),
      depth: Math.max(JOINT_LIMITS.depth.min, Number.isFinite(connection.depth) ? connection.depth : defaultConnection.depth),
      tolerance: Math.max(JOINT_LIMITS.tolerance.min, Number.isFinite(connection.tolerance) ? connection.tolerance : defaultConnection.tolerance),
      count: 1,
    };
    const tols = sweepTolerances(baseConn.tolerance, config.mode, config.step, JOINT_LIMITS.tolerance.min);
    const maxTol = tols[tols.length - 1];
    const isSweep = tols.length > 1;
    const neck = wallType === 'dovetail' ? baseConn.width * 0.7 : baseConn.width;
    const slope = (baseConn.width - neck) / (2 * baseConn.depth);
    const maxTipHalf = neck / 2 + slope * (baseConn.depth + maxTol) + maxTol * Math.sqrt(1 + slope * slope);
    const spanY = Math.ceil(Math.max(24, maxTipHalf * 2 + 2 * s.wall + 8, pipSpanY(isSweep ? tols.length : 0)));

    // Male key coupon (1 real tab on right edge)
    const keyBodyW = Math.ceil(Math.max(16, s.wall * 2 + 12));
    const keyTile: Tile = {
      id: 'test-wall-key',
      index: 0,
      row: 0,
      column: 0,
      x: 0,
      y: 0,
      width: keyBodyW,
      length: spanY,
      layout: { columns: 1, rows: 1 },
      edges: { left: false, right: true, front: false, back: false },
      height: effectiveHeight,
      testCoupon: true,
    };
    parts.push({
      id: 'test-wall-key',
      label: `Wall ${wallType} key`,
      kind: 'module',
      width: keyBodyW + s.gap + baseConn.depth,
      length: spanY,
      height: effectiveHeight,
      tile: keyTile,
      customSettings: baseTestSettings,
      customConnection: baseConn,
      customOpenJoint: defaultOpenJoint,
      tag: 'KEY',
    });

    // Female receiver coupons (one per sweep tolerance, with tactile pips 1..N)
    const coupons: TestCouponSpec[] = [];
    tols.forEach((tol, i) => {
      const marks = isSweep ? i + 1 : 0;
      const bodyW = Math.ceil(Math.max(20, baseConn.depth + tol + s.wall * 2 + 10));
      const id = `test-wall-rx-${i + 1}`;
      const tag = shortTolTag(tol, marks);
      const rxConn: Connection = { ...baseConn, tolerance: tol };
      const rxTile: Tile = {
        id,
        index: i + 1,
        row: 0,
        column: i + 1,
        x: 0,
        y: 0,
        width: bodyW,
        length: spanY,
        layout: { columns: 1, rows: 1 },
        edges: { left: true, right: false, front: false, back: false },
        height: effectiveHeight,
        testCoupon: true,
        testMarks: marks,
      };
      parts.push({
        id,
        label: `Wall ${wallType} ${fmtTol(tol)} mm${marks ? ` (${marks} ${marks === 1 ? 'pip' : 'pips'})` : ''}`,
        kind: 'module',
        width: bodyW + (marks > 0 ? TEST_MARK_DEPTH : 0),
        length: spanY,
        height: effectiveHeight,
        tile: rxTile,
        customSettings: baseTestSettings,
        customConnection: rxConn,
        customOpenJoint: defaultOpenJoint,
        tag,
      });
      coupons.push({
        partId: id,
        tolerance: tol,
        marks,
        isCurrent: Math.abs(tol - round2(baseConn.tolerance)) < 1e-6,
        tag,
      });
    });

    groups.push({
      family: 'wall',
      title: wallType === 'dovetail' ? 'Tray wall dovetail' : 'Tray wall tongue',
      subtitle: `${baseConn.width} × ${baseConn.depth} mm · ${effectiveHeight} mm tall`,
      keyLabel: 'KEY (male tab)',
      currentTolerance: baseConn.tolerance,
      activeInDesign: active.wall,
      coupons,
    });
  }

  // ── 2. Merged-space open-seam joint (floor dovetail + optional wall half-lap) ──
  if (selected.open) {
    const openTestSettings = couponSettings(s, effectiveHeight, !!openJoint.wallLock);
    const baseOpen: OpenSeamJoint = {
      floorWidth: Math.max(OPEN_JOINT_LIMITS.floorWidth.min, Number.isFinite(openJoint.floorWidth) ? openJoint.floorWidth : defaultOpenJoint.floorWidth),
      floorDepth: Math.max(OPEN_JOINT_LIMITS.floorDepth.min, Number.isFinite(openJoint.floorDepth) ? openJoint.floorDepth : defaultOpenJoint.floorDepth),
      floorCount: 1,
      wallLock: !!openJoint.wallLock,
      tolerance: Math.max(OPEN_JOINT_LIMITS.tolerance.min, Number.isFinite(openJoint.tolerance) ? openJoint.tolerance : defaultOpenJoint.tolerance),
    };
    const tols = sweepTolerances(baseOpen.tolerance, config.mode, config.step, OPEN_JOINT_LIMITS.tolerance.min);
    const maxTol = tols[tols.length - 1];
    const isSweep = tols.length > 1;
    const maxOj: OpenSeamJoint = { ...baseOpen, tolerance: maxTol };
    const margin = floorDovetailMargin(openTestSettings, maxOj);
    const fNeck = baseOpen.floorWidth * 0.7;
    const fSlope = (baseOpen.floorWidth - fNeck) / (2 * baseOpen.floorDepth);
    const maxFTipHalf = fNeck / 2 + fSlope * (baseOpen.floorDepth + maxTol) + maxTol * Math.sqrt(1 + fSlope * fSlope);
    const wlMax = wallLockMetrics(openTestSettings, maxOj);
    const spanY = Math.ceil(Math.max(28, 2 * margin + maxFTipHalf * 2 + 4, baseOpen.wallLock ? wlMax.bossThick * 2 + 10 : 0, pipSpanY(isSweep ? tols.length : 0)));

    // Male open-seam coupon (right open edge with 1 floor dovetail + optional wall lap leaves)
    const keyBodyW = Math.ceil(Math.max(18, s.wall + 14));
    const keyWl = wallLockMetrics(openTestSettings, baseOpen);
    const keyExt = s.gap + Math.max(baseOpen.floorDepth, baseOpen.wallLock ? keyWl.depth : 0);
    const keyTile: Tile = {
      id: 'test-open-key',
      index: 0,
      row: 0,
      column: 0,
      x: 0,
      y: 0,
      width: keyBodyW,
      length: spanY,
      layout: { columns: 1, rows: 1 },
      edges: { left: false, right: true, front: false, back: false },
      openEdges: { left: false, right: true, front: false, back: false },
      wallLocks: { right: [baseOpen.wallLock, baseOpen.wallLock] },
      height: effectiveHeight,
      testCoupon: true,
    };
    parts.push({
      id: 'test-open-key',
      label: 'Merged seam key',
      kind: 'module',
      width: keyBodyW + keyExt,
      length: spanY,
      height: effectiveHeight,
      tile: keyTile,
      customSettings: openTestSettings,
      customConnection: noConn,
      customOpenJoint: baseOpen,
      tag: 'SEAM',
    });

    const coupons: TestCouponSpec[] = [];
    tols.forEach((tol, i) => {
      const marks = isSweep ? i + 1 : 0;
      const rxOj: OpenSeamJoint = { ...baseOpen, tolerance: tol };
      const wl = wallLockMetrics(openTestSettings, rxOj);
      const bodyW = Math.ceil(Math.max(20, baseOpen.floorDepth + tol + s.wall + 10, baseOpen.wallLock ? wl.bossLen + s.wall + 4 : 0));
      const id = `test-open-rx-${i + 1}`;
      const tag = shortTolTag(tol, marks);
      const rxTile: Tile = {
        id,
        index: i + 1,
        row: 0,
        column: i + 1,
        x: 0,
        y: 0,
        width: bodyW,
        length: spanY,
        layout: { columns: 1, rows: 1 },
        edges: { left: true, right: false, front: false, back: false },
        openEdges: { left: true, right: false, front: false, back: false },
        wallLocks: { left: [baseOpen.wallLock, baseOpen.wallLock] },
        height: effectiveHeight,
        testCoupon: true,
        testMarks: marks,
      };
      parts.push({
        id,
        label: `Merged seam ${fmtTol(tol)} mm${marks ? ` (${marks} ${marks === 1 ? 'pip' : 'pips'})` : ''}`,
        kind: 'module',
        width: bodyW + (marks > 0 ? TEST_MARK_DEPTH : 0),
        length: spanY,
        height: effectiveHeight,
        tile: rxTile,
        customSettings: openTestSettings,
        customConnection: noConn,
        customOpenJoint: rxOj,
        tag,
      });
      coupons.push({
        partId: id,
        tolerance: tol,
        marks,
        isCurrent: Math.abs(tol - round2(baseOpen.tolerance)) < 1e-6,
        tag,
      });
    });

    groups.push({
      family: 'open',
      title: baseOpen.wallLock ? 'Merged seam (floor + wall lap)' : 'Merged seam (floor dovetail)',
      subtitle: `${baseOpen.floorWidth} × ${baseOpen.floorDepth} mm floor tooth · ${s.base} mm base`,
      keyLabel: 'SEAM (male floor tooth)',
      currentTolerance: baseOpen.tolerance,
      activeInDesign: active.open,
      coupons,
    });
  }

  // ── 3. Multi-level stacking rod + corner boss socket ──
  if (selected.rod) {
    const baseRod: RodConfig = {
      diameter: Math.max(ROD_LIMITS.diameter.min, Number.isFinite(rodConfig.diameter) ? rodConfig.diameter : 6),
      tolerance: Math.max(ROD_LIMITS.tolerance.min, Number.isFinite(rodConfig.tolerance) ? rodConfig.tolerance : 0.2),
      socketDepth: Math.max(ROD_LIMITS.socketDepth.min, Number.isFinite(rodConfig.socketDepth) ? rodConfig.socketDepth : 8),
      placement: rodConfig.placement,
      printRods: !!rodConfig.printRods,
    };
    const tols = sweepTolerances(baseRod.tolerance, config.mode, config.step, ROD_LIMITS.tolerance.min);
    const isSweep = tols.length > 1;
    // Tall enough for both sockets at their real depth, with the 45° roof of the lower one and solid material between them.
    // The underside matters: it prints on the bed, where the squashed first layer makes the hole tighter than the top one.
    const maxHoleR = baseRod.diameter / 2 + tols[tols.length - 1];
    const bothH = Math.ceil((2 * baseRod.socketDepth + maxHoleR + 0.8) * 10 + 1) / 10;
    const rodH = round2(Math.min(printer.height, Math.max(effectiveHeight, bothH)));
    const rodSettings = couponSettings(s, rodH);

    if (baseRod.printRods) {
      const rodLen = Math.max(24, Math.min(44, Math.round(baseRod.socketDepth * 2 + 16)));
      const rodPart: RodPart = {
        id: 'test-rod-key',
        label: `Test rod Ø${baseRod.diameter} × ${rodLen} mm`,
        index: 0,
        levelBelow: 0,
        levelAbove: 1,
        x: 0,
        y: 0,
        z0: 0,
        length: rodLen,
        diameter: baseRod.diameter,
      };
      parts.push({
        id: 'test-rod-key',
        label: rodPart.label,
        kind: 'rod',
        width: rodLen,
        length: baseRod.diameter,
        height: rodPrintHeight(baseRod.diameter),
        rod: rodPart,
        tag: 'ROD',
      });
    }

    const coupons: TestCouponSpec[] = [];
    tols.forEach((tol, i) => {
      const marks = isSweep ? i + 1 : 0;
      const cfg = { ...baseRod, tolerance: tol };
      const bossR = rodBossRadius(rodSettings, cfg);
      const holeR = cfg.diameter / 2 + tol;
      const topDepth = effectiveSocketDepth(rodH, cfg, false), bottomDepth = effectiveSocketDepth(rodH, cfg, true);
      const through = bottomDepth + holeR + topDepth + 0.8 > rodH; // as attachRods(); only when the printer is too low for both
      const sideW = Math.ceil(Math.max(16, 2 * bossR + 4));
      const sideL = Math.ceil(Math.max(16, 2 * bossR + 4, pipSpanY(isSweep ? tols.length : 0)));
      const id = `test-rod-rx-${i + 1}`;
      const tag = shortTolTag(tol, marks);
      const rxTile: Tile = {
        id,
        index: i + 1,
        row: 0,
        column: i + 1,
        x: 0,
        y: 0,
        width: sideW,
        length: sideL,
        layout: { columns: 1, rows: 1 },
        edges: { left: false, right: false, front: false, back: false },
        sockets: [{ x: bossR, y: bossR, corner: 'lf', bossR, holeR, topDepth, bottomDepth, through }],
        height: rodH,
        testCoupon: true,
        testMarks: marks,
      };
      parts.push({
        id,
        label: `Rod socket ${fmtTol(tol)} mm${marks ? ` (${marks} ${marks === 1 ? 'pip' : 'pips'})` : ''}`,
        kind: 'module',
        width: sideW + (marks > 0 ? TEST_MARK_DEPTH : 0),
        length: sideL,
        height: rodH,
        tile: rxTile,
        customSettings: rodSettings,
        customConnection: noConn,
        customOpenJoint: defaultOpenJoint,
        tag,
      });
      coupons.push({
        partId: id,
        tolerance: tol,
        marks,
        isCurrent: Math.abs(tol - round2(baseRod.tolerance)) < 1e-6,
        tag,
      });
    });

    groups.push({
      family: 'rod',
      title: 'Stacking rod socket',
      subtitle: `Ø${baseRod.diameter} mm · ${Math.min(baseRod.socketDepth, rodH - 1.2).toFixed(1)} mm deep, top and underside${baseRod.printRods ? ' · flat rod included' : ' · test with your dowel'}`,
      keyLabel: baseRod.printRods ? `ROD (Ø${baseRod.diameter} mm flat)` : `Your Ø${baseRod.diameter} mm dowel`,
      currentTolerance: baseRod.tolerance,
      activeInDesign: active.rod,
      coupons,
    });
  }

  if (!parts.length) {
    return {
      active,
      selected,
      groups,
      plate: null,
      plates: [],
      hash: '',
      footprint: { width: 0, length: 0, height: 0 },
      volumeCm3: 0,
      effectiveHeight,
      errors: [],
    };
  }

  let plates: PrintPlate[] = [];
  try {
    plates = packPlates(parts, bedFor(printer));
  } catch (e) {
    errors.push((e as Error).message);
    return {
      active,
      selected,
      groups,
      plate: null,
      plates: [],
      hash: '',
      footprint: { width: 0, length: 0, height: 0 },
      volumeCm3: 0,
      effectiveHeight,
      errors,
    };
  }

  if (plates.length > 1) {
    errors.push(`Selected test coupons span ${plates.length} plates on your ${printer.name}. Reduce sweep steps or test one joint type at a time.`);
  }

  const plate = plates[0];
  const minX = Math.min(...plate.parts.map(p => p.x));
  const maxX = Math.max(...plate.parts.map(p => p.x + p.placedWidth));
  const minY = Math.min(...plate.parts.map(p => p.y));
  const maxY = Math.max(...plate.parts.map(p => p.y + p.placedLength));
  const maxZ = Math.max(...plate.parts.map(p => p.height));

  let volumeMm3 = 0;
  for (const part of plate.parts) {
    if (part.kind === 'rod' && part.rod) {
      const g = rodGeometry(part.rod, 'flat');
      volumeMm3 += meshVolume(g);
      g.dispose();
    } else if (part.tile) {
      const g = tileGeometry(part.tile, part.customSettings ?? baseTestSettings, part.customConnection ?? noConn, part.customOpenJoint ?? defaultOpenJoint);
      volumeMm3 += meshVolume(g);
      g.dispose();
    }
  }

  const design: DesignInput = { settings: baseTestSettings, connection, printer, openJoint };
  const hash = designHash(design, plate);

  return {
    active,
    selected,
    groups,
    plate,
    plates,
    hash,
    footprint: { width: round2(maxX - minX), length: round2(maxY - minY), height: round2(maxZ) },
    volumeCm3: round2(volumeMm3 / 1000),
    effectiveHeight,
    errors,
  };
}
