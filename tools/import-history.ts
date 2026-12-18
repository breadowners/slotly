/** Read-only Moonraker backfill. Run on the Slotly host with npm run import:history. */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openLibrary } from '../server/library';
import { printRecords } from '../src/library/api';
import type { FileEntry, HistoryList, PrinterInfo } from '../src/manufacturing/moonraker';

const url = (process.env.SLOTLY_PRINTER || 'http://mainsailos.local').replace(/\/$/, '');
async function get(path: string) {
 const response = await fetch(url + path, { signal: AbortSignal.timeout(60000), redirect: 'error' });
 if (!response.ok) throw new Error('Printer returned HTTP ' + response.status);
 return response;
}
async function result<T>(path: string): Promise<T> { return (await (await get(path)).json()).result; }
const { hostname } = await result<PrinterInfo>('/printer/info');
const files = await result<FileEntry[]>('/server/files/list?root=gcodes');
const library = openLibrary(process.env.SLOTLY_LIBRARY_DIR || join(homedir(), '.slotly', 'library'));
try {
 for (let start = 0; ; ) {
  const page = await result<HistoryList>('/server/history/list?limit=100&order=desc&start=' + start);
  library.history(printRecords(hostname, page.jobs));
  start += page.jobs.length;
  if (start >= page.count || !page.jobs.length) break;
 }
 const prints = library.catalog().prints.filter(p => p.printer === hostname);
 let linked = 0, missing = 0, errors = 0;
 let last: { path: string; data: string } | undefined;
 for (const print of prints) {
  if (print.sliceId) { linked++; continue; }
  const f = files.find(f => f.path === print.path);
  if (!f || f.size !== print.size || !print.modified || Math.abs(f.modified - print.modified) > 0.5 ||
   f.modified > print.started + 1 || !/\.gcode$/i.test(f.path) || f.path.split('/').some(s => !s || s === '.' || s === '..')) { missing++; continue; }
  try {
   if (last?.path !== f.path) {
    const res = await get('/server/files/gcodes/' + f.path.split('/').map(encodeURIComponent).join('/'));
    last = { path: f.path, data: Buffer.from(await res.arrayBuffer()).toString('base64') };
   }
   library.importFile({ filename: f.path.split('/').pop()!, data: last.data, print });
   linked++;
  } catch (e) { errors++; console.error(f.path, (e as Error).message); }
 }
 console.log({ printer: hostname, records: prints.length, linked, missingOrChanged: missing, errors });
 if (errors) process.exitCode = 1;
} finally { library.close(); }
