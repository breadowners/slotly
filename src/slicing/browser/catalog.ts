/**
 * The printers of the public site (site/printers.json, built by site/catalog.mjs) and the presets of the chosen one.
 * The Design printer decides the model; nozzle, quality, filament and build plate are the slicing config's.
 */
import { gunzipSync, strFromU8 } from 'fflate';
import { flattenPreset, type Config, type PresetSources, type VendorBundle } from '../../../vendor/slicer-engine-protocol/dist/index.js';
import { parseBedShape } from '../../../server/profiles';
import type { ProfileInfo } from '../../../server/slicer-bridge';
import type { SliceConfig } from '../../jobs';
import { PRINTERS, type Printer } from '../../printers';
import { first, quickDefaults } from './presets';

export type Nozzle = { /** Diameter, mm. */ n: string; /** OrcaSlicer's printer preset. */ machine: string; /** Usable bed x0, y0, x1, y1. */ bed: [number, number, number, number]; height: number; cut?: true };
export type Model = { name: string; nozzles: Nozzle[] };
export type Brand = { id: string; name: string; bundle: string; models: Model[] };
export type Catalog = { engine: string; set: string; library: string; vendors: Brand[] };
type MachinePresets = { process: number; filament: number; processes: number; filaments: number; plate: string; plates?: true };
type BrandPresets = { processes: string[]; filaments: string[]; lists: number[][]; machines: Record<string, MachinePresets> };

/** Slotly's own printer list → the model it means. `bambu256` is three printers with different G-code, so the visitor has to say which. */
export const PRESET_MODELS: Record<string, string> = {
 ender3pro: 'Creality/Creality Ender-3 Pro', ender3v3se: 'Creality/Creality Ender-3 V3 SE', prusamini: 'Prusa/Prusa MINI', prusamk4s: 'Prusa/Prusa MK4S', prusacoreone: 'Prusa/Prusa CORE One',
 prusaxl: 'Prusa/Prusa XL', bambua1mini: 'BBL/Bambu Lab A1 mini', bambuh2d: 'BBL/Bambu Lab H2D', voron350: 'Voron/Voron 2.4 350',
};
/** Offered before the visitor types anything. */
export const POPULAR = ['BBL/Bambu Lab A1', 'BBL/Bambu Lab A1 mini', 'BBL/Bambu Lab P1S', 'BBL/Bambu Lab X1 Carbon', 'Creality/Creality Ender-3 Pro', 'Creality/Creality Ender-3 V2', 'Creality/Creality Ender-3 V3 SE', 'Creality/Creality K1', 'Prusa/Prusa MINI', 'Prusa/Prusa MK4S', 'Prusa/Prusa CORE One', 'Anycubic/Anycubic Kobra 2', 'Elegoo/Elegoo Neptune 4 Pro', 'Voron/Voron 2.4 350'];
/** Printers without a preset of their own: the visitor gives the bed size. */
export const isGeneric = (model?: string) => !!model?.startsWith('Custom/');
export const modelOf = (p: Printer) => p.model ?? PRESET_MODELS[p.id];
/** One text per printer choice, to remember which one the visitor confirmed as theirs. */
export const printerKey = (p: Printer) => `${modelOf(p) ?? p.id} ${p.width}×${p.length}×${p.height}`;

const site = (path: string) => new URL(path, document.baseURI).href;
const once = <T>(load: (key: string) => Promise<T>) => { const kept = new Map<string, Promise<T>>(); return (key: string) => kept.get(key) ?? (() => { const p = load(key); kept.set(key, p); p.catch(() => kept.delete(key)); return p; })(); };
async function get(path: string): Promise<Response> {
 let res: Response;
 try { res = await fetch(site(path)); } catch { throw new Error('Could not load the printer settings. Check your internet connection and try again.'); }
 if (!res.ok) throw new Error(`Could not load the printer settings (${res.status}). Reload the page and try again.`);
 return res;
}
const json = once(async path => (await get(path)).json());
/** `.json.gz` of the profile set; some hosts already unpack it on the way. */
const packed = once(async path => { const b = new Uint8Array(await (await get(path)).arrayBuffer()); return JSON.parse(strFromU8(b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b)); });
export const loadCatalog = (): Promise<Catalog> => json('printers/printers.json');

export const brandOf = (cat: Catalog, model: string | undefined) => { const i = model?.indexOf('/') ?? -1; const brand = i > 0 ? cat.vendors.find(v => v.id === model!.slice(0, i)) : undefined, found = brand?.models.find(m => m.name === model!.slice(i + 1)); return brand && found ? { brand, model: found } : null; };
export const usualNozzle = (m: Model) => m.nozzles.find(n => n.n === '0.4') ?? m.nozzles[0];
/** The Design printer for a catalogue model. Slotly's own entry when it is exactly that printer, so project files stay the same. */
export function printerFor(brand: Brand, model: Model, size?: { width: number; length: number; height: number }): Printer {
 const key = `${brand.id}/${model.name}`, { bed: [x0, y0, x1, y1], height } = usualNozzle(model), r = (n: number) => Math.round(n * 10) / 10;
 const dims = size ?? { width: r(x1 - x0), length: r(y1 - y0), height }, own = PRINTERS.find(p => PRESET_MODELS[p.id] === key);
 return own && own.width === dims.width && own.length === dims.length && own.height === dims.height ? own : { id: 'custom', name: model.name, ...dims, model: key };
}

/** `0.20mm Standard @BBL A1` → `0.20 mm Standard`, `Generic PLA @System` → `Generic PLA`. */
export const presetLabel = (name: string) => name.replace(/\s*@.*$/, '').replace(/^(\d+(?:\.\d+)?)mm\b/, '$1 mm').trim() || name;
const GROUPS: [string, RegExp][] = [['PLA', /\bPLA|\bHyper PLA|PLA\b/i], ['PETG', /PET/i], ['ABS and ASA', /\b(ABS|ASA)/i], ['Flexible', /TPU|TPE|flex/i]];
export const filamentGroup = (name: string) => GROUPS.find(([, re]) => re.test(name))?.[0] ?? 'Other';
export const FILAMENT_GROUPS = [...GROUPS.map(g => g[0]), 'Other'];

export type Setup = {
 key: string; brand: Brand; model: Model; nozzle: Nozzle; profile: ProfileInfo;
 process: string; processes: string[]; filament: string; filaments: string[]; plate: string; /** The printer takes different build plates. */ plates: boolean;
 configs: { machine: Config; process: Config; filament: Config };
};
export const profileId = (machine: string, process: string) => `${machine}|${process}`;
/** Everything the Slice page needs for this printer and config; choices that do not suit the printer fall back to its usual ones. */
export async function loadSetup(printer: Printer, cfg: Pick<SliceConfig, 'profileId' | 'filamentId' | 'plate'>): Promise<Setup | null> {
 const cat = await loadCatalog(), key = modelOf(printer), hit = brandOf(cat, key);
 if (!key || !hit) return null;
 const base = `profiles/${cat.set}/`;
 const [presets, vendor, library, index] = await Promise.all([json(`printers/presets/${hit.brand.id}.json`) as Promise<BrandPresets>, packed(base + hit.brand.bundle) as Promise<VendorBundle>, packed(base + cat.library) as Promise<VendorBundle>, json(`${base}index.json`) as Promise<{ defaults: PresetSources['defaults'] }>]);
 const [wantMachine, wantProcess] = (cfg.profileId ?? '').split('|'), nozzle = hit.model.nozzles.find(n => n.machine === wantMachine) ?? usualNozzle(hit.model);
 const m = presets.machines[nozzle.machine], processes = presets.lists[m.processes].map(i => presets.processes[i]), filaments = presets.lists[m.filaments].map(i => presets.filaments[i]);
 const process = nozzle.machine === wantMachine && processes.includes(wantProcess) ? wantProcess : presets.processes[m.process], filament = cfg.filamentId && filaments.includes(cfg.filamentId) ? cfg.filamentId : presets.filaments[m.filament];
 const plate = m.plates && cfg.plate ? cfg.plate : m.plate, sources: PresetSources = { vendor, library, defaults: index.defaults };
 const configs = { machine: flattenPreset('machine', nozzle.machine, sources), process: flattenPreset('process', process, sources), filament: flattenPreset('filament', filament, sources) };
 const [x0, y0, x1, y1] = isGeneric(key) ? [0, 0, printer.width, printer.length] : nozzle.bed;
 const profile: ProfileInfo = {
  id: profileId(nozzle.machine, process), name: `${hit.model.name} · ${presetLabel(process)}`, source: 'slotly', printer: nozzle.machine, print: process, filament: presetLabel(filament),
  bed: parseBedShape(`${x0}x${y0},${x1}x${y0},${x1}x${y1},${x0}x${y1}`), maxHeight: isGeneric(key) ? printer.height : nozzle.height, nozzle: Number(nozzle.n), gcodeFlavor: first(configs.machine.gcode_flavor),
  defaults: quickDefaults(configs.process, configs.filament, plate), settings: {},
 };
 return { key, brand: hit.brand, model: hit.model, nozzle, profile, process, processes, filament, filaments, plate, plates: !!m.plates, configs };
}
