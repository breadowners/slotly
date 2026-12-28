/** Trays in a drawer (which is their bottom) or on a shelf (no walls around them, no height to stay under). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLevels, defaults, startSettings, tileGeometry, tileSettings, trayHeightLimit, validate, type Settings } from './geometry';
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
