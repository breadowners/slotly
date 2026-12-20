/** Private, append-only project revisions and print artifacts. The short-lived slicer cache can be
 * removed independently. All IDs, filenames and revision numbers are allocated on the server. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync, gzipSync } from 'node:zlib';
import { parseProject, serializeProject, type Project } from '../src/project.ts';
import { parseGcodeStats, type SliceStats } from './profiles.ts';

export type Snapshot = { drawerId?: string; revisionId?: string; name: string; project: Project; note?: string };
export type Revision = Snapshot & { drawerId: string; id: string; revision: number; created: number };
export type Artifact = {
 id: string; filename: string; created: number; size: number; designId?: string; plateNumber?: number; sliceVersion?: number; fitTest?: boolean;
 source: 'slice' | 'cache' | 'import' | 'printer'; stats: SliceStats; warnings?: string[]; profile?: string;
 sha256: string; hasModel: boolean; reconstructed?: boolean;
};
export type PrintRecord = { sliceId?: string; printer: string; job: string; path: string; status: string; started: number; seconds: number; size?: number; modified?: number };
export type Catalog = { designs: Revision[]; slices: Artifact[]; prints: PrintRecord[] };
type CacheEntry = { id: string; filename: string; created: number; gcode: string };
const invalid = (message: string) => Object.assign(new Error(message), { status: 400 });
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const isGzip = (data: Uint8Array) => data.byteLength >= 2 && data[0] === 0x1f && data[1] === 0x8b;
const packGcode = (data: Uint8Array) => isGzip(data) ? data : gzipSync(data, { level: 6 });
const unpackGcode = (data: Uint8Array) => isGzip(data) ? gunzipSync(data) : data;

export function snapshot(input: Snapshot): Snapshot {
 if (typeof input?.name !== 'string' || !input.name.trim() || input.name.length > 80 ||
  (input.note != null && (typeof input.note !== 'string' || input.note.length > 240))) throw invalid('Enter a project name and a note of at most 240 characters.');
 if (input.drawerId !== undefined && (typeof input.drawerId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input.drawerId))) throw invalid('Invalid drawer ID.');
 try {
  return { drawerId: input.drawerId, revisionId: typeof input.revisionId === 'string' ? input.revisionId : undefined, name: input.name.trim(), note: input.note?.trim() || '', project: serializeProject(parseProject(input.project)) };
 } catch { throw invalid('Choose a valid Slotly project.'); }
}

export function openLibrary(directory: string) {
 mkdirSync(directory, { recursive: true, mode: 0o700 });
 const db = new DatabaseSync(join(directory, 'library.sqlite'));
 db.exec(`
  PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS prints(
    printer TEXT, job TEXT, started INTEGER, record TEXT NOT NULL, PRIMARY KEY(printer, job, started)
  );
  CREATE TABLE IF NOT EXISTS slices(
    id TEXT PRIMARY KEY, created INTEGER NOT NULL, meta TEXT NOT NULL, gcode BLOB NOT NULL, model BLOB
  );
 `);
 function transaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
 }
 // The original schema grouped versions by display name. Preserve each existing history
 // under its first revision's ID, keeping every slice's reference to its version intact.
 transaction(() => {
  const columns = db.prepare('PRAGMA table_info(designs)').all();
  if (columns.some(c => c.name === 'drawerId')) return;
  if (columns.length) db.exec('ALTER TABLE designs RENAME TO old_designs');
  db.exec(`CREATE TABLE designs(
   id TEXT PRIMARY KEY, drawerId TEXT NOT NULL, name TEXT NOT NULL, revision INTEGER NOT NULL,
   created INTEGER NOT NULL, note TEXT NOT NULL, project TEXT NOT NULL, UNIQUE(drawerId, revision)
  )`);
  if (columns.length) db.exec(`
   INSERT INTO designs SELECT id, first_value(id) OVER (PARTITION BY name ORDER BY revision),
    name, revision, created, note, project FROM old_designs;
   DROP TABLE old_designs;
  `);
 });
 function revision(data: Snapshot, auto: boolean, created = Date.now()) {
  const { name, project, note, drawerId = randomUUID() } = data;
  const json = JSON.stringify(project);
  if (auto) {
   const saved = db.prepare('SELECT id FROM designs WHERE drawerId=? AND project=? ORDER BY (id=?) DESC, revision DESC LIMIT 1').get(drawerId, json, data.revisionId || '');
   if (saved) return String(saved.id);
  }
  const previous = db.prepare('SELECT MAX(revision) AS revision FROM designs WHERE drawerId=?').get(drawerId);
  const id = randomUUID();
  db.prepare('INSERT INTO designs VALUES (?,?,?,?,?,?,?)').run(id, drawerId, name, Number(previous?.revision ?? 0) + 1, created, note || '', json);
  return id;
 }
 function catalog(): Catalog {
  const designs = db.prepare('SELECT * FROM designs ORDER BY created DESC, rowid DESC').all().map(row => ({ ...row, project: JSON.parse(String(row.project)) } as Revision));
  const slices = db.prepare('SELECT meta FROM slices ORDER BY created DESC, rowid DESC').all().map(row => JSON.parse(String(row.meta)) as Artifact);
  const prints = db.prepare('SELECT record FROM prints ORDER BY started DESC').all().map(row => JSON.parse(String(row.record)) as PrintRecord);
  return { designs, slices, prints };
 }
 function history(records: PrintRecord[]) {
  if (!Array.isArray(records) || records.length > 500) throw invalid('Invalid print history.');
  const insert = db.prepare(`INSERT INTO prints VALUES(?,?,?,?) ON CONFLICT(printer,job,started)
   DO UPDATE SET record=json_patch(excluded.record, json_object('sliceId',json_extract(prints.record,'$.sliceId')))`);
  transaction(() => {
   for (const r of records) {
    if (!r || ![r.printer, r.job, r.path, r.status].every(x => typeof x === 'string' && x.length && x.length <= 512) ||
     ![r.started, r.seconds, r.size ?? 0, r.modified ?? 0].every(n => Number.isFinite(n) && n >= 0)) throw invalid('Invalid print record.');
    const { printer, job, path, status, started, seconds, size, modified } = r;
    insert.run(printer, job, started, JSON.stringify({ printer, job, path, status, started, seconds, size, modified }));
   }
  });
 }
 // Reserve a number per design revision and plate inside the same transaction as the file.
 // Older archives carry the plate and slice numbers only in the filename.
 function numberSlice(meta: Artifact) {
  const match = meta.filename.match(/^(.+)-plate-(\d+)(?:_v(\d+))?(_.+)$/);
  if (!match) return;
  const [, prefix, plate, requested, suffix] = match;
  const fitTest = prefix === 'slotly-joint-test';
  const design = meta.designId && db.prepare('SELECT name, revision FROM designs WHERE id=?').get(meta.designId);
  let version = design ? 1 : Number(requested || 0);
  if (!version) return;
  const rows = db.prepare("SELECT meta FROM slices WHERE json_extract(meta,'$.designId') IS ?").all(meta.designId ?? null);
  for (const row of rows) {
   const s: Artifact = JSON.parse(String(row.meta));
   const previous = s.filename.match(/^(.+)-plate-(\d+)_v(\d+)_/);
   if (!previous || Number(previous[2]) !== Number(plate)) continue;
   if (design ? (s.fitTest ?? previous[1] === 'slotly-joint-test') !== fitTest : previous[1] !== prefix) continue;
   version = Math.max(version, (s.sliceVersion ?? Number(previous[3])) + 1);
  }
  let label = prefix;
  if (design) {
   const slug = String(design.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '') || 'drawer';
   label = slug + '-r' + design.revision + '-' + meta.designId!.slice(0, 8) + (fitTest ? '-joint-test' : '');
  }
  meta.plateNumber = Number(plate);
  meta.fitTest = fitTest;
  meta.sliceVersion = version;
  meta.filename = label + '-plate-' + plate + '_v' + version + suffix;
 }
 function store(data: Pick<Artifact, 'id' | 'created' | 'filename' | 'source' | 'stats' | 'warnings' | 'profile'>, gcode: Uint8Array, model?: Uint8Array, design?: Snapshot) {
  const sha256 = digest(gcode);
  return transaction(() => {
   if (data.source === 'import' || data.source === 'printer') {
    const found = db.prepare("SELECT id FROM slices WHERE json_extract(meta,'$.sha256')=?").get(sha256);
    if (found) return String(found.id);
   }
   const designId = design ? revision(snapshot(design), true) : undefined;
   const meta: Artifact = { ...data, size: gcode.byteLength, designId, sha256, hasModel: !!model };
   if (data.source === 'slice') { numberSlice(meta); data.filename = meta.filename; }
   db.prepare('INSERT INTO slices VALUES (?,?,?,?,?)').run(data.id, data.created, JSON.stringify(meta), packGcode(gcode), model ?? null);
   return data.id;
  });
 }
 function recover(jobs: Iterable<CacheEntry>) {
  const known = db.prepare('SELECT 1 FROM slices WHERE id=?');
  for (const { id, filename, created, gcode } of jobs) {
   if (known.get(id)) continue;
   const bytes = readFileSync(gcode);
   store({ id, filename, created, source: 'cache', stats: parseGcodeStats(bytes.toString()).stats }, bytes);
  }
 }
 function importFile(input: { filename: string; data: string; print?: PrintRecord }) {
  if (typeof input?.filename !== 'string' || !/^[^/\\\x00-\x1f]{1,200}\.gcode$/i.test(input.filename) || typeof input.data !== 'string') throw invalid('Choose a .gcode file.');
  const bytes = Buffer.from(input.data, 'base64');
  const { stats, extents } = parseGcodeStats(bytes.toString());
  if (!extents || bytes.includes(0)) throw invalid('This file has no readable extrusion moves.');
  const p = input.print;
  if (p && (p.size !== bytes.length || p.path.split('/').pop() !== input.filename || !db.prepare(
   "SELECT 1 FROM prints WHERE printer=? AND job=? AND started=? AND json_extract(record,'$.path')=? AND json_extract(record,'$.size')=?"
  ).get(p.printer, p.job, p.started, p.path, bytes.length))) throw invalid('This file does not match the print record.');
  const id = store({ id: randomUUID(), filename: input.filename, created: p ? p.started * 1000 : Date.now(), source: p ? 'printer' : 'import', stats }, bytes);
  if (p) db.prepare("UPDATE prints SET record=json_set(record,'$.sliceId',?) WHERE printer=? AND job=? AND started=?").run(id, p.printer, p.job, p.started);
  return id;
 }
 // Only the offline recovery tool may attach a reconstructed model. Original G-code stays untouched.
 function restoreDesign(data: Snapshot, created: number, matches: Map<string, Uint8Array>) {
  return transaction(() => {
   const d = snapshot(data);
   const previous = db.prepare('SELECT id FROM designs WHERE project=? AND created=? AND note=?').get(JSON.stringify(d.project), created, d.note || '');
   const id = previous?.id || revision(d, false, created);
   const attach = db.prepare(`UPDATE slices SET model=?, meta=json_set(meta,'$.designId',?,'$.hasModel',json('true'),'$.reconstructed',json('true'))
    WHERE id=? AND model IS NULL AND json_extract(meta,'$.source')='cache' AND json_extract(meta,'$.designId') IS NULL`);
   for (const [slice, model] of matches) attach.run(model, id, slice);
   return id;
  });
 }
 function file(id: string, model = false) {
  const row = db.prepare('SELECT meta, ' + (model ? 'model' : 'gcode') + ' AS bytes FROM slices WHERE id=?').get(id);
  if (!row?.bytes) throw Object.assign(new Error('File unavailable in this library.'), { status: 404 });
  const meta: Artifact = JSON.parse(String(row.meta));
  const raw = row.bytes as Uint8Array;
  return { filename: model ? meta.filename.replace(/\.gcode$/i, '.3mf') : meta.filename, bytes: model ? raw : unpackGcode(raw) };
 }
 function compact() {
  const ids = db.prepare("SELECT id FROM slices WHERE substr(gcode, 1, 2) != X'1F8B'").all().map(r => String(r.id));
  const select = db.prepare('SELECT gcode FROM slices WHERE id=?');
  const update = db.prepare('UPDATE slices SET gcode=? WHERE id=?');
  let bytesBefore = 0, bytesAfter = 0;
  for (const id of ids) {
   const row = select.get(id);
   if (!row?.gcode) continue;
   const raw = row.gcode as Uint8Array;
   if (isGzip(raw)) continue;
   const packed = packGcode(raw);
   bytesBefore += raw.byteLength;
   bytesAfter += packed.byteLength;
   update.run(packed, id);
  }
  if (ids.length) db.exec('VACUUM');
  return { compressed: ids.length, bytesBefore, bytesAfter };
 }
 return { catalog, history, restoreDesign, save: (data: Snapshot) => transaction(() => revision(snapshot(data), false)), store, recover, file, importFile, compact, close: () => db.close() };
}
