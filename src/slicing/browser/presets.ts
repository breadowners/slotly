/**
 * From a printer's OrcaSlicer presets and Slotly's settings to what the engine slices with. Pure, and shared with
 * site/catalog.mjs, so the test slice every printer had to pass uses exactly what the site uses.
 */
import type { Config } from '../../../vendor/slicer-engine-protocol/dist/index.js';

export type Plate = { id: string; label: string; key: string };
/** Build plates by OrcaSlicer's name; `key` is the filament setting with the bed temperature for that plate. */
export const PLATES: readonly Plate[] = [
 { id: 'Textured PEI Plate', label: 'Textured PEI', key: 'textured_plate_temp' },
 { id: 'High Temp Plate', label: 'Smooth PEI / high temp', key: 'hot_plate_temp' },
 { id: 'Cool Plate', label: 'Cool plate', key: 'cool_plate_temp' },
 { id: 'Textured Cool Plate', label: 'Textured cool plate', key: 'textured_cool_plate_temp' },
 { id: 'Engineering Plate', label: 'Engineering plate', key: 'eng_plate_temp' },
 { id: 'Supertack Plate', label: 'Cool plate SuperTack', key: 'supertack_plate_temp' },
];
export const plateKey = (plate: string) => (PLATES.find(p => p.id === plate) ?? PLATES[1]).key;
export const first = (v: unknown): string => String((Array.isArray(v) ? v[0] : v) ?? '');

/** Slotly's quick settings (PrusaSlicer names, server/profiles.ts OVERRIDES) and where OrcaSlicer keeps them. */
const PROCESS: Record<string, string> = {
 layer_height: 'layer_height', first_layer_height: 'initial_layer_print_height', perimeters: 'wall_loops', top_solid_layers: 'top_shell_layers', bottom_solid_layers: 'bottom_shell_layers',
 fill_density: 'sparse_infill_density', fill_pattern: 'sparse_infill_pattern', skirts: 'skirt_loops', support_material: 'enable_support', seam_position: 'seam_position',
};
/** Values with another name in OrcaSlicer (the rest are the same word). */
const RENAMED: Record<string, Record<string, string>> = { fill_pattern: { stars: 'tri-hexagon' }, seam_position: { rear: 'back' } };
const toOrca = (key: string, value: string) => RENAMED[key]?.[value] ?? value;
const fromOrca = (key: string, value: string) => Object.entries(RENAMED[key] ?? {}).find(([, v]) => v === value)?.[0] ?? value;
/** Infill patterns OrcaSlicer has, in Slotly's names. */
export const ORCA_PATTERNS = ['crosshatch', 'grid', 'gyroid', 'cubic', 'adaptivecubic', 'rectilinear', 'alignedrectilinear', 'line', 'triangles', 'stars', 'honeycomb', '3dhoneycomb', 'concentric', 'lightning'] as const;
export const ORCA_SEAMS = ['aligned', 'nearest', 'rear', 'random'] as const;

/** The presets' values for Slotly's quick settings: what "as profile" means on the Slice page. */
export function quickDefaults(process: Config, filament: Config, plate: string): Record<string, string> {
 const out: Record<string, string> = {}, bed = plateKey(plate);
 for (const [key, orca] of Object.entries(PROCESS)) if (process[orca] !== undefined) out[key] = fromOrca(key, first(process[orca]));
 // OrcaSlicer's "auto brim" depends on the shape and can run off the bed beside a tray as big as the bed: Slotly starts without one.
 out.brim_width = '0';
 out.temperature = first(filament.nozzle_temperature); out.first_layer_temperature = first(filament.nozzle_temperature_initial_layer);
 out.bed_temperature = first(filament[bed]); out.first_layer_bed_temperature = first(filament[`${bed}_initial_layer`]);
 return out;
}

/** Repairs for official presets the engine refuses as they are. None changes how a single-filament print comes out. */
export function repairedMachine(machine: Config): Config {
 const m = { ...machine };
 // Only used when cutting filament for a colour change; some presets carry values outside the engine's 10 to 18 mm.
 if (m.retraction_distances_when_cut !== undefined) m.retraction_distances_when_cut = [m.retraction_distances_when_cut].flat().map(v => String(Math.min(18, Math.max(10, Number(v) || 18))));
 // Relative extrusion needs the counter reset once a layer (OrcaSlicer's own advice in its error message).
 const layerCode = `${first(m.layer_change_gcode)}\n${first(m.before_layer_change_gcode)}`;
 if (first(m.use_relative_e_distances) === '1' && !/^[ \t]*G92[ \t]*E(0(\.0*)?|\.0+)[ \t]*(;.*)?$/m.test(layerCode)) m.layer_change_gcode = `${first(m.layer_change_gcode)}\nG92 E0`.trim();
 return m;
}

export type SliceInput = { machine: Config; process: Config; filament: Config; plate: string; overrides?: Record<string, string>; /** Bed for a generic printer, whose preset has no size of its own. */ bed?: { width: number; length: number; height: number } };
/** The three configs of the engine's `slice`. `overrides`: validated quick settings (validateOverrides), in Slotly's names. */
export function sliceConfigs({ machine, process, filament, plate, overrides = {}, bed }: SliceInput): { machine: Config; process: Config; filaments: Config[] } {
 const m = repairedMachine(machine), p: Config = { ...process }, f: Config = { ...filament }, key = plateKey(plate);
 if (bed) { m.printable_area = ['0x0', `${bed.width}x0`, `${bed.width}x${bed.length}`, `0x${bed.length}`]; m.printable_height = String(bed.height); }
 // One filament, all parts together, layer by layer.
 Object.assign(p, { curr_bed_type: plate, print_sequence: 'by layer', enable_prime_tower: '0', spiral_mode: '0', brim_type: 'no_brim', brim_width: '0' });
 // Printers with two hotends: print with the first one.
 if ([m.nozzle_diameter].flat().length > 1) Object.assign(p, { filament_map_mode: 'Manual', filament_map: ['1'] });
 // Keeps the number of values a preset has (one per nozzle or variant).
 const all = (old: unknown, v: string) => Array.isArray(old) ? old.map(() => v) : v;
 for (const [k, v] of Object.entries(overrides)) {
  if (PROCESS[k]) p[PROCESS[k]] = all(p[PROCESS[k]], toOrca(k, v));
  else if (k === 'brim_width') Object.assign(p, Number(v) > 0 ? { brim_type: 'outer_only', brim_width: v } : { brim_type: 'no_brim', brim_width: '0' });
  else if (k === 'temperature') f.nozzle_temperature = all(f.nozzle_temperature, v);
  else if (k === 'first_layer_temperature') f.nozzle_temperature_initial_layer = all(f.nozzle_temperature_initial_layer, v);
  else if (k === 'bed_temperature') f[key] = all(f[key], v);
  else if (k === 'first_layer_bed_temperature') f[`${key}_initial_layer`] = all(f[`${key}_initial_layer`], v);
 }
 return { machine: m, process: p, filaments: [f] };
}
