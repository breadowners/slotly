/**
 * App shell seams: workspace routing (#design / #slicing / #manufacturing / #library, plus the #about page), and portals that let the
 * active workspace render its own top-bar actions and status-bar segments.
 *
 *   <TopbarSlot>…buttons…</TopbarSlot>       → right side of the top bar (after the workspace tabs)
 *   <StatusbarSlot>…segments…</StatusbarSlot> → the 28 px status bar (use .status-main / .seg / .seg-btn)
 *
 * Views stay mounted after their first visit (state survives tab switches); slots only render for the
 * active view, so inactive views can keep their portals in their JSX unconditionally.
 */
import { PUBLIC } from './site';
import { storageKey } from './session';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type TabId = 'design' | 'slicing' | 'manufacturing' | 'library';
/** The public site has no printer of its own, and its library is what the visitor's browser keeps: My designs. */
export const TABS: readonly TabId[] = PUBLIC ? ['design', 'slicing', 'library'] : ['design', 'slicing', 'manufacturing', 'library'];
export type HintTone = 'idle' | 'ok' | 'busy' | 'warn' | 'error';
/** Small status shown next to a workspace tab, e.g. "4/6 sliced" or "Printing 42%". Empty text shows just the dot. */
export type TabHint = { text: string; tone: HintTone; title?: string } | null;

/** Status-bar dot for a tone: accent for ok/busy, amber for warn, red for error (matching the tab hints), grey when idle. */
export const statusDotClass = (tone: HintTone) => `status-dot${tone === 'warn' ? ' warn' : tone === 'error' ? ' error' : tone === 'idle' ? ' idle' : ''}`;
const TAB_KEY = storageKey('slotly-tab');
/** What each tab is called: on the bar, and in the window's title. */
export const TAB_TITLES: Record<TabId, string> = PUBLIC ? { design: 'Design', slicing: 'Print', manufacturing: '', library: 'My designs' } : { design: 'Design', slicing: 'Slice', manufacturing: 'Print', library: 'Library' };
const isTab = (v: unknown): v is TabId => typeof v === 'string' && (TABS as readonly string[]).includes(v);
function initialTab(): TabId {
 const hash = typeof location !== 'undefined' ? location.hash.replace(/^#\/?/, '') : '';
 if (isTab(hash)) return hash;
 try { const saved = localStorage.getItem(TAB_KEY); if (isTab(saved)) return saved; } catch { /* default */ }
 return 'design';
}
const hashNow = () => location.hash.replace(/^#\/?/, '');
/**
 * Hash-routed, persisted active workspace. Back/forward buttons switch tabs. The About page lies over the workspace and is
 * not remembered: the next visit starts in a workspace again.
 */
export function useTabRoute(): { tab: TabId; setTab: (tab: TabId) => void; about: boolean; openAbout: () => void } {
 const [tab, setTabState] = useState<TabId>(initialTab), [about, setAbout] = useState(() => typeof location !== 'undefined' && hashNow() === 'about'), current = useRef(tab);
 current.current = tab;
 useEffect(() => {
  // An unknown hash (e.g. #bogus) is replaced with the tab that stays selected, so the URL never lies.
  const onHash = () => { const h = hashNow(); setAbout(h === 'about'); if (isTab(h)) setTabState(h); else if (h !== 'about') history.replaceState(null, '', `#${current.current}`); };
  window.addEventListener('hashchange', onHash);
  if (hashNow() !== tab && !about) history.replaceState(null, '', `#${tab}`);
  return () => window.removeEventListener('hashchange', onHash);
 }, []);
 useEffect(() => {
  try { localStorage.setItem(TAB_KEY, tab); } catch { /* session only */ }
  document.title = `${about ? 'About' : TAB_TITLES[tab]} · Slotly`;
 }, [tab, about]);
 const setTab = useCallback((next: TabId) => { setTabState(next); setAbout(false); if (location.hash !== `#${next}`) history.pushState(null, '', `#${next}`); }, []);
 const openAbout = useCallback(() => { setAbout(true); if (hashNow() !== 'about') history.pushState(null, '', '#about'); }, []);
 return { tab, setTab, about, openAbout };
}

export type LibraryTarget = { filter: 'Prints' | 'Designs'; id: string };
type ShellCtx = { libraryTarget?: LibraryTarget; setLibraryTarget: (target?: LibraryTarget) => void; tab: TabId; setTab: (tab: TabId) => void; topbar: HTMLElement | null; status: HTMLElement | null };
const Shell = createContext<ShellCtx>({ setLibraryTarget: () => undefined, tab: 'design', setTab: () => undefined, topbar: null, status: null });
export const ShellProvider = Shell.Provider;
/** Active workspace and a way to switch (e.g. Slicing → "Send to Manufacturing"). */
export const useShell = () => { const { tab, setTab, libraryTarget, setLibraryTarget } = useContext(Shell); return { tab, setTab, libraryTarget, setLibraryTarget }; };

const View = createContext<{ id: TabId; active: boolean }>({ id: 'design', active: true });
export const ViewProvider = View.Provider;
/** Whether the view this component belongs to is the visible one (pause animations, streams, polling when false). */
export const useViewActive = () => useContext(View).active;

function Slot({ target, children }: { target: 'topbar' | 'status'; children: React.ReactNode }) {
 const shell = useContext(Shell), view = useContext(View), el = shell[target];
 return view.active && el ? createPortal(children, el) : null;
}
export const TopbarSlot = ({ children }: { children: React.ReactNode }) => <Slot target="topbar">{children}</Slot>;
export const StatusbarSlot = ({ children }: { children: React.ReactNode }) => <Slot target="status">{children}</Slot>;
