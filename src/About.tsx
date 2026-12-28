/** The About page (#about): what Slotly is, where its code lives and where to report a mistake. */
import React, { useEffect, useRef } from 'react';
import { CircleDot } from 'lucide-react';
import { useAppState } from './appState';
import { PUBLIC, RELEASE } from './site';
import { EngineNote } from './slicing/browser/ui';

const REPO = 'https://github.com/breadowners/slotly';
/** GitHub's own mark (github.com/logos), drawn in the text colour. */
const Mark = () => <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" /></svg>;

/** A new report with the questions that matter; the visitor sees and edits all of it on GitHub before sending. */
export const reportUrl = (printer: string) => `${REPO}/issues/new?body=${encodeURIComponent(`**What happened?**\n\n\n**What did you expect?**\n\n\n---\nPrinter: ${printer}\nSlotly: ${RELEASE.commit || 'unknown version'}${PUBLIC ? '' : ', private server'}`)}`;

export default function About() {
 const { printer } = useAppState(), title = useRef<HTMLHeadingElement>(null), { commit, date, stars } = RELEASE;
 useEffect(() => { title.current?.focus(); }, []);
 const out = { target: '_blank', rel: 'noreferrer' };
 return <main className="about">
  <div className="about-text">
   <h1 ref={title} tabIndex={-1}>Trays for drawers and shelves, made to measure</h1>
   <p>Type in the size of your drawer or shelf, divide it as you like, and get trays that fit your 3D printer. Slotly is free and open source.</p>
   <div className="about-links">
    <a className="btn primary gh-btn" href={REPO} {...out} aria-label={`Slotly on GitHub${stars ? `, ${stars} ${stars === 1 ? 'star' : 'stars'}` : ''}`}><Mark /><span>GitHub</span>{stars > 0 && <b className="mono" title={stars === 1 ? '1 star' : `${stars} stars`}>{stars.toLocaleString('en-US')}</b>}</a>
    <a className="btn primary" href={reportUrl(printer.name)} {...out}><CircleDot size={16} strokeWidth={2} aria-hidden="true" /><span>Report issue</span></a>
   </div>
   <p className="about-note">A report is public and needs a free GitHub account.</p>
   {PUBLIC && <><h2>Your designs stay with you</h2>
    <p>Slotly runs in your browser and keeps your drawers there.</p>
    <EngineNote /></>}
  </div>
  <div className="title-block">
   <div className="tb-cell" data-span="2"><span>Project</span><b>Slotly</b></div>
   <div className="tb-cell" data-span="2"><span>Drawn by</span><b>Mengxi He</b></div>
   <div className="tb-cell"><span>Version</span><b className="mono">{commit ? <a href={`${REPO}/commit/${commit}`} {...out}>{commit}</a> : '—'}</b></div>
   <div className="tb-cell"><span>Date</span><b className="mono">{date || '—'}</b></div>
   <div className="tb-cell" data-span="2"><span>Licence</span><b><a href={`${REPO}/blob/main/LICENSE`} {...out}>MIT</a></b></div>
  </div>
 </main>;
}
