import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Artifact, Catalog, PrintRecord, Revision } from '../../server/library';
import { browse, organize } from './groups';
import { printKey } from './api';
import { defaults } from '../geometry';
import { defaultPrinter } from '../printers';
import { defaultConnection } from '../connections';

function design(id: string, drawerId: string, revision: number): Revision {
 return { id, drawerId, name: 'Desk', revision, created: revision, project: { version: 5, settings: defaults, layouts: {}, connection: defaultConnection, printer: defaultPrinter } };
}
function slice(id: string, designId: string | undefined, plate: string, version: number, created = version): Artifact {
 return { id, designId, created, source: 'cache', filename: 'slotly-plate-' + plate + '_v' + version + '_0.28mm_PLA.gcode', hasModel: false, size: 12, sha256: id,
  stats: { printTimeSeconds: 30, printTimeText: '30s', filamentGrams: 1, filamentMm: 10, filamentCm3: 1, layers: 2, maxZ: 1 } };
}
function print(job: string, sliceId?: string): PrintRecord {
 return { job, sliceId, started: Number(job), seconds: 25, path: 'slotly/slotly-plate-01_v5_0.28mm_PLA.gcode', printer: 'Test', status: 'completed' };
}
const catalog: Catalog = {
 designs: [design('a2', 'a', 2), design('b1', 'b', 1), design('a1', 'a', 1)],
 slices: [
  slice('two', 'a2', '02', 5), slice('old', 'a2', '01', 5), slice('latest', 'a2', '01', 6),
  slice('ten', 'a2', '10', 1), slice('earlier', 'a1', '01', 5), slice('other', 'b1', '01', 5),
  slice('cache', undefined, '01', 5), slice('cache2', undefined, '01', 5, 10),
 ],
 prints: [print('6'), print('5', 'latest'), print('4', 'latest'), print('3', 'old'), print('2', 'other')],
};

test('a drawer and its revisions stay separate from a second same-name drawer', () => {
 const { views } = organize(catalog);
 const designs = browse(views.Designs, '', '');
 assert.equal(designs.active?.rows.length, 2);
 assert.equal(designs.row?.item.id, 'a2');
 assert.equal(browse(views.Designs, 'a1', '').row?.item.id, 'a1');
 const { groupsByDrawer, active } = browse(views.Slices, 'a2', '');
 assert.equal(groupsByDrawer.length, 3); // two drawers and unlinked cache
 assert.equal(groupsByDrawer[0].versions.length, 2);
 assert.deepEqual(active?.rows.map(r => r.item.id), ['latest', 'two', 'ten']);
 assert.deepEqual(active?.rows[0].entries.map(x => x.version), ['v6', 'v5']);
 assert.equal(browse(views.Slices, 'old', '').row?.item.file?.id, 'old');
 assert.equal(browse(views.Slices, 'earlier', '').active?.design?.revision, 1);
 assert.equal(browse(views.Slices, 'other', '').active?.design?.drawerId, 'b');
 const search = browse(views.Slices, '', 'Desk design v2 plate 01 slice v5');
 assert.equal(search.active?.rows.length, 1);
 assert.equal(search.row?.item.id, 'old');
 const cache = browse(views.Slices, 'cache', '');
 assert.equal(cache.active?.design, undefined);
 assert.equal(cache.row?.entries.length, 2);
 assert.equal(cache.row?.item.id, 'cache');
});

test('each run keeps its exact file even with the same path or an older slice selected', () => {
 const { views, runs } = organize(catalog);
 const { active, row } = browse(views.Prints, printKey(catalog.prints[3]), '');
 assert.equal(active?.design?.id, 'a2');
 assert.equal(active?.rows.length, 1);
 assert.deepEqual(row?.entries.map(x => x.print?.job), ['5', '4', '3']);
 assert.equal(row?.item.file?.id, 'old');
 assert.equal(runs.get('latest')?.length, 2);
 assert.equal(runs.get('old')?.length, 1);
 const unknown = browse(views.Prints, printKey(catalog.prints[0]), '');
 assert.equal(unknown.active?.name, 'Other prints');
 assert.equal(unknown.row?.item.file, undefined);
 assert.equal(unknown.row?.item.design, undefined);
});
