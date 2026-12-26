#!/usr/bin/env tsx
/**
 * Put printer/slotly-filament.cfg (M600, load, unload, safe long pause) on a Klipper printer through Moonraker.
 *
 *   npx tsx tools/install-printer-macros.ts                 show what would change, write nothing
 *   npx tsx tools/install-printer-macros.ts --install       back up, write, restart Klipper, check; undo by itself if Klipper refuses
 *   npx tsx tools/install-printer-macros.ts --undo <folder> put the files of a backup back
 *   … --printer http://mainsailos.local                     another address
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PACK = 'slotly-filament.cfg';
const INCLUDE = `[include ${PACK}]`;
/** Older copies of these in macros.cfg replace the ones of mainsail.cfg, which keep the temperature and can wait long. */
const OLD_MACROS = ['PAUSE', 'RESUME', 'CANCEL_PRINT'];

/** Turn whole `[gcode_macro NAME]` blocks into comments. Text outside the blocks stays as it is. */
export function commentOut(cfg: string, names: string[]): { text: string; found: string[] } {
 const found: string[] = []; let inside = false;
 const lines = cfg.split('\n'), out: string[] = [];
 for (const line of lines) {
  const head = line.match(/^\[([^\]]+)\]/);
  if (head) {
   const name = head[1].match(/^gcode_macro\s+(\S+)$/i)?.[1]?.toUpperCase();
   inside = !!name && names.includes(name);
   if (inside) { found.push(name!); out.push(`# Replaced by the ${name} of mainsail.cfg (see ${PACK})`); }
  } else if (line.startsWith('#*#')) inside = false;
  out.push(inside && line.trim() ? `#${line}` : line);
 }
 return { text: out.join('\n'), found };
}
/** Add the include below the last include, so its settings win. */
export function addInclude(cfg: string): string {
 const lines = cfg.split('\n');
 if (lines.some(l => l.trim() === INCLUDE)) return cfg;
 let at = -1; lines.forEach((l, i) => { if (/^\[include\s/.test(l)) at = i; });
 lines.splice(at + 1, 0, INCLUDE);
 return lines.join('\n');
}
export function plan(files: { printer: string; macros: string }) {
 const macros = commentOut(files.macros, OLD_MACROS);
 return { printer: addInclude(files.printer), macros: macros.text, replaced: macros.found };
}

type Json = Record<string, any>;
async function main() {
 const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
 const base = (arg('printer') ?? 'http://mainsailos.local').replace(/\/+$/, ''), undo = arg('undo');
 const get = async (path: string): Promise<Json> => { const r = await fetch(base + path); if (!r.ok) throw new Error(`${path}: ${r.status}`); return (await r.json()).result; };
 const read = async (path: string) => { const r = await fetch(`${base}/server/files/config/${path}`); if (!r.ok) throw new Error(`Cannot read ${path} (${r.status})`); return r.text(); };
 const write = async (name: string, text: string, path = '') => {
  const form = new FormData(); form.append('root', 'config'); form.append('path', path); form.append('file', new Blob([text]), name);
  const r = await fetch(`${base}/server/files/upload`, { method: 'POST', body: form }); if (!r.ok) throw new Error(`Cannot write ${name} (${r.status})`);
  if (await read(path ? `${path}/${name}` : name) !== text) throw new Error(`${name} on the printer differs from what was sent`);
 };
 const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
 /** Restart Klipper; resolves with its state once it settled. */
 const restart = async () => {
  await fetch(`${base}/printer/firmware_restart`, { method: 'POST' }); await wait(3000);
  for (let i = 0; i < 40; i++, await wait(1500)) { try { const s = await get('/printer/info'); if (s.state !== 'startup') return s as { state: string; state_message: string }; } catch { /* restarting */ } }
  return { state: 'timeout', state_message: 'Klipper did not come back within a minute' };
 };
 const idle = async () => {
  const { status: s } = await get('/printer/objects/query?print_stats&extruder&heater_bed&configfile=save_config_pending');
  if (['printing', 'paused'].includes(s.print_stats.state)) throw new Error(`The printer is ${s.print_stats.state}. Try again when it is done.`);
  if (s.extruder.target || s.heater_bed.target) throw new Error('A heater is on. Cool the printer down first.');
  if (s.configfile?.save_config_pending) throw new Error('Klipper has unsaved settings (SAVE_CONFIG). Save them first.');
 };

 if (undo) {
  await idle();
  for (const f of ['printer.cfg', 'macros.cfg']) await write(f, await read(`${undo}/${f}`));
  const s = await restart(); console.log(`Backup ${undo} is back. Klipper: ${s.state}`); process.exit(s.state === 'ready' ? 0 : 1);
 }

 const pack = readFileSync(new URL(`../printer/${PACK}`, import.meta.url), 'utf8');
 const before = { printer: await read('printer.cfg'), macros: await read('macros.cfg') }, after = plan(before);
 const same = after.printer === before.printer && after.macros === before.macros && await read(PACK).catch(() => '') === pack;
 console.log(same ? 'Nothing to do: the macros are on the printer.' : [
  `Printer      ${base}`, `New file     ${PACK}`,
  `printer.cfg  ${after.printer === before.printer ? 'no change' : `+ ${INCLUDE}`}`,
  `macros.cfg   ${after.replaced.length ? `${after.replaced.join(', ')} become comments` : 'no change'}`,
 ].join('\n'));
 if (same) return;
 if (!process.argv.includes('--install')) { console.log('\nNothing was written. Add --install to do it.'); return; }

 await idle();
 const d = new Date(), p = (n: number) => String(n).padStart(2, '0');
 const backup = `slotly-backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
 await write('printer.cfg', before.printer, backup); await write('macros.cfg', before.macros, backup);
 console.log(`Backup       ${backup}/`);
 await write(PACK, pack); await write('macros.cfg', after.macros); await write('printer.cfg', after.printer);
 const s = await restart();
 const help = s.state === 'ready' ? await get('/printer/gcode/help') : {};
 if (s.state === 'ready' && ['M600', 'LOAD_FILAMENT', 'UNLOAD_FILAMENT'].every(m => m in help)) { console.log('Done. Klipper is ready and knows M600, LOAD_FILAMENT and UNLOAD_FILAMENT.'); return; }
 console.error(`Klipper did not accept it: ${s.state_message}\nPutting the old files back.`);
 await write('printer.cfg', before.printer); await write('macros.cfg', before.macros);
 const back = await restart(); console.error(`Old files are back. Klipper: ${back.state}`); process.exit(1);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { console.error((e as Error).message); process.exit(1); });
