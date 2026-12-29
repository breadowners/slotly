/**
 * "Buy me a coffee" on the public site, shown once SUPPORT_URL is set (site.ts). It never pops up or covers anything: a brass
 * button in the top bar of every page, a quiet link once a plate is sliced, and in its place a full button from the moment the
 * visitor has their files.
 */
import React, { useSyncExternalStore } from 'react';
import { Coffee as Cup } from 'lucide-react';
import { PUBLIC, SUPPORT_URL } from './site';

let got = false; const listeners = new Set<() => void>();
/** The visitor has just saved their files or opened them in a slicer. */
export const gotFiles = () => { if (!got) { got = true; listeners.forEach(l => l()); } };
export const useGotFiles = () => useSyncExternalStore(fn => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => got);

export default function Coffee({ className = 'text-btn' }: { className?: string }) {
 if (!PUBLIC || !SUPPORT_URL) return null;
 return <a className={`${className} coffee`} href={SUPPORT_URL} target="_blank" rel="noreferrer" aria-label="Buy me a coffee" title="Slotly is free. If you like it, leave a tip on Ko-fi."><Cup size={className === 'text-btn' ? 14 : 16} strokeWidth={1.75} aria-hidden="true" /><span>Buy me a coffee</span></a>;
}
