import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLevels, dividerPositions, hasWall, startSettings, tileGeometry, tileHasSolid, tileSettings, type Layout, type Side, type Tile } from './geometry';
import { startConnection, type Connection } from './connections';
import { PRINTERS, defaultPrinter, maxTileFor } from './printers';
import { defaultOpenJoint, defaultRodConfig, divideMergedSpace, seamKey, withoutTwins } from './levels';
import { buildStack, followSpaces, layerGrid, withLayerGrid, withSpace, type Stack } from './stack';
import { parseProject, serializeProject } from './project';

const design = (over: Partial<Stack> = {}): Stack => ({ settings: { ...startSettings, width: 430, length: 350 }, layouts: {}, connection: startConnection, printer: defaultPrinter, openSeams: [], excluded: [], groups: [], openJoint: defaultOpenJoint, upperLevels: [], rodConfig: defaultRodConfig, ...over });
const beside = (tiles: Tile[], t: Tile, side: Side) => tiles.find(n => n.row === t.row + (side === 'back' ? 1 : side === 'front' ? -1 : 0) && n.column === t.column + (side === 'right' ? 1 : side === 'left' ? -1 : 0));
/** Dividers without a bottom that end at an open joint. */
const loose = (d: Stack, tiles: Tile[]) => tiles.flatMap(t => (['left', 'right', 'front', 'back'] as const).filter(side => t.openEdges?.[side] && tileSettings(t, d.settings).bottomless && (side === 'left' || side === 'right' ? t.layout.rows : t.layout.columns) > 1).map(side => `${t.id} ${side}`));
const tray = (tiles: Tile[], id: string) => tiles.find(t => t.id === id)!;
/** Every divider of a space, mm from the start of the space, whatever parts it is printed in. */
const dividersOf = (tiles: Tile[], zoneRow: number, zoneCol: number, axis: 'x' | 'y') => {
 const own = tiles.filter(t => t.zoneRow === zoneRow && t.zoneCol === zoneCol), x = axis === 'x', from = Math.min(...own.map(t => x ? t.x : t.y));
 return [...new Set(own.flatMap(t => dividerPositions(t, axis).map(v => Math.round((x ? t.x : t.y) - from + v))))].sort((a, b) => a - b);
};
const plain: Layout = { columns: 1, rows: 1 };
const layouts: Record<string, Layout> = { '0-0': { columns: 1, rows: 3 }, '0-1': { columns: 2, rows: 2 }, '0-2': { columns: 1, rows: 2, ys: [0.6] }, '1-0': plain, '1-1': { columns: 3, rows: 1 }, '1-2': plain };
const grown = (d: Stack, by: number) => { const [a, b] = layerGrid(d, 0).rz.zonesY; return withLayerGrid(d, 0, { zoneLengths: [a + by, b - by] }); };

test('a tray that grows past the printer keeps its own dividers, and the others keep theirs', () => {
 const start = design({ layouts }), before = buildStack(start).levelTiles[0], big = grown(start, 75), after = buildStack(big).levelTiles[0];
 assert.deepEqual(buildStack(big).errors, []);
 assert.equal(Math.max(...after.map(t => t.row)), 2, 'the front row prints in two parts');
 // The back row was cells 1-x and is now 2-x.
 for (const c of [0, 1, 2]) for (const axis of ['x', 'y'] as const) assert.deepEqual(dividersOf(after, 1, c, axis), dividersOf(before, 1, c, axis), `back tray ${c}, ${axis}`);
 for (const c of [0, 1, 2]) assert.deepEqual(dividersOf(after, 0, c, 'x'), dividersOf(before, 0, c, 'x'), `front tray ${c}`);
 assert.deepEqual(dividersOf(after, 0, 0, 'y').map(v => Math.round(v / 248 * 100)), [33, 67], 'dividers along the joint stretch with the tray');
 // Going back to one part brings the same trays back.
 const back = buildStack(withLayerGrid(big, 0, { zoneLengths: layerGrid(start, 0).rz.zonesY })).levelTiles[0];
 for (const c of [0, 2]) for (const axis of ['x', 'y'] as const) assert.deepEqual(dividersOf(back, 0, c, axis), dividersOf(before, 0, c, axis));
 assert.equal(followSpaces(start, { ...start, settings: { ...start.settings, height: 40 } }).layouts, start.layouts, 'nothing to move, nothing changed');
});

test('where dividers would end in mid-air at a joint, the joint keeps its wall', () => {
 const tiles = buildStack(grown(design({ layouts }), 75)).levelTiles[0], front = tray(tiles, '0-1'), back = tray(tiles, '1-1');
 assert.ok(!front.openEdges?.back && !back.openEdges?.front && hasWall(front, 'back') && hasWall(back, 'front'));
 assert.ok(front.heldEdges?.back && back.heldEdges?.front);
 assert.deepEqual([front.layout.rows, back.layout.rows], [1, 1], 'the wall is the divider that was in the middle, not a second one beside it');
 assert.ok(tray(tiles, '0-2').openEdges?.back && tray(tiles, '0-0').openEdges?.back, 'dividers along the joint need no wall there');
 // On a bottom the dividers stand by themselves.
 const floor = design({ layouts, settings: { ...startSettings, width: 430, length: 350, bottomless: false } });
 assert.ok(tray(buildStack(grown(floor, 75)).levelTiles[0], '0-1').openEdges?.back);
});

test('joined trays get the wall back when they are divided across it, and lose it with the dividers', () => {
 const d = design({ layouts: Object.fromEntries(Object.keys(layouts).map(k => [k, plain])), openSeams: [seamKey('y', 0, 2)] }), b = buildStack(d), space = b.spaces[0][0];
 assert.deepEqual(space.tileIds, ['0-2', '1-2']);
 const along = divideMergedSpace(space, 'y', 1, d.settings, d.openJoint, d.layouts, d.printer, d.connection)!;
 assert.equal(buildStack({ ...d, layouts: along }).spaces[0].length, 1, 'a divider along the joint leaves it open');
 const across = withoutTwins(space, divideMergedSpace(space, 'x', 2, d.settings, d.openJoint, along, d.printer, d.connection)!, d.settings, d.openJoint), built = buildStack({ ...d, layouts: across });
 assert.deepEqual(built.errors, []);
 assert.equal(built.spaces[0].length, 0);
 assert.deepEqual(['0-2', '1-2'].map(id => { const l = tray(built.levelTiles[0], id).layout; return [l.columns, l.rows]; }), [[3, 1], [3, 1]]);
 assert.equal(buildStack(d).spaces[0].length, 1);
});

test('the wall at a joint goes on until it meets another one', () => {
 // Four trays joined into one, and only one of them divided.
 const s = { ...startSettings, width: 400, length: 400 }, seams = [seamKey('x', 0, 0), seamKey('x', 1, 0), seamKey('y', 0, 0), seamKey('y', 0, 1)];
 const tiles = buildStack(design({ settings: s, openSeams: seams, layouts: { '0-0': { columns: 2, rows: 1 }, '0-1': plain, '1-0': plain, '1-1': plain } })).levelTiles[0];
 assert.equal(tiles.length, 4);
 assert.ok(tray(tiles, '0-0').heldEdges?.back && tray(tiles, '0-1').heldEdges?.back, 'from side to side');
 assert.ok(tray(tiles, '0-0').openEdges?.right && tray(tiles, '1-0').openEdges?.right);
});

test('another printer cuts the same trays differently, with the same dividers, groups and deleted trays', () => {
 const small = PRINTERS.find(p => p.id === 'ender3pro')!, large = PRINTERS.find(p => p.id === 'prusaxl')!;
 const start = design({ layouts, printer: large, settings: { ...startSettings, width: 430, length: 480, maxTile: maxTileFor(large), zoneWidths: [142, 142, 140.8], zoneLengths: [300, 175.4] }, groups: [['0-0', '1-0']], excluded: ['1-2'], openSeams: [seamKey('x', 1, 0)] });
 const next = followSpaces(start, { ...start, printer: small, settings: { ...start.settings, maxTile: maxTileFor(small) } }), a = buildStack(start), b = buildStack(next);
 assert.deepEqual(b.errors, []);
 assert.deepEqual([next.groups, next.excluded, next.openSeams], [[['0-0', '1-0', '2-0']], ['2-2'], [seamKey('x', 2, 0)]]);
 for (const c of [0, 1]) for (const axis of ['x', 'y'] as const) assert.deepEqual(dividersOf(b.levelTiles[0], 1, c, axis), dividersOf(a.levelTiles[0], 1, c, axis));
 const home = followSpaces(next, { ...next, printer: large, settings: start.settings });
 assert.deepEqual([home.groups, home.excluded, home.openSeams], [start.groups, start.excluded, start.openSeams]);
});

test('no divider ends in mid-air and no design breaks, whatever the sizes, joins and dividers', () => {
 let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647, pick = <T,>(...v: T[]) => v[Math.floor(rnd() * v.length)];
 let held = 0, split = 0;
 for (let i = 0; i < 400; i++) {
  const s = { ...startSettings, width: 300 + Math.round(rnd() * 500), length: 250 + Math.round(rnd() * 400) }, connection: Connection = { ...startConnection, type: pick('dovetail', 'dovetail', 'tongue', 'none') };
  let d = design({ settings: s, connection });
  const { rz } = layerGrid(d, 0), cells = rz.lengths.flatMap((_, r) => rz.widths.map((_w, c) => [r, c] as const));
  d = { ...d, layouts: Object.fromEntries(cells.map(([r, c]) => [`${r}-${c}`, { columns: pick(1, 1, 2, 3), rows: pick(1, 1, 2, 3) }])) };
  d = { ...d, openSeams: cells.flatMap(([r, c]) => [...(c + 1 < rz.widths.length && rnd() < 0.25 ? [seamKey('x', r, c)] : []), ...(r + 1 < rz.lengths.length && rnd() < 0.25 ? [seamKey('y', r, c)] : [])]) };
  if (buildStack(d).errors.length) continue;
  const parts = layerGrid(d, 0).rz, move = (z: number[]) => { if (z.length < 2) return z; const by = (rnd() - 0.3) * 120, out = [...z]; out[0] += by; out[1] -= by; return out.every(v => v > 45) ? out : z; };
  if (rnd() < 0.7) d = withLayerGrid(d, 0, { zoneWidths: move(parts.zonesX), zoneLengths: move(parts.zonesY) });
  if (rnd() < 0.4) d = withSpace(d, 'width', s.width + Math.round(rnd() * 150));
  const b = buildLevels(d.settings, d.layouts, d.connection, d.printer, d.openSeams, d.openJoint, [], d.rodConfig, []);
  if (b.errors.length) { assert.ok(!b.errors.some(e => /receiver|corner/.test(e)), `${i}: ${b.errors}`); continue; }
  assert.deepEqual(loose(d, b.allTiles), [], `design ${i}`);
  for (const t of b.allTiles) for (const side of ['right', 'back'] as const) if (t.heldEdges?.[side]) { held++; assert.ok(beside(b.allTiles, t, side)?.heldEdges?.[side === 'right' ? 'left' : 'front']); }
  if (layerGrid(d, 0).rz.hasAutoSplit) split++;
  if (i % 20 === 0) for (const t of b.allTiles) if (tileHasSolid(t, d.settings)) tileGeometry(t, d.settings, d.connection, d.openJoint).dispose();
  // A saved design opens again.
  assert.ok(parseProject(JSON.parse(JSON.stringify(serializeProject(d)))));
 }
 assert.ok(held > 40 && split > 40, `the rule was needed (${held}) and spaces were cut (${split})`);
});
