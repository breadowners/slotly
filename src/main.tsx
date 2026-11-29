import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
// Base styles first: the workspace stylesheets (imported by the views) cascade after them.
import './styles.css';
import { AppStateProvider, useAppState } from './appState';
import { ShellProvider, TABS, ViewProvider, useTabRoute, type TabHint, type TabId } from './shell';
import DesignView from './design/DesignView';
import SlicingView from './slicing/SlicingView';
import ManufacturingView from './manufacturing/ManufacturingView';
import { useSlicingHint } from './slicing/hint';
import { useManufacturingHint } from './manufacturing/hint';
import { Glyph } from './ui';
import { printerStore } from './manufacturing/printer';

/** Workspaces as numbered drawing sheets. */
const META: Record<TabId, { num: string; label: string; View: () => React.ReactNode }> = {
 design: { num: '01', label: 'Design', View: DesignView },
 slicing: { num: '02', label: 'Slice', View: SlicingView },
 manufacturing: { num: '03', label: 'Make', View: ManufacturingView },
};

function useDesignHint(): TabHint {
 const { invalid, errors, tiles } = useAppState();
 return invalid ? { text: 'Error', tone: 'error', title: errors[0] } : { text: `${tiles.length} mod`, tone: 'ok', title: `${tiles.length} module${tiles.length === 1 ? '' : 's'}, printable` };
}

function App() {
 const [tab, setTab] = useTabRoute();
 const { theme, setTheme, toast, toastTone, dismissToast } = useAppState();
 const [topbar, setTopbar] = useState<HTMLElement | null>(null), [status, setStatus] = useState<HTMLElement | null>(null);
 // Views mount on first visit and then stay mounted, so their state survives tab switches.
 const [visited, setVisited] = useState<Set<TabId>>(() => new Set([tab]));
 useEffect(() => { setVisited(v => v.has(tab) ? v : new Set(v).add(tab)); }, [tab]);
 useEffect(() => { printerStore.init(); }, []);
 const hints: Record<TabId, TabHint> = { design: useDesignHint(), slicing: useSlicingHint(), manufacturing: useManufacturingHint() };
 const tabRefs = useRef<Partial<Record<TabId, HTMLButtonElement | null>>>({});
 /** Arrow keys move between workspace tabs (automatic activation), Home/End jump. */
 const onTabKey = (e: React.KeyboardEvent) => {
  const i = TABS.indexOf(tab), next = e.key === 'ArrowRight' ? TABS[(i + 1) % TABS.length] : e.key === 'ArrowLeft' ? TABS[(i + TABS.length - 1) % TABS.length] : e.key === 'Home' ? TABS[0] : e.key === 'End' ? TABS[TABS.length - 1] : null;
  if (!next) return;
  e.preventDefault(); setTab(next); tabRefs.current[next]?.focus();
 };

 return <ShellProvider value={{ tab, setTab, topbar, status }}>
  <div className="app" data-tab={tab}>
   <header className="topbar">
    <a className="brand" href="#design" onClick={e => { e.preventDefault(); setTab('design'); }} aria-label="Slotly, Design workspace"><Glyph />Slotly</a>
    <nav className="workspaces" role="tablist" aria-label="Workspace" onKeyDown={onTabKey}>
     {TABS.map(id => { const hint = hints[id]; return <button key={id} id={`ws-tab-${id}`} ref={el => { tabRefs.current[id] = el; }} role="tab" aria-selected={tab === id} aria-controls={`ws-panel-${id}`} tabIndex={tab === id ? 0 : -1} className="ws-tab" onClick={() => setTab(id)} title={hint?.title}>
      <span className="ws-num" aria-hidden="true">{META[id].num}</span><span className="ws-label">{META[id].label}</span>
      <span className="ws-hint" data-tone={hint?.tone ?? 'idle'}><i className="hint-dot" /><span className="ws-hint-text">{hint?.text || 'Idle'}</span></span>
     </button>; })}
    </nav>
    <div className="topbar-slot" ref={setTopbar} />
    <div className="topbar-end">
     <div className="theme-switch"><div className="seg-control" role="group" aria-label="Theme"><button aria-pressed={theme === 'paper'} aria-label="Paper theme" onClick={() => setTheme('paper')}>Paper</button><button aria-pressed={theme === 'graphite'} aria-label="Graphite theme" onClick={() => setTheme('graphite')}>Graphite</button></div>
      {/* Phones: one cell naming the current theme; tapping switches. */}
      <button className="theme-toggle" aria-label={`Theme: ${theme === 'paper' ? 'Paper' : 'Graphite'}. Switch to ${theme === 'paper' ? 'Graphite' : 'Paper'}`} onClick={() => setTheme(theme === 'paper' ? 'graphite' : 'paper')}>{theme === 'paper' ? 'Paper' : 'Graphite'}</button></div>
     <div className="product-code" aria-hidden="true"><b>SL—03</b>Modular tray sys.</div>
    </div>
   </header>

   {/* Every tab has its panel element (aria-controls always resolves); the view inside mounts on first visit. */}
   {TABS.map(id => { const { View } = META[id]; return <section key={id} id={`ws-panel-${id}`} role="tabpanel" aria-labelledby={`ws-tab-${id}`} className={`view ${id}-view`} hidden={tab !== id}>
    {visited.has(id) && <ViewProvider value={{ id, active: tab === id }}><View /></ViewProvider>}
   </section>; })}

   <footer className="statusbar mono" ref={setStatus} />
   {toast && <div className="toast" role={toastTone === 'error' ? 'alert' : 'status'} data-tone={toastTone}><span className="toast-tag">{toastTone === 'error' ? 'Error' : 'Note'}</span>{toast}<button aria-label="Dismiss notification" onClick={dismissToast}>×</button></div>}
  </div>
 </ShellProvider>;
}
createRoot(document.getElementById('root')!).render(<AppStateProvider><App /></AppStateProvider>);
