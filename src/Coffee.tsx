/** "Buy me a coffee", where someone has just got something out of Slotly. Shown on the public site once SUPPORT_URL is set (site.ts). */
import React from 'react';
import { Coffee as Cup } from 'lucide-react';
import { PUBLIC, SUPPORT_URL } from './site';

export default function Coffee({ className = 'text-btn' }: { className?: string }) {
 if (!PUBLIC || !SUPPORT_URL) return null;
 return <a className={`${className} coffee`} href={SUPPORT_URL} target="_blank" rel="noreferrer"><Cup size={className.includes('btn ') ? 16 : 14} strokeWidth={1.75} aria-hidden="true" /><span>Buy me a coffee</span></a>;
}
