/**
 * Builds site/printers.json and site/presets/<vendor>.json: which printers the public site offers, their usable bed, and
 * the quality and filament presets OrcaSlicer allows on each (npm run site:printers, after site:fetch).
 *
 *  1. The engine's own `profiles.resolve` decides what suits a printer; the answer is checked against the release's goldens.
 *  2. Every printer and nozzle then slices a flat tray as large as its usable bed takes, with its default presets, through the
 *     site's own steps (job.ts): G-code that leaves the bed counts as failed. Those printers are left out and listed at the end.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { EngineConnection, flattenPreset, nodeWorkerTransport } from '../vendor/slicer-engine-protocol/dist/index.js';
import { PLATES as NAMED } from '../src/slicing/browser/presets.ts';
import { sliceJob } from '../src/slicing/browser/job.ts';
import { parseBedShape, parseGcodeStats } from '../server/profiles.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), pins = JSON.parse(readFileSync(join(root, 'site/engine.json'), 'utf8'));
const engineDir = join(root, '.site/public/engine', pins.engine.version), set = join(root, '.site/public/profiles', pins.profiles.version);
const unpacked = join(root, '.site/download', `profiles-${pins.profiles.version}`), goldens = JSON.parse(gunzipSync(readFileSync(join(unpacked, readdirSync(unpacked)[0], 'goldens.json.gz'))));
const index = JSON.parse(readFileSync(join(set, 'index.json'), 'utf8')), manifest = JSON.parse(readFileSync(join(engineDir, 'manifest.json'), 'utf8'));
const bundles = new Map(index.vendors.map(v => [v.id, JSON.parse(gunzipSync(readFileSync(join(set, v.bundle.path))))])), library = bundles.get(index.library);
const sources = id => ({ vendor: bundles.get(id), library, defaults: index.defaults });
const hash = names => createHash('sha256').update([...names].sort().join('\n')).digest('hex');

async function start() {
 const worker = new Worker(join(engineDir, manifest.host.file)), engine = new EngineConnection(nodeWorkerTransport(worker));
 await engine.open({ name: 'slotly-catalog', version: '1' }); await engine.request('load', { variant: 'st' });
 return engine;
}
/** Run `job` over `items` on a few engines at once, leaving most of the computer free. */
async function pool(items, job) {
 const queue = items.map((x, i) => [x, i]), out = new Array(items.length);
 await Promise.all(Array.from({ length: Math.min(items.length, Math.max(1, Math.min(6, availableParallelism() - 4))) }, async () => {
  let engine = await start(), n = 0;
  for (let next; (next = queue.shift());) {
   try { out[next[1]] = await job(engine, next[0]); } catch (e) {
    out[next[1]] = { error: e.message };
    if ([1, 2, 6].includes(e.code)) { engine.close?.(); engine = await start(); n = 0; }
   }
   if (++n >= 60) { engine.close?.(); engine = await start(); n = 0; } // wasm memory only grows
  }
  engine.close?.();
 }));
 return out;
}

/** A bundle back in the folder shape `profiles.resolve` reads. */
function folder(id) {
 const b = bundles.get(id), files = {}, list = (type, entries) => Object.entries(entries).map(([name, config], i) => { const sub_path = `${type}/${i}.json`; files[sub_path] = config; return { name, sub_path }; });
 return { id, index: { name: b.vendor.name, version: b.vendor.version, machine_model_list: list('model', b.models), machine_list: list('machine', b.presets.machine), process_list: list('process', b.presets.process), filament_list: list('filament', b.presets.filament) }, files };
}

const points = v => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(p => p.split('x').map(Number)).filter(p => p.length === 2 && p.every(Number.isFinite));
const box = pts => ({ x0: Math.min(...pts.map(p => p[0])), y0: Math.min(...pts.map(p => p[1])), x1: Math.max(...pts.map(p => p[0])), y1: Math.max(...pts.map(p => p[1])) });
const area = pts => Math.abs(pts.reduce((s, [x, y], i) => { const [a, b] = pts[(i + 1) % pts.length]; return s + x * b - a * y; }, 0)) / 2;
const inside = (pts, x, y) => { let c = false; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) { const [a, b] = pts[i], [p, q] = pts[j]; if (b > y !== q > y && x < (p - a) * (y - b) / (q - b) + a) c = !c; } return c; };
/** Slotly keeps this much free inside the bed it is given (src/printers.ts BED_MARGIN), so a blocked strip only has to be cut to there. */
const MARGIN = 5;
/** The rectangle Slotly may lay plates out on: round beds get the square inside them, blocked areas (bed_exclude_area) are cut off. */
function usableBed(machine) {
 const shape = points(machine.printable_area); let b = box(shape); const full = { ...b };
 // Two hotends reach different parts of the bed: Slotly prints with the first, so its reach counts.
 const reach = points(String([machine.extruder_printable_area ?? ''].flat()[0] ?? '').split(/[,#]/));
 if (reach.length > 2 && [machine.nozzle_diameter].flat().length > 1) { const r = box(reach); b = { x0: Math.max(b.x0, r.x0), y0: Math.max(b.y0, r.y0), x1: Math.min(b.x1, r.x1), y1: Math.min(b.y1, r.y1) }; }
 if (area(shape) < 0.95 * (b.x1 - b.x0) * (b.y1 - b.y0)) {
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2; let k = 1;
  for (; k > 0.3; k -= 0.005) { const w = (b.x1 - b.x0) / 2 * k, l = (b.y1 - b.y0) / 2 * k; if ([[1, 1], [1, -1], [-1, 1], [-1, -1]].every(([i, j]) => inside(shape, cx + i * w, cy + j * l))) break; }
  b = { x0: cx - (b.x1 - b.x0) / 2 * k, y0: cy - (b.y1 - b.y0) / 2 * k, x1: cx + (b.x1 - b.x0) / 2 * k, y1: cy + (b.y1 - b.y0) / 2 * k };
 }
 // Blocked areas come as one outline that may touch itself (a corner, a strip, a frame): even-odd on a 1 mm grid, then the largest free rectangle.
 const blocked = points(machine.bed_exclude_area);
 if (blocked.length > 2 && area(blocked) > 0) {
  const W = Math.floor(b.x1 - b.x0), L = Math.floor(b.y1 - b.y0), run = new Int32Array(W); let best = { a: 0 };
  for (let y = 0; y < L; y++) {
   for (let x = 0; x < W; x++) run[x] = inside(blocked, b.x0 + x + 0.5, b.y0 + y + 0.5) ? 0 : run[x] + 1;
   for (let x = 0; x < W; x++) for (let k = x, h = Infinity; k < W && (h = Math.min(h, run[k])) > 0; k++) if ((k - x + 1) * h > best.a) best = { a: (k - x + 1) * h, x0: x, x1: k + 1, y0: y + 1 - h, y1: y + 1 };
  }
  // Slotly's own border may lie over a blocked strip; 1 mm of it is kept as distance.
  b = { x0: Math.max(b.x0, b.x0 + best.x0 - MARGIN + 1), y0: Math.max(b.y0, b.y0 + best.y0 - MARGIN + 1), x1: Math.min(b.x1, b.x0 + best.x1 + MARGIN - 1), y1: Math.min(b.y1, b.y0 + best.y1 + MARGIN - 1) };
 }
 const r = n => Math.round(n * 10) / 10;
 return { bed: [r(b.x0), r(b.y0), r(b.x1), r(b.y1)], cut: b.x0 !== full.x0 || b.y0 !== full.y0 || b.x1 !== full.x1 || b.y1 !== full.y1 };
}
const PLATES = ['', 'Cool Plate', 'Engineering Plate', 'High Temp Plate', 'Textured PEI Plate', 'Textured Cool Plate', 'Supertack Plate'];
/**
 * The build plate as OrcaSlicer's desktop app picks it (Preset::get_default_bed_type); where there is a choice, the textured one the
 * maker names. The app ignores the models that name a cool plate (35 °C, too cold for PLA on glass), and so does Slotly.
 */
function plateFor(vendor, machine, model) {
 const own = String(machine.default_bed_type ?? ''), named = NAMED.some(p => p.id === own) ? own : PLATES[Number(own)] ?? '';
 const maker = bundles.get(vendor).models[model]?.default_bed_type, choice = vendor === 'BBL' || String(machine.support_multi_bed_types) === '1';
 return { choice, plate: named || (choice && maker !== 'Cool Plate' && maker) || 'High Temp Plate' };
}

/** A flat tray of w × l mm (floor 0.8, walls 2 and 2.4 high) as a triangle soup with its corner at (x, y). */
function tray(x, y, w, l, h = 2.4, floor = 0.8, t = 2) {
 const out = [], quad = (a, b, c, d) => out.push(...a, ...b, ...c, ...a, ...c, ...d), P = (i, j, k) => [x + i, y + j, k];
 const o = [[0, 0], [w, 0], [w, l], [0, l]], n = [[t, t], [w - t, t], [w - t, l - t], [t, l - t]];
 quad(P(0, 0, 0), P(0, l, 0), P(w, l, 0), P(w, 0, 0)); quad(...n.map(p => P(...p, floor)));
 for (let e = 0; e < 4; e++) { const f = (e + 1) % 4, [a, b, c, d] = [o[e], o[f], n[e], n[f]];
  quad(P(...a, 0), P(...b, 0), P(...b, h), P(...a, h)); quad(P(...d, floor), P(...c, floor), P(...c, h), P(...d, h)); quad(P(...a, h), P(...b, h), P(...d, h), P(...c, h)); }
 return Float32Array.from(out);
}

console.time('presets that suit each printer');
const vendors = index.vendors.filter(v => v.id !== index.library && v.printers.length), libraryFolder = folder(index.library);
const resolved = await pool(vendors, async (engine, v) => (await engine.request('profiles.resolve', { vendor: folder(v.id), library: libraryFolder, presets: [], compatibility: true })).compatibility);
let checked = 0;
vendors.forEach((v, i) => {
 if (resolved[i].error) throw new Error(`${v.id}: ${resolved[i].error}`);
 for (const c of resolved[i]) { const g = goldens.compatibility[v.id][c.printer]; if (hash(c.processes) !== g.processes || hash(c.filaments) !== g.filaments) throw new Error(`${v.id} ${c.printer}: presets differ from OrcaSlicer's own answer.`); checked++; }
});
if (checked < 1000) throw new Error(`Only ${checked} printers were read. Nothing was written.`);
console.timeEnd('presets that suit each printer'); console.log(`${checked} printers match OrcaSlicer's own answer`);

const isPla = (id, name) => { const f = flattenPreset('filament', name, sources(id)); return [f.filament_type].flat()[0] === 'PLA'; };
const jobs = [];
vendors.forEach((v, i) => { for (const c of resolved[i]) {
 const p = v.printers.find(x => x.name === c.printer); if (!p) continue;
 const machine = flattenPreset('machine', p.name, sources(v.id)), reachZ = Number([machine.extruder_printable_height ?? ''].flat()[0]), height = Math.min(Number([machine.printable_height].flat()[0]), p.nozzle.length > 1 && reachZ > 0 ? reachZ : Infinity);
 const process = c.processes.includes(machine.default_print_profile) ? machine.default_print_profile : c.processes.find(n => /0\.20?mm.*standard/i.test(n)) ?? c.processes.find(n => /standard/i.test(n)) ?? c.processes[0];
 const wanted = [machine.default_filament_profile].flat()[0];
 const filament = c.filaments.includes(wanted) && isPla(v.id, wanted) ? wanted : c.filaments.find(n => /^Generic PLA( |$)/.test(n)) ?? c.filaments.find(n => /\bPLA\b/.test(n) && isPla(v.id, n)) ?? (c.filaments.includes(wanted) ? wanted : c.filaments[0]);
 jobs.push({ vendor: v.id, printer: p, machine, height, process, filament, processes: c.processes, filaments: c.filaments, ...usableBed(machine), ...plateFor(v.id, machine, p.model) });
} });

console.time(`test slices for ${jobs.length} printers and nozzles`);
const results = await pool(jobs, async (engine, j) => {
 if (!j.process || !j.filament) throw new Error('no preset suits it');
 const [x0, y0, x1, y1] = j.bed, w = x1 - x0 - 2 * MARGIN, l = y1 - y0 - 2 * MARGIN, x = x0 + MARGIN, y = y0 + MARGIN;
 const { warnings } = await sliceJob({
  input: { machine: j.machine, process: flattenPreset('process', j.process, sources(j.vendor)), filament: flattenPreset('filament', j.filament, sources(j.vendor)), plate: j.plate },
  parts: [{ name: 'Tray', minX: x, minY: y, minZ: 0, maxX: x + w, maxY: y + l, maxZ: 2.4 }], bed: parseBedShape(`${x0}x${y0},${x1}x${y0},${x1}x${y1},${x0}x${y1}`), maxHeight: j.height,
  run: configs => engine.request('slice', { configs, objects: [{ name: 'Tray', mesh: { positions: tray(x, y, w, l) } }], output: { toolpaths: false } }),
  check: async (gcode, parts) => { const { stats, extents, hits } = parseGcodeStats(new TextDecoder().decode(gcode), parts, { afterStart: true }); return { gcode, layers: stats.layers, maxZ: stats.maxZ, extents, hits }; },
 });
 return { noSkirt: warnings.length > 0 };
});
console.timeEnd(`test slices for ${jobs.length} printers and nozzles`);

const left = [], printers = [], presetDir = join(root, 'site/presets');
rmSync(presetDir, { recursive: true, force: true }); mkdirSync(presetDir, { recursive: true });
for (const v of vendors) {
 const names = { processes: [], filaments: [] }, id = (kind, n) => { const i = names[kind].indexOf(n); return i >= 0 ? i : names[kind].push(n) - 1; }, models = new Map(), machines = {};
 jobs.forEach((j, i) => {
  if (j.vendor !== v.id) return;
  if (results[i].error) { left.push(`${j.printer.name}: ${results[i].error}`); return; }
  const m = models.get(j.printer.model) ?? models.set(j.printer.model, { name: j.printer.model, nozzles: [] }).get(j.printer.model);
  m.nozzles.push({ n: j.printer.nozzle[0], machine: j.printer.name, bed: j.bed, height: j.height, ...(j.cut ? { cut: true } : {}) });
  machines[j.printer.name] = { process: id('processes', j.process), filament: id('filaments', j.filament), processes: j.processes.map(n => id('processes', n)), filaments: j.filaments.map(n => id('filaments', n)), plate: j.plate, ...(j.choice ? { plates: true } : {}) };
 });
 if (!models.size) continue;
 // Printers of one brand share most filaments: store each distinct list once.
 const lists = [], shared = l => { const k = JSON.stringify(l), i = lists.findIndex(x => JSON.stringify(x) === k); return i >= 0 ? i : lists.push(l) - 1; };
 for (const m of Object.values(machines)) { m.processes = shared(m.processes); m.filaments = shared(m.filaments); }
 printers.push({ id: v.id, name: v.name, bundle: v.bundle.path, models: [...models.values()] });
 writeFileSync(join(presetDir, `${v.id}.json`), JSON.stringify({ ...names, lists, machines }));
}
writeFileSync(join(root, 'site/printers.json'), JSON.stringify({ engine: pins.engine.version, set: pins.profiles.version, library: library && index.vendors.find(v => v.id === index.library).bundle.path, vendors: printers }));
console.log(`${printers.reduce((n, v) => n + v.models.length, 0)} models of ${printers.length} brands, ${jobs.length - left.length} of ${jobs.length} printers and nozzles`);
console.log(`${results.filter(r => r.noSkirt).length} print a bed-filling tray without a skirt`);
if (left.length) console.log(`Left out:\n ${left.join('\n ')}`);
process.exit(0);
