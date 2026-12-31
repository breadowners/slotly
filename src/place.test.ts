/** Trays in a drawer (which is their bottom) or on a shelf (no walls around them, no height to stay under). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLevels, defaults, drawerSides, hasWall, startSettings, tileGeometry, tileSettings, trayHeightLimit, validate, type Layout, type Settings, type Side, type Tile } from './geometry';
import { startConnection } from './connections';
import { defaultOpenJoint, defaultRodConfig, type UpperLevel } from './levels';
import { defaultPrinter } from './printers';
import { parseProject, serializeProject } from './project';
import { planPlates } from './printing';
import { plateHashes } from './jobs';
import { isBlank } from './designs/store';

const build = (s: Settings, upper: UpperLevel[] = []) => buildLevels(s, {}, startConnection, defaultPrinter, [], defaultOpenJoint, upper, defaultRodConfig);
const project = (settings: Settings) => serializeProject({ settings, layouts: {}, connection: startConnection, printer: defaultPrinter, openJoint: defaultOpenJoint });

test('a new design is in a drawer and its trays have no bottom; both it and the older start count as untouched', () => {
 assert.equal(startSettings.place, undefined); assert.equal(startSettings.bottomless, true); assert.equal(defaults.bottomless, undefined);
 const { errors, allTiles } = build(startSettings);
 assert.deepEqual(errors, []); assert.ok(allTiles.length && allTiles.every(t => tileSettings(t, startSettings).bottomless));
 assert.ok(isBlank(project(startSettings))); assert.ok(isBlank(project(defaults))); assert.ok(!isBlank(project({ ...defaults, place: 'shelf' })));
});
test('a tray without a bottom needs less plastic, and is open all the way through', () => {
 const volume = (s: Settings) => { const t = build(s).allTiles[0], p = tileGeometry(t, s, startConnection, defaultOpenJoint).getAttribute('position'); let v = 0; const at = (i: number) => [p.getX(i), p.getY(i), p.getZ(i)]; for (let i = 0; i < p.count; i += 3) { const [a, b, c] = [at(i), at(i + 1), at(i + 2)]; v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; } return v; };
 const open = volume(startSettings), closed = volume(defaults); assert.ok(open > 0 && open < closed * 0.75, `${open} < ${closed}`);
});
test('on a shelf only the printer limits the height, for one layer and for several', () => {
 const low = { ...defaults, drawerHeight: 40, height: 120 }, shelf: Settings = { ...low, place: 'shelf' };
 assert.match(validate(low)[0], /At most 39 mm fits in your drawer/); assert.deepEqual(validate(shelf), []);
 assert.equal(trayHeightLimit(low, defaultPrinter), 39); assert.equal(trayHeightLimit(shelf, defaultPrinter), defaultPrinter.height);
 assert.match(validate({ ...shelf, height: defaultPrinter.height + 1 })[0], /prints up to 250 mm/);
 const upper: UpperLevel[] = [{ id: 'L2', height: 30, lift: 25, layouts: {}, openSeams: [] }];
 assert.ok(build({ ...low, height: 35 }, upper).errors.some(e => /Total stacked height/.test(e)));
 assert.ok(!build({ ...shelf, height: 35 }, upper).errors.some(e => /Total stacked height/.test(e)));
 assert.ok(validate({ ...defaults, place: 'moon' as never }).includes('Invalid place.'));
});
test('the place is kept in the file, and does not change what is printed', () => {
 const shelf: Settings = { ...defaults, place: 'shelf', height: 90 }; assert.equal(parseProject(JSON.parse(JSON.stringify(project(shelf)))).settings.place, 'shelf');
 assert.equal('place' in parseProject(JSON.parse(JSON.stringify(project(defaults)))).settings, false);
 const hashes = (settings: Settings) => { const { allTiles } = build(settings); return plateHashes({ settings, connection: startConnection, printer: defaultPrinter, openJoint: defaultOpenJoint } as never, planPlates(allTiles, settings, startConnection, defaultPrinter, defaultOpenJoint, [], false)); };
 assert.deepEqual(hashes({ ...defaults, place: 'shelf' }), hashes(defaults)); assert.notDeepEqual(hashes(startSettings), hashes(defaults));
});

// ── Walls along the drawer ──
const joinedBuild = (s: Settings, layouts: Record<string, Layout>, seams: string[] = [], excluded: string[] = [], connection = startConnection) => buildLevels(s, layouts, connection, defaultPrinter, seams, defaultOpenJoint, [], defaultRodConfig, excluded);
const walls = (t: Tile) => (['left', 'right', 'front', 'back'] as const).filter(side => hasWall(t, side)).join(' ');
const one = (n: number): Record<string, Layout> => Object.fromEntries(Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, c) => [`${r}-${c}`, { columns: 1, rows: 1 }] as const)).flat());
/** Separate solids of a mesh: corners that touch belong together. */
const solids = (t: Tile, s: Settings) => {
 const g = tileGeometry(t, s, startConnection, defaultOpenJoint), p = g.getAttribute('position'), up: number[] = [], ids = new Map<string, number>();
 const find = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
 for (let i = 0; i < p.count; i += 3) { const v = [0, 1, 2].map(k => { const key = [p.getX(i + k), p.getY(i + k), p.getZ(i + k)].map(n => Math.round(n * 1e3)).join(); if (!ids.has(key)) { ids.set(key, up.length); up.push(up.length); } return find(ids.get(key)!); }); up[v[1]] = v[0]; up[find(v[2])] = find(v[0]); }
 g.dispose(); return new Set(up.map((_, i) => find(i))).size;
};
const small: Settings = { ...startSettings, zoneWidths: undefined, zoneLengths: undefined };

test('in a new drawer no tray has a wall along the drawer, and every tray is still one piece', () => {
 assert.equal(startSettings.openSides, true); assert.equal(defaults.openSides, undefined);
 const { allTiles, errors } = build(startSettings); assert.deepEqual(errors, []);
 for (const t of allTiles) { for (const side of drawerSides(t, 3, 2)) assert.ok(!hasWall(t, side), `${t.id} ${side}`); assert.equal(solids(t, startSettings), 1, t.id); }
 // The trays between them keep their walls, and nothing is written into the design.
 assert.equal(walls(allTiles[0]), 'right back'); assert.equal(walls(allTiles[4]), 'left right front'); assert.ok(allTiles.every(t => t.layout.openWalls === undefined));
});
test('the same as deleting the outer walls one by one, for joined trays too', () => {
 const sides = { '0-0': ['front', 'left'], '0-1': ['front'], '0-2': ['front', 'right'], '1-0': ['back', 'left'], '1-1': ['back'], '1-2': ['back', 'right'] } as const, s: Settings = { ...startSettings, width: 430, length: 350, height: 47.3, wall: 2 }, seams = ['y:0-2'];
 const byHand = Object.fromEntries(Object.entries(sides).map(([id, w]) => [id, { columns: 1, rows: 1, openWalls: [...w] }]));
 const a = joinedBuild(s, one(3), seams), b = joinedBuild({ ...s, openSides: undefined }, byHand, seams);
 assert.deepEqual(a.errors, []); assert.deepEqual(a.allTiles.map(walls), b.allTiles.map(walls)); assert.equal(walls(a.allTiles[2]), 'left');
 a.allTiles.forEach((t, i) => assert.deepEqual([...tileGeometry(t, s, startConnection).getAttribute('position').array], [...tileGeometry(b.allTiles[i], s, startConnection).getAttribute('position').array]));
});
test('walls stay on a shelf, with a flare, with layers, beside a deleted tray and in older designs', () => {
 const closed = (r: ReturnType<typeof build>) => r.allTiles.every(t => walls(t) === 'left right front back');
 assert.ok(closed(build(defaults))); assert.ok(closed(build({ ...startSettings, place: 'shelf' }))); assert.ok(closed(build({ ...startSettings, flare: 5 })));
 const two = build({ ...startSettings, height: 30, drawerHeight: 120 }, [{ id: 'L2', height: 30, lift: 25, layouts: {}, openSeams: [] }]); assert.deepEqual(two.errors, []); assert.ok(closed(two));
 // The place of tray 0-1 is empty: its neighbours keep the wall towards it.
 const gap = joinedBuild(startSettings, one(3), [], ['0-1']).allTiles; assert.equal(walls(gap.find(t => t.id === '0-0')!), 'right back'); assert.equal(walls(gap.find(t => t.id === '1-1')!), 'left right front');
});
test('a wall stays where a tray would fall apart or fall over without it', () => {
 // One tray without dividers would be nothing at all; with one divider it keeps a wall across it; with a cross it needs none.
 const lone: Settings = { ...small, width: 180, length: 180 }, tray = (l: Layout) => joinedBuild(lone, { '0-0': l }).allTiles[0];
 assert.equal(walls(tray({ columns: 1, rows: 1 })), 'left right front back'); assert.equal(walls(tray({ columns: 2, rows: 1 })), 'back'); assert.equal(walls(tray({ columns: 1, rows: 3 })), 'left'); assert.equal(walls(tray({ columns: 2, rows: 2 })), '');
 // One row of three, one column of two.
 const row: Settings = { ...small, width: 480, length: 180 }; assert.deepEqual(joinedBuild(row, one(3)).allTiles.map(walls), ['right back', 'left right back', 'left']);
 const column: Settings = { ...small, width: 180, length: 400 }; assert.deepEqual(joinedBuild(column, one(3)).allTiles.map(walls), ['left back', 'front']);
 for (const [s, layouts] of [[row, one(3)], [column, one(3)], [row, { ...one(3), '0-1': { columns: 2, rows: 1 } }], [startSettings, one(3)]] as const) for (const t of joinedBuild(s, layouts).allTiles) assert.equal(solids(t, s), 1, `${s.width} ${t.id}`);
 // A single wall holds on to a tray beside it that stands, but only with a joint.
 const alone = (joints: boolean) => joinedBuild(startSettings, one(3), ['y:0-2'], [], joints ? startConnection : { ...startConnection, type: 'none' }).allTiles.map(walls);
 assert.equal(alone(true)[2], 'left'); assert.equal(alone(false)[2], 'left front'); assert.equal(alone(false)[5], 'left', 'held by the part in front of it');
 // The whole drawer as one tray, printed in pieces: every piece keeps its outer walls. With a bottom it needs no other wall.
 const whole = joinedBuild({ ...small, zoneWidths: [476], zoneLengths: [396] }, { '0-0': { columns: 1, rows: 1 } }); assert.deepEqual(whole.errors, []); assert.ok(whole.allTiles.length > 1 && whole.allTiles.every(t => walls(t).length > 3 || t.column === 1));
 assert.equal(walls(joinedBuild({ ...row, bottomless: undefined }, one(3)).allTiles[1]), 'left right');
});
test('joined trays at the side of the drawer have no wall along it, because the joints hold their other walls', () => {
 // The front right corner: two parts of a long tray, each joined with the tray to its left.
 const s: Settings = { ...startSettings, width: 430, length: 350, zoneLengths: [247.7, 97.7] }, plain = { columns: 1, rows: 1 };
 const layouts = { ...one(3), '0-0': { columns: 1, rows: 2 }, '1-0': { columns: 1, rows: 2 }, '0-1': { columns: 2, rows: 1 }, '1-1': { columns: 2, rows: 1 }, '2-1': { columns: 3, rows: 1 } }, seams = ['x:0-1', 'x:1-1'];
 const { allTiles, errors } = joinedBuild(s, layouts, seams), at = (id: string) => allTiles.find(t => t.id === id)!; assert.deepEqual(errors, []);
 for (const t of allTiles) for (const side of drawerSides(t, 3, 3)) assert.ok(!hasWall(t, side), `${t.id} ${side}`);
 assert.deepEqual([walls(at('0-2')), walls(at('1-2'))], ['back', 'front back']); assert.equal(solids(at('1-2'), s), 2);
 // Every solid stands on the plate, and all of it is on a plate.
 const p = tileGeometry(at('1-2'), s, startConnection, defaultOpenJoint).getAttribute('position'), low = (from: number, to: number) => Math.min(...[...Array(p.count).keys()].filter(i => p.getY(i) >= from && p.getY(i) <= to).map(i => p.getZ(i)));
 assert.ok(low(-10, 20) < 1e-3 && low(at('1-2').length - 20, at('1-2').length + 10) < 1e-3);
 assert.equal(planPlates(allTiles, s, startConnection, defaultPrinter, defaultOpenJoint).flatMap(x => x.parts).length, allTiles.length);
 // Without any joints nothing holds them, so one wall across stays. A divider that needs a wall at the joint brings that one.
 const loose = buildLevels(s, layouts, { ...startConnection, type: 'none' }, defaultPrinter, seams, { ...defaultOpenJoint, wallLock: false }, [], defaultRodConfig, []).allTiles;
 assert.ok(hasWall(loose.find(t => t.id === '1-2')!, 'right'));
 assert.equal(walls(joinedBuild(s, { ...layouts, '0-2': plain, '1-2': { columns: 2, rows: 1 } }, ['x:1-1']).allTiles.find(t => t.id === '1-2')!), 'front back');
});
test('one tray can have its outer walls back, also in the file, and only its own plate is new', () => {
 const layouts = { ...one(3), '0-0': { columns: 1, rows: 1, openWalls: [] as Side[] } }, save = serializeProject({ settings: startSettings, layouts, connection: startConnection, printer: defaultPrinter, openJoint: defaultOpenJoint });
 const read = parseProject(JSON.parse(JSON.stringify(save))); assert.deepEqual(read.layouts['0-0'].openWalls, []); assert.equal(read.settings.openSides, true);
 const { allTiles } = joinedBuild(read.settings, read.layouts); assert.equal(walls(allTiles[0]), 'left right front back'); assert.equal(walls(allTiles[2]), 'left back');
 assert.throws(() => parseProject({ ...JSON.parse(JSON.stringify(save)), settings: { ...startSettings, openSides: 'yes' } }));
 assert.ok(isBlank(project({ ...defaults, bottomless: true })) && isBlank(project(startSettings)));
 const hashes = (settings: Settings) => plateHashes({ settings, connection: startConnection, printer: defaultPrinter, openJoint: defaultOpenJoint } as never, planPlates(build(settings).allTiles, settings, startConnection, defaultPrinter, defaultOpenJoint, [], false));
 assert.notDeepEqual(hashes(startSettings), hashes({ ...startSettings, openSides: undefined })); assert.deepEqual(hashes({ ...startSettings, place: 'shelf' }), hashes({ ...startSettings, openSides: undefined }));
});
test('a wall that ends at the drawer is closed and rounded evenly, also when the tray corner is as large as the wall is thick', () => {
 for (const s of [{ ...startSettings, wall: 3, height: 34, width: 488, length: 391, bottomless: undefined, finish: { corner: 3, pocket: 0, floor: 1, rim: 'fillet' as const, rimSize: 0.6, foot: 0.4 } }, startSettings]) for (const t of joinedBuild(s, {}).allTiles) {
  const g = tileGeometry(t, s, startConnection, defaultOpenJoint), p = g.getAttribute('position'), edges = new Map<string, number>(), at = (i: number) => [p.getX(i), p.getY(i), p.getZ(i)].map(n => Math.round(n * 1e4)).join();
  for (let i = 0; i < p.count; i += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) { const from = at(i + a), to = at(i + b); edges.set(`${from}>${to}`, (edges.get(`${from}>${to}`) ?? 0) + 1); edges.set(`${to}>${from}`, (edges.get(`${to}>${from}`) ?? 0) - 1); }
  assert.ok([...edges.values()].every(n => n === 0), t.id);
  if (t.id === '0-0' && s === startSettings) { // Its back wall ends at the left side: at half height the end is as round towards the compartment as towards the next tray.
   const end = [...Array(p.count).keys()].filter(i => p.getX(i) < s.wall / 2 - 0.03 && p.getY(i) > t.length - s.wall - 1e-3 && Math.abs(p.getZ(i) - s.height) > 1).map(i => p.getY(i) - (t.length - s.wall / 2));
   assert.ok(end.length > 4 && Math.abs(Math.max(...end) + Math.min(...end)) < 1e-3, `${Math.min(...end)} ${Math.max(...end)}`);
  }
  g.dispose();
 }
});
