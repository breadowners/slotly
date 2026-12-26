/** Nominal build volumes in millimeters. The printer is the only size limit Slotly enforces. */
export type Printer = { id: string; name: string; width: number; length: number; height: number; /** Public site: the exact model, `brand/model` (site/printers.json), of a printer outside the list below. */ model?: string };
export const PRINTERS: Printer[] = [
 { id: 'ender3pro', name: 'Ender 3 Pro', width: 220, length: 220, height: 250 },
 { id: 'ender3v3se', name: 'Ender 3 V3 SE', width: 220, length: 220, height: 250 },
 { id: 'prusamini', name: 'Prusa MINI+', width: 180, length: 180, height: 180 },
 { id: 'prusamk4s', name: 'Prusa MK4S', width: 250, length: 210, height: 220 },
 { id: 'prusacoreone', name: 'Prusa CORE One', width: 250, length: 220, height: 270 },
 { id: 'prusaxl', name: 'Prusa XL', width: 360, length: 360, height: 360 },
 { id: 'bambua1mini', name: 'Bambu Lab A1 mini', width: 180, length: 180, height: 180 },
 { id: 'bambu256', name: 'Bambu Lab A1 / P1S / X1C', width: 256, length: 256, height: 256 },
 { id: 'bambuh2d', name: 'Bambu Lab H2D', width: 325, length: 320, height: 325 },
 { id: 'voron350', name: 'Voron 2.4 350', width: 350, length: 350, height: 340 },
];
export const defaultPrinter = PRINTERS[0];
export const customPrinter = (width = 220, length = 220, height = 250): Printer => ({ id: 'custom', name: 'Custom printer', width, length, height });
/** Safety border around the bed edge and minimum distance between parts on a plate. */
export const BED_MARGIN = 5, PART_GAP = 6, MIN_BUILD = 50;
/** Usable bed sides. A tray fits when its shorter side fits `short` and its longer side fits `long` (the packer rotates parts). */
export const bedLimits = (p: Printer) => ({ short: Math.min(p.width, p.length) - 2 * BED_MARGIN, long: Math.max(p.width, p.length) - 2 * BED_MARGIN });
/** Longest printable tile edge: the bed's long side minus margins. */
export const maxTileFor = (p: Printer) => bedLimits(p).long;
export function printerErrors(p: Printer): string[] {
 return [p.width, p.length, p.height].every(n => Number.isFinite(n) && n >= MIN_BUILD) ? [] : [`Enter a build volume of at least ${MIN_BUILD} mm in each direction.`];
}
/** Accepts a preset id or a printer object; returns undefined for unusable data. */
export function parsePrinter(value: unknown): Printer | undefined {
 const v = (typeof value === 'string' ? { id: value } : value) as Partial<Printer> | undefined;
 if (!v || typeof v !== 'object') return undefined;
 if (v.id !== 'custom') return PRINTERS.find(p => p.id === v.id);
 const p = customPrinter(Number(v.width), Number(v.length), Number(v.height));
 if (typeof v.model === 'string' && /^[^/]{1,60}\/.{1,100}$/.test(v.model)) { p.model = v.model; if (typeof v.name === 'string' && v.name.trim()) p.name = v.name.trim().slice(0, 100); }
 return printerErrors(p).length ? undefined : p;
}
export const normalizePrinter = (value: unknown): Printer => parsePrinter(value) ?? defaultPrinter;
export const printerLabel = (p: Printer) => `${p.width} × ${p.length} × ${p.height} mm`;
