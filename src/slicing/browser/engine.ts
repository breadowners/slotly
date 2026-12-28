/**
 * The public site's slicer: OrcaSlicer's engine in a Web Worker (Muon3D Slicer Engine, AGPL-3.0, served unmodified from
 * /engine/<version>/). Slotly only talks to it through its message protocol. Nothing leaves the visitor's computer.
 *
 * One engine at a time, started on the first slice. Cancelling ends the worker, as a running slice cannot be stopped.
 */
import { EngineConnection, workerTransport, type EngineWarning, type HostState } from '../../../vendor/slicer-engine-protocol/dist/index.js';
import { gcodeFilename, placementErrors, plateOffset, validateOverrides, type Footprint } from '../../../server/profiles';
import type { SliceResponse } from '../../../server/slicer-bridge';
import { bedFor, placedGeometry, plateClearance, type PrintPlate } from '../../printing';
import type { SliceConfig } from '../../jobs';
import type { PlateDesign } from '../api';
import { BridgeError } from '../errors';
import { isGeneric, loadCatalog, loadSetup } from './catalog';
import { JobError, engineWarnings, sliceJob, type Checked } from './job';
import { ORCA_PATTERNS, first, type sliceConfigs } from './presets';
import { keepGcode } from './store';

export type Progress = { /** 0 to 100, absent while unknown. */ percent?: number; text: string };
type Running = { engine: EngineConnection; variant: 'st' | 'mt' };
let running: Running | null = null, starting: Promise<Running> | null = null, multicoreFailed = false;
let onState: ((s: HostState) => void) | undefined;

/** Several cores need an isolated page (site/_headers) and a lot of memory, so phones and tablets use one. */
const several = () => !multicoreFailed && globalThis.crossOriginIsolated === true && (navigator.hardwareConcurrency || 1) >= 4 && !/Mobi|Android|iPad|iPhone/i.test(navigator.userAgent) && !(navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
function stop() { const r = running; running = null; starting = null; r?.engine.close(); }

async function start(): Promise<Running> {
 if (running) return running;
 return starting ??= (async () => {
  const { engine: version } = await loadCatalog(), variant = several() ? 'mt' as const : 'st' as const;
  const worker = new Worker(new URL(`engine/${version}/slotly-worker.js`, document.baseURI), { type: 'module' });
  const engine = new EngineConnection(workerTransport(worker), { onState: s => onState?.(s), onClose: () => { if (running?.engine === engine) running = null; } });
  try {
   await engine.open({ name: 'slotly', version: '1' }, { minMinor: 3 });
   await engine.request('load', { variant });
  } catch (e) {
   engine.close();
   if (variant === 'mt') { multicoreFailed = true; starting = null; return start(); }
   throw new BridgeError(`The slicing engine could not start in this browser. Update the browser, or export the plates and slice them in your own slicer. (${(e as Error).message})`, 503);
  } finally { starting = null; }
  return running = { engine, variant };
 })();
}

function check(gcode: Uint8Array<ArrayBuffer>, parts: Footprint[], signal?: AbortSignal): Promise<Checked> {
 return new Promise((resolve, reject) => {
  const w = new Worker(new URL('./check.worker.ts', import.meta.url), { type: 'module' }), end = () => { w.terminate(); signal?.removeEventListener('abort', cancel); }, cancel = () => { end(); reject(new DOMException('Cancelled', 'AbortError')); };
  w.onmessage = (e: MessageEvent<Checked>) => { end(); resolve(e.data); };
  w.onerror = e => { end(); reject(new BridgeError(`Could not check the finished G-code. ${e.message ?? ''}`.trim(), 500)); };
  signal?.addEventListener('abort', cancel);
  w.postMessage({ gcode, parts }, [gcode.buffer]);
 });
}

type EngineFault = { code: number; message: string };
const MEMORY = 'This plate needs more memory than this device gives a web page. Use a computer, or export the plates and slice them in your own slicer.';

export async function slicePlate(plate: PrintPlate, design: PlateDesign, config: SliceConfig, opts: { name?: string; version?: number; signal?: AbortSignal; onProgress?: (p: Progress) => void } = {}): Promise<SliceResponse> {
 const began = performance.now(), { signal } = opts, aborted = () => { if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError'); };
 const setup = await loadSetup(design.printer, config);
 if (!setup) throw new BridgeError('Choose your printer first: its start code, speeds and temperatures go into the G-code.', 422);
 aborted();
 const { profile, configs } = setup, bed = bedFor(design.printer), offset = plateOffset(profile.bed, bed), { fill_pattern, ...quick } = config.overrides, { values, errors } = validateOverrides(quick);
 // OrcaSlicer has its own list of patterns.
 if (typeof fill_pattern === 'string' && (ORCA_PATTERNS as readonly string[]).includes(fill_pattern)) values.fill_pattern = fill_pattern;
 if (errors.length) throw new BridgeError(errors.join(' '), 422);
 if (!offset.fits) throw new BridgeError(`This design is laid out for a ${bed.width} × ${bed.length} mm bed, larger than the ${profile.bed!.width} × ${profile.bed!.length} mm your printer can use. Choose your printer again.`, 422);

 // The parts where the preview shows them, in bed coordinates.
 const parts: Footprint[] = [], positions = plate.parts.map(part => {
  const g = placedGeometry(part, design.settings, design.connection, design.openJoint), flat = g.index ? g.toNonIndexed() : g, p = Float32Array.from(flat.getAttribute('position').array);
  if (flat !== g) flat.dispose(); g.dispose();
  const f: Footprint = { name: part.label, minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  for (let i = 0; i < p.length; i += 3) {
   const x = p[i] += offset.x, y = p[i + 1] += offset.y, z = p[i + 2];
   if (x < f.minX) f.minX = x; if (x > f.maxX) f.maxX = x; if (y < f.minY) f.minY = y; if (y > f.maxY) f.maxY = y; if (z < f.minZ) f.minZ = z; if (z > f.maxZ) f.maxZ = z;
  }
  parts.push(f); return p;
 });
 const placement = placementErrors(parts, profile.bed, profile.maxHeight);
 if (placement.length) throw new BridgeError(`${placement.join(' ')} Choose the printer you will print on.`, 422);

 const size = isGeneric(setup.key) ? { width: design.printer.width, length: design.printer.length, height: design.printer.height } : undefined;
 const run = async (jobConfigs: ReturnType<typeof sliceConfigs>) => {
  const once = async () => {
   opts.onProgress?.({ text: 'Starting the engine' });
   onState = s => { if (s.state === 'loading' && s.totalBytes) opts.onProgress?.({ percent: s.loadedBytes / s.totalBytes * 100, text: 'Loading the engine, once' }); };
   const { engine } = await start().finally(() => { onState = undefined; });
   aborted();
   const cancel = () => stop();
   signal?.addEventListener('abort', cancel);
   try {
    const r = await engine.request('slice', { configs: jobConfigs, objects: positions.map((p, i) => ({ name: plate.parts[i].label, mesh: { positions: p } })), output: { toolpaths: false } }, { onProgress: p => opts.onProgress?.({ percent: p.percent, text: 'Slicing' }) });
    // Wasm memory never shrinks: give a large one back.
    if ((r.heapBytes ?? 0) > 1.2e9) stop();
    return r;
   } catch (e) { aborted(); throw e; } finally { signal?.removeEventListener('abort', cancel); }
  };
  try { return await once(); } catch (e) {
   const { code, message } = e as EngineFault;
   if (![1, 2, 6].includes(code)) throw e;
   // Crashed or out of memory: that engine is gone. Several cores need far more memory, so try once more with one.
   const several = running?.variant === 'mt'; stop();
   if (several) { multicoreFailed = true; try { return await once(); } catch (again) { if (![1, 2, 6].includes((again as EngineFault).code)) throw again; stop(); } }
   throw new BridgeError(code === 2 || several ? MEMORY : `The slicing engine stopped. ${message}`, 500);
  }
 };
 const { result, checked, warnings } = await sliceJob({
  input: { ...configs, plate: setup.plate, overrides: values, bed: size }, parts, bed: profile.bed, maxHeight: profile.maxHeight, run,
  check: (gcode, seen) => { opts.onProgress?.({ percent: 100, text: 'Checking the G-code' }); return check(gcode as Uint8Array<ArrayBuffer>, seen, signal); },
 }).catch(e => { throw e instanceof JobError ? new BridgeError(e.message, 422) : e; });
 warnings.push(...engineWarnings(result.warnings.map((w: EngineWarning) => w.message), plateClearance(plate), Number(values.brim_width) || 0));

 const s = result.stats, layer = values.layer_height ?? first(configs.process.layer_height), jobId = crypto.randomUUID();
 await keepGcode(jobId, new Blob([checked.gcode as Uint8Array<ArrayBuffer>], { type: 'text/x.gcode' }));
 return {
  version: opts.version, jobId, filename: gcodeFilename(plate.index, new Map([['layer_height', layer], ['filament_type', first(configs.filament.filament_type)], ['printer_model', setup.model.name]]), opts.name, opts.version),
  stats: { printTimeSeconds: s.printTimeSeconds ?? NaN, printTimeText: s.printTimeText ?? '', filamentGrams: s.filamentG ?? NaN, filamentMm: s.filamentMm ?? NaN, filamentCm3: s.filamentCm3 ?? NaN, layers: s.layers ?? checked.layers, maxZ: s.maxZ ?? checked.maxZ },
  warnings, log: '', offset: { x: offset.x, y: offset.y }, extents: checked.extents, profile: { id: profile.id, bed: profile.bed, maxHeight: profile.maxHeight }, durationMs: Math.round(performance.now() - began),
 };
}
