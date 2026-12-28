/**
 * One plate through the engine: slice, retry without the skirt where it has no room, and check the G-code. Pure (the engine
 * and the G-code reader are passed in), so the site and site/catalog.mjs run the very same steps.
 */
import type { Config } from '../../../vendor/slicer-engine-protocol/dist/index.js';
import { extentProblems, missingParts, type BedRect, type Extents, type Footprint } from '../../../server/profiles.ts';
import { first, sliceConfigs, type SliceInput } from './presets.ts';

export type Checked = { gcode: Uint8Array; layers: number; maxZ: number; extents?: Extents; hits?: number[] };
type Configs = { machine: Config; process: Config; filaments: Config[] };
/** The engine refused or the result failed its check; the message is for the visitor. */
export class JobError extends Error { constructor(message: string) { super(message); this.name = 'JobError'; } }
/** OrcaSlicer's own words for a ring around the parts that leaves the bed. */
const OFF_BED = [-102, -52, -51];

/**
 * The engine's warnings, each once. OrcaSlicer measures "too close to others" between outlines without their hollows, so it
 * reports every tray that is nested into another one's open side. That message goes when the parts truly have room, brims included.
 */
export const engineWarnings = (messages: string[], clearance: number, brim: number) =>
 [...new Set(messages)].filter(m => m && !(/ is too close to others\b/.test(m) && clearance > 2 * brim));

export async function sliceJob<R extends { gcode: Uint8Array }>({ input, parts, bed, maxHeight, run, check }: {
 input: SliceInput; parts: Footprint[]; bed: BedRect | undefined; maxHeight: number;
 run: (configs: Configs) => Promise<R>; check: (gcode: Uint8Array, parts: Footprint[]) => Promise<Checked>;
}): Promise<{ result: R; checked: Checked; warnings: string[] }> {
 // Some printers' nozzle sits beside the point the firmware counts from: their G-code is shifted by it.
 const [ox, oy] = first(input.machine.extruder_offset).split('x').map(n => Number(n) || 0), dx = -(ox || 0), dy = -(oy || 0);
 const seen = parts.map(p => ({ ...p, minX: p.minX + dx, maxX: p.maxX + dx, minY: p.minY + dy, maxY: p.maxY + dy }));
 const area = bed && { ...bed, x0: bed.x0 + dx, x1: bed.x1 + dx, y0: bed.y0 + dy, y1: bed.y1 + dy };
 const attempt = async (overrides: Record<string, string>): Promise<{ result: R; checked: Checked } | { problem: string; offBed: boolean }> => {
  let result: R;
  try { result = await run(sliceConfigs({ ...input, overrides })); } catch (e) {
   const { code, message } = e as { code?: number; message: string };
   if (typeof code !== 'number' || code >= 0) throw e; // the engine itself failed
   return { problem: message, offBed: OFF_BED.includes(code) };
  }
  const checked = await check(result.gcode, seen), off = extentProblems(checked.extents, area, maxHeight), missing = missingParts(seen, checked.hits).map(m => m.replace('PrusaSlicer', 'The slicer'));
  return off.length || missing.length ? { problem: [...off, ...missing].join(' '), offBed: off.length > 0 } : { result, checked };
 };
 const overrides = input.overrides ?? {}, one = await attempt(overrides);
 if ('result' in one) return { ...one, warnings: [] };
 if (one.offBed && Number(overrides.brim_width) > 0) throw new JobError('The brim does not fit on the bed beside these parts. Make it narrower or set it to 0.');
 if (one.offBed && overrides.skirts !== '0') {
  const two = await attempt({ ...overrides, skirts: '0' });
  if ('result' in two) return { ...two, warnings: ['Sliced without the skirt: there is no room for it beside these parts. Watch the start of the first layer.'] };
 }
 throw new JobError(one.problem);
}
