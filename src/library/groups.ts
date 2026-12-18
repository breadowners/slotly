import type { Artifact, Catalog, PrintRecord, Revision } from '../../server/library';
import { basename, fileVersion } from '../manufacturing/format';
import { matchPrint, printKey } from './api';

export const filters = ['Designs', 'Slices', 'Prints'] as const;
export type Filter = typeof filters[number];
export type Entry = {
 id: string; title: string; time: number; design?: Revision; file?: Artifact; print?: PrintRecord;
 plate?: string; version?: string; search: string;
};
export type Row = { key: string; entries: Entry[] };
export type Section = { key: string; name: string; design?: Revision; rows: Row[] };
export const dimensions = (d: Revision) => d.project.settings.width + ' × ' + d.project.settings.length + ' mm';
export const date = (ms: number) => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const count = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's');

function entry(design?: Revision, file?: Artifact, print?: PrintRecord): Entry {
 const name = file?.filename || basename(print?.path || '');
 const number = file?.plateNumber?.toString() || name.match(/-plate-(\d+)(?:_|\.)/i)?.[1];
 const plate = (file?.fitTest ?? name.includes('joint-test-plate-')) ? 'Joint fit test' : number ? 'Plate ' + number.padStart(2, '0') : undefined;
 const version = file?.sliceVersion ? 'v' + file.sliceVersion : plate ? fileVersion(name) || undefined : undefined;
 const title = plate || (name ? name.replace(/\.gcode$/i, '') : design!.name);
 const time = print ? print.started * 1000 : file?.created ?? design!.created;
 const id = print ? printKey(print) : file?.id ?? design!.id;
 const search = [title, name, date(time), version && 'Slice ' + version, print?.printer, print?.path, print?.status,
  design && [design.name, 'Design v' + design.revision, design.note, dimensions(design), design.project.printer.name].join(' ')].join(' ').toLowerCase();
 return { id, title, time, design, file, print, plate, version, search };
}

/** A plate identity is meaningful only within one saved revision. Unlinked names form
 * browsing groups only; they never create a design link or determine a reprint target. */
function sections(items: Entry[], designs: Revision[], filter: Filter): Section[] {
 const result = new Map<string, Section>();
 const indices = new Map<Section, Map<string, Row>>();
 function section(key: string, name: string, design?: Revision) {
  let group = result.get(key);
  if (!group) {
   group = { key, name, design, rows: [] };
   result.set(key, group);
   indices.set(group, new Map());
  }
  return group;
 }
 if (filter !== 'Designs') for (const d of designs) section(d.id, d.name, d);
 for (const item of items) {
  const { design, print, file, plate } = item;
  const source = print ? 'Other prints' : file?.source === 'cache' ? 'Slicer cache' : file?.source === 'printer' ? 'Printer files' : file?.source === 'import' ? 'Imported files' : 'Other files';
  const group = filter === 'Designs' ? section('designs', 'Designs') : design ? result.get(design.id)! : section(source, source);
  const key = filter === 'Designs' ? design!.drawerId : design && plate ? plate :
   print ? JSON.stringify([print.printer, print.path]) : file!.filename;
  const index = indices.get(group)!;
  let row = index.get(key);
  if (!row) {
   row = { key, entries: [] };
   index.set(key, row);
   group.rows.push(row);
  }
  row.entries.push(item);
 }
 for (const group of result.values()) {
  for (const row of group.rows) row.entries.sort((a, b) => filter === 'Designs' ? b.design!.revision - a.design!.revision : b.time - a.time);
  if (group.design) group.rows.sort((a, b) => Number(a.key === 'Joint fit test') - Number(b.key === 'Joint fit test') || a.key.localeCompare(b.key, undefined, { numeric: true }));
  else group.rows.sort((a, b) => b.entries[0].time - a.entries[0].time);
 }
 return [...result.values()];
}

export function organize(data: Catalog) {
 const projects = new Map(data.designs.map(d => [d.id, d]));
 const linked = data.prints.map(p => {
  const file = matchPrint(data.slices, p);
  return entry(projects.get(file?.designId || ''), file, p);
 });
 const slices = data.slices.map(s => entry(projects.get(s.designId || ''), s));
 const designs = data.designs.map(d => entry(d));
 const views = { Designs: sections(designs, data.designs, 'Designs'), Slices: sections(slices, data.designs, 'Slices'), Prints: sections(linked, data.designs, 'Prints') };
 const runs = new Map<string, Entry[]>();
 for (const item of linked) if (item.file) {
  const list = runs.get(item.file.id) || [];
  list.push(item);
  runs.set(item.file.id, list);
 }
 return { views, runs };
}

export function browse(groups: Section[], selected: string, query: string) {
 // Keep numbered labels together so "Plate 01" cannot match the date or a drawer number.
 const terms = query.toLowerCase().trim().replace(/\s+/g, ' ').match(/(?:plate|drawer) \d+|(?:design|slice) v\d+|\S+/g) || [];
 const matches = groups.map(group => {
  const rows = group.rows.flatMap(row => {
   const entries = terms.length ? row.entries.filter(e => terms.every(t => e.search.includes(t))) : row.entries;
   if (!entries.length) return [];
   return [{ ...row, item: entries.find(e => e.id === selected) || entries[0] }];
  });
  return { ...group, rows };
 }).filter(g => !terms.length || g.rows.length);
 // One heading per drawer, even when it has many revisions. Keep all revisions selectable.
 const drawers = new Map<string, typeof matches>();
 for (const group of matches) {
  const key = group.design?.drawerId || group.key;
  if (!drawers.has(key)) drawers.set(key, []);
  drawers.get(key)!.push(group);
 }
 const groupsByDrawer = [...drawers.values()].map(versions => {
  versions.sort((a, b) => (b.design?.revision || 0) - (a.design?.revision || 0));
  const group = versions.find(g => g.key === selected || g.rows.some(r => r.item.id === selected)) || versions.find(g => g.rows.length) || versions[0];
  return { group, versions };
 });
 const active = matches.find(g => g.key === selected || g.rows.some(r => r.item.id === selected)) ||
  (selected && !terms.length ? undefined : groupsByDrawer.find(g => g.group.rows.length)?.group || matches[0]);
 const row = active?.rows.find(r => r.item.id === selected) || active?.rows[0];
 return { groupsByDrawer, active, row };
}
