/** Plate drawings (top view of the exported mesh) as data URLs in the current theme's palette, cached per design hash. */
import { PLATE_DARK, PLATE_LIGHT, plateSVG, type PrintPlate } from '../printing';
import type { DesignInput } from '../jobs';

const cache = new Map<string, string>();
/** Shared by Slicing and Manufacturing so a plate looks the same everywhere (sliced or not). */
export function plateThumb(plate: PrintPlate, hash: string, design: DesignInput, theme: 'paper' | 'graphite' = 'paper'): string {
 const key = `${theme}:${plate.index}:${hash}`;
 let url = cache.get(key);
 if (!url) {
  url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(plateSVG(plate, design.settings, design.connection, false, design.printer, theme === 'graphite' ? PLATE_DARK : PLATE_LIGHT, true, design.openJoint))}`;
  if (cache.size > 128) cache.clear();
  cache.set(key, url);
 }
 return url;
}
