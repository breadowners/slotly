import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
// Base styles first: the workspace stylesheets (imported by the views) cascade after them.
import './styles.css';
import { AppStateProvider, useAppState } from './appState';
import { ShellProvider, TABS, TAB_TITLES, ViewProvider, useTabRoute, type TabHint, type TabId, type LibraryTarget } from './shell';
import DesignView from './design/DesignView';
import SlicingView from './slicing/SlicingView';
import ManufacturingView from './manufacturing/ManufacturingView';
import { useSlicingHint } from './slicing/hint';
import { useManufacturingHint } from './manufacturing/hint';
import { Glyph } from './ui';
import { printerStore } from './manufacturing/printer';
import LibraryView from './library/LibraryView';
import JointTestModal from './JointTestModal';
import { PUBLIC } from './site';
import About from './About';
import Coffee from './Coffee';
import DocBar from './DocBar';
import Guide from './Guide';
import MyDesigns, { KeepDesign } from './designs/MyDesigns';

const VIEWS: Record<TabId, () => React.ReactNode> = {
 design: DesignView,
 slicing: SlicingView,
 manufacturing: PUBLIC ? () => null : ManufacturingView,
 library: PUBLIC ? MyDesigns : LibraryView,
};

function useDesignHint(): TabHint {
 const { invalid, errors } = useAppState();
 return invalid ? { text: 'Error', tone: 'error', title: errors[0] } : null;
}
/** A mark on a tab means something is going on there, or wrong. All well needs none. */
const worthShowing = (hint: TabHint) => hint && hint.tone !== 'ok' && hint.tone !== 'idle' ? hint : null;

function App() {
 const { tab, setTab, about, openAbout } = useTabRoute();
 const [libraryTarget, setLibraryTarget] = useState<LibraryTarget>(), [help, setHelp] = useState(false);
 const { theme, setTheme, toast, toastTone, dismissToast } = useAppState();
 const [topbar, setTopbar] = useState<HTMLElement | null>(null), [status, setStatus] = useState<HTMLElement | null>(null);
 // Views mount when first shown (the 3D ones need their size) and then stay mounted, so their state survives tab switches.
 const [visited, setVisited] = useState<Set<TabId>>(() => new Set(about ? [] : [tab]));
 useEffect(() => { if (!about) setVisited(v => v.has(tab) ? v : new Set(v).add(tab)); }, [tab, about]);
 useEffect(() => { if (!PUBLIC) printerStore.init(); }, []);
 const hints: Record<TabId, TabHint> = { design: useDesignHint(), slicing: useSlicingHint(), manufacturing: PUBLIC ? null : useManufacturingHint(), library: null };
 const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});
 const onTabKey = (e: React.KeyboardEvent) => {
  const i = TABS.indexOf(tab), next = e.key === 'ArrowRight' ? TABS[(i + 1) % TABS.length] : e.key === 'ArrowLeft' ? TABS[(i + TABS.length - 1) % TABS.length] : e.key === 'Home' ? TABS[0] : e.key === 'End' ? TABS[TABS.length - 1] : null;
  if (!next) return;
  e.preventDefault(); setTab(next); tabRefs.current[next]?.focus();
 };

 return <ShellProvider value={{ tab, setTab, topbar, status, libraryTarget, setLibraryTarget }}>
  <div className="app" data-tab={tab}>
   <header className="topbar">
    <a className="brand" href="#design" onClick={e => { e.preventDefault(); setTab('design'); }} aria-label="Slotly by Mengxi He">
     <Glyph />
     <span className="brand-word">Slotly</span>
     <span className="brand-by">by Mengxi He</span>
    </a>
    <nav className="workspaces" role="tablist" aria-label="Workspace" onKeyDown={onTabKey}>
     {TABS.map(id => { const hint = worthShowing(hints[id]); return <button key={id} id={`ws-tab-${id}`} ref={el => { tabRefs.current[id] = el; }} role="tab" aria-selected={!about && tab === id} aria-controls={`ws-panel-${id}`} tabIndex={tab === id ? 0 : -1} className="ws-tab" onClick={() => setTab(id)} title={hint?.title}>
      <span className="ws-label">{TAB_TITLES[id]}</span>
      {hint && <span className="ws-hint" data-tone={hint.tone}><i className="hint-dot" /></span>}
     </button>; })}
    </nav>
    {!about && tab !== 'library' && <DocBar />}
    <div className="topbar-slot" ref={setTopbar} />
    <div className="topbar-end">
     <Coffee className="coffee-bar" />
     <button type="button" className="theme-btn" onClick={() => setHelp(true)}>Help</button>
     <a className="theme-btn" href="#about" aria-current={about ? 'page' : undefined} onClick={e => { e.preventDefault(); openAbout(); }}>About</a>
     <button type="button" className="theme-btn" aria-label={`Switch to ${theme === 'paper' ? 'dark' : 'light'} theme`} title={`Theme: ${theme === 'paper' ? 'Light' : 'Dark'}`} onClick={() => setTheme(theme === 'paper' ? 'graphite' : 'paper')}>
      {theme === 'paper' ? 'Dark' : 'Light'}
     </button>
    </div>
   </header>

   {TABS.map(id => { const View = VIEWS[id]; return <section key={id} id={`ws-panel-${id}`} role="tabpanel" aria-labelledby={`ws-tab-${id}`} className={`view ${id}-view`} hidden={about || tab !== id}>
    {visited.has(id) && <ViewProvider value={{ id, active: !about && tab === id }}><View /></ViewProvider>}
   </section>; })}

   {about && <About />}

   <footer className="statusbar" ref={setStatus} />
   <JointTestModal />
   {PUBLIC && <KeepDesign />}
   {help && <Guide onClose={() => setHelp(false)} />}
   {toast && <div className="toast" role={toastTone === 'error' ? 'alert' : 'status'} data-tone={toastTone}><span>{toast}</span><button aria-label="Dismiss notification" onClick={dismissToast}>×</button></div>}
  </div>
 </ShellProvider>;
}
createRoot(document.getElementById('root')!).render(<AppStateProvider><App /></AppStateProvider>);
