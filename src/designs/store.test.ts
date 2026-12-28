import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, makeTiles } from '../geometry';
import { connectionErrors, defaultConnection, startConnection } from '../connections';
import { defaultOpenJoint } from '../levels';
import { PRINTERS, defaultPrinter, maxTileFor } from '../printers';
import { parseProject, serializeProject, type Project } from '../project';
import { createDesigns, fileName, isBlank, OPEN_KEY } from './store';

const drawer = (width = defaults.width, extra: Partial<Project> = {}): Project => serializeProject({ settings: { ...defaults, width }, layouts: {}, connection: defaultConnection, color: '#8ea392', printer: defaultPrinter, openJoint: defaultOpenJoint, ...extra });
function box(limit = Infinity) {
 const m = new Map<string, string>([['slotly-tab', 'design']]);
 return { m, limit, getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => { m.delete(k); }, key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; },
  setItem(k: string, v: string) { if (!m.has(k) && m.size > this.limit) throw new DOMException('full', 'QuotaExceededError'); m.set(k, v); } };
}
test('the untouched starting drawer is not listed, whatever the printer; any change or name of its own is', () => {
 const d = createDesigns(() => b), b = box();
 assert.ok(isBlank(drawer())); assert.ok(isBlank(drawer(undefined, { printer: PRINTERS.find(p => p.id === 'prusamini')!, settings: { ...defaults, maxTile: 170 } })));
 d.keep('a', 'Drawer 01', drawer()); assert.equal(d.list().length, 0); assert.ok(!d.any(), 'a first visit'); assert.equal(d.nextName(), 'Drawer 01');
 d.keep('a', 'Drawer 01', drawer(300), 10); assert.ok(d.any()); assert.deepEqual(d.list().map(x => [x.id, x.name, x.updated, x.project!.settings.width]), [['a', 'Drawer 01', 10, 300]]);
 d.keep('b', 'Cutlery', drawer(), 20); assert.deepEqual(d.list().map(x => x.id), ['b', 'a']); assert.equal(d.nextName(), 'Drawer 02');
 d.keep('a', 'Drawer 01', drawer(), 30); assert.equal(d.list()[0].project!.settings.width, defaults.width, 'a listed design stays listed when it is changed back');
});
test('a new drawer starts with one dovetail per edge and is blank; saved drawers without joints stay without', () => {
 assert.deepEqual([startConnection.type, startConnection.count], ['dovetail', 1]);
 const started = drawer(undefined, { connection: startConnection }); assert.ok(isBlank(started)); assert.ok(!isBlank(drawer(undefined, { connection: { ...startConnection, count: 2 } })));
 const read = (p: Project) => parseProject(JSON.parse(JSON.stringify(p))).connection;
 assert.deepEqual(read(started), startConnection); assert.equal(read(drawer()).type, 'none');
 const { connection: _c, ...old } = drawer(); assert.equal(read(old as Project).type, 'none');
 assert.equal(read(drawer(undefined, { connection: { type: 'dovetail' } as Project['connection'] })).count, 2, 'an old file without a count had two');
 for (const printer of PRINTERS) assert.deepEqual(connectionErrors({ ...defaults, maxTile: maxTileFor(printer) }, startConnection, makeTiles({ ...defaults, maxTile: maxTileFor(printer) }, {}, startConnection, printer), printer), [], printer.name);
});
test('opening a design again changes nothing; a new name keeps its date', () => {
 const b = box(), d = createDesigns(() => b); d.keep('a', 'Desk', drawer(300), 10); d.keep('b', 'Kitchen', drawer(500), 20);
 const again = createDesigns(() => b), a = again.list().find(x => x.id === 'a')!;
 again.keep('a', a.name, serializeProject(parseProject(JSON.parse(a.text))), 99); assert.equal(again.list().find(x => x.id === 'a')!.updated, 10);
 again.keep('a', 'Desk left', a.project!, 99); again.rename('b', '  Kitchen top  ');
 assert.deepEqual(again.list().map(x => [x.name, x.updated]), [['Kitchen top', 20], ['Desk left', 10]]);
});
test('a tab that has not changed its design does not overwrite the newer one of another tab', () => {
 const b = box(), one = createDesigns(() => b), two = createDesigns(() => b);
 one.keep('a', 'Desk', drawer(300), 10); two.keep('a', 'Desk', drawer(300), 11);
 one.keep('a', 'Desk', drawer(350), 12); two.keep('a', 'Desk', drawer(300), 13);
 assert.equal(two.list()[0].project!.settings.width, 350);
});
test('copy, delete, and a deleted design that comes back through Undo', () => {
 const b = box(), d = createDesigns(() => b); let seen = 0; d.subscribe(() => { seen++; });
 d.keep('a', 'x'.repeat(40), drawer(300), 10); assert.ok(d.copy('a', 'c', 20)); assert.deepEqual(d.list().map(x => [x.id, x.name.length, x.name.endsWith(' copy')]), [['c', 40, true], ['a', 40, false]]);
 d.keep('c', 'Copy', drawer(320), 30); assert.equal(d.list().find(x => x.id === 'a')!.project!.settings.width, 300);
 d.remove('a'); assert.ok(!d.has('a')); d.keep('a', 'Desk', drawer(300), 40); assert.ok(d.has('a')); assert.ok(seen >= 5);
 assert.equal(b.getItem('slotly-tab'), 'design', 'other settings are left alone');
});
test('a deleted design is not opened again by a reload, also when another tab still shows it', () => {
 const b = box(), d = createDesigns(() => b), open = (id: string) => b.setItem(OPEN_KEY, JSON.stringify({ ...drawer(300), drawerId: id }));
 d.keep('a', 'Desk', drawer(300), 10); d.keep('b', 'Kitchen', drawer(500), 20);
 open('b'); d.remove('a'); assert.ok(b.getItem(OPEN_KEY), 'deleting another design leaves the open one');
 open('b'); d.remove('b'); assert.equal(b.getItem(OPEN_KEY), null); assert.deepEqual(d.list(), []);
 b.setItem(OPEN_KEY, '{'); d.keep('c', 'Shelf', drawer(400), 30); d.remove('c'); assert.ok(!d.has('c'));
});
test('a full or missing storage is reported, and saving works again once there is room', () => {
 const b = box(1), d = createDesigns(() => b); assert.ok(d.keep('a', 'A', drawer(300))); assert.equal(d.keep('b', 'B', drawer(310)), false); assert.ok(d.failed()); assert.equal(d.copy('a', 'z'), false);
 b.limit = 99; assert.ok(d.keep('b', 'B', drawer(310))); assert.ok(!d.failed());
 const none = createDesigns(() => null); assert.equal(none.keep('a', 'A', drawer(300)), false); assert.deepEqual(none.list(), []); assert.ok(none.failed());
});
test('a design this version cannot read stays listed with its text; other junk is skipped', () => {
 const b = box(), d = createDesigns(() => b);
 b.setItem('slotly-design:new', JSON.stringify({ name: 'Future', updated: 5, project: { version: 99, thing: 1 } })); b.setItem('slotly-design:bad', '{');
 assert.deepEqual(d.list().map(x => [x.id, x.project]), [['new', null]]); assert.equal(JSON.parse(d.list()[0].text).thing, 1);
 assert.equal(fileName('Küche / oben 2'), 'küche-oben-2.slotly.json'); assert.equal(fileName('抽屉'), '抽屉.slotly.json'); assert.equal(fileName('?!'), 'my-drawer.slotly.json');
});
