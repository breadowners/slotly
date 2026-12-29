/**
 * My designs (public site): every drawer the visitor designs, kept in their own browser. There is no save step: the open
 * design is written on each valid change, so opening another one never loses it. One localStorage entry per design, so
 * two tabs with different drawers do not overwrite each other.
 */
import { defaultConnection, startConnection } from '../connections';
import { defaults, startSettings } from '../geometry';
import { stableStringify } from '../jobs';
import { defaultOpenJoint } from '../levels';
import { parseProject, serializeProject, type Project } from '../project';
import { storageKey } from '../session';

export type SavedDesign = { id: string; name: string; updated: number; /** Null when this Slotly cannot read it. */ project: Project | null; text: string };
type Box = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;
/** The open drawer as last left (appState), which a reload opens again. All tabs share it. */
export const OPEN_KEY = storageKey('slotly-project-v1');
const PREFIX = 'slotly-design:', NAME = 40;
export const cleanName = (s: string) => s.trim().slice(0, NAME).trim() || 'Untitled';
export const fileName = (name: string) => `${name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'my-drawer'}.slotly.json`;
/** What makes a design the visitor's own: not the printer, the tile size that follows from it, or the display colour. */
const own = ({ settings, printer: _p, color: _c, ...rest }: Project) => stableStringify({ ...rest, settings: { ...settings, maxTile: 0 } });
/** Still the drawer Slotly starts with, now or as it was before (without joints, with outer walls, with a bottom). */
export const isBlank = (p: Project) => [startSettings, { ...defaults, bottomless: true }, defaults].flatMap(settings => [startConnection, defaultConnection].map(connection => ({ settings, connection }))).some(({ settings, connection }) => own(p) === own(serializeProject({ settings, layouts: {}, connection, printer: p.printer, openJoint: defaultOpenJoint })));

export function createDesigns(box: () => Box | null) {
 const listeners = new Set<() => void>(), /** Text last written or read here, per design. */ known = new Map<string, string>();
 let version = 0, failed = false;
 const changed = () => { version++; listeners.forEach(l => l()); };
 const read = (id: string): SavedDesign | null => {
  const text = box()?.getItem(PREFIX + id); if (!text) return null;
  try {
   const d = JSON.parse(text); let project: Project | null = null;
   try { project = parseProject(d.project); } catch { /* listed, so it can still be downloaded */ }
   return { id, name: cleanName(String(d.name ?? '')), updated: Number(d.updated) || 0, project, text: JSON.stringify(d.project, null, 2) };
  } catch { return null; }
 };
 const write = (id: string, name: string, updated: number, project: unknown) => {
  try { const b = box(); if (!b) throw new Error('no storage'); b.setItem(PREFIX + id, JSON.stringify({ name: cleanName(name), updated, project })); failed = false; }
  catch { failed = true; }
  changed(); return !failed;
 };
 const list = (): SavedDesign[] => {
  const b = box(), ids: string[] = [];
  try { for (let i = 0; b && i < b.length; i++) { const k = b.key(i); if (k?.startsWith(PREFIX)) ids.push(k.slice(PREFIX.length)); } } catch { /* none */ }
  return ids.map(read).filter(d => d !== null).sort((a, b) => b.updated - a.updated || a.name.localeCompare(b.name));
 };
 return {
  list,
  /**
   * Keeps the open design. Nothing is written while it is still Slotly's untouched starting drawer, or when this tab has
   * not changed it (another tab may have a newer one).
   */
  keep(id: string, name: string, project: Project, now = Date.now()): boolean {
   const text = stableStringify({ name: cleanName(name), project });
   if (known.get(id) === text && !failed) return true;
   const stored = read(id);
   if (!stored && isBlank(project) && /^(Drawer \d+|Untitled)$/.test(cleanName(name))) return !failed;
   // As stored, or as it reads after an older file was brought up to date. A new name alone is not a change of the drawer.
   const drawer = stableStringify(project), same = !!stored && [JSON.parse(stored.text), stored.project].some(p => stableStringify(p) === drawer);
   if (same && stored.name === cleanName(name)) { known.set(id, text); return true; }
   if (!write(id, name, same ? stored.updated : now, project)) return false;
   known.set(id, text); return true;
  },
  rename(id: string, name: string) { const d = read(id); if (d) { known.delete(id); write(id, name, d.updated, JSON.parse(d.text)); } },
  copy(id: string, to: string, now = Date.now()) { const d = read(id); return !!d && write(to, `${d.name.slice(0, NAME - 5)} copy`, now, JSON.parse(d.text)); },
  /** Also forgets it as the drawer to open again, or a reload would bring it back (it may be open in another tab). */
  remove(id: string) {
   known.delete(id);
   try { box()?.removeItem(PREFIX + id); if (JSON.parse(box()?.getItem(OPEN_KEY) ?? 'null')?.drawerId === id) box()?.removeItem(OPEN_KEY); } catch { /* nothing kept */ }
   changed();
  },
  has: (id: string) => { try { return !!box()?.getItem(PREFIX + id); } catch { return false; } },
  /** Whether anything is saved in this browser. */
  any: () => { try { const b = box(); for (let i = 0; b && i < b.length; i++) if (b.key(i)?.startsWith(PREFIX)) return true; } catch { /* nothing kept */ } return false; },
  /** "Drawer 04" after "Drawer 03". */
  nextName: () => `Drawer ${String(Math.max(0, ...list().map(d => Number(d.name.match(/^Drawer (\d{1,4})$/)?.[1] ?? 0))) + 1).padStart(2, '0')}`,
  failed: () => failed,
  version: () => version,
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
  /** Another tab changed something. */ refresh: changed,
 };
}
export const designs = createDesigns(() => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } });
if (typeof window !== 'undefined') window.addEventListener('storage', e => { if (!e.key || e.key.startsWith(PREFIX)) designs.refresh(); });
