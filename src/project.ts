import { validate, makeTiles, fractionsValid, normalizeLayout, minSpan, type Settings, type Layout } from './geometry';
import { normalizeConnection, connectionErrors, type Connection } from './connections';
import { defaultPrinter, parsePrinter, type Printer } from './printers';
import { parseFinish } from './finish';

/** 3 adds custom divider positions (layout xs/ys) and wall flare (settings.flare); 4 adds the edge finish (settings.finish). */
export const PROJECT_VERSION = 4;
export type Project = { version: number; settings: Settings; layouts: Record<string, Layout>; connection: Connection; color?: string; printer: Printer };
export const serializeProject = (p: Omit<Project, 'version'>) => ({ version: PROJECT_VERSION, settings: p.settings, layouts: Object.fromEntries(Object.entries(p.layouts).map(([id, l]) => [id, normalizeLayout(l)])), connection: p.connection, color: p.color, printer: p.printer });
/** Shape check only; layoutFits (minimum opening) and the joint receiver checks decide what physically fits. */
export const layoutValid = (l: Layout) => !!l && typeof l === 'object' && Number.isInteger(l.columns) && Number.isInteger(l.rows) && l.columns >= 1 && l.rows >= 1
 && (l.split === undefined || Number.isFinite(l.split) && l.split > 0 && l.split < 100)
 && (l.xs === undefined || fractionsValid(l.xs, l.columns - 1)) && (l.ys === undefined || fractionsValid(l.ys, l.rows - 1));
/** Validates saved or imported project data. Version 1 files (before printer profiles) use the default printer; versions 1–2 have no divider positions or flare; versions 1–3 have no edge finish (the STANDARD defaults apply). Throws on invalid data. */
export function parseProject(data: unknown): Project {
 const d = data as Partial<Project> | null;
 if (!d || typeof d !== 'object' || ![1, 2, 3, PROJECT_VERSION].includes(d.version as number)) throw new Error('Unsupported project version.');
 const printer = d.version === 1 ? defaultPrinter : parsePrinter(d.printer);
 if (!printer) throw new Error('Unknown printer.');
 const raw = d.settings as Settings;
 if (!raw || typeof raw !== 'object') throw new Error('Invalid settings.');
 let finish;
 try { finish = d.version === PROJECT_VERSION ? parseFinish(raw.finish) : undefined; } catch { throw new Error('Invalid settings.'); }
 const settings: Settings = { ...raw };
 if (finish) settings.finish = finish; else delete settings.finish;
 if (validate(settings, printer).length) throw new Error('Invalid settings.');
 // Compartment counts beyond what any module could physically hold are rejected before a divider array is built.
 const most = Math.floor(Math.max(settings.maxTile, printer.width, printer.length) / minSpan(settings)) + 1;
 if (!d.layouts || typeof d.layouts !== 'object' || !Object.values(d.layouts).every(l => layoutValid(l) && l.columns <= most && l.rows <= most)) throw new Error('Invalid layouts.');
 const connection = normalizeConnection(d.connection);
 if (connectionErrors(settings, connection, makeTiles(settings, d.layouts, connection, printer), printer).length) throw new Error('Invalid connection.');
 return { version: PROJECT_VERSION, settings, layouts: d.layouts, connection, color: typeof d.color === 'string' ? d.color : undefined, printer };
}
