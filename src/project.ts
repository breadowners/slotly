import { buildLevels, validate, fractionsValid, normalizeLayout, minSpan, type Settings, type Layout } from './geometry';
import { normalizeConnection, type Connection } from './connections';
import { defaultPrinter, parsePrinter, type Printer } from './printers';
import { parseFinish } from './finish';
import { defaultOpenJoint, defaultRodConfig, normalizeOpenJoint, normalizeOpenSeams, normalizeRodConfig, type OpenSeam, type OpenSeamJoint, type RodConfig, type UpperLevel } from './levels';

/**
 * Project file format versions:
 *  - 1: initial (defaults to Ender 3 Pro)
 *  - 2: printer profile
 *  - 3: custom divider positions (layout xs/ys) and wall flare (settings.flare)
 *  - 4: edge finish (settings.finish)
 *  - 5: open-seam tiling (openSeams, openJoint) and multi-level stacking with rods (upperLevels, rodConfig)
 */
export const PROJECT_VERSION = 5;
export type Project = {
 version: number;
 settings: Settings;
 layouts: Record<string, Layout>;
 connection: Connection;
 color?: string;
 printer: Printer;
 openSeams?: OpenSeam[];
 excluded?: string[];
 openJoint?: OpenSeamJoint;
 upperLevels?: UpperLevel[];
 rodConfig?: RodConfig;
};
const cleanLayouts = (layouts: Record<string, Layout>) => Object.fromEntries(Object.entries(layouts).map(([id, l]) => [id, normalizeLayout(l)]));
export const serializeProject = (p: Omit<Project, 'version'>): Project => ({
 version: PROJECT_VERSION,
 settings: p.settings,
 layouts: cleanLayouts(p.layouts),
 connection: p.connection,
 color: p.color,
 printer: p.printer,
 ...(p.openSeams?.length ? { openSeams: normalizeOpenSeams(p.openSeams) } : {}),
 ...(p.excluded?.length ? { excluded: [...new Set(p.excluded)].sort() } : {}),
 ...(p.openJoint ? { openJoint: p.openJoint } : {}),
 ...(p.upperLevels?.length ? {
  upperLevels: p.upperLevels.map(u => ({
   id: u.id,
   height: u.height,
   lift: u.lift,
   layouts: cleanLayouts(u.layouts || {}),
   openSeams: normalizeOpenSeams(u.openSeams),
   ...(u.excluded?.length ? { excluded: [...new Set(u.excluded)].sort() } : {}),
  })),
 } : {}),
 ...(p.upperLevels?.length && p.rodConfig ? { rodConfig: p.rodConfig } : {}),
});
const VALID_SIDES = new Set(['left', 'right', 'front', 'back']);
/** Shape check only; layoutFits (minimum opening) and the joint receiver checks decide what physically fits. */
export const layoutValid = (l: Layout) => !!l && typeof l === 'object' && Number.isInteger(l.columns) && Number.isInteger(l.rows) && l.columns >= 1 && l.rows >= 1
 && (l.split === undefined || Number.isFinite(l.split) && l.split > 0 && l.split < 100)
 && (l.xs === undefined || fractionsValid(l.xs, l.columns - 1)) && (l.ys === undefined || fractionsValid(l.ys, l.rows - 1))
 && (l.bottomless === undefined || typeof l.bottomless === 'boolean')
 && (l.openWalls === undefined || Array.isArray(l.openWalls) && l.openWalls.every(s => typeof s === 'string' && VALID_SIDES.has(s)));
/** Validates saved or imported project data across versions 1–5. Throws on invalid data. */
export function parseProject(data: unknown): Project {
 const d = data as Partial<Project> | null;
 if (!d || typeof d !== 'object' || ![1, 2, 3, 4, PROJECT_VERSION].includes(d.version as number)) throw new Error('Unsupported project version.');
 const printer = d.version === 1 ? defaultPrinter : parsePrinter(d.printer);
 if (!printer) throw new Error('Unknown printer.');
 const raw = d.settings as Settings;
 if (!raw || typeof raw !== 'object') throw new Error('Invalid settings.');
 let finish;
 try { finish = d.version! >= 4 ? parseFinish(raw.finish) : undefined; } catch { throw new Error('Invalid settings.'); }
 const settings: Settings = { ...raw };
 if (finish) settings.finish = finish; else delete settings.finish;
 if (validate(settings, printer).length) throw new Error('Invalid settings.');
 // Compartment counts beyond what any module could physically hold are rejected before a divider array is built.
 const most = Math.floor(Math.max(settings.maxTile, printer.width, printer.length) / minSpan(settings)) + 1;
 const validLayouts = (ls: unknown): ls is Record<string, Layout> => !!ls && typeof ls === 'object' && !Array.isArray(ls) && Object.values(ls as Record<string, Layout>).every(l => layoutValid(l) && l.columns <= most && l.rows <= most);
 if (!validLayouts(d.layouts)) throw new Error('Invalid layouts.');
 const connection = normalizeConnection(d.connection);
 const openSeams = d.version === PROJECT_VERSION ? normalizeOpenSeams(d.openSeams) : [];
 let excluded: string[] = [];
 if (d.version === PROJECT_VERSION && d.excluded !== undefined) {
  if (!Array.isArray(d.excluded) || d.excluded.some(x => typeof x !== 'string')) throw new Error('Invalid modules.');
  excluded = [...new Set(d.excluded)].sort();
 }
 const openJoint = d.version === PROJECT_VERSION && d.openJoint !== undefined ? normalizeOpenJoint(d.openJoint) : { ...defaultOpenJoint };
 const rodConfig = d.version === PROJECT_VERSION && d.rodConfig !== undefined ? normalizeRodConfig(d.rodConfig) : { ...defaultRodConfig };
 const upperLevels: UpperLevel[] = [];
 if (d.version === PROJECT_VERSION && d.upperLevels !== undefined) {
  if (!Array.isArray(d.upperLevels)) throw new Error('Invalid levels.');
  for (let i = 0; i < d.upperLevels.length; i++) {
   const u = d.upperLevels[i] as Partial<UpperLevel>;
   if (!u || typeof u !== 'object' || !Number.isFinite(u.height) || !Number.isFinite(u.lift)) throw new Error('Invalid levels.');
   if (u.layouts !== undefined && !validLayouts(u.layouts)) throw new Error('Invalid level layouts.');
   if (u.excluded !== undefined && (!Array.isArray(u.excluded) || u.excluded.some(x => typeof x !== 'string'))) throw new Error('Invalid level modules.');
   upperLevels.push({
    id: typeof u.id === 'string' && u.id ? u.id : `L${i + 1}`,
    height: u.height!,
    lift: u.lift!,
    layouts: u.layouts || {},
    openSeams: normalizeOpenSeams(u.openSeams),
    ...(u.excluded?.length ? { excluded: [...new Set(u.excluded)] } : {}),
   });
  }
 }
 const built = buildLevels(settings, d.layouts, connection, printer, openSeams, openJoint, upperLevels, rodConfig, excluded);
 if (built.errors.length) throw new Error('Invalid connection.');
 return {
  version: PROJECT_VERSION,
  settings,
  layouts: d.layouts,
  connection,
  color: typeof d.color === 'string' ? d.color : undefined,
  printer,
  openSeams,
  ...(excluded.length ? { excluded } : {}),
  openJoint,
  upperLevels,
  rodConfig,
 };
}
