import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLibrary, type PrintRecord } from './library';
import { DatabaseSync } from 'node:sqlite';
import { defaults } from '../src/geometry';
import { defaultPrinter } from '../src/printers';
import { defaultConnection } from '../src/connections';
import { latestDrawers, matchPrint } from '../src/library/api';

test('legacy slices survive cache removal, imports deduplicate, print links survive history sync', t => {
 const dir = mkdtempSync(join(tmpdir(), 'slotly-legacy-'));
 const db = openLibrary(dir);
 t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
 const data = Buffer.from('M83\nG1 X12 Y12 E1\nG1 X20 Y20 E1\n');
 const filename = 'tray.gcode', gcode = join(dir, 'plate.gcode');
 const old = { id: crypto.randomUUID(), filename, created: 1, gcode };
 writeFileSync(gcode, data);
 db.recover([old]); db.recover([old]);
 rmSync(gcode);
 assert.deepEqual(Buffer.from(db.file(old.id).bytes), data);
 assert.throws(() => db.file(old.id, true), /unavailable/);
 const print: PrintRecord = { job: '42', printer: 'mock', path: 'slotly/' + filename, started: 2, seconds: 5, size: data.length, status: 'in_progress' };
 db.history([print]);
 const input = { filename, data: data.toString('base64'), print };
 assert.equal(db.importFile(input), old.id);
 assert.throws(() => db.importFile({ ...input, filename: '../tray.gcode' }), /Choose/);
 assert.throws(() => db.importFile({ ...input, data: 'YWJj' }), /extrusion/);
 db.history([{ ...print, status: 'completed' }]);
 const { slices, prints } = db.catalog();
 assert.equal(slices.length, 1);
 assert.equal(prints.length, 1);
 assert.equal(prints[0].status, 'completed');
 assert.equal(prints[0].sliceId, old.id);
 assert.equal(matchPrint(slices, prints[0])?.id, old.id);
 assert.equal(matchPrint([...slices, ...slices], print), undefined);
 assert.equal(matchPrint(slices, { ...print, size: 12 }), undefined);
 assert.equal(matchPrint(slices, { ...print, path: 'slotly/reprint-' + old.id + '-abc.gcode' })?.id, old.id);
 // A copy with a planned filament change is one block longer than the slice it came from.
 assert.equal(matchPrint(slices, { ...print, path: print.path.replace('.gcode', '_change-L58.gcode'), size: print.size! + '; Slotly: filament change before layer 58\nM600\n'.length })?.id, old.id);
});

test('same-name drawers have separate revisions, even after re-import or rename', t => {
 const dir = mkdtempSync(join(tmpdir(), 'slotly-drawers-'));
 const db = openLibrary(dir);
 t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
 const project = { version: 5, settings: defaults, layouts: {}, connection: defaultConnection, printer: defaultPrinter };
 const first = { name: 'Drawer', project, note: 'First export' };
 const second = { name: 'Drawer', project: { ...project, settings: { ...defaults, width: 430, length: 350 } }, note: 'Second export' };
 const id1 = db.restoreDesign(first, 1, new Map()), id2 = db.restoreDesign(second, 2, new Map());
 assert.equal(db.restoreDesign(second, 2, new Map()), id2);
 const [b, a] = db.catalog().designs;
 assert.equal(a.id, id1); assert.equal(b.id, id2);
 assert.notEqual(a.drawerId, b.drawerId);
 assert.equal(a.revision, 1); assert.equal(b.revision, 1);
 db.save({ ...second, name: 'Kitchen', drawerId: b.drawerId });
 const latest = latestDrawers(db.catalog().designs);
 assert.deepEqual(latest.map(x => [x.name, x.revision, x.drawerId]), [['Kitchen', 2, b.drawerId], ['Drawer', 1, a.drawerId]]);
 assert.throws(() => db.save({ ...first, drawerId: 'bad' }), /Invalid drawer/);
});

test('legacy migration preserves existing revision IDs and allows new drawers of the same name', t => {
 const dir = mkdtempSync(join(tmpdir(), 'slotly-upgrade-'));
 const old = new DatabaseSync(join(dir, 'library.sqlite'));
 old.exec('CREATE TABLE designs (id TEXT PRIMARY KEY, name TEXT, revision INTEGER, created INTEGER, note TEXT, project TEXT, UNIQUE(name,revision))');
 const insert = old.prepare('INSERT INTO designs VALUES (?,?,?,?,?,?)');
 const first = crypto.randomUUID(), second = crypto.randomUUID();
 insert.run(first, 'Desk', 1, 1, '', '{}'); insert.run(second, 'Desk', 2, 2, '', '{}');
 old.close();
 const db = openLibrary(dir);
 t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
 assert.deepEqual(db.catalog().designs.map(d => [d.id, d.drawerId, d.revision]), [[second, first, 2], [first, first, 1]]);
 db.save({ name: 'Desk', project: { version: 5, settings: defaults, layouts: {}, connection: defaultConnection, printer: defaultPrinter } });
 assert.equal(latestDrawers(db.catalog().designs).length, 2);
});

test('numbering belongs to a saved revision and plate, including when two revisions have identical geometry', t => {
 const dir = mkdtempSync(join(tmpdir(), 'slotly-slice-versions-'));
 const db = openLibrary(dir);
 t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
 const project = { version: 5, settings: defaults, layouts: {}, connection: defaultConnection, printer: defaultPrinter };
 const drawerId = crypto.randomUUID(), other = crypto.randomUUID();
 const save = (id: string) => db.save({ drawerId: id, project, name: 'Desk v9' });
 const first = save(drawerId), second = save(drawerId), separate = save(other);
 const slice = (revisionId: string, plate = '01', drawer = drawerId, test = false) => {
  const snapshot = { drawerId: drawer, revisionId, name: 'Desk v9', project };
  const id = crypto.randomUUID();
  const filename = (test ? 'slotly-joint-test' : 'slotly') + '-plate-' + plate + '_v99_0.28mm_PLA.gcode';
  const stats = { printTimeSeconds: 30, printTimeText: '30s', filamentGrams: 1, filamentMm: 10, filamentCm3: 1, layers: 2, maxZ: 1 };
  db.store({ id, filename, created: Date.now(), source: 'slice', stats }, Buffer.from(id), undefined, snapshot);
  return db.catalog().slices.find(s => s.id === id)!;
 };
 const a = slice(first), b = slice(second), c = slice(separate, '01', other);
 assert.deepEqual([a.designId, b.designId, c.designId], [first, second, separate]);
 assert.equal(new Set([a.filename, b.filename, c.filename]).size, 3);
 assert.deepEqual([a.sliceVersion, b.sliceVersion, c.sliceVersion], [1, 1, 1]);
 assert.match(b.filename, /^desk-v9-r2-[a-f0-9]+-plate-01_v1_/);
 assert.equal(slice(first, '02').sliceVersion, 1);
 assert.equal(slice(first, '01', drawerId, true).sliceVersion, 1);
 assert.equal(slice(first).sliceVersion, 2);
 assert.equal(slice(separate).designId, second, 'a version from another drawer cannot hijack a slice');
 assert.equal(db.catalog().designs.length, 3);
});

test('gcode is stored gzip-compressed transparently and legacy uncompressed rows compact cleanly', t => {
 const dir = mkdtempSync(join(tmpdir(), 'slotly-gzip-'));
 const db = openLibrary(dir);
 t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
 const gcode = Buffer.from('M83\n' + 'G1 X10.00 Y20.00 E0.0500\n'.repeat(2000));
 const model = Buffer.from('PK\x03\x04fake-3mf-zip');
 const stats = { printTimeSeconds: 60, printTimeText: '1m', filamentGrams: 5, filamentMm: 100, filamentCm3: 4, layers: 10, maxZ: 3 };
 const id = crypto.randomUUID();
 db.store({ id, filename: 'tray-plate-01_v1_0.28mm_PLA.gcode', created: 1, source: 'slice', stats }, gcode, model);
 const entry = db.catalog().slices.find(s => s.id === id)!;
 assert.equal(entry.size, gcode.byteLength);
 assert.deepEqual(Buffer.from(db.file(id).bytes), gcode);
 assert.deepEqual(Buffer.from(db.file(id, true).bytes), model);
 const raw = new DatabaseSync(join(dir, 'library.sqlite'));
 t.after(() => raw.close());
 const stored = raw.prepare('SELECT gcode FROM slices WHERE id=?').get(id)!.gcode as Uint8Array;
 assert.equal(stored[0], 0x1f); assert.equal(stored[1], 0x8b);
 assert.ok(stored.byteLength < gcode.byteLength / 4, `expected >4x compression, got ${stored.byteLength} vs ${gcode.byteLength}`);

 const legacyId = crypto.randomUUID();
 raw.prepare('INSERT INTO slices VALUES (?,?,?,?,?)').run(
  legacyId, 2, JSON.stringify({ id: legacyId, filename: 'legacy.gcode', created: 2, size: gcode.byteLength, source: 'printer', stats, sha256: entry.sha256, hasModel: false }), gcode, null
 );
 assert.deepEqual(Buffer.from(db.file(legacyId).bytes), gcode);
 const first = db.compact();
 assert.equal(first.compressed, 1);
 assert.equal(first.bytesBefore, gcode.byteLength);
 assert.ok(first.bytesAfter < gcode.byteLength / 4);
 assert.deepEqual(Buffer.from(db.file(legacyId).bytes), gcode);
 assert.equal(db.compact().compressed, 0);
});
