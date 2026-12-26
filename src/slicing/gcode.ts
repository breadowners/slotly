/**
 * G-code toolpath parser for the Slicing preview. Pure (no DOM, no three.js), so it runs in a Web Worker
 * and in node:test. Produces one flat segment buffer per feature type, ordered by layer, plus per-layer
 * start offsets, so the renderer can show any layer range with a single drawRange per feature.
 *
 *  - Layers: PrusaSlicer/Orca `;LAYER_CHANGE` + `;Z:` markers; files without markers fall back to new
 *    layers whenever extrusion happens at a higher Z.
 *  - Features: `;TYPE:` comments (PrusaSlicer, Orca/Bambu and Cura names), travel separately.
 *  - Extrusion: E > 0 with XY movement. Handles M82/M83, G90/G91 (Klipper semantics: E is relative
 *    under G91 or M83), G92 resets, retractions/wipes (negative E) count as travel.
 *  - Arcs: G2/G3 with I/J are approximated with short chords; R-form arcs are drawn as straight lines.
 */

export type FeatureId = 'outer' | 'inner' | 'overhang' | 'infill' | 'solid' | 'top' | 'bridge' | 'gap' | 'ironing' | 'skirt' | 'support' | 'interface' | 'wipe' | 'other' | 'travel';
export type FeatureDef = { id: FeatureId; label: string; color: string; /** CSS custom property with the theme's color (slicing.css); `color` is the paper fallback. */ token: string };
/** Display order (legend) and colors, from the system palette (no rainbow): signal for the visible outer skin, ink for walls, blueprint for infill, metals for solid and top skins. */
export const FEATURES: readonly FeatureDef[] = [
 { id: 'outer', label: 'External perimeter', color: '#e35a1e', token: '--gc-outer' },
 { id: 'inner', label: 'Perimeter', color: '#4a4a47', token: '--gc-inner' },
 { id: 'overhang', label: 'Overhang perimeter', color: '#b0451a', token: '--gc-overhang' },
 { id: 'infill', label: 'Infill', color: '#2f5d8a', token: '--gc-infill' },
 { id: 'solid', label: 'Solid infill', color: '#b08a4d', token: '--gc-solid' },
 { id: 'top', label: 'Top solid infill', color: '#b56b3f', token: '--gc-top' },
 { id: 'bridge', label: 'Bridge infill', color: '#6b9bd0', token: '--gc-bridge' },
 { id: 'gap', label: 'Gap fill', color: '#6f6e69', token: '--gc-gap' },
 { id: 'ironing', label: 'Ironing', color: '#b9b8b3', token: '--gc-ironing' },
 { id: 'skirt', label: 'Skirt / brim', color: '#6f6e69', token: '--gc-skirt' },
 { id: 'support', label: 'Support', color: '#8c8c87', token: '--gc-support' },
 { id: 'interface', label: 'Support interface', color: '#b9b8b3', token: '--gc-interface' },
 { id: 'wipe', label: 'Wipe tower', color: '#3a3a38', token: '--gc-wipe' },
 { id: 'other', label: 'Custom', color: '#8c8c87', token: '--gc-other' },
 { id: 'travel', label: 'Travel', color: '#dcdad4', token: '--gc-travel' },
];
export const FEATURE_INDEX: Record<FeatureId, number> = Object.fromEntries(FEATURES.map((f, i) => [f.id, i])) as Record<FeatureId, number>;
const TRAVEL = FEATURE_INDEX.travel, OTHER = FEATURE_INDEX.other;

/** `;TYPE:` names from PrusaSlicer, Orca/Bambu Studio and Cura, lower-cased. */
const TYPE_NAMES: Record<string, FeatureId> = {
 'external perimeter': 'outer', 'outer wall': 'outer', 'wall-outer': 'outer',
 'perimeter': 'inner', 'inner wall': 'inner', 'wall-inner': 'inner',
 'overhang perimeter': 'overhang', 'overhang wall': 'overhang',
 'internal infill': 'infill', 'sparse infill': 'infill', 'fill': 'infill',
 'solid infill': 'solid', 'internal solid infill': 'solid', 'bottom surface': 'solid', 'skin': 'solid',
 'top solid infill': 'top', 'top surface': 'top',
 'bridge infill': 'bridge', 'bridge': 'bridge', 'internal bridge': 'bridge',
 'gap fill': 'gap', 'gap infill': 'gap',
 'ironing': 'ironing',
 'skirt/brim': 'skirt', 'skirt': 'skirt', 'brim': 'skirt',
 'support material': 'support', 'support': 'support',
 'support material interface': 'interface', 'support interface': 'interface', 'support-interface': 'interface', 'support transition': 'interface',
 'wipe tower': 'wipe', 'prime tower': 'wipe',
 'custom': 'other',
};
export const featureFor = (type: string): FeatureId => TYPE_NAMES[type.trim().toLowerCase()] ?? 'other';

export type FeatureBuffer = {
 /** x0 y0 z0 x1 y1 z1 per segment. */ positions: Float32Array;
 segments: number;
 /** layerStart[L] = index of the first segment of layer L; length = layers + 1. */ layerStart: Uint32Array;
 /** Path length in mm. */ length: number;
 /** Filament pushed (sum of positive E) in mm. */ filament: number;
};
export type GcodeModel = {
 /** Print Z of each layer. */ layerZ: Float32Array;
 /** Layer thickness (`;HEIGHT:` or Z difference). */ layerHeight: Float32Array;
 /** Index-aligned with FEATURES. */ features: FeatureBuffer[];
 /** Extrusion bounds. */ bounds: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number } | null;
 /** From the PrusaSlicer config footer (`; bed_shape = …`), if present. */ bed?: { x0: number; y0: number; x1: number; y1: number };
 maxPrintHeight?: number;
 lines: number; extrusions: number; travels: number; arcs: number;
 notes: string[];
};

class Grow {
 data = new Float32Array(6 * 1024); n = 0;
 push(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  if (this.n + 6 > this.data.length) { const next = new Float32Array(this.data.length * 2); next.set(this.data); this.data = next; }
  const d = this.data, i = this.n; d[i] = x0; d[i + 1] = y0; d[i + 2] = z0; d[i + 3] = x1; d[i + 4] = y1; d[i + 5] = z1; this.n = i + 6;
 }
}

/** Parse G-code text into per-feature, per-layer segment buffers. */
export function parseGcode(text: string): GcodeModel {
 const nf = FEATURES.length;
 const buffers = Array.from({ length: nf }, () => new Grow());
 const starts: number[][] = Array.from({ length: nf }, () => []);
 const lengths = new Float64Array(nf), filament = new Float64Array(nf);
 const layerZ: number[] = [], layerHeight: number[] = [];
 const markers = text.includes(';LAYER_CHANGE') || text.includes('\n; CHANGE_LAYER');
 let absXYZ = true, relE = false, x = 0, y = 0, z = 0, e = 0;
 let feature = OTHER, pendingLayer = false, lines = 0, extrusions = 0, travels = 0, arcs = 0, rArcs = 0, inches = false;
 let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
 let bed: GcodeModel['bed'], maxPrintHeight: number | undefined;

 const startLayer = (lz: number) => {
  const prev = layerZ.length ? layerZ[layerZ.length - 1] : 0;
  layerZ.push(lz); layerHeight.push(Math.max(0, lz - prev));
  for (let f = 0; f < nf; f++) starts[f].push(buffers[f].n / 6);
 };
 const segment = (f: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, de: number) => {
  // Before the first layer marker there is only the printer's start code (homing, a purge line at the edge).
  if (!layerZ.length) { if (markers) return; startLayer(z1); }
  else if (!markers && f !== TRAVEL && z1 > layerZ[layerZ.length - 1] + 1e-4) startLayer(z1);
  buffers[f].push(x0, y0, z0, x1, y1, z1);
  lengths[f] += Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  if (f !== TRAVEL) {
   filament[f] += de; extrusions++;
   if (x0 < minX) minX = x0; if (x1 < minX) minX = x1; if (x0 > maxX) maxX = x0; if (x1 > maxX) maxX = x1;
   if (y0 < minY) minY = y0; if (y1 < minY) minY = y1; if (y0 > maxY) maxY = y0; if (y1 > maxY) maxY = y1;
   if (z1 < minZ) minZ = z1; if (z1 > maxZ) maxZ = z1;
  } else travels++;
 };

 let start = 0;
 const len = text.length;
 while (start < len) {
  let end = text.indexOf('\n', start); if (end < 0) end = len;
  let line = text.slice(start, end); start = end + 1; lines++;
  if (line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
  const c0 = line.charCodeAt(0);
  if (c0 === 59 /* ; */) {
   if (line.startsWith(';TYPE:')) feature = FEATURE_INDEX[featureFor(line.slice(6))];
   // OrcaSlicer writes the same comments in Bambu Studio's spelling for Bambu printers.
   else if (line.startsWith('; FEATURE:')) feature = FEATURE_INDEX[featureFor(line.slice(10))];
   else if (line.startsWith(';LAYER_CHANGE') || line.startsWith('; CHANGE_LAYER')) pendingLayer = true;
   else if (line.startsWith('; Z_HEIGHT:')) { const lz = Number(line.slice(11)); if (pendingLayer && Number.isFinite(lz)) { startLayer(lz); pendingLayer = false; } }
   else if (line.startsWith('; LAYER_HEIGHT:')) { const h = Number(line.slice(15)); if (layerZ.length && Number.isFinite(h) && h > 0) layerHeight[layerHeight.length - 1] = h; }
   else if (line.startsWith(';Z:')) { const lz = Number(line.slice(3)); if (pendingLayer && Number.isFinite(lz)) { startLayer(lz); pendingLayer = false; } }
   else if (line.startsWith(';HEIGHT:')) { const h = Number(line.slice(8)); if (layerZ.length && Number.isFinite(h) && h > 0) layerHeight[layerHeight.length - 1] = h; }
   else if (line.startsWith('; bed_shape = ')) {
    const pts = line.slice(14).split(',').map(p => p.trim().split('x').map(Number)).filter(p => p.length === 2 && p.every(Number.isFinite));
    if (pts.length >= 3) bed = { x0: Math.min(...pts.map(p => p[0])), y0: Math.min(...pts.map(p => p[1])), x1: Math.max(...pts.map(p => p[0])), y1: Math.max(...pts.map(p => p[1])) };
   } else if (line.startsWith('; max_print_height = ')) { const h = Number(line.slice(21)); if (h > 0) maxPrintHeight = h; }
   continue;
  }
  // Commands start with G/M (either case); anything else (Klipper macros like START_PRINT) is skipped.
  if (c0 !== 71 && c0 !== 77 && c0 !== 103 && c0 !== 109) continue;
  const semi = line.indexOf(';'), code = (semi >= 0 ? line.slice(0, semi) : line).trim().toUpperCase();
  const words = code.split(/\s+/), cmd = words[0];
  switch (cmd) {
   case 'G90': absXYZ = true; continue;
   case 'G91': absXYZ = false; continue;
   case 'M82': relE = false; continue;
   case 'M83': relE = true; continue;
   case 'G20': inches = true; continue;
   case 'G21': inches = false; continue;
   case 'G92': for (let i = 1; i < words.length; i++) { const v = Number(words[i].slice(1)); if (!Number.isFinite(v)) continue; switch (words[i][0]) { case 'X': x = v; break; case 'Y': y = v; break; case 'Z': z = v; break; case 'E': e = v; break; } } continue;
   case 'G28': { const axes = words.slice(1).map(w => w[0]); if (!axes.length || axes.includes('X')) x = 0; if (!axes.length || axes.includes('Y')) y = 0; if (!axes.length || axes.includes('Z')) z = 0; continue; }
   case 'G0': case 'G00': case 'G1': case 'G01': case 'G2': case 'G02': case 'G3': case 'G03': break;
   default: continue;
  }
  const unit = inches ? 25.4 : 1;
  let nx = x, ny = y, nz = z, de = 0, ci = NaN, cj = NaN, r = NaN;
  for (let i = 1; i < words.length; i++) {
   const w = words[i]; if (!w) continue;
   const v = Number(w.slice(1)); if (!Number.isFinite(v)) continue;
   switch (w[0]) {
    case 'X': nx = absXYZ ? v * unit : x + v * unit; break;
    case 'Y': ny = absXYZ ? v * unit : y + v * unit; break;
    case 'Z': nz = absXYZ ? v * unit : z + v * unit; break;
    case 'E': if (relE || !absXYZ) de = v; else { de = v - e; e = v; } break;
    case 'I': ci = v * unit; break;
    case 'J': cj = v * unit; break;
    case 'R': r = v; break;
   }
  }
  const isArc = cmd === 'G2' || cmd === 'G02' || cmd === 'G3' || cmd === 'G03', ijArc = isArc && (Number.isFinite(ci) || Number.isFinite(cj));
  const planar = nx !== x || ny !== y || ijArc; // an I/J arc back to its start point is a full circle
  if (!planar && nz === z) continue;
  const extruding = de > 1e-6 && planar;
  const f = extruding ? feature : TRAVEL;
  if (ijArc) {
   arcs++;
   const cx = x + (Number.isFinite(ci) ? ci : 0), cy = y + (Number.isFinite(cj) ? cj : 0), radius = Math.hypot(x - cx, y - cy);
   const a0 = Math.atan2(y - cy, x - cx); let sweep = Math.atan2(ny - cy, nx - cx) - a0;
   const cw = cmd === 'G2' || cmd === 'G02';
   if (cw) { if (sweep >= -1e-9) sweep -= 2 * Math.PI; } else if (sweep <= 1e-9) sweep += 2 * Math.PI;
   const steps = Math.max(1, Math.min(128, Math.ceil(Math.abs(sweep) * radius / 0.6)));
   let px = x, py = y, pz = z;
   for (let s = 1; s <= steps; s++) {
    const t = s / steps, a = a0 + sweep * t;
    const qx = s === steps ? nx : cx + Math.cos(a) * radius, qy = s === steps ? ny : cy + Math.sin(a) * radius, qz = z + (nz - z) * t;
    segment(f, px, py, pz, qx, qy, qz, de / steps); px = qx; py = qy; pz = qz;
   }
  } else {
   if (isArc) { arcs++; if (Number.isFinite(r)) rArcs++; }
   segment(f, x, y, z, nx, ny, nz, extruding ? de : 0);
  }
  x = nx; y = ny; z = nz;
 }

 const layers = layerZ.length;
 const features: FeatureBuffer[] = buffers.map((b, f) => {
  const ls = new Uint32Array(layers + 1); ls.set(starts[f]); ls[layers] = b.n / 6;
  return { positions: b.data.slice(0, b.n), segments: b.n / 6, layerStart: ls, length: lengths[f], filament: filament[f] };
 });
 const notes: string[] = [];
 if (arcs) notes.push(rArcs ? `${arcs} arc moves: I/J arcs approximated, ${rArcs} R-form arcs drawn as straight lines.` : `${arcs} arc moves (G2/G3) approximated with line segments.`);
 if (!markers && layers) notes.push('No layer markers in this file; layers were detected from Z changes.');
 return {
  layerZ: Float32Array.from(layerZ), layerHeight: Float32Array.from(layerHeight), features,
  bounds: Number.isFinite(minX) ? { minX, minY, minZ, maxX, maxY, maxZ } : null,
  bed, maxPrintHeight, lines, extrusions, travels, arcs, notes,
 };
}

/** Segment range [first, end) of one feature for layers lo..hi (inclusive). */
export function layerRange(f: FeatureBuffer, lo: number, hi: number): [number, number] {
 const layers = f.layerStart.length - 1;
 if (layers <= 0 || hi < lo) return [0, 0];
 const a = Math.max(0, Math.min(layers, lo)), b = Math.max(0, Math.min(layers, hi + 1));
 return [f.layerStart[a], f.layerStart[b]];
}

/** Every typed array in a model, for postMessage transfer lists. */
export const transferables = (m: GcodeModel): ArrayBuffer[] => [m.layerZ.buffer as ArrayBuffer, m.layerHeight.buffer as ArrayBuffer, ...m.features.flatMap(f => [f.positions.buffer as ArrayBuffer, f.layerStart.buffer as ArrayBuffer])];
